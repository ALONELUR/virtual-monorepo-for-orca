import fs from 'node:fs';
import path from 'node:path';
import { userInstall, installSkill } from './install.mjs';
import { changeMount } from './mounts.mjs';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { parseConfig } from './config.mjs';
import { ensureService, request } from './client.mjs';
import { origin, publicData, snapshot, resources, resolveHome } from './context.mjs';
import { runObserver } from './observe.mjs';
import { contextOverview, listDocs, listMaps, listSkills, queryDocs } from './knowledge.mjs';
import { editWorkspace, inspectWorkspace, workspaceState } from './workspace.mjs';
import { serveStandalone } from './server.mjs';

const usage = `Multi-Repo Swarm CLI — Context, not Control

Multi-repo workspace & sub-repos:
  multi-repo-swarm workspace [--path <dir>]
  multi-repo-swarm init [--name <name>] [--path <dir>]
  multi-repo-swarm repo list [--path <workspace>]
  multi-repo-swarm repo add|edit <name> [--path <repo-path>] [--access write|read-only]
  multi-repo-swarm repo mount <name> [--access write|read-only] [--source <dir>] [--branch <branch>] [--base <ref>]
  multi-repo-swarm repo unmount <name> [--force]
  multi-repo-swarm repo access <name> --access write|read-only (local for working-branch mounts)
  multi-repo-swarm repo rm|toggle <name>
  Use --workspace <dir> to select the parent repository.

Shared lane queue & alignment:
  multi-repo-swarm plan [--file <yaml|json|->] [--target <lane>] [--hold] [-- <argv...>]
  multi-repo-swarm submit [--file <yaml|json|->] [--target <lane>] [--hold] [--goal <text>] [--summary <text>] [--key <id>] [-- <argv...>]
  multi-repo-swarm list [--queue] [--state <name>] [--target <lane>] [--limit <n>]
  multi-repo-swarm status <job> [--watch|--wait] [--evidence]
  multi-repo-swarm logs <job> [--after <seq>] [--follow]
  multi-repo-swarm lease <job> --renew|--release
  multi-repo-swarm cancel <job> [--reason <text>]
  multi-repo-swarm retry <job> [submit options]
  multi-repo-swarm report [--job <id>] [--run <id>] [--kind <kind>] [--summary <text>] [--file <path|->]

Repository context and observers:
  multi-repo-swarm observe --module <a,b> [--env <lane>] [--observer <name>] [--stage <stage>] [--task-name <name>] [--run <id>] [--release-id <id>]
  multi-repo-swarm context [overview|skills|maps|docs|query <text>]

Daemon & local setup:
  multi-repo-swarm serve
  multi-repo-swarm daemon-status
  multi-repo-swarm unlock <lane> --reason <text>
  multi-repo-swarm install-cli [--check] [--bin-dir <dir>] [--skills-dir <dir>]
  multi-repo-swarm install-skill [--path <dir>]

Pass --json before -- for compact machine-readable output.`;

function readInput(file, report) {
  if (!file) return {};
  const raw = fs.readFileSync(file === '-' ? 0 : file, 'utf8');
  try {
    const value = parseConfig(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    if (report) return { summary: raw };
  } catch (error) {
    if (report) return { summary: raw };
    throw error;
  }
  throw new Error('Expected a YAML/JSON object');
}

const flags = (names, type) => Object.fromEntries(names.split(' ').map((n) => [n, { type }]));
const active = (job) => ['queued', 'held', 'running', 'stopping'].includes(job.state);

export async function cli(argv) {
  const cut = argv.indexOf('--');
  const { values: v, positionals } = parseArgs({
    args: cut < 0 ? argv : argv.slice(0, cut),
    allowPositionals: true,
    options: {
      ...flags('json hold queue wait watch evidence follow renew release check force', 'boolean'),
      ...flags(
        'target file goal summary key job run kind state limit after reason env observer stage task-name release-id bin-dir skills-dir path name access workspace source branch base',
        'string'
      ),
      module: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
    },
  });

  const args = positionals[0] === 'ci' ? positionals.slice(1) : positionals;
  const [cmd, arg1, ...rest] = args;
  if (v.help || !cmd) return console.log(usage);

  const homeDir = resolveHome();
  const print = (data) => console.log(JSON.stringify(data, null, v.json ? 0 : 2));

  const cwd = path.resolve(v.workspace || process.cwd());
  const root = path.resolve(v.path || cwd);
  if (cmd === 'workspace') return print(workspaceState(await inspectWorkspace(root)));
  if (cmd === 'init') return print(await editWorkspace(root, { action: 'init', name: v.name }));
  if (cmd === 'repo') {
    const sub = arg1 || 'list';
    if (sub === 'list') return print(workspaceState(await inspectWorkspace(root)));
    if (sub === 'mount' || sub === 'unmount')
      return print(
        await changeMount(cwd, {
          action: sub,
          name: rest[0],
          access: v.access,
          source: v.source,
          branch: v.branch,
          base: v.base,
          force: v.force,
        })
      );
    if ((sub === 'access' || sub === 'toggle') && rest[0]) {
      const ws = await inspectWorkspace(root);
      const mounted = ws?.repos.find((r) => r.name === rest[0] && r.mounted);
      if (mounted && ws.level !== 'main') {
        const access = sub === 'toggle' ? (mounted.access === 'write' ? 'read-only' : 'write') : v.access;
        return print(await changeMount(root, { action: 'access', name: rest[0], access }, ws.path));
      }
    }
    const action = sub === 'rm' ? 'remove' : sub;
    if (
      !['add', 'edit', 'access', 'toggle', 'remove'].includes(action) ||
      !rest[0] ||
      (sub === 'access' && !v.access)
    )
      throw new Error('Use repo add|edit|access|toggle|rm <name> [--access write|read-only]');
    const setsChildPath = action === 'add' || action === 'edit';
    return print(
      await editWorkspace(setsChildPath ? cwd : root, {
        action,
        name: rest[0],
        repoPath: setsChildPath ? v.path : undefined,
        access: v.access,
      })
    );
  }

  if (cmd === 'install-cli') {
    return print(userInstall({ write: !v.check, binDir: v['bin-dir'], skillsDir: v['skills-dir'] }));
  }

  if (cmd === 'install-skill') return print(await installSkill(root));

  if (cmd === 'serve') {
    return print(await serveStandalone({ homeDir }));
  }

  if (cmd === 'daemon-status') {
    return print(await request('/v1/status', undefined, { homeDir }));
  }

  if (cmd === 'unlock') {
    if (!arg1 || !v.reason) throw new Error('Usage: multi-repo-swarm unlock <lane> --reason <text>');
    const lane = resources({ target: arg1 }, (await inspectWorkspace(cwd))?.config.aliases)[0];
    const status = await request('/v1/status', undefined, { homeDir });
    const owner = status.leases.find((l) => l.resource === lane)?.owner;
    if (!owner) throw new Error('Resource is not held: ' + lane);
    return print(
      await request('/v1/locks/release', { resource: arg1, owner, cwd, reason: v.reason }, { homeDir })
    );
  }

  if (cmd === 'context') {
    const sub = arg1 || 'overview';
    if (sub === 'overview') return print(await contextOverview({ cwd: root }));
    const ws = await inspectWorkspace(root);
    const errors = ws?.errors || [];
    if (sub === 'skills') return print({ skills: listSkills(ws), errors });
    if (sub === 'maps') return print({ maps: listMaps(ws), errors });
    if (sub === 'docs') return print({ docs: listDocs(ws), errors });
    if (sub === 'query') return print({ query: rest.join(' '), results: queryDocs(ws, rest.join(' ')), errors });
    throw new Error('Usage: multi-repo-swarm context [overview|skills|maps|docs|query <text>]');
  }

  if (cmd === 'observe' || cmd === 'deploy-check') {
    const result = await runObserver({
      modules: v.module,
      env: v.env || null,
      observer: v.observer,
      cwd: root,
      options: {
        stage: v.stage,
        taskName: v['task-name'],
        run: v.run,
        release: v['release-id'],
      },
    });
    return print(result);
  }

  if (cmd === 'report') {
    const payload = { ...readInput(v.file, true), origin: origin(cwd) };
    for (const k of ['job', 'run', 'kind', 'summary']) if (v[k] != null) payload[k] = v[k];
    await ensureService({ homeDir });
    return print(await request('/v1/events', payload, { homeDir }));
  }

  if (['plan', 'submit', 'retry'].includes(cmd)) {
    if (cmd === 'retry' && !arg1) throw new Error('Expected a job ID');
    const input = readInput(v.file);
    for (const k of ['goal', 'summary', 'hold', 'target']) if (v[k] != null) input[k] = v[k];
    if (cut >= 0) input.argv = argv.slice(cut + 1);
    const ws = await inspectWorkspace(cwd);
    const data = { input, origin: origin(cwd), key: v.key, git: await snapshot(cwd, ws) };
    if (cmd === 'plan') return print(publicData({ ...data, resources: resources(input, ws?.config.aliases) }));
    if (cmd === 'retry') Object.assign(data, { retryOf: arg1, replace: Boolean(v.file) });
    await ensureService({ homeDir });
    return print(await request('/v1/jobs', data, { homeDir }));
  }

  if (cmd !== 'list' && (!arg1 || !['lease', 'cancel', 'logs', 'status'].includes(cmd))) throw new Error(usage);
  await ensureService({ homeDir });

  if (cmd === 'list') {
    const q = new URLSearchParams();
    for (const k of ['state', 'limit', 'queue']) if (v[k]) q.set(k, v[k]);
    if (v.target)
      q.set('target', resources({ target: v.target }, (await inspectWorkspace(cwd))?.config.aliases)[0]);
    return print(await request('/v1/jobs?' + q, undefined, { homeDir }));
  }

  const jobPath = '/v1/jobs/' + encodeURIComponent(arg1);
  if (cmd === 'lease') {
    if (Boolean(v.renew) === Boolean(v.release)) throw new Error('Use --renew or --release');
    return print(await request(jobPath + '/lease', { action: v.renew ? 'renew' : 'release' }, { homeDir }));
  }
  if (cmd === 'cancel') return print(await request(jobPath + '/cancel', { reason: v.reason }, { homeDir }));

  const history = async (after) =>
    (await request('/v1/events?job=' + encodeURIComponent(arg1) + '&after=' + after, undefined, { homeDir }))
      .events;

  if (cmd === 'logs') {
    let after = Number(v.after || 0);
    for (;;) {
      const job = await request(jobPath, undefined, { homeDir });
      const events = await history(after);
      for (const e of events) {
        print(e);
        after = e.seq;
      }
      if (events.length === 500) continue;
      if (!v.follow || !active(job)) return;
      await delay(300);
    }
  }

  if (cmd === 'status') {
    let last;
    for (;;) {
      const job = await request(jobPath, undefined, { homeDir });
      const done = !active(job) || (v.wait && job.state === 'held');
      if (!v.wait || done || v.watch) {
        if (v.evidence) {
          job.events = [];
          for (;;) {
            const page = await history(job.events.at(-1)?.seq || 0);
            job.events.push(...page);
            if (page.length < 500) break;
          }
        }
        const key = JSON.stringify(job);
        if (last !== key) print(job);
        last = key;
      }
      if (done || !(v.watch || v.wait)) return;
      await delay(300);
    }
  }

  throw new Error(usage);
}
