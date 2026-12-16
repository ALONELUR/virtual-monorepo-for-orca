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
  toggleRepoAccess,
  workspaceState,
} from '../lib/workspace.mjs';
import { contextOverview, listDocs, queryDocs } from '../lib/knowledge.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd();
function fixture(t, initialize = true) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmo-work-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'workspace');
  fs.mkdirSync(root);
  const home = process.env.VMO_HOME;
  process.env.VMO_HOME = path.join(tmp, 'runtime');
  t.after(() => {
    if (home !== undefined) process.env.VMO_HOME = home;
    else delete process.env.VMO_HOME;
  });
  if (initialize) git(root, 'init', '-q', '-b', 'main');
  return { root, dir: path.join(root, 'virtual-monorepo') };
}

test('a matching directory outside a Git repository cannot enable a workspace', async (t) => {
  const { root, dir } = fixture(t, false);
  fs.mkdirSync(dir);
  const ws = await inspectWorkspace(root);
  assert.equal(ws.hasVmoDir, true);
  assert.equal(ws.isGitRepo, false);
  assert.equal(ws.isVmoWorkspace, false);
  await assert.rejects(initWorkspace(root), /Git repository/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('init and catalog CRUD work from nested directories and preserve checkouts and the index', async (t) => {
  const { root, dir } = fixture(t);
  const nested = path.join(root, 'src', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  assert.equal((await inspectWorkspace(nested)).isVmoWorkspace, false);
  const ws = await initWorkspace(nested, { name: '项目' });
  assert.equal(ws.path, root);
  assert.equal(ws.displayName, '项目');
  assert.equal(ws.dirty, true);
  assert.deepEqual(ws.gitChanges, ['?? virtual-monorepo/config.json', '?? virtual-monorepo/repos.json']);
  git(root, 'add', 'virtual-monorepo');
  const child = path.join(root, 'checkouts/api');
  fs.mkdirSync(child, { recursive: true });
  git(child, 'init', '-q', '-b', 'feature/demo');
  const added = await registerRepo(nested, { name: 'api', repoPath: 'checkouts/api' });
  assert.equal(added.mountedCount, 0);
  assert.equal(added.repos[0].path, child);
  assert.deepEqual(added.gitChanges, ['A  virtual-monorepo/config.json', 'AM virtual-monorepo/repos.json']);
  const file = path.join(dir, 'repos.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), [
    { name: 'api', path: 'checkouts/api', access: 'write' },
  ]);
  assert.equal((await toggleRepoAccess(root, 'api')).repos[0].access, 'read-only');
  await editWorkspace(root, { action: 'edit', previousName: 'api', name: '素材', repoPath: 'work/api' }, root);
  assert.equal((await toggleRepoAccess(nested, '素材', 'write')).repos[0].access, 'write');
  assert.deepEqual((await removeRepo(root, '素材')).repos, []);
  assert.ok(fs.existsSync(path.join(child, '.git')));
  assert.ok(!fs.existsSync(path.join(root, '.gitignore')));
});

test('ignored declarations appear as warnings and preserve ignore rules', async (t) => {
  const { root } = fixture(t);
  const file = path.join(root, '.gitignore');
  fs.writeFileSync(file, 'virtual-monorepo/\n');
  const ws = await initWorkspace(root);
  assert.ok(ws.errors.some((e) => e.includes('Ignored by Git')));
  assert.ok(ws.ignoredPaths.includes('virtual-monorepo/repos.json'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'virtual-monorepo/\n');
});

test('repo metadata survives catalog edits and explicit autoMount is the default selection', async (t) => {
  const { root, dir } = fixture(t);
  await initWorkspace(root);
  const file = path.join(dir, 'repos.json');
  const entry = { name: 'api', owner: 'team', autoMount: true, repo: 'org/api', base: 'main' };
  fs.writeFileSync(file, JSON.stringify({ custom: true, repos: [entry, 'web'] }));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ verifyCommand: 'npm test' }));
  const edit = await toggleRepoAccess(root, 'api');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    custom: true,
    repos: [{ ...entry, access: 'read-only' }, 'web'],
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

test('context reads ordered skill sources, documents, maps and commands relative to config.json', async (t) => {
  const { root, dir } = fixture(t);
  await initWorkspace(root);
  for (const name of ['local/search', 'shared/search', 'shared/inspect']) {
    const folder = path.join(root, name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'SKILL.md'), '# Example');
  }
  const doc = path.join(dir, 'Guide.md');
  fs.writeFileSync(doc, 'Search for this phrase.');
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      sources: {
        skillsDirs: ['../local', '../shared'],
        docs: { dirs: ['.'], list: [process.execPath, '-e', 'console.log("index")'] },
        maps: { guide: './Guide.md' },
      },
    })
  );
  const overview = await contextOverview({ cwd: root });
  assert.deepEqual(
    overview.skills.map((s) => s.name),
    ['search', 'inspect']
  );
  assert.equal(overview.skills[0].path, path.join(root, 'local/search/SKILL.md'));
  assert.deepEqual(overview.maps.guide, { path: doc, exists: true });
  const ws = await inspectWorkspace(root);
  assert.deepEqual(listDocs(ws)[0], { kind: 'command', output: 'index' });
  assert.deepEqual(queryDocs(ws, 'PHRASE')[0].matches, [doc]);
  assert.equal(Object.hasOwn(workspaceState(ws), 'config'), false);
});
