import path from 'node:path';
import { parseArgs } from 'node:util';
import { userInstall, installSkill } from './install.mjs';
import { changeMount } from './mounts.mjs';
import { contextOverview, listDocs, listMaps, listSkills, queryDocs } from './knowledge.mjs';
import { editWorkspace, inspectWorkspace, workspaceState } from './workspace.mjs';
import { assign, assignment, assignments, removeAssignment, bind, setup, prs } from './runtime.mjs';
import { integrate, status, submit } from './pr.mjs';
import { requireRoot } from './local.mjs';

const usage = `Virtual Monorepo Orchestration · vmo
  init [--name NAME] [--with-orca-setup]
  workspace | repo list
  repo add|edit|rm|toggle|access NAME [--path PATH] [--access write|read-only]
  repo mount|unmount NAME [--source PATH] [--base REF] [--branch BRANCH] [--access MODE]
  context [overview|skills|maps|docs|query TEXT]
  assign NAME [--write api,web] [--read docs] [--base REF] [--run ID] [--task-id ID]
  assign list | assign rm NAME
  setup [NAME] | bind --task ID --dispatch ID [--run ID]
  pr submit [--summary TEXT] | pr list | pr reject NAME --reason TEXT
  integrate NAME [--dry-run] [--no-squash] [--skip-checks] [--cleanup]
  integrate --status | integrate --abort
  install-cli [--check] | install-skill [--path DIR]
All commands accept --workspace DIR and --json.`;

const flags = (keys, type) => Object.fromEntries(keys.split(' ').map((k) => [k, { type }]));
const names = (s) =>
  s
    ? s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
export async function cli(argv) {
  const {
    values: v,
    positionals: [cmd, arg1, ...rest],
  } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...flags(
        'json check force with-orca-setup dry-run no-squash skip-checks cleanup abort status',
        'boolean'
      ),
      ...flags(
        'name workspace path source branch base access skills-dir bin-dir write read task-id run task dispatch summary reason',
        'string'
      ),
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || !cmd) return console.log(usage);
  const print = (data) => console.log(JSON.stringify(data, null, v.json ? 0 : 2));
  const cwd = path.resolve(v.workspace || process.cwd());
  const root = path.resolve(v.path || cwd);
  if (cmd === 'init') {
    const dir = await requireRoot(root);
    const ws = await editWorkspace(dir, { action: 'init', name: v.name, setup: v['with-orca-setup'] });
    return print(ws);
  }
  if (cmd === 'workspace') {
    const ws = workspaceState(await inspectWorkspace(root));
    return print(ws?.isVmoWorkspace ? { ...ws, assignment: assignment(ws.path) } : ws);
  }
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
      if (mounted) {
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

  if (cmd === 'context') {
    const sub = arg1 || 'overview';
    if (sub === 'overview') return print(await contextOverview({ cwd: root }));
    const ws = await inspectWorkspace(root);
    const errors = ws?.errors || [];
    if (sub === 'skills') return print({ skills: listSkills(ws), errors });
    if (sub === 'maps') return print({ maps: listMaps(ws), errors });
    if (sub === 'docs') return print({ docs: listDocs(ws), errors });
    if (sub === 'query')
      return print({ query: rest.join(' '), results: queryDocs(ws, rest.join(' ')), errors });
    throw new Error('Usage: vmo context [overview|skills|maps|docs|query <text>]');
  }

  const dir = await requireRoot(cwd);
  if (cmd === 'assign') {
    if (arg1 === 'list') return print(assignments(dir));
    if (arg1 === 'rm') return print(await removeAssignment(dir, rest[0]));
    return print(
      await assign(dir, arg1, {
        write: names(v.write),
        read: names(v.read),
        base: v.base,
        taskId: v['task-id'],
        runId: v.run,
      })
    );
  }
  if (cmd === 'setup') return print(await setup(dir, arg1));
  if (cmd === 'bind') return print(await bind(dir, { taskId: v.task, dispatchId: v.dispatch, runId: v.run }));
  if (cmd === 'pr') {
    if (v['dry-run'] || v.cleanup || v.abort || v.status || rest.length > 1)
      throw new Error('Invalid PR options.');
    if (arg1 === 'submit') return print(await submit(dir, v.summary));
    if (arg1 === 'list') return print(prs(dir));
    if (arg1 === 'reject' && rest[0] && v.reason?.trim())
      return print(await integrate(dir, rest[0], { reason: v.reason }));
  }
  if (cmd === 'integrate' && !v.reason && !rest.length) {
    if ((v.status || v.abort) && (v.cleanup || v['dry-run'] || v['skip-checks'] || v['no-squash']))
      throw new Error('Use --status or --abort alone.');
    if (v.status && !arg1 && !v.abort) return print(status(dir));
    if (!v.status && (v.abort ? !arg1 : !!arg1)) return print(await integrate(dir, arg1, v));
  }
  throw new Error('Invalid command or missing arguments. Run vmo --help.');
}
