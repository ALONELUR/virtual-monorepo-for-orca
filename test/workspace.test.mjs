import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  editWorkspace,
  initWorkspace,
  inspectWorkspace,
  registerRepo,
  removeRepo,
  workspaceState,
} from '../lib/workspace.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd();
function fixture(t, initialize = true) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-work-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'workspace');
  fs.mkdirSync(root);
  const home = process.env.VMONO_HOME;
  process.env.VMONO_HOME = path.join(tmp, 'runtime');
  t.after(() => {
    if (home !== undefined) process.env.VMONO_HOME = home;
    else delete process.env.VMONO_HOME;
  });
  if (initialize) git(root, 'init', '-q', '-b', 'main');
  return { root, dir: path.join(root, '.vmono') };
}

test('a matching directory outside a Git repository cannot enable a workspace', async (t) => {
  const { root, dir } = fixture(t, false);
  fs.mkdirSync(dir);
  const ws = await inspectWorkspace(root);
  assert.equal(ws.hasVmonoDir, true);
  assert.equal(ws.isGitRepo, false);
  assert.equal(ws.isVmonoWorkspace, false);
  await assert.rejects(initWorkspace(root), /Git repository/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('init and catalog CRUD work from nested directories and preserve checkouts and the index', async (t) => {
  const { root, dir } = fixture(t);
  const nested = path.join(root, 'src', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  assert.equal((await inspectWorkspace(nested)).isVmonoWorkspace, false);
  const ws = await initWorkspace(nested, { name: '项目' });
  assert.equal(ws.path, root);
  assert.equal(ws.displayName, '项目');
  assert.equal(ws.dirty, true);
  assert.deepEqual(ws.gitChanges, ['?? .vmono/config.json', '?? .vmono/repos.json']);
  git(root, 'add', '.vmono');
  const child = path.join(root, 'checkouts/api');
  fs.mkdirSync(child, { recursive: true });
  git(child, 'init', '-q', '-b', 'feature/demo');
  const added = await registerRepo(nested, { name: 'api', repoPath: 'checkouts/api' });
  assert.equal(added.mountedCount, 0);
  assert.equal(added.repos[0].path, child);
  assert.deepEqual(added.gitChanges, ['A  .vmono/config.json', 'AM .vmono/repos.json']);
  const file = path.join(dir, 'repos.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), [
    { name: 'api', path: 'checkouts/api' },
  ]);
  await editWorkspace(
    root,
    { action: 'edit', previousName: 'api', name: '素材', repoPath: 'work/api' },
    root
  );
  assert.deepEqual((await removeRepo(root, '素材')).repos, []);
  assert.ok(fs.existsSync(path.join(child, '.git')));
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /repos/);
});

test('ignored declarations appear as warnings and preserve ignore rules', async (t) => {
  const { root } = fixture(t);
  const file = path.join(root, '.gitignore');
  fs.writeFileSync(file, '.vmono/\n');
  const ws = await initWorkspace(root);
  assert.ok(ws.errors.some((e) => e.includes('Ignored by Git')));
  assert.ok(ws.ignoredPaths.includes('.vmono/repos.json'));
  assert.equal(fs.readFileSync(file, 'utf8'), '.vmono/\n/repos/\n');
});

test('repo metadata survives catalog edits and explicit autoMount is the default selection', async (t) => {
  const { root, dir } = fixture(t);
  await initWorkspace(root);
  const file = path.join(dir, 'repos.json');
  const entry = {
    name: 'api',
    description: 'API service',
    owner: 'team',
    autoMount: true,
    repo: 'org/api',
    base: 'main',
  };
  fs.writeFileSync(file, JSON.stringify({ custom: true, repos: [{ ...entry, access: 'read-only' }, 'web'] }));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ verifyCommand: 'npm test' }));
  const ws = await inspectWorkspace(root);
  assert.ok(!('access' in ws.declarations[0]));
  const edit = await editWorkspace(root, { action: 'edit', name: 'api', base: 'dev' }, root);
  assert.equal(edit.declarations[0].description, entry.description);
  assert.equal(edit.declarations[1].description, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    custom: true,
    repos: [{ ...entry, base: 'dev' }, 'web'],
  });
  assert.deepEqual(
    edit.repos.map((r) => r.autoMount),
    [true, false]
  );
  assert.equal((await inspectWorkspace(root)).config.verifyCommand, 'npm test');
});

test('invalid files, links and duplicate declarations cannot overwrite existing work', async (t) => {
  const { root, dir } = fixture(t);
  const other = path.join(root, 'unrelated');
  fs.mkdirSync(other);
  fs.symlinkSync(other, dir);
  await assert.rejects(initWorkspace(root));
  assert.deepEqual(fs.readdirSync(other), []);
  fs.unlinkSync(dir);
  await initWorkspace(root);
  const file = path.join(dir, 'repos.json');
  fs.writeFileSync(file, 'broken');
  await assert.rejects(registerRepo(root, { name: 'api' }));
  assert.equal(fs.readFileSync(file, 'utf8'), 'broken');
  fs.writeFileSync(file, '["api"]');
  await assert.rejects(registerRepo(root, { name: 'api' }));
  await assert.rejects(registerRepo(root, { name: '../other' }));
  assert.equal(fs.readFileSync(file, 'utf8'), '["api"]');
  fs.unlinkSync(file);
  fs.symlinkSync(path.join(dir, 'config.json'), file);
  await assert.rejects(registerRepo(root, { name: 'unsafe' }));
});

test('setup is idempotent and does not rewrite existing scripts', async (t) => {
  const { root } = fixture(t);
  const file = path.join(root, 'orca.yaml');
  const enable = () => editWorkspace(root, { action: 'init', setup: true });
  await enable();
  await enable();
  assert.equal(fs.readFileSync(file, 'utf8'), 'scripts:\n  setup: "vmono setup"\n');
  for (const command of ['vmo setup', 'ovm setup', '"virtual-monorepo setup"', './team-setup.sh']) {
    const existing = `scripts:\n  setup: ${command}\n`;
    fs.writeFileSync(file, existing);
    await assert.rejects(enable(), /preserved/);
    assert.equal(fs.readFileSync(file, 'utf8'), existing);
  }
});

test('Git tracks .vmono metadata and leaves business checkouts and legacy configuration alone', async (t) => {
  const { root } = fixture(t);
  const old = path.join(root, 'virtual-monorepo');
  const repo = path.join(root, 'repos', 'api');
  fs.mkdirSync(old);
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(old, 'repos.json'), 'legacy');
  fs.writeFileSync(path.join(repo, 'sentinel'), 'local changes');
  assert.equal((await inspectWorkspace(root)).isVmonoWorkspace, false);
  await initWorkspace(root);
  git(root, 'add', '.vmono');
  assert.equal(git(root, 'ls-files', '.vmono'), '.vmono/config.json\n.vmono/repos.json');
  assert.equal(git(root, 'check-ignore', 'repos/api/sentinel'), 'repos/api/sentinel');
  assert.equal(fs.readFileSync(path.join(repo, 'sentinel'), 'utf8'), 'local changes');
  assert.equal(fs.readFileSync(path.join(old, 'repos.json'), 'utf8'), 'legacy');
});
