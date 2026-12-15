import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initWorkspace, inspectWorkspace, registerRepo, removeRepo, toggleRepoAccess } from '../lib/workspace.mjs';

const bin = fileURLToPath(new URL('../bin/multi-repo-swarm.mjs', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd();
const init = (dir, branch = 'main') => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
};
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-work-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'multi-repo-swarm');
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [bin, '--json', ...args], {
        cwd: root,
        encoding: 'utf8',
        stdio: 'pipe',
        env: { PATH: process.env.PATH, HOME: root, MULTI_REPO_SWARM_HOME: path.join(root, 'runtime') },
      })
    );
  return { root, dir, cli };
}

test('a folder with a matching directory cannot activate, execute its observer or receive edits', async (t) => {
  const { root, dir, cli } = fixture(t);
  fs.mkdirSync(dir);
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ observers: { default: { command: [process.execPath, '-e', 'process.exit(1)'] } } })
  );
  const ws = await inspectWorkspace(root);
  assert.equal(ws.hasSwarmDir, true);
  assert.equal(ws.isGitRepo, false);
  assert.equal(ws.isSwarmWorkspace, false);
  assert.equal(cli('workspace').isSwarmWorkspace, false);
  assert.throws(() => cli('unknown', 'action'), /Multi-Repo Swarm CLI/);
  assert.ok(!fs.existsSync(path.join(root, 'runtime')));
  assert.deepEqual(cli('observe', '--module', 'api').modules[0].missing, ['observer-not-configured']);
  for (const args of [['init'], ['repo', 'add', 'api'], ['repo', 'rm', 'api'], ['repo', 'toggle', 'api']])
    assert.throws(() => cli(...args), /requires a Git repository/);
  await assert.rejects(initWorkspace(root), /Git repository/);
  assert.deepEqual(fs.readdirSync(dir), ['config.json']);
});

test('nested invocation writes at Git root; changes stay unstaged and removal preserves checkouts', async (t) => {
  const { root, dir, cli } = fixture(t);
  init(root);
  const nested = path.join(root, 'src', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  assert.equal(cli('workspace').isSwarmWorkspace, false);
  const enabled = cli('init', '--path', nested, '--name', '\u9879\u76ee');
  assert.equal(enabled.path, root);
  assert.equal(enabled.displayName, '\u9879\u76ee');
  assert.equal(enabled.dirty, true);
  assert.deepEqual(enabled.gitChanges, ['?? multi-repo-swarm/config.json', '?? multi-repo-swarm/repos.json']);
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '');
  assert.ok(!fs.existsSync(path.join(root, '.gitignore')));
  // Set an index baseline in this disposable repository to inspect unstaged diffs.
  git(root, 'add', 'multi-repo-swarm');
  const file = path.join(dir, 'repos.json');
  const child = path.join(root, 'checkouts', 'api');
  init(child, 'feature/sample');
  const state = cli('repo', 'add', 'api', '--path', 'checkouts/api');
  assert.equal(state.swarmableCount, 1);
  assert.equal(state.repos[0].branch, 'feature/sample');
  assert.deepEqual(state.gitChanges, ['A  multi-repo-swarm/config.json', 'AM multi-repo-swarm/repos.json']);
  assert.match(git(root, 'diff', '--', 'multi-repo-swarm/repos.json'), /checkouts\/api/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), [{ name: 'api', path: 'checkouts/api', access: 'write' }]);
  const toggled = cli('repo', 'toggle', 'api', '--path', nested);
  assert.equal(toggled.repos[0].access, 'read-only');
  assert.equal(toggled.repos[0].path, child);
  assert.equal(toggled.declarations[0].path, 'checkouts/api');
  assert.equal(cli('repo', 'list').swarmableCount, 0);
  assert.equal(cli('repo', 'access', 'api', '--access', 'write').repos[0].access, 'write');
  assert.equal(cli('repo', 'edit', 'api', '--path', 'other').repos[0].mounted, false);
  assert.equal(cli('repo', 'rm', 'api').repos.length, 0);
  assert.ok(fs.existsSync(path.join(child, '.git')));
  assert.equal(git(root, 'rev-list', '--all', '--count'), '0');
  assert.ok(!fs.existsSync(path.join(nested, 'multi-repo-swarm')));
});

test('ignored files are visible as warnings, with no edits to ignore rules', async (t) => {
  const { root, cli } = fixture(t);
  init(root);
  const file = path.join(root, '.gitignore');
  fs.writeFileSync(file, 'multi-repo-swarm/\n');
  const ws = cli('init');
  assert.ok(ws.errors.some((e) => e.includes('Ignored by Git')));
  assert.ok(ws.ignoredPaths.includes('multi-repo-swarm/repos.json'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'multi-repo-swarm/\n');
});

test('dynamic releases take precedence, edits preserve YAML and metadata in the JSON fallback', async (t) => {
  const { root, dir, cli } = fixture(t);
  init(root, 'task/v1/search');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'config.yaml'), 'reposFrom: releases/{release}/release.json\n');
  const yaml = '# shared notes\nrepos:\n  - name: api\n    owner: team\n    access: write\ncustom: true\n';
  fs.writeFileSync(path.join(dir, 'repos.yaml'), yaml);
  const live = path.join(root, 'releases', 'v1', 'release.json');
  fs.mkdirSync(path.dirname(live), { recursive: true });
  const upstream = JSON.stringify({ repos: ['dynamic'] });
  fs.writeFileSync(live, upstream);
  const ws = await initWorkspace(root);
  assert.equal(ws.staticSource, 'repos.yaml');
  assert.equal(ws.dynamicSource, 'releases/v1/release.json');
  assert.equal(ws.repos[0].name, 'dynamic');
  assert.equal(fs.existsSync(path.join(dir, 'config.json')), false);
  const edit = await toggleRepoAccess(root, 'api');
  assert.equal(edit.declarations[0].access, 'read-only');
  assert.equal(edit.repos[0].name, 'dynamic');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'repos.json'))), {
    repos: [{ name: 'api', owner: 'team', access: 'read-only' }],
    custom: true,
  });
  assert.equal(fs.readFileSync(path.join(dir, 'repos.yaml'), 'utf8'), yaml);
  assert.equal(fs.readFileSync(live, 'utf8'), upstream);
  fs.unlinkSync(live);
  assert.equal(cli('workspace').repos[0].access, 'read-only');
  await registerRepo(root, { name: '\u7d20\u6750' });
  assert.equal(cli('repo', 'list').declarations[1].name, '\u7d20\u6750');
  await removeRepo(root, 'api');
  assert.equal(cli('repo', 'list').declarations.length, 1);
});

test('invalid files, links and duplicate declarations cannot overwrite existing work', async (t) => {
  const { root, dir } = fixture(t);
  init(root);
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

test('example context and observer work from a Git checkout without a global registry', (t) => {
  const { root, dir, cli } = fixture(t);
  init(root);
  fs.cpSync(fileURLToPath(new URL('../examples/multi-repo-swarm', import.meta.url)), dir, { recursive: true });
  assert.ok(cli('context', 'overview').isSwarmWorkspace);
  assert.ok(!Object.hasOwn(cli('workspace'), 'config'));
  assert.deepEqual(
    cli('observe', '--module', 'api,web', '--module', 'api').modules.map((r) => r.module),
    ['api', 'web']
  );
  assert.equal(cli('plan', '--hold', '--target', 'staging_a').resources[0], 'cloud/staging/staging-a');
  assert.ok(!fs.existsSync(path.join(root, 'runtime')));
});

test('context uses the first configured source per skill name and keeps unique skills', (t) => {
  const { root, dir, cli } = fixture(t);
  init(root);
  cli('init');
  for (const skill of ['local/search', 'shared/search', 'shared/inspect']) {
    const folder = path.join(root, skill);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'SKILL.md'), '# Example');
  }
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ sources: { skillsDirs: ['../local', '../shared'] } })
  );
  const result = cli('context', 'overview');
  assert.deepEqual(
    result.skills.map((s) => s.name),
    ['search', 'inspect']
  );
  assert.equal(result.skills[0].path, path.join(root, 'local/search/SKILL.md'));
  assert.deepEqual(cli('context', 'skills').skills, result.skills);
});
