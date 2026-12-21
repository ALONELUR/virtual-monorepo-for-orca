import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fixture } from './fixture.mjs';

test('the plugin hooks agent launch only', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'));
  const events = manifest.contributes.hooks.map((hook) => hook.event);
  assert.deepEqual(events, ['agent.launch.before']);
});

test('same branch tails work independently, even for a root-only PR without setup', (t) => {
  const { parent, dir, command, git, save } = fixture(t);
  const link = (name, branch) => {
    const root = path.join(dir, name);
    git(parent, 'worktree', 'add', '-b', branch, root);
    return root;
  };
  const feature = link('feature', 'feat/checkout');
  const sibling = link('sibling', 'fix/checkout');
  command(feature, 'mount', 'api', '--from', parent);
  assert.deepEqual(command(sibling, 'setup'), { mounts: [] });
  assert.throws(() => command(parent, 'assign', 'checkout'), /Invalid/);
  assert.throws(() => command(sibling, 'setup', 'checkout'), /Invalid/);
  assert.ok(!('assignment' in command(sibling, 'status')));
  const db = new DatabaseSync(path.join(dir, 'state', 'vmono.db'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='assignments'").get(), undefined);
  } finally {
    db.close();
  }
  save(sibling, 'root.txt', 'root change');
  const pr = command(sibling, 'pr', 'create', '--repo', '.', '--target', parent);
  assert.deepEqual(
    pr.slices.map((s) => s.name),
    ['.']
  );
  assert.equal(command(parent, 'pr', 'merge', String(pr.id), '--dry-run').state, 'preview');
});

test('batch operations preflight names and dirty files, and accept more repositories later', (t) => {
  const { parent, dir, command, git, repo } = fixture(t);
  const root = path.join(dir, 'client');
  git(parent, 'worktree', 'add', '-b', 'client', root);
  const mount = (...args) => command(root, 'mount', ...args, '--from', parent);
  assert.throws(() => mount('web', 'missing'), /not declared/);
  assert.throws(() => mount('web', '--access', 'write'), /Unknown option/);
  assert.throws(() => mount('web', '--read-only'), /Unknown option/);
  for (const action of ['access', 'toggle'])
    assert.throws(() => command(root, 'repo', action, 'web'), /repo add/);
  assert.equal(command(root, 'status').mountedCount, 0);
  assert.throws(() => mount('api', '--base', 'main'), /without --base/);
  assert.throws(() => mount('api', '--source', dir), /without --base/);
  assert.throws(() => mount('api', 'api'), /distinct/);
  assert.throws(() => command(root, 'repo', 'add', 'other', '--access', 'write'), /Unknown option/);
  mount('api', 'docs');
  mount('web');
  const status = command(root, 'status');
  assert.equal(status.mountedCount, 3);
  assert.ok(!('writableCount' in status));
  for (const r of status.repos) {
    assert.ok(!('access' in r || 'writable' in r));
    assert.equal(git(repo(root, r.name), 'branch', '--show-current'), 'vmono/client/' + r.name);
  }
  const dirty = path.join(repo(root, 'docs'), 'private');
  fs.writeFileSync(dirty, 'mine');
  assert.throws(() => command(root, 'unmount', 'api', 'docs'), /Uncommitted/);
  assert.ok(fs.existsSync(repo(root, 'api')));
  assert.throws(() => command(root, 'cleanup'), /Preserving/);
  fs.unlinkSync(dirty);
  command(root, 'unmount', 'api', 'docs');
  assert.equal(command(root, 'status').mountedCount, 1);
  command(root, 'cleanup');
  assert.equal(command(root, 'status').mountedCount, 0);
});

test('source must be another worktree of this project with the named mount', (t) => {
  const { parent, dir, command, git, repo } = fixture(t);
  const root = path.join(dir, 'receiver'),
    other = path.join(dir, 'clone');
  git(parent, 'worktree', 'add', '-b', 'receiver', root);
  git(dir, 'clone', parent, other);
  for (const source of [other, root]) {
    assert.throws(() => command(root, 'mount', 'api', '--from', source), /same Git/);
  }
  command(parent, 'unmount', 'api');
  assert.throws(() => command(root, 'mount', 'api', '--from', parent), /source mount/);
  assert.equal(fs.existsSync(repo(root, 'api')), false);
});

test('a partial PR verifies with the target-only web checkout without including or advancing it', (t) => {
  const { parent, dir, command, git, save, repo } = fixture(t);
  const web = repo(parent, 'web');
  const before = save(web, 'sentinel', 'target context');
  save(
    parent,
    '.vmono/config.json',
    JSON.stringify({
      verifyCommand: 'test -f repos/api/new && test -f repos/docs/seed && grep -q target repos/web/sentinel',
    })
  );
  const src = path.join(dir, 'partial');
  git(parent, 'worktree', 'add', '-b', 'partial', src);
  command(src, 'mount', 'api', '--from', parent);
  save(repo(src, 'api'), 'new', 'source');
  const pr = command(src, 'pr', 'create', '--repo', 'api', '--target', parent);
  assert.deepEqual(
    pr.slices.map((s) => s.name),
    ['api']
  );
  const merge = (...args) => command(parent, 'pr', 'merge', String(pr.id), ...args);
  assert.equal(merge('--dry-run').state, 'preview');
  assert.equal(merge().state, 'merged');
  assert.equal(git(web, 'rev-parse', 'HEAD'), before);
  assert.equal(git(repo(parent, 'api'), 'show', 'HEAD:new'), 'source');
  assert.equal(fs.existsSync(repo(src, 'web')), false);
});

test('only selected repositories are frozen, verified as candidates and advanced', (t) => {
  const { parent, worker, command, repo, git, save } = fixture(t);
  const head = (dir) => git(dir, 'rev-parse', 'HEAD');
  const targetWeb = repo(parent, 'web');
  const webBefore = save(targetWeb, 'version', 'target');
  const before = save(parent, '.vmono/config.json', JSON.stringify({
    verifyCommand: 'test -f repos/api/new && grep -q target repos/web/version && test ! -e source-root',
  }));
  const src = worker('scope');
  save(src, 'source-root', 'not selected');
  save(repo(src, 'api'), 'new', 'api');
  save(repo(src, 'web'), 'version', 'source');
  fs.writeFileSync(path.join(src, 'scratch'), 'keep');
  fs.writeFileSync(path.join(parent, 'scratch'), 'keep');
  fs.writeFileSync(path.join(repo(src, 'web'), 'version'), 'unfinished');
  fs.writeFileSync(path.join(targetWeb, 'version'), 'local');
  command(parent, 'unmount', 'docs');
  const create = (...args) => command(src, 'pr', 'create', '--target', parent, ...args);
  assert.throws(() => create(), /Select at least/);
  assert.throws(() => create('--repo', 'api', '--repo', 'api'), /distinct/);
  assert.throws(() => create('--repo', '../api'), /by name/);
  assert.throws(() => create('--repo', 'unknown'), /Missing or incompatible/);
  assert.throws(() => create('--repo', 'docs'), /target: docs/);
  assert.throws(() => create('--repo', 'web'), /web/);
  assert.throws(() => create('--repo', '.'), /clean configured/);
  const pr = create('--repo', 'api');
  const id = String(pr.id);
  assert.throws(() => command(src, 'unmount', 'api'), /Active PR/);
  assert.throws(() => command(parent, 'pr', 'merge', id, '--repo', 'web'), /requires pr create/);
  command(src, 'unmount', 'docs');
  save(repo(src, 'web'), 'unrelated', 'another change');
  assert.equal(create('--repo', 'api').id, pr.id);
  const names = (rows) => rows.map((r) => r.name);
  assert.deepEqual(names(pr.slices), ['api']);
  assert.deepEqual(names(command(src, 'pr', 'diff', id).files), ['api']);
  assert.deepEqual(names(command(parent, 'pr', 'merge', id, '--dry-run').changes), ['api']);
  assert.deepEqual(names(command(parent, 'pr', 'merge', id).results), ['api']);
  assert.equal(head(parent), before);
  assert.equal(head(targetWeb), webBefore);
  assert.equal(fs.readFileSync(path.join(targetWeb, 'version'), 'utf8'), 'local');
  assert.equal(fs.readFileSync(path.join(repo(src, 'web'), 'version'), 'utf8'), 'unfinished');
  assert.equal(git(repo(parent, 'api'), 'show', 'HEAD:new'), 'api');
  assert.throws(() => command(src, 'cleanup'), /Preserving/);
});

test('separate deliveries clean up only after all local work is accounted for', (t) => {
  const { parent, worker, command, repo, save, git } = fixture(t);
  const src = worker('split');
  const create = (...names) =>
    command(src, 'pr', 'create', '--target', parent, ...names.flatMap((n) => ['--repo', n]));
  save(src, 'project', 'root');
  save(repo(src, 'api'), 'change', 'api');
  save(repo(src, 'docs'), 'change', 'docs');
  git(repo(src, 'web'), 'switch', '--detach');
  assert.throws(() => create('web'), /web/);
  const first = create('api', '.');
  assert.equal(create('.', 'api').id, first.id);
  assert.deepEqual(first.slices.map((r) => r.name), ['.', 'api']);
  command(parent, 'pr', 'merge', String(first.id));
  assert.throws(() => command(src, 'cleanup'), /Preserving/);
  const second = create('docs');
  command(parent, 'pr', 'merge', String(second.id));
  command(src, 'cleanup');
  assert.equal(command(src, 'status').mountedCount, 0);
});

test('unselected missing checkouts do not block a root-only PR or broaden its scope', (t) => {
  const { parent, worker, command, repo, save, git } = fixture(t);
  const src = worker('root-only');
  save(src, 'project', 'root');
  const other = repo(src, 'api');
  fs.renameSync(other, other + '.moved');
  assert.throws(
    () => command(src, 'pr', 'create', '--target', parent, '--repo', 'api'),
    /invalid mount: api/
  );
  const pr = command(src, 'pr', 'create', '--target', parent, '--repo', '.');
  assert.deepEqual(pr.slices.map((r) => r.name), ['.']);
  command(parent, 'pr', 'merge', String(pr.id));
  assert.equal(git(parent, 'show', 'HEAD:project'), 'root');
});

test('a subrepository selection cannot bypass the workspace identity or source mount checks', (t) => {
  const { parent, worker, command, dir, repo, save, git } = fixture(t);
  const src = worker('cross-project');
  const clone = path.join(dir, 'clone');
  git(dir, 'clone', parent, clone);
  command(clone, 'mount', 'api', '--source', path.join(dir, 'api'), '--branch', 'other-project/api');
  save(repo(src, 'api'), 'feature', 'new');
  assert.throws(() => command(src, 'pr', 'create', '--repo', 'api', '--target', clone), /same Git/);
  command(src, 'unmount', 'docs');
  assert.throws(
    () => command(src, 'pr', 'create', '--repo', 'docs', '--target', parent),
    /incompatible source: docs/
  );
  assert.deepEqual(command(src, 'pr', 'list'), []);
});
