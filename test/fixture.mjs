import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const bin = fileURLToPath(new URL('../bin/virtual-monorepo-orchestration.mjs', import.meta.url));

export function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmo-flow-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...process.env,
    VMO_HOME: path.join(dir, 'state'),
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function command(cwd, ...args) {
    const r = spawnSync(process.execPath, [bin, ...args, '--json'], { env, cwd, encoding: 'utf8' });
    if (r.status) throw new Error(r.stderr);
    return JSON.parse(r.stdout);
  }
  function save(root, file, content) {
    fs.writeFileSync(path.join(root, file), content);
    git(root, 'add', file);
    git(root, 'commit', '-m', file);
    return git(root, 'rev-parse', 'HEAD');
  }
  const init = (name) => {
    const root = path.join(dir, name);
    fs.mkdirSync(root);
    git(root, 'init', '-b', 'main');
    save(root, 'seed', 'start');
    return root;
  };
  const parent = init('team');
  command(parent, 'init', '--with-orca-setup');
  const repos = ['api', 'web', 'docs'];
  for (const name of repos) {
    init(name);
    command(parent, 'repo', 'add', name, '--access', name === 'docs' ? 'read-only' : 'write');
  }
  git(parent, 'add', '.');
  git(parent, 'commit', '-m', 'team');
  git(parent, 'switch', '-c', 'run');
  const repo = (root, name) => path.join(root, 'repos', name);
  for (const name of repos) command(parent, 'repo', 'mount', name, '--source', path.join(dir, name));
  function worker(name, bind = true) {
    const child = path.join(dir, name);
    command(parent, 'assign', name, '--write', 'api,web', '--read', 'docs', '--task-id', 'task-' + name);
    git(parent, 'worktree', 'add', '-b', 'task/' + name, child);
    command(child, 'setup');
    command(child, 'setup');
    if (bind) command(child, 'bind', '--task', 'task-' + name, '--dispatch', 'dispatch-' + name);
    return child;
  }
  return { parent, worker, repo, save, git, command, dir, env };
}
