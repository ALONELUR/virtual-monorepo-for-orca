import path from 'node:path';
import { parseArgs } from 'node:util';
import { userInstall, userUninstall, installSkill } from './install.mjs';
import { changeMounts } from './mounts.mjs';
import { editWorkspace, inspectWorkspace, workspaceState } from './workspace.mjs';
import { setup, cleanup } from './runtime.mjs';
import { create, diff, list, transition } from './pr.mjs';
import { reviewDetails } from './review.mjs';
import { merge, recover } from './transaction.mjs';
import { syncSource } from './sources.mjs';
import { requireRoot, stat } from './local.mjs';
import { focusedWorkspacePath } from './worktrees.mjs';

const usage = `Virtual Monorepo · vmono
  init [--name NAME] [--with-orca-setup]
  status | repo list
  repo add|edit|remove NAME [--url URL] [--base REF]
  repo fetch NAME [--base REF]
  mount NAME... [--from WORKTREE | --base REF]
    Single repository options: [--source PATH] [--branch NEW_BRANCH]
  unmount NAME...
  setup | cleanup
  pr create [--source PATH] --target PATH --repo NAME [--repo NAME ...] [--summary TEXT] [--dispatch ID]
    Select each mounted repository by name. Use --repo . for the workspace root.
  pr list | pr show ID | pr diff ID | pr reject ID --reason TEXT | pr close ID
  pr merge ID [--dry-run] [--no-squash]
  recovery status|resume|abort
  install-cli [--check] | install-skill [--path DIR]
  uninstall-cli [--cli-only | --skill-only] [--check] [--bin-dir DIR] [--skills-dir DIR]
All commands accept --workspace DIR and --json.`;

// Orca may start any command at the group root. Never guess between Git members.
function workspacePath(dir) {
  if (!stat(path.join(dir, '.orca-task-folder.json')) || stat(path.join(dir, '.git'))) return dir;
  const member = focusedWorkspacePath(dir);
  if (!member || !stat(path.join(member, '.vmono', 'repos.json'))?.isFile())
    throw new Error('Expected one Virtual Monorepo member. Use --workspace <Git root>.');
  return member;
}

const flags = (keys, type) => Object.fromEntries(keys.split(' ').map((k) => [k, { type }]));
export async function cli(argv) {
  const {
    values: v,
    positionals: [cmd, arg1, ...rest],
  } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...flags('json check with-orca-setup dry-run no-squash cli-only skill-only', 'boolean'),
      ...flags(
        'name workspace path source target url branch base skills-dir bin-dir from task-id run dispatch summary reason',
        'string'
      ),
      repo: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || !cmd) return console.log(usage);
  if (cmd !== 'uninstall-cli' && (v['cli-only'] || v['skill-only']))
    throw new Error('--cli-only and --skill-only require uninstall-cli.');
  if (v.repo && !(cmd === 'pr' && arg1 === 'create')) throw new Error('--repo requires pr create.');
  if ((v['dry-run'] || v['no-squash']) && !(cmd === 'pr' && arg1 === 'merge'))
    throw new Error('Merge flags require pr merge.');
  if ((v.run || v['task-id'] || v.dispatch) && !(cmd === 'pr' && arg1 === 'create' && v.dispatch))
    throw new Error('Origin metadata is optional on pr create --dispatch only.');
  const print = (data) => console.log(JSON.stringify(data, null, v.json ? 0 : 2));
  const cwd = path.resolve(v.workspace || process.cwd());
  if (cmd === 'install-cli') {
    return print(userInstall({ write: !v.check, binDir: v['bin-dir'], skillsDir: v['skills-dir'] }));
  }
  if (cmd === 'uninstall-cli') {
    if (arg1 !== undefined) throw new Error('uninstall-cli does not accept positional arguments.');
    const allowed = ['json', 'check', 'cli-only', 'skill-only', 'bin-dir', 'skills-dir', 'workspace'];
    for (const flag of Object.keys(v))
      if (!allowed.includes(flag)) throw new Error('Unsupported uninstall-cli option: --' + flag);
    if (v['cli-only'] && v['skill-only']) throw new Error('Use either --cli-only or --skill-only.');
    if (v['bin-dir'] === '' || v['skills-dir'] === '') throw new Error('Expected a nonempty directory.');
    const paths = { binDir: v['bin-dir'], skillsDir: v['skills-dir'] };
    const kind = v['cli-only'] ? 'cli' : v['skill-only'] ? 'skill' : 'both';
    return print(v.check ? userInstall(paths) : userUninstall({ ...paths, kind }));
  }

  if (cmd === 'install-skill') return print(await installSkill(path.resolve(v.path || cwd)));

  const dir = workspacePath(cwd);
  const repoPath = cmd === 'repo' && ['add', 'edit'].includes(arg1);
  const root = v.path && !repoPath ? workspacePath(path.resolve(v.path)) : dir;
  if (cmd === 'init') {
    const dir = await requireRoot(root);
    const ws = await editWorkspace(dir, { action: 'init', name: v.name, setup: v['with-orca-setup'] });
    return print(ws);
  }
  if (cmd === 'status') return print(workspaceState(await inspectWorkspace(root)));
  const action = cmd === 'repo' ? arg1 : cmd;
  if (action === 'mount' || action === 'unmount') {
    const names = cmd === 'repo' ? rest : [arg1, ...rest].filter((x) => x !== undefined);
    const allowed = ['workspace', 'json'];
    if (action === 'mount') allowed.push('from', 'base', 'branch', 'source');
    for (const flag of Object.keys(v))
      if (!allowed.includes(flag)) throw new Error('Unsupported ' + action + ' option: --' + flag);
    return print(
      await changeMounts(dir, names, {
        action,
        from: v.from,
        source: v.source,
        branch: v.branch,
        base: v.base,
      })
    );
  }
  if (v.from !== undefined) throw new Error('--from requires mount.');
  if (cmd === 'repo') {
    const sub = arg1 || 'list';
    if (sub === 'list') return print(workspaceState(await inspectWorkspace(root)));
    if (sub === 'fetch') {
      const ws = await inspectWorkspace(dir);
      const spec = ws?.config.catalog.get(rest[0]);
      if (!ws?.isVmonoWorkspace || !spec) throw new Error('Unknown repository.');
      const result = await syncSource(ws, spec, { fetchOnly: true, base: v.base });
      if (!result) throw new Error('Fetch requires a catalog URL.');
      return print(result);
    }
    if (!['add', 'edit', 'remove'].includes(sub) || !rest[0])
      throw new Error('Use repo add|edit|remove <name>');
    return print(
      await editWorkspace(root, {
        action: sub,
        name: rest[0],
        url: v.url,
        base: v.base,
        repoPath: repoPath ? v.path : undefined,
      })
    );
  }

  if (cmd === 'setup' && arg1 === undefined) return print(await setup(await requireRoot(dir)));
  const gitRoot = await requireRoot(dir);
  if (cmd === 'cleanup') return print(await cleanup(gitRoot));
  if (cmd === 'pr' && rest.length <= 1) {
    const id = rest[0];
    if (arg1 === 'create' && !id && v.target) {
      const origin = v.dispatch
        ? {
            provider: 'orca',
            dispatchId: v.dispatch,
            ...(v.run && { runId: v.run }),
            ...(v['task-id'] && { taskId: v['task-id'] }),
          }
        : null;
      return print(
        await create(
          v.source ? workspacePath(path.resolve(cwd, v.source)) : gitRoot,
          workspacePath(path.resolve(cwd, v.target)),
          {
            repos: v.repo,
            summary: v.summary,
            origin,
          }
        )
      );
    }
    if (arg1 === 'list' && !id) return print(list(gitRoot));
    if (arg1 === 'show') return print(reviewDetails(gitRoot, id));
    if (arg1 === 'diff') return print(await diff(gitRoot, id));
    if (['reject', 'close'].includes(arg1)) return print(await transition(gitRoot, id, arg1, v.reason));
    if (arg1 === 'merge')
      return print(await merge(gitRoot, id, { dryRun: v['dry-run'], squash: !v['no-squash'] }));
  }
  if (cmd === 'recovery' && !rest.length && ['status', 'resume', 'abort'].includes(arg1))
    return print(await recover(gitRoot, arg1));
  throw new Error('Invalid command or missing arguments. Run vmono --help.');
}
