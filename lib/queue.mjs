import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { basename } from 'node:path';
import { snapshot } from './context.mjs';

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

function classifyAction([exe, ...args]) {
  const cmd = basename(exe);
  if (cmd === 'git' && args.includes('push')) {
    const flags = args.slice(args.indexOf('push') + 1);
    if (flags.some((a) => /^\+|^--(?:force|mirror)|^-[^-]*f/.test(a))) {
      throw new Error('Force push is not supported by managed execution');
    }
    return 'push';
  }
  if (args.includes('deploy')) return 'deploy';
  return 'program';
}

export class Queue {
  active = new Map();
  constructor(store, { onChange = () => {} } = {}) {
    this.store = store;
    this.onChange = onChange;
    for (const { id, pid } of store.all("SELECT id,pid FROM jobs WHERE state IN ('running','stopping')")) {
      if (alive(pid)) this.active.set(id, { pid, orphan: true });
      else store.finish(id, 'interrupted', { warning: 'Check prior intent and remote state before retry' });
    }
  }

  pump() {
    const s = this.store;
    let changed = s.expire();
    for (const [id, entry] of this.active) {
      if (entry.orphan && !alive(entry.pid)) {
        this.active.delete(id);
        s.finish(id, 'interrupted', { warning: 'Process exited without a receipt' });
        changed = true;
      } else if (entry.done && !alive(entry.pid)) {
        this.complete(id, entry.done);
        changed = true;
      }
    }
    for (let job; (job = s.claimNext()); ) {
      changed = true;
      if (job.state === 'running') this.active.set(job.id, {});
      this.start(job).catch((error) => {
        if (this.active.has(job.id)) {
          this.active.delete(job.id);
          s.finish(job.id, 'failed', { error: error.message });
          this.onChange();
        }
      });
    }
    if (changed) this.onChange();
  }

  async start(job) {
    const { id, origin, input } = job;
    const s = this.store;
    const cwd = origin?.cwd || process.cwd();
    const git = await snapshot(cwd);
    if (!['held', 'running'].includes(s.job(id).state)) return;
    s.event(id, 'workspace', { git });
    this.onChange();
    const entry = this.active.get(id);
    if (!entry) return;
    const kind = classifyAction(input.argv);
    // Write-ahead intent must be committed durably before spawn.
    s.event(id, 'intent', {
      operationId: id,
      kind,
      target: input.target,
      argv: input.argv,
      modules: input.modules,
      source: git.map((r) => ({ name: r.name, sha: r.sha })),
    });
    this.onChange();
    const child = spawn(input.argv[0], input.argv.slice(1), {
      cwd,
      detached: true,
      stdio: 'pipe',
      shell: false,
      env: { ...process.env, PWD: cwd },
    });
    entry.pid = child.pid;
    if (entry.pid) s.run('UPDATE jobs SET pid=? WHERE id=?', entry.pid, id);
    child.stdin.on('error', () => {});
    child.stdin.end(input.input == null ? '' : JSON.stringify(input.input) + '\n');
    let spawnError;
    child.on('error', (error) => {
      spawnError = error.message;
    });
    for (const stream of ['stdout', 'stderr']) {
      createInterface({ input: child[stream], crlfDelay: Infinity }).on('line', (line) => {
        s.event(id, stream, { line: line.slice(0, 8192) });
        this.onChange();
      });
    }
    child.once('close', (code, signal) => {
      if (this.active.get(id) !== entry) return;
      entry.done = { code, signal, error: spawnError };
      if (!alive(entry.pid)) this.complete(id, entry.done);
      this.pump();
    });
  }

  complete(id, result) {
    const s = this.store;
    this.active.delete(id);
    const job = s.job(id);
    s.event(id, 'receipt', { operationId: id, ...result });
    if (job.state === 'stopping') s.finish(id, 'canceled', result);
    else if (job.input.hold) {
      s.tx(() => {
        s.run("UPDATE jobs SET state='held',pid=NULL,exitCode=? WHERE id=?", result.code, id);
        s.run('UPDATE leases SET expires=? WHERE owner=?', Date.now() + s.ttl, id);
        s.event(id, 'held', result);
      });
    } else s.finish(id, result.code === 0 ? 'done' : 'failed', result);
    this.onChange();
  }

  stop(id, reason) {
    const entry = this.active.get(id);
    if (!entry?.pid || !alive(entry.pid)) {
      this.active.delete(id);
      const done = this.store.finish(id, 'canceled', { reason });
      this.onChange();
      return done;
    }
    this.store.run("UPDATE jobs SET state='stopping' WHERE id=?", id);
    this.store.event(id, 'stopping', { reason });
    try {
      process.kill(-entry.pid, 'SIGTERM');
    } catch {}
    setTimeout(() => {
      if (this.active.get(id) === entry && alive(entry.pid)) {
        try {
          process.kill(-entry.pid, 'SIGKILL');
        } catch {}
      }
    }, 2500).unref();
    this.onChange();
    return this.store.job(id);
  }

  unlock(resource, reason, owner) {
    if (!reason?.trim()) throw new Error('Supply --reason');
    const row = this.store.get('SELECT owner FROM leases WHERE resource=?', resource);
    if (!row) throw new Error('Resource is not held');
    const id = row.owner;
    if (owner && id !== owner) throw new Error('Lease holder changed');
    const released = this.store.job(id).leases;
    this.store.event(id, 'manual-unlock', { reason, resource, released });
    return { ...this.stop(id, reason), previousLeases: released };
  }
}
