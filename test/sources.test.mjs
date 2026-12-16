import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fixture } from './fixture.mjs';

function sources(t) {
  const f = fixture(t);
  const { dir, parent, command, git, save, repo } = f;
  for (const name of ['api', 'web', 'docs']) command(parent, 'repo', 'unmount', name);
  const upstream = path.join(dir, 'api');
  const remote = path.join(dir, 'upstream api.git');
  git(dir, 'clone', '--bare', upstream, remote);
  const url = pathToFileURL(remote).href;
  save(
    parent,
    'virtual-monorepo/repos.json',
    JSON.stringify([
      { name: 'api', repo: url, base: 'main', access: 'write' },
      { name: 'docs', repo: url, access: 'read-only' },
    ])
  );
  const run = (name) => {
    const root = path.join(dir, name);
    git(parent, 'worktree', 'add', '-b', name, root);
    return root;
  };
  const mount = (root, name = 'api', ...args) =>
    command(root, 'repo', 'mount', name, ...args).repos.find((r) => r.name === name);
  return { ...f, run, mount, remote, upstream, cache: repo(parent, 'api') };
}

test('linked Runs clone once, fetch a changed branch and pin Task setup even offline', (t) => {
  const { parent, git, repo, run, mount, command, cache, remote, upstream, save } = sources(t);
  const first = run('first'),
    second = run('second');
  const before = mount(first);
  assert.equal(before.sha, git(remote, 'rev-parse', 'HEAD'));
  assert.equal(
    git(repo(first, 'api'), 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    path.join(cache, '.git')
  );
  assert.equal(git(parent, 'status', '--porcelain'), '');
  fs.writeFileSync(path.join(cache, 'seed'), 'keep my change');
  const next = save(upstream, 'new.txt', 'second');
  git(remote, 'fetch', upstream, 'main:refs/heads/main');
  assert.equal(mount(second).sha, next);
  assert.equal(git(cache, 'rev-parse', 'origin/main'), next);
  assert.equal(git(cache, 'rev-parse', 'HEAD'), before.sha);
  assert.equal(fs.readFileSync(path.join(cache, 'seed'), 'utf8'), 'keep my change');
  command(first, 'assign', 'pinned', '--write', 'api');
  fs.renameSync(remote, remote + '.offline');
  const child = run('pinned');
  command(child, 'setup');
  assert.equal(git(repo(child, 'api'), 'rev-parse', 'HEAD'), before.sha);
  assert.throws(() => mount(run('offline')), /fetch/i);
  assert.equal(mount(run('explicit'), 'api', '--source', cache, '--base', before.sha).sha, before.sha);
  command(second, 'repo', 'unmount', 'api');
  assert.ok(fs.existsSync(path.join(cache, '.git')));
});

test('cold errors leave no partial source, wrong origin and symlinks are never replaced', (t) => {
  const { parent, mount, cache, run, git, remote, upstream } = sources(t);
  const root = run('cold');
  fs.renameSync(remote, remote + '.missing');
  assert.throws(() => mount(root), /clone/i);
  assert.deepEqual(fs.readdirSync(path.join(parent, 'repos')), []);
  fs.renameSync(remote + '.missing', remote);
  assert.throws(() => mount(root, 'api', '--base', 'missing'), /base/i);
  fs.symlinkSync(upstream, cache, 'dir');
  assert.throws(() => mount(root), /unsafe|invalid/i);
  fs.unlinkSync(cache);
  mount(root);
  git(cache, 'remote', 'set-url', 'origin', pathToFileURL(upstream).href);
  assert.throws(() => mount(run('another')), /origin/i);
  assert.equal(git(cache, 'remote', 'get-url', 'origin'), pathToFileURL(upstream).href);
});

test('no base follows remote HEAD changes and deleted configured branches fail closed', (t) => {
  const { run, mount, remote, git, upstream, save } = sources(t);
  const one = run('one'),
    two = run('two');
  const first = mount(one, 'docs');
  assert.equal(first.branch, 'detached');
  mount(one);
  const next = save(upstream, 'version', 'v2');
  git(remote, 'fetch', upstream, 'main:refs/heads/new-default');
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/new-default');
  git(remote, 'update-ref', '-d', 'refs/heads/main');
  assert.equal(mount(two, 'docs').sha, next);
  assert.throws(() => mount(two), /fetch|base/i);
  assert.equal(mount(two, 'api', '--base', 'origin/new-default').sha, next);
});

test('automatic setup respects ignores, preserves private branches and validates catalog URLs', (t) => {
  const { parent, git, mount, run, save, cache, command, upstream, remote } = sources(t);
  const file = 'virtual-monorepo/repos.json';
  const spec = JSON.parse(fs.readFileSync(path.join(parent, file)))[0];
  save(parent, file, JSON.stringify([{ ...spec, autoMount: true }]));
  const first = run('auto');
  fs.writeFileSync(path.join(parent, '.gitignore'), '');
  assert.throws(() => command(first, 'setup'), /Ignore the persistent/);
  assert.equal(fs.existsSync(cache), false);
  git(parent, 'restore', '.gitignore');
  const original = command(first, 'setup').mounts[0];
  command(first, 'repo', 'unmount', 'api');
  const next = save(upstream, 'delta', 'update');
  git(remote, 'fetch', upstream, 'main:refs/heads/main');
  assert.throws(() => mount(first), /fresh --branch/);
  assert.equal(git(cache, 'rev-parse', original.branch), original.base);
  assert.equal(mount(first, 'api', '--branch', 'renewed').sha, next);
  save(parent, file, JSON.stringify([{ ...spec, repo: 'https://user:example@code.example/team/api.git' }]));
  assert.throws(() => mount(run('invalid')), /credential-free/);
});
