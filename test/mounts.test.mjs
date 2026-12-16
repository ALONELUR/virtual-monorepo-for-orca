import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { changeMount } from '../lib/mounts.mjs';
import { initWorkspace, inspectWorkspace, removeRepo } from '../lib/workspace.mjs';
import { mounts, run } from '../lib/db.mjs';
import { installSkill, userInstall } from '../lib/install.mjs';

const id = 'virtual-monorepo-orchestration';
const skillDir = fileURLToPath(new URL('../skills/' + id, import.meta.url));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
async function fixture(
  t,
  config = { sourceRoots: ['../sources'] },
  repos = [{ name: 'api', repo: 'team/api', base: 'main' }]
) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmo-mount-')));
  t.after(() => fs.rmSync(tmp, { force: true, recursive: true }));
  const previous = process.env.VMO_HOME;
  process.env.VMO_HOME = path.join(tmp, 'runtime');
  t.after(() => {
    if (previous === undefined) delete process.env.VMO_HOME;
    else process.env.VMO_HOME = previous;
  });
  const root = path.join(tmp, 'workspace'),
    src = path.join(tmp, 'sources/team/api');
  const env = { PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull };
  const git = (dir, ...args) =>
    execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' }).trimEnd();
  for (const [dir, branch] of [
    [root, 'feature/sprint'],
    [src, 'main'],
  ]) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', branch);
  }
  // Seed real commits in this disposable fixture without invoking user hooks.
  const commit = (message, dir = src, branch = 'main') => {
    const ref = 'refs/heads/' + branch;
    const hasParent = git(dir, 'branch', '--list', branch) !== '';
    const input =
      'commit ' +
      ref +
      '\ncommitter Test <test@example.invalid> 1700000000 +0000\ndata ' +
      Buffer.byteLength(message) +
      '\n' +
      message +
      '\n' +
      (hasParent ? 'from ' + ref + '^0\n' : '') +
      'M 100644 inline notes.txt\ndata 5\ntest\n\ndone\n';
    execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, input, env, stdio: 'pipe' });
    git(dir, 'restore', '--staged', '--worktree', '--source=HEAD', '.');
  };
  commit('fixture');
  const oid = git(src, 'rev-parse', 'HEAD');
  await initWorkspace(root);
  const cfg = path.join(root, 'virtual-monorepo/config.json'),
    list = path.join(root, 'virtual-monorepo/repos.json');
  save(cfg, config);
  save(list, repos);
  const change = (action, args = {}, internal = false) =>
    changeMount(root, { name: 'api', action, ...args }, root, internal);
  return {
    tmp,
    root,
    src,
    oid,
    git,
    commit,
    cfg,
    list,
    change,
    dest: path.join(root, config.reposDir || 'repos', 'api'),
  };
}

test('real worktrees preserve source edits, record a base SHA, and protect dirty files on removal', async (t) => {
  const { root, src, oid, git, list, dest, change } = await fixture(t);
  const original = fs.readFileSync(list);
  fs.writeFileSync(path.join(src, 'notes.txt'), 'source edit');
  await assert.rejects(change('mount', { branch: 'main' }), /already checked out/);
  await assert.rejects(change('mount', { base: 'unknown' }), /No local base/);
  const ws = await change('mount');
  assert.equal(ws.repos[0].branch, 'vmo/feature-sprint/api');
  assert.equal(ws.writableCount, 1);
  assert.deepEqual(mounts(root), [
    { name: 'api', access: 'write', branch: ws.repos[0].branch, base: oid, src, path: dest },
  ]);
  assert.equal(fs.readFileSync(path.join(dest, 'notes.txt'), 'utf8'), 'test\n');
  await assert.rejects(change('mount'), /already exists/);
  fs.writeFileSync(path.join(dest, 'notes.txt'), 'edited');
  await assert.rejects(change('unmount'), /Uncommitted/);
  git(dest, 'restore', 'notes.txt');
  git(dest, 'config', 'status.showUntrackedFiles', 'no');
  fs.writeFileSync(path.join(dest, 'extra'), 'untracked');
  await assert.rejects(change('unmount'), /Uncommitted/);
  assert.equal((await change('unmount', { force: true })).mountedCount, 0);
  assert.deepEqual(mounts(root), []);
  assert.equal(fs.existsSync(dest), false);
  assert.equal(fs.readFileSync(path.join(src, 'notes.txt'), 'utf8'), 'source edit');
  assert.deepEqual(fs.readFileSync(list), original);
  assert.equal(fs.existsSync(path.join(root, '.local.json')), false);
});

test('an explicit base must match a reused branch and is captured for every mount', async (t) => {
  const { root, src, oid, git, commit, dest, change } = await fixture(t);
  const branch = 'feature/existing';
  git(src, 'branch', branch, oid);
  commit('later');
  const next = git(src, 'rev-parse', 'HEAD');
  await assert.rejects(change('mount', { branch, base: next }), /does not match requested base/);
  assert.equal(fs.existsSync(dest), false);
  await change('mount', { branch, base: oid });
  assert.equal(mounts(root)[0].base, oid);
  await change('unmount');
  const reused = await change('mount', { branch });
  assert.equal(reused.repos[0].sha, oid);
  await change('unmount');
  const detached = await change('mount', { access: 'read-only', base: next });
  assert.equal(detached.repos[0].sha, next);
  assert.equal(detached.repos[0].branch, 'detached');
  assert.equal(mounts(root)[0].base, next);
});

test('SSH catalog URLs retain local root and host-qualified map lookups', async (t) => {
  const { root, src, tmp, cfg, change, git } = await fixture(t, undefined, [
    { name: 'api', repo: 'git@code.example:team/api.git', base: 'main' },
  ]);
  git(src, 'remote', 'add', 'origin', 'https://other.example/team/api.git');
  await assert.rejects(change('mount'), /No local source found/);
  git(src, 'remote', 'set-url', 'origin', 'https://code.example/team/api.git');
  await change('mount');
  assert.equal(mounts(root)[0].src, src);
  await change('unmount');
  save(cfg, { sourceMapFiles: ['../map.json'] });
  save(path.join(tmp, 'map.json'), { 'code.example/team/api': './sources/team/api' });
  await change('mount');
  assert.equal(mounts(root)[0].src, src);
  await change('unmount');
});

test('map lookup, explicit source and read-only permissions survive independent catalog edits', async (t) => {
  const { tmp, root, src, oid, change, list } = await fixture(
    t,
    { sourceMapFiles: ['../map.json'], reposDir: 'work/checkouts' },
    [{ name: 'api', repo: 'team/api', access: 'read-only' }, { name: 'lib' }]
  );
  save(path.join(tmp, 'map.json'), { 'team/api': './sources/team/api' });
  await assert.rejects(change('mount', { access: 'write' }), /does not allow write/);
  await change('mount');
  assert.equal(mounts(root)[0].base, oid);
  await assert.rejects(change('access', { access: 'write' }), /does not allow write/);
  save(list, [{ name: 'api' }, { name: 'lib' }]);
  await assert.rejects(change('access', { access: 'write' }), /mounted work branch/);
  await change('mount', { name: 'lib', source: src, branch: 'feature/lib' });
  await change('access', { name: 'lib', access: 'read-only' });
  assert.equal((await change('access', { name: 'lib', access: 'write' })).writableCount, 1);
  assert.equal((await removeRepo(root, 'api')).mountedCount, 2);
  assert.equal((await change('unmount')).mountedCount, 1);
});

test('externally created checkouts and symlinks never become managed mounts', async (t) => {
  const { tmp, root, src, dest, cfg, git, change } = await fixture(t);
  await assert.rejects(changeMount(root, { action: 'mount', name: 'api' }, tmp), /Focused/);
  await assert.rejects(change('mount', { name: '../escape' }), /separators/);
  save(cfg, { reposDir: '../escape' });
  await assert.rejects(change('mount', { source: src }), /Unsafe/);
  save(cfg, { sourceRoots: ['../empty'] });
  await assert.rejects(change('mount'), /Checked: .*empty\/team\/api/);
  fs.symlinkSync(tmp, path.dirname(dest));
  await assert.rejects(change('mount', { source: src }), /Unsafe/);
  fs.unlinkSync(path.dirname(dest));
  fs.mkdirSync(path.dirname(dest));
  fs.symlinkSync(src, dest);
  assert.equal((await inspectWorkspace(root)).mountedCount, 0);
  await assert.rejects(change('unmount', { force: true }), /Not a local mount/);
  fs.unlinkSync(dest);
  fs.mkdirSync(dest);
  git(dest, 'init', '-q');
  await assert.rejects(change('mount', { source: src }), /already exists/);
  await assert.rejects(change('unmount', { force: true }), /Not a local mount/);
  assert.equal(fs.existsSync(path.join(dest, '.git')), true);
});

test('default branches and managed assignment children reject manual mount changes', async (t) => {
  const { root, git, change, commit } = await fixture(t);
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  await assert.rejects(change('mount'), /working branch/);
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/develop');
  git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
  // The default remote branch needs a local tip to resolve.
  commit('default branch', root, 'develop');
  git(root, 'update-ref', 'refs/remotes/origin/develop', git(root, 'rev-parse', 'HEAD'));
  await assert.rejects(change('mount'), /working branch/);
  git(root, 'switch', '-qc', 'child');
  run(
    "INSERT INTO assignments(project,name,parent,child,spec,state) VALUES(?,?,?,?,?,'setting-up')",
    root,
    'feature',
    root,
    root,
    '{}'
  );
  await assert.rejects(change('mount'), /Assignment manages/);
  const ready = await change('mount', { branch: 'feature/child' }, true);
  assert.equal(ready.mountedCount, 1);
  await assert.rejects(change('access', { access: 'read-only' }), /Assignment manages/);
  await assert.rejects(change('unmount'), /Assignment manages/);
  assert.equal((await change('unmount', {}, true)).mountedCount, 0);
});

test('setup resumes an exact managed checkout and cleanup removes only its missing worktree registration', async (t) => {
  const { root, src, dest, oid, tmp, git, change } = await fixture(t);
  const branch = 'feature/assigned',
    spec = { branch, base: oid, source: src, access: 'write' };
  run(
    "INSERT INTO assignments(project,name,parent,child,spec,state) VALUES(?,?,?,?,?,'setting-up')",
    root,
    'task',
    root,
    root,
    '{}'
  );
  fs.mkdirSync(path.dirname(dest));
  const foreign = path.join(tmp, 'foreign');
  git(tmp, 'clone', '-q', '--local', src, foreign);
  git(foreign, 'worktree', 'add', '-qb', branch, dest, oid);
  await assert.rejects(change('mount', spec, true), /Not a linked Git worktree/);
  git(foreign, 'worktree', 'remove', dest);
  git(src, 'worktree', 'add', '-qb', branch, dest, oid);
  await assert.rejects(change('mount', { ...spec, branch: 'different' }, true), /differs/);
  fs.writeFileSync(path.join(dest, 'extra'), 'keep');
  await assert.rejects(change('mount', spec, true), /differs/);
  fs.unlinkSync(path.join(dest, 'extra'));
  assert.equal((await change('mount', spec, true)).mountedCount, 1);
  assert.equal((await change('mount', spec, true)).mountedCount, 1);
  assert.equal(mounts(root).length, 1);
  fs.rmSync(dest, { recursive: true });
  assert.equal((await change('unmount', {}, true)).mountedCount, 0);
  assert.ok(!git(src, 'worktree', 'list', '--porcelain').includes(dest));
  assert.deepEqual(mounts(root), []);
});

test('user installation creates idempotent links and preserves unrelated files', async (t) => {
  const { tmp } = await fixture(t);
  assert.equal(userInstall({ home: tmp }).skill.status, 'missing');
  const install = () => userInstall({ home: tmp, write: true });
  const { cli, skill, alias } = install();
  assert.equal(fs.realpathSync(skill.path), fs.realpathSync(skillDir));
  assert.equal(path.basename(cli.path), id);
  assert.equal(path.basename(alias.path), 'vmo');
  const ino = fs.lstatSync(skill.path).ino;
  assert.deepEqual(install(), { cli, skill, alias });
  assert.equal(fs.lstatSync(skill.path).ino, ino);
  fs.unlinkSync(cli.path);
  fs.symlinkSync('absent', cli.path);
  assert.equal(install().cli.status, 'installed');
  fs.unlinkSync(skill.path);
  fs.symlinkSync(tmp, skill.path);
  fs.unlinkSync(cli.path);
  fs.writeFileSync(cli.path, 'owned');
  assert.equal(install().skill.status, 'conflict');
  assert.equal(install().cli.status, 'conflict');
  assert.equal(fs.readFileSync(cli.path, 'utf8'), 'owned');
});

test('repo skill installation protects symlinks, live files and stale focus', async (t) => {
  const { root, tmp, git } = await fixture(t);
  const { path: file, status } = await installSkill(root);
  assert.equal(status, 'installed');
  assert.equal(file, path.join(root, '.agents/skills', id, 'SKILL.md'));
  assert.match(git(root, 'status', '--porcelain', '-uall'), /\?\? .agents\/skills/);
  fs.writeFileSync(file, 'old');
  await installSkill(root);
  assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(skillDir, 'SKILL.md')));
  fs.unlinkSync(file);
  fs.symlinkSync(path.join(skillDir, 'SKILL.md'), file);
  await assert.rejects(installSkill(root), /Unsafe/);
  await assert.rejects(installSkill(root, tmp), /Focused/);
});
