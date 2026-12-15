import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { Store } from './store.mjs';
import { Queue } from './queue.mjs';
import { panelView } from './views.mjs';
import { inspectWorkspace } from './workspace.mjs';
import { resolveHome, resolveSocket, publicData } from './context.mjs';

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 2 ** 20) throw new Error('Request exceeds 1 MiB');
    chunks.push(chunk);
  }
  return size ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}

function subscribe(res, store, job, after) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.write(': connected\n\n');
  let last = Date.now();
  const interval = setInterval(() => {
    if (res.writableNeedDrain) return;
    for (const e of store.events(job, after, 100)) {
      after = e.seq;
      last = Date.now();
      if (!res.write('id: ' + after + '\ndata: ' + JSON.stringify(e) + '\n\n')) break;
    }
    if (Date.now() - last > 15000) {
      res.write(': heartbeat\n\n');
      last = Date.now();
    }
  }, 250);
  res.once('close', () => clearInterval(interval));
}

export async function createDaemon({
  homeDir = resolveHome(),
  leaseSeconds,
  associationWindowSeconds,
  processHeartbeatSeconds,
  getAliases = () => [],
  onChange = () => {},
} = {}) {
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const socketPath = resolveSocket(homeDir);
  const cfgPath = path.join(homeDir, 'config.json');
  const fileCfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};
  const effectiveLease = leaseSeconds ?? fileCfg.leaseSeconds ?? 600;
  const effectiveAssoc = associationWindowSeconds ?? fileCfg.associationWindowSeconds ?? 120;
  const effectiveBeat = processHeartbeatSeconds ?? fileCfg.processHeartbeatSeconds ?? 20;

  const store = new Store(path.join(homeDir, 'state.db'), {
    leaseSeconds: effectiveLease,
    associationWindowSeconds: effectiveAssoc,
  });

  const pidfile = path.join(homeDir, 'swarm.pid');
  store.tx(() => {
    if (fs.existsSync(pidfile)) {
      const pid = Number(fs.readFileSync(pidfile, 'utf8'));
      if (pid > 0 && pid !== process.pid) {
        try {
          process.kill(pid, 0);
          const err = new Error('multi-repo-swarm daemon already running');
          err.code = 'EALREADY';
          throw err;
        } catch (e) {
          if (e.code !== 'ESRCH') throw e;
        }
      }
    }
    if (fs.lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) fs.unlinkSync(socketPath);
    fs.writeFileSync(pidfile, String(process.pid), { mode: 0o600 });
  });

  const queue = new Queue(store, { onChange });

  async function aliasesFor(cwd) {
    if (!cwd) return getAliases();
    return (await inspectWorkspace(cwd))?.config.aliases || [];
  }

  async function routeRequest(method, url, data) {
    const query = Object.fromEntries(url.searchParams);
    const route = method + ' ' + url.pathname;
    if (route === 'GET /v1/snapshot') return panelView(store);
    if (route === 'GET /v1/status') {
      return {
        pid: process.pid,
        socket: socketPath,
        home: homeDir,
        leaseSeconds: store.ttl / 1000,
        ...store.list({ queue: true }),
      };
    }
    if (route === 'GET /v1/jobs') return store.list(query);
    if (route === 'GET /v1/events') return { events: store.events(query.job, Number(query.after || 0)) };
    if (route === 'POST /v1/jobs') {
      const created = store.submit(data, await aliasesFor(data?.origin?.cwd));
      queue.pump();
      onChange();
      return { ...store.job(created.id), reused: created.reused };
    }
    if (route === 'POST /v1/events') {
      const job = data.job && store.get('SELECT state FROM jobs WHERE id=?', data.job);
      const late = Boolean(job && !['queued', 'running', 'held', 'stopping'].includes(job.state));
      const seq = store.event(data.job, 'report', { ...data, late });
      onChange();
      return { seq, job: data.job, late };
    }
    if (route === 'POST /v1/locks/release') {
      const key = store.keysFor({ target: data.resource }, await aliasesFor(data?.cwd))[0];
      return queue.unlock(key, data.reason, data.owner);
    }
    const match = /^\/v1\/jobs\/([^/]+)(?:\/(lease|cancel))?$/.exec(url.pathname);
    if (match) {
      const [, id, verb] = match;
      const job = store.job(id);
      if (method === 'GET' && !verb) return job;
      if (method === 'POST' && verb === 'cancel') return queue.stop(id, data.reason);
      if (method === 'POST' && verb === 'lease') {
        if (data.action === 'renew') {
          const renewed = store.renew(id);
          onChange();
          return renewed;
        }
        if (data.action === 'release' && job.state === 'held') {
          const released = store.finish(id, 'released');
          onChange();
          return released;
        }
        throw new Error('Only an active hold can be released');
      }
    }
    throw new Error('Unknown endpoint');
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      if (req.method === 'GET' && url.pathname === '/v1/events' && req.headers.accept === 'text/event-stream') {
        return subscribe(
          res,
          store,
          url.searchParams.get('job'),
          Number(req.headers['last-event-id'] || url.searchParams.get('after') || 0)
        );
      }
      const data = await readBody(req);
      const result = await routeRequest(req.method, url, data);
      if (req.method === 'POST' && url.pathname !== '/v1/jobs') queue.pump();
      const response = JSON.stringify(publicData(result));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(response);
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: publicData(e.message) }));
    }
  });

  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
    fs.chmodSync(socketPath, 0o600);
  } catch (err) {
    store.db.close();
    fs.rmSync(pidfile, { force: true });
    throw err;
  }

  queue.pump();
  const heartbeat = Math.min(Number(effectiveBeat) * 1000, store.ttl / 3);
  let lastRenewed = 0;
  const timer = setInterval(
    () => {
      if (Date.now() - lastRenewed >= heartbeat) {
        lastRenewed = Date.now();
        store.run(
          "UPDATE leases SET expires=? WHERE owner IN (SELECT id FROM jobs WHERE state IN ('running','stopping'))",
          lastRenewed + store.ttl
        );
      }
      queue.pump();
    },
    Math.min(1000, store.ttl / 3)
  );
  timer.unref();

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    server.close();
    server.closeAllConnections();
    try {
      store.db.close();
    } catch {}
    if (fs.existsSync(pidfile) && Number(fs.readFileSync(pidfile, 'utf8')) === process.pid) {
      fs.rmSync(pidfile, { force: true });
    }
    if (fs.lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) {
      try {
        fs.unlinkSync(socketPath);
      } catch {}
    }
  }

  return {
    homeDir,
    socketPath,
    store,
    queue,
    server,
    snapshot: () => panelView(store),
    close,
  };
}

export async function serveStandalone(opts = {}) {
  process.umask(0o077);
  const daemon = await createDaemon(opts);
  const shutdown = () => {
    daemon.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return { pid: process.pid, socket: daemon.socketPath, home: daemon.homeDir };
}
