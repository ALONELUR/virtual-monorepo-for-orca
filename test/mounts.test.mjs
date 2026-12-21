import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changeMount } from '../lib/mounts.mjs';
import { initWorkspace, inspectWorkspace, removeRepo } from '../lib/workspace.mjs';
import { mounts, putMount } from '../lib/db.mjs';
import { installSkill, userInstall } from '../lib/install.mjs';

const id = 'vmono';
const skillDir = fileURLToPath(new URL('../skills/' + id, import.meta.url));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
async function fixture(
  t,
  config = { sourceRoots: ['../sources'] },
  repos = [{ name: 'api', repo: 'team/api', base: 'main' }]
) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-mount-')));
  t.after(() => fs.rmSync(tmp, { force: true, recursive: true }));
  const previous = process.env.VMONO_HOME;
  process.env.VMONO_HOME = path.join(tmp, 'runtime');
  t.after(() => {
    if (previous === undefined) delete process.env.VMONO_HOME;
    else process.env.VMONO_HOME = previous;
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
  const cfg = path.join(root, '.vmono/config.json'),
    list = path.join(root, '.vmono/repos.json');
  fs.writeFileSync(path.join(root, '.gitignore'), '/' + (config.reposDir || 'repos') + '/\n');
  save(cfg, config);
  save(list, repos);
  const change = (action, args = {}) =>
    changeMount(root, { name: 'api', action, ...args }, root);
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
  assert.equal(ws.repos[0].branch, 'vmono/feature-sprint/api');
  assert.equal(ws.mountedCount, 1);
  assert.deepEqual(mounts(root), [
    { name: 'api', branch: ws.repos[0].branch, base: oid, src, path: dest },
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
  const fresh = await change('mount', { base: next });
  assert.equal(fresh.repos[0].sha, next);
  assert.equal(fresh.repos[0].branch, 'vmono/feature-sprint/api');
  assert.equal(mounts(root)[0].base, next);
});

test('old detached checkouts are not switched or discarded during an upgrade', async (t) => {
  const { root, src, dest, git, change, oid, commit } = await fixture(t);
  git(src, 'worktree', 'add', '--detach', dest, oid);
  putMount(root, { name: 'api', branch: null, access: 'read-only', base: oid, path: dest, src });
  const ws = await inspectWorkspace(root);
  assert.equal(ws.repos[0].reason, 'drift');
  assert.equal(git(dest, 'branch', '--show-current'), '');
  assert.ok(!('access' in mounts(root)[0]));
  commit('later');
  git(dest, 'switch', '--detach', 'main');
  await assert.rejects(change('unmount'), /Preserving detached changes/);
  assert.equal(git(dest, 'rev-parse', 'HEAD'), git(src, 'rev-parse', 'HEAD'));
  git(dest, 'switch', '--detach', oid);
  await change('unmount');
  const remounted = await change('mount', { base: oid });
  assert.equal(remounted.repos[0].branch, 'vmono/feature-sprint/api');
  assert.equal(remounted.repos[0].sha, oid);
});

test('URL entries cannot switch to a different local Git database through source maps', async (t) => {
  const { root, src, tmp, cfg, change, git, dest, list } = await fixture(t);
  const remote = path.join(tmp, 'origin.git');
  git(tmp, 'clone', '--bare', src, remote);
  const url = pathToFileURL(remote).href;
  save(list, [{ name: 'api', repo: url, base: 'main' }]);
  git(src, 'remote', 'add', 'origin', url);
  save(cfg, { sourceMapFiles: ['../map.json'] });
  save(path.join(tmp, 'map.json'), { api: './sources/team/api' });
  await assert.rejects(change('mount', { source: src }), /primary clone/);
  await change('mount');
  assert.equal(mounts(root)[0].src, dest);
  assert.equal(git(dest, 'remote', 'get-url', 'origin'), url);
  await change('unmount');
  assert.ok(fs.statSync(path.join(dest, '.git')).isDirectory());
  git(dest, 'remote', 'set-url', 'origin', pathToFileURL(src).href);
  await assert.rejects(change('mount'), /origin mismatch/);
  assert.equal(mounts(root).length, 0);
});

test('map lookup and explicit sources use work branches even with obsolete catalog fields', async (t) => {
  const { tmp, root, src, oid, change, list } = await fixture(
    t,
    { sourceMapFiles: ['../map.json'], reposDir: 'work/checkouts' },
    [{ name: 'api', repo: 'team/api', access: 'read-only' }, { name: 'lib' }]
  );
  save(path.join(tmp, 'map.json'), { 'team/api': './sources/team/api' });
  const ws = await change('mount');
  assert.ok(!('access' in mounts(root)[0]));
  assert.equal(ws.repos[0].branch, 'vmono/feature-sprint/api');
  assert.equal(mounts(root)[0].base, oid);
  save(list, [{ name: 'api' }, { name: 'lib' }]);
  await change('mount', { name: 'lib', source: src, branch: 'feature/lib' });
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

test('unmount prunes stale registration when a checkout was removed', async (t) => {
  const { root, git, change, dest, src } = await fixture(t);
  await change('mount');
  fs.rmSync(dest, { recursive: true });
  assert.equal((await change('unmount')).mountedCount, 0);
  assert.ok(!git(src, 'worktree', 'list', '--porcelain').includes(dest));
  assert.deepEqual(mounts(root), []);
});

test('a same-SHA checkout from another clone cannot be adopted or removed', async (t) => {
  const { src, dest, oid, tmp, git, change } = await fixture(t);
  const foreign = path.join(tmp, 'foreign');
  git(tmp, 'clone', '-q', '--local', src, foreign);
  await change('mount');
  git(src, 'worktree', 'move', dest, dest + '-saved');
  git(foreign, 'worktree', 'add', '--detach', dest, oid);
  await assert.rejects(change('mount'), /invalid mount|already exists/);
  await assert.rejects(change('unmount'), /Not a linked Git worktree/);
  assert.ok(fs.existsSync(dest));
});

test('the panel can install the CLI and global Skill independently', async (t) => {
  const { tmp } = await fixture(t);
  const cliOnly = userInstall({ home: tmp, write: true, writeSkill: false });
  assert.equal(cliOnly.cli.status, 'installed');
  assert.equal(cliOnly.skill.status, 'missing');
  const skillOnly = userInstall({ home: path.join(tmp, 'other'), writeSkill: true });
  assert.equal(skillOnly.skill.status, 'installed');
  assert.equal(skillOnly.cli.status, 'missing');
});

test('user installation creates idempotent links and preserves unrelated files', async (t) => {
  const { tmp } = await fixture(t);
  assert.equal(userInstall({ home: tmp }).skill.status, 'missing');
  const install = () => userInstall({ home: tmp, write: true });
  const { cli, skill } = install();
  assert.equal(fs.realpathSync(skill.path), fs.realpathSync(skillDir));
  assert.equal(path.basename(cli.path), id);
  const ino = fs.lstatSync(skill.path).ino;
  assert.deepEqual(install(), { cli, skill });
  assert.equal(fs.lstatSync(skill.path).ino, ino);
  fs.unlinkSync(cli.path);
  fs.symlinkSync('absent', cli.path);
  assert.equal(install().cli.status, 'conflict');
  assert.equal(fs.readlinkSync(cli.path), 'absent');
  const previous = path.join(tmp, 'previous-plugin');
  fs.mkdirSync(previous);
  save(path.join(previous, 'orca-plugin.json'), { id: 'virtual-monorepo' });
  fs.unlinkSync(cli.path);
  fs.symlinkSync(path.join(previous, 'bin', id + '.mjs'), cli.path);
  assert.equal(install().cli.status, 'installed');
  assert.equal(fs.realpathSync(cli.path), fileURLToPath(new URL('../bin/vmono.mjs', import.meta.url)));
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
