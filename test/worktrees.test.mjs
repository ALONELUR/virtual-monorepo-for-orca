import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { putMount } from '../lib/db.mjs';
import { runGit } from '../lib/local.mjs';
import { focusedWorkspacePath, listWorktrees } from '../lib/worktrees.mjs';

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-worktrees-')));
  const previous = process.env.VMONO_HOME;
  process.env.VMONO_HOME = path.join(dir, 'state');
  t.after(() => {
    if (previous === undefined) delete process.env.VMONO_HOME;
    else process.env.VMONO_HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const git = (cwd, ...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HOME: dir,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    }).trim();
  const root = path.join(dir, 'team');
  git(dir, 'init', '-b', 'main', root);
  fs.mkdirSync(path.join(root, '.vmono'));
  fs.writeFileSync(path.join(root, '.vmono', 'repos.json'), '[]');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'fixture');
  const add = (branch, checkout = path.join(dir, branch)) => {
    git(root, 'worktree', 'add', '-b', branch, checkout);
    return checkout;
  };
  return { dir, git, root, add };
}

function registration(id, checkout, options = {}) {
  return { id, name: id, path: checkout, hostId: 'local', projectId: 'team', ...options };
}

function manifest(group, members) {
  fs.writeFileSync(
    path.join(group, '.orca-task-folder.json'),
    JSON.stringify({
      taskRootPath: group,
      members: members.map((checkoutPath) => ({
        kind: 'git',
        relativePath: path.basename(checkoutPath),
        checkoutPath,
      })),
    })
  );
}

test('lists worktrees in the focused Git repository with scoped Orca names and SQLite state', async (t) => {
  const { dir, git, root, add } = fixture(t);
  const group = path.join(dir, 'Native group');
  fs.mkdirSync(group);
  const current = add('feature/group', path.join(group, 'team'));
  const unregistered = add('unregistered', path.join(dir, 'no mounts\n检验'));
  const otherProject = add('other-project');
  const alsoRegistered = add('two-rows');
  const stale = add('stale');
  const independent = path.join(group, 'independent');
  const alias = path.join(dir, 'current-alias');
  git(dir, 'clone', root, independent);
  fs.symlinkSync(current, alias);
  manifest(group, [current, independent, current]);
  fs.rmSync(stale, { recursive: true });
  git(dir, 'clone', root, stale);
  fs.rmSync(path.join(independent, '.vmono'), { recursive: true });
  assert.equal(focusedWorkspacePath(group), current);
  const common = git(current, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  assert.equal(common, git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  assert.notEqual(common, git(independent, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  putMount(current, { name: 'api' });
  putMount(current, { name: 'web' });
  putMount(independent, { name: 'unrelated' });
  const focus = registration('Release group', group, { hostId: null });
  const rows = await listWorktrees(current, focus, [
    focus,
    registration('Team main', root),
    registration('Same branch, unrelated clone', independent),
    registration('Explicit other project', otherProject, { projectId: 'unrelated' }),
    registration('Other project duplicate', alsoRegistered, { projectId: 'unrelated' }),
    registration('Same project duplicate', alsoRegistered),
    registration('Alias duplicate', alias),
    registration('Remote row', unregistered, { hostId: 'ssh:remote' }),
  ]);
  assert.deepEqual(rows, [
    {
      name: 'Team main',
      path: root,
      branch: 'main',
      primary: true,
      current: false,
      mountedCount: 0,
    },
    {
      name: 'Release group',
      path: current,
      branch: 'feature/group',
      primary: false,
      current: true,
      mountedCount: 2,
    },
    {
      name: 'no mounts\n检验',
      path: unregistered,
      branch: 'unregistered',
      primary: false,
      current: false,
      mountedCount: 0,
    },
    {
      name: 'Same project duplicate',
      path: alsoRegistered,
      branch: 'two-rows',
      primary: false,
      current: false,
      mountedCount: 0,
    },
  ]);
  fs.mkdirSync(path.join(independent, '.vmono'));
  assert.equal(focusedWorkspacePath(group), null);
});

test('discovers a small Worktree list and then a larger list in two Git calls each', async (t) => {
  const { dir, git, root, add } = fixture(t);
  const focus = registration('Team', root);
  const calls = [];
  const instrumented = (checkout, ...args) => {
    calls.push(args.join(' '));
    return runGit(checkout, ...args);
  };
  const detached = path.join(dir, 'detached');
  git(root, 'worktree', 'add', '--detach', detached);
  const small = await listWorktrees(root, focus, [focus], instrumented);
  assert.equal(small.length, 2);
  assert.equal(small.find((w) => w.path === detached).branch, null);
  const expected = ['rev-parse --path-format=absolute --git-common-dir', 'worktree list --porcelain -z'];
  assert.deepEqual(calls, expected);
  t.diagnostic(`Small fixture: ${small.length} worktrees; ${calls.length} Git calls (${calls.join(' | ')})`);
  calls.length = 0;
  for (let i = 0; i < 30; i++) add('worktree-' + i);
  const large = await listWorktrees(root, focus, [focus], instrumented);
  assert.equal(large.length, 32);
  assert.equal(large.filter((entry) => entry.mountedCount === 0).length, 32);
  assert.deepEqual(calls, expected);
  t.diagnostic(`Large fixture: ${large.length} worktrees; ${calls.length} Git calls (${calls.join(' | ')})`);
});
