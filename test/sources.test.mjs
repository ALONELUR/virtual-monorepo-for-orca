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
    '.vmono/repos.json',
    JSON.stringify([
      { name: 'api', repo: url, base: 'main' },
      { name: 'docs', repo: url },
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

test('linked worktrees clone once, fetch remote branches and inherit commits offline', (t) => {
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
  assert.equal(command(first, 'repo', 'fetch', 'api').base, next);
  assert.equal(git(repo(first, 'api'), 'rev-parse', 'HEAD'), before.sha);
  assert.equal(mount(second).sha, next);
  assert.equal(git(cache, 'rev-parse', 'origin/main'), next);
  assert.equal(git(cache, 'rev-parse', 'HEAD'), before.sha);
  assert.equal(fs.readFileSync(path.join(cache, 'seed'), 'utf8'), 'keep my change');
  fs.renameSync(remote, remote + '.offline');
  const child = run('pinned');
  command(child, 'mount', 'api', '--from', first);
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
  assert.equal(first.branch, 'vmono/one/docs');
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
  const file = '.vmono/repos.json';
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

test('default, explicit local branch, SHA and inherited HEAD are independent of the root branch', (t) => {
  const { command, run, repo, save, git, remote, cache, mount } = sources(t);
  const version = run('version');
  const initial = mount(version);
  const newer = save(repo(version, 'api'), 'local', 'committed');
  const changed = path.join(repo(version, 'api'), 'local');
  fs.writeFileSync(changed, 'uncommitted');
  const plain = run('plain');
  assert.equal(mount(plain).sha, initial.sha);
  fs.renameSync(remote, remote + '.offline');
  const feature = run('feature');
  command(feature, 'mount', 'api', '--from', '../version');
  assert.equal(git(repo(feature, 'api'), 'rev-parse', 'HEAD'), newer);
  assert.equal(fs.readFileSync(path.join(repo(feature, 'api'), 'local'), 'utf8'), 'committed');
  assert.equal(fs.readFileSync(changed, 'utf8'), 'uncommitted');
  assert.equal(mount(run('explicit-sha'), 'api', '--base', initial.sha).sha, initial.sha);
  assert.equal(mount(run('explicit-ref'), 'api', '--base', initial.branch).sha, newer);
  const nested = run('nested');
  command(nested, 'mount', 'api', '--from', feature);
  assert.equal(git(repo(nested, 'api'), 'branch', '--show-current'), 'vmono/nested/api');
  command(feature, 'unmount', 'api');
  assert.equal(command(nested, 'status').mountedCount, 1);
  assert.equal(
    git(repo(nested, 'api'), 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    path.join(cache, '.git')
  );
});

test('a primary checkout can mount and receive PRs without a mount inside its own clone', (t) => {
  const { command, run, parent, repo, save, git, cache, upstream, remote } = sources(t);
  const head = save(upstream, 'contract', 'next');
  git(remote, 'fetch', upstream, 'main:refs/heads/stable');
  const config = '.vmono/repos.json';
  const entries = JSON.parse(fs.readFileSync(path.join(parent, config)));
  entries[0].base = 'stable';
  save(parent, config, JSON.stringify(entries));
  git(parent, 'switch', '-C', 'main');
  const a = command(parent, 'mount', 'api', 'docs');
  assert.equal(git(cache, 'branch', '--show-current'), 'stable');
  assert.equal(a.repos.find((r) => r.name === 'api').sha, head);
  assert.equal(a.mountedCount, 2);
  assert.ok(fs.statSync(path.join(cache, '.git')).isDirectory());
  const child = run('primary-task');
  command(child, 'mount', 'api', 'docs', '--from', parent);
  save(child, 'change', 'root');
  save(repo(child, 'api'), 'change', 'api');
  const pr = command(child, 'pr', 'create', '--repo', '.', '--repo', 'api', '--target', parent);
  assert.equal(command(parent, 'pr', 'merge', String(pr.id)).state, 'merged');
  command(child, 'cleanup');
  command(parent, 'cleanup');
  command(parent, 'cleanup');
  assert.equal(git(cache, 'show', 'HEAD:change'), 'api');
  assert.equal(git(parent, 'show', 'HEAD:change'), 'root');
  fs.renameSync(remote, remote + '.offline');
  assert.equal(
    command(run('another'), 'mount', 'api', '--from', parent).repos.find((r) => r.name === 'api').sha,
    git(cache, 'rev-parse', 'HEAD')
  );
});
test('batch preflight happens before clone, and a failed fetch reports previously completed mounts', (t) => {
  const { command, run, parent, repo, save, git, cache, remote, dir } = sources(t);
  const file = '.vmono/repos.json';
  const catalog = JSON.parse(fs.readFileSync(path.join(parent, file)));
  const offline = path.join(dir, 'second.git');
  catalog[1].repo = pathToFileURL(offline).href;
  save(parent, file, JSON.stringify(catalog));
  const root = run('owner');
  assert.throws(() => command(root, 'mount', 'api', 'unknown'), /not declared/);
  assert.equal(fs.existsSync(cache), false);
  assert.throws(() => command(root, 'mount', 'api', 'docs'), /completed for api.*failed for docs/);
  const original = git(repo(root, 'api'), 'rev-parse', 'HEAD');
  git(dir, 'clone', '--bare', remote, offline);
  command(root, 'mount', 'docs');
  assert.equal(command(root, 'status').mountedCount, 2);
  assert.equal(git(repo(root, 'api'), 'rev-parse', 'HEAD'), original);
  git(cache, 'remote', 'set-url', 'origin', pathToFileURL(offline).href);
  assert.throws(() => command(run('retry'), 'mount', 'api', '--from', root), /source mount|origin/);
});

test('inherited mounts use independent branches and reject in-progress Git operations', (t) => {
  const { command, run, git, repo } = sources(t);
  const v = run('version');
  command(v, 'mount', 'docs', 'api');
  const child = run('review');
  command(child, 'mount', 'api', '--from', v);
  assert.equal(git(repo(child, 'api'), 'branch', '--show-current'), 'vmono/review/api');
  const src = repo(v, 'docs');
  const marker = path.join(git(src, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD');
  fs.writeFileSync(marker, git(src, 'rev-parse', 'HEAD') + '\n');
  assert.equal(git(src, 'status', '--porcelain'), '');
  assert.throws(() => command(child, 'mount', 'docs', '--from', v), /operation in progress/);
  assert.equal(fs.existsSync(marker), true);
});

test('a same-SHA replacement from another clone cannot serve as an inherited baseline', (t) => {
  const { command, run, git, repo, dir, remote, cache, mount } = sources(t);
  const version = run('version');
  const original = mount(version);
  const child = run('child');
  const source = repo(version, 'api');
  const other = path.join(dir, 'replacement');
  git(dir, 'clone', remote, other);
  git(cache, 'worktree', 'move', source, source + '-saved');
  git(other, 'worktree', 'add', '--detach', source, original.sha);
  assert.throws(() => command(child, 'mount', 'api', '--from', version), /source mount/);
  assert.equal(fs.existsSync(repo(child, 'api')), false);
});
