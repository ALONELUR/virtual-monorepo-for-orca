import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { changeMount } from '../lib/mounts.mjs';
import { installSkill, userInstall } from '../lib/install.mjs';

const cliFile = fileURLToPath(new URL('../bin/multi-repo-swarm.mjs', import.meta.url));
const skillFile = fileURLToPath(new URL('../skills/multi-repo-swarm/SKILL.md', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
function fixture(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-test-')));
  t.after(() => fs.rmSync(tmp, { force: true, recursive: true }));
  const root = path.join(tmp, 'workspace'),
    src = path.join(tmp, 'sources/team/api');
  const env = { PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull };
  const run = (cwd, cmd, args, input) =>
    execFileSync(cmd, args, { cwd, input, encoding: 'utf8', env, stdio: 'pipe' }).trimEnd();
  const git = (dir, ...args) => run(dir, 'git', args);
  const cli = (...args) => JSON.parse(run(root, process.execPath, [cliFile, '--json', ...args]));
  for (const [dir, branch] of [
    [root, 'release/sprint'],
    [src, 'main'],
  ]) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', branch);
  }
  // Seed a disposable source with one tracked file. No user repository or network.
  run(
    src,
    'git',
    ['fast-import', '--quiet'],
    'commit refs/heads/main\ncommitter Test <test@example.invalid> 1700000000 +0000\ndata 4\nseed\nM 100644 inline notes.txt\ndata 5\ntest\n\ndone\n'
  );
  git(src, 'restore', '--staged', '--worktree', '--source=HEAD', '.');
  const config = path.join(root, 'multi-repo-swarm/config.json'),
    repos = path.join(root, 'multi-repo-swarm/repos.json');
  const local = path.join(root, '.local.json'),
    dest = path.join(root, 'repos/api');
  const init = (
    cfg = { sourceRoots: ['../sources'] },
    list = [{ name: 'api', repo: 'team/api', base: 'main' }]
  ) => {
    cli('init');
    save(config, cfg);
    save(repos, list);
  };
  return { tmp, root, src, dest, config, repos, local, git, cli, init };
}

test('user links are idempotent, repair broken targets, and preserve unrelated files, links and directories', (t) => {
  const { tmp, cli } = fixture(t);
  const check = () => userInstall({ home: tmp, write: true });
  assert.equal(cli('install-cli', '--check').skill.status, 'missing');
  const { cli: bin, skill } = cli('install-cli');
  assert.equal(fs.realpathSync(bin.path), cliFile);
  assert.equal(fs.realpathSync(skill.path), path.dirname(skillFile));
  const ino = fs.lstatSync(skill.path).ino;
  assert.deepEqual(check(), { cli: bin, skill });
  assert.equal(fs.lstatSync(skill.path).ino, ino);
  fs.unlinkSync(bin.path);
  fs.symlinkSync('absent', bin.path);
  assert.equal(check().cli.status, 'installed');
  fs.unlinkSync(skill.path);
  fs.symlinkSync(tmp, skill.path);
  fs.unlinkSync(bin.path);
  fs.writeFileSync(bin.path, 'owned');
  assert.equal(check().skill.status, 'conflict');
  assert.equal(check().cli.status, 'conflict');
  assert.equal(fs.readlinkSync(skill.path), tmp);
  assert.equal(fs.readFileSync(bin.path, 'utf8'), 'owned');
  fs.unlinkSync(skill.path);
  fs.mkdirSync(skill.path);
  assert.equal(check().skill.status, 'conflict');
  assert.ok(fs.statSync(skill.path).isDirectory());
});

test('install-skill writes an ordinary Git-visible file and refuses symlinks, stale focus and non-Git folders', async (t) => {
  const { tmp, root, cli, git } = fixture(t);
  const sub = path.join(root, 'child');
  fs.mkdirSync(sub);
  const { path: file, status } = cli('install-skill', '--path', sub);
  assert.equal(status, 'installed');
  assert.equal(file, path.join(root, '.agents/skills/multi-repo-swarm/SKILL.md'));
  assert.ok(fs.lstatSync(file).isFile());
  assert.match(git(root, 'status', '--porcelain', '-uall'), /\?\? .agents\/skills/);
  fs.writeFileSync(file, 'old');
  cli('install-skill');
  assert.deepEqual(fs.readFileSync(file), fs.readFileSync(skillFile));
  fs.unlinkSync(file);
  fs.symlinkSync(skillFile, file);
  await assert.rejects(installSkill(root), /Unsafe/);
  fs.renameSync(path.join(root, '.agents'), path.join(root, 'backup'));
  fs.symlinkSync(tmp, path.join(root, '.agents'));
  await assert.rejects(installSkill(root), /Unsafe/);
  await assert.rejects(installSkill(root, tmp), /Focused/);
  assert.throws(() => cli('install-skill', '--path', tmp), /requires a Git repository/);
  assert.ok(!fs.existsSync(path.join(root, '.gitignore')));
});

test('write mount uses a local source root, protects branches and dirty files, and keeps the source and declarations intact', (t) => {
  const { root, src, dest, repos, local, git, cli, init } = fixture(t);
  init();
  const original = fs.readFileSync(repos);
  save(local, { cursor: 7, repos: {} });
  fs.writeFileSync(path.join(src, 'notes.txt'), 'source edit');
  assert.throws(
    () => cli('repo', 'mount', 'api', '--branch', 'main'),
    /Branch already checked out: main .*sources\/team\/api/
  );
  assert.throws(() => cli('repo', 'mount', 'api', '--base', 'bad-ref'), /No local base/);
  const ws = cli('repo', 'mount', 'api', '--access', 'write');
  assert.equal(ws.repos[0].branch, 'swarm/release-sprint/api');
  assert.equal(ws.swarmableCount, 1);
  assert.equal(read(local).repos.api.src, src);
  assert.equal(read(local).repos.api.mountedBy, 'multi-repo-swarm');
  assert.ok(ws.errors.some((e) => e.includes('.local.json') && e.includes('repos/')));
  assert.equal(fs.readFileSync(path.join(dest, 'notes.txt'), 'utf8'), 'test\n');
  assert.throws(() => cli('repo', 'mount', 'api'), /already exists/);
  fs.writeFileSync(path.join(dest, 'notes.txt'), 'edited');
  assert.throws(() => cli('repo', 'unmount', 'api'), /Uncommitted/);
  git(dest, 'restore', 'notes.txt');
  git(dest, 'config', 'status.showUntrackedFiles', 'no');
  fs.writeFileSync(path.join(dest, 'extra'), 'untracked');
  assert.throws(() => cli('repo', 'unmount', 'api'), /Uncommitted/);
  assert.equal(cli('repo', 'unmount', 'api', '--force').mountedCount, 0);
  assert.deepEqual(read(local), { cursor: 7, repos: {} });
  assert.ok(!fs.existsSync(dest));
  assert.equal(cli('repo', 'mount', 'api', '--base', 'unused').repos[0].branch, 'swarm/release-sprint/api');
  cli('repo', 'unmount', 'api');
  assert.equal(git(src, 'branch', '--show-current'), 'main');
  assert.equal(fs.readFileSync(path.join(src, 'notes.txt'), 'utf8'), 'source edit');
  assert.deepEqual(fs.readFileSync(repos), original);
  assert.ok(!fs.existsSync(path.join(root, '.gitignore')));
});

test('map lookup, detached mounts, local access changes, dynamic and fallback entries use the same writer', (t) => {
  const { tmp, root, src, local, repos, git, cli, init } = fixture(t);
  save(path.join(tmp, 'map.json'), { 'team/api': 'sources/team/api' });
  init({ sourceMapFiles: ['~/map.json'], reposFrom: 'release.json', reposDir: 'checkouts/work' }, [
    { name: 'api', repo: 'team/api' },
    { name: 'lib', sourcePath: src },
  ]);
  save(path.join(root, 'release.json'), { repos: [{ name: 'api', branch: 'feature/demo', access: 'read-only' }] });
  const orig = fs.readFileSync(repos);
  const initial = cli('repo', 'mount', 'api', '--access', 'read-only');
  assert.equal(initial.repos[0].branch, 'detached');
  assert.equal(initial.swarmableCount, 0);
  assert.equal(read(local).repos.api.access, 'read-only');
  assert.equal(cli('repo', 'access', 'api', '--access', 'write').swarmableCount, 1);
  assert.equal(cli('repo', 'toggle', 'api').swarmableCount, 0);
  assert.equal(git(path.join(root, 'checkouts/work/api'), 'branch', '--show-current'), '');
  cli('repo', 'unmount', 'api');
  assert.equal(cli('repo', 'mount', 'api', '--access', 'write').repos[0].branch, 'feature/demo');
  assert.equal(cli('repo', 'mount', 'lib', '--access', 'read-only').mountedCount, 2);
  cli('repo', 'unmount', 'api');
  cli('repo', 'unmount', 'lib');
  assert.deepEqual(fs.readFileSync(repos), orig);
});

test('legacy symlink unmount only unlinks a clean local mount and preserves external checkouts', (t) => {
  const { root, src, dest, cli, init, local } = fixture(t);
  init();
  fs.mkdirSync(path.dirname(dest));
  fs.symlinkSync(src, dest);
  save(local, { repos: { api: { access: 'read-only' }, other: { branch: 'keep' } }, release: 1 });
  fs.writeFileSync(path.join(src, 'untracked'), 'keep');
  assert.throws(() => cli('repo', 'unmount', 'api'), /Uncommitted/);
  fs.unlinkSync(path.join(src, 'untracked'));
  cli('repo', 'unmount', 'api');
  assert.deepEqual(read(local), { repos: { other: { branch: 'keep' } }, release: 1 });
  assert.ok(!fs.existsSync(dest));
  assert.ok(fs.existsSync(path.join(src, '.git')));
  assert.equal(fs.readFileSync(path.join(src, 'notes.txt'), 'utf8'), 'test\n');
  assert.ok(fs.existsSync(root));
});

test('mount boundaries protect standalone checkouts, existing paths, invalid metadata and stale focus', async (t) => {
  const { tmp, root, src, dest, cli, init, local, config, git } = fixture(t);
  await assert.rejects(changeMount(root, { action: 'mount', name: 'api' }), /Enable/);
  init({ sourceRoots: ['~/empty'] });
  await assert.rejects(changeMount(root, { action: 'mount', name: 'api' }, tmp), /Focused/);
  assert.throws(() => cli('repo', 'mount', 'api'), /Checked: .*empty\/team\/api/);
  assert.throws(() => cli('repo', 'mount', '../escape'), /separators/);
  save(config, { reposDir: '../escape' });
  assert.throws(() => cli('repo', 'mount', 'api', '--source', src), /Unsafe/);
  save(config, {});
  fs.symlinkSync(tmp, path.dirname(dest));
  assert.throws(() => cli('repo', 'mount', 'api', '--source', src), /Unsafe/);
  fs.unlinkSync(path.dirname(dest));
  fs.symlinkSync(config, local);
  assert.throws(() => cli('repo', 'mount', 'api', '--source', src), /invalid .local/);
  fs.unlinkSync(local);
  fs.mkdirSync(dest, { recursive: true });
  assert.throws(() => cli('repo', 'mount', 'api', '--source', src), /already exists/);
  git(dest, 'init', '-q');
  assert.throws(() => cli('repo', 'unmount', 'api', '--force'), /Not a linked/);
  assert.ok(fs.existsSync(path.join(dest, '.git')));
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  assert.throws(() => cli('repo', 'mount', 'api', '--source', src), /working branch/);
});

test('explicit source, name-based lookup and local branch selection stay offline', (t) => {
  const { tmp, root, src, config, git, cli, init } = fixture(t);
  init({ sourceRoots: ['~/absent', '../sources/team'] }, [
    { name: 'api', repo: 'namespace/alternative', base: 'main' },
  ]);
  fs.writeFileSync(path.join(root, '.gitignore'), 'repos/\n.local.json\n');
  const initial = cli('repo', 'mount', 'api', '--branch', 'feature/first');
  assert.equal(initial.repos[0].branch, 'feature/first');
  assert.deepEqual(initial.errors, []);
  cli('repo', 'unmount', 'api');
  save(config, { sourceMapFiles: ['../mapping.json'] });
  save(path.join(tmp, 'mapping.json'), { api: src });
  assert.equal(cli('repo', 'mount', 'api', '--branch', 'feature/first').repos[0].branch, 'feature/first');
  cli('repo', 'unmount', 'api');
  save(config, {});
  const oid = git(src, 'rev-parse', 'HEAD');
  git(src, 'update-ref', 'refs/remotes/origin/topic', oid);
  const result = cli(
    'repo',
    'mount',
    'api',
    '--source',
    src,
    '--access',
    'read-only',
    '--base',
    'topic',
    '--workspace',
    root
  );
  assert.equal(result.repos[0].sha, oid);
  assert.equal(result.repos[0].branch, 'detached');
  cli('repo', 'unmount', 'api');
  assert.equal(git(src, 'status', '--porcelain'), '');
});

test('installation can move from a previous plugin checkout without replacing unrelated live links', (t) => {
  const { tmp } = fixture(t);
  const old = path.join(tmp, 'old');
  const folder = path.join(old, 'skills/multi-repo-swarm');
  fs.mkdirSync(folder, { recursive: true });
  const link = path.join(tmp, '.agents/skills/multi-repo-swarm');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(folder, link);
  assert.equal(userInstall({ home: tmp, write: true }).skill.status, 'conflict');
  assert.equal(fs.readlinkSync(link), folder);
  save(path.join(old, 'orca-plugin.json'), { id: 'multi-repo-swarm' });
  assert.equal(userInstall({ home: tmp, write: true }).skill.status, 'installed');
  assert.equal(fs.realpathSync(link), path.dirname(skillFile));
});
