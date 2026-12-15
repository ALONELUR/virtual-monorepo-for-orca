import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { assert, mockHost, mountWorker, test } from 'orca/testing';
import * as main from './worker';
import type { View } from './protocol';

const execFileAsync = promisify(execFile);
const cliBin = fileURLToPath(new URL('../bin/multi-repo-swarm.mjs', import.meta.url));

function initGit(dir: string, branch = 'main') {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', branch], { cwd: dir });
}

test('embedded daemon enables a Git workspace, edits and detects mounted repositories, and serves CLI over Unix socket', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-repo-swarm-worker-'));
  const home = path.join(tmp, 'home');
  const wsDir = path.join(tmp, 'my-workspace');
  const subRepo = path.join(tmp, 'sub-api');
  initGit(wsDir, 'main');
  initGit(subRepo, 'feat/demo');

  const prevHome = process.env.MULTI_REPO_SWARM_HOME;
  process.env.MULTI_REPO_SWARM_HOME = home;
  const host = mockHost({
    settings: { leaseSeconds: 60, associationWindowSeconds: 120 },
  });
  host.respond('workspace.readContext', {
    workspaceId: 'ws-1',
    branch: 'main',
    displayName: 'my-workspace',
    terminals: [],
  });
  host.respond('workspace.list', {
    workspaces: [
      { id: 'ws-1', kind: 'worktree', name: 'my-workspace', path: wsDir, branch: 'main', hostId: 'local' },
    ],
    truncated: false,
  });

  const worker = await mountWorker(main, { host });
  try {
    const before = (await worker.request('swarm.snapshot')) as View;
    assert.equal(before.online, true);
    assert.equal(before.mode, 'embedded');
    assert.equal(before.workspace?.isGitRepo, true);
    assert.equal(before.workspace?.isSwarmWorkspace, false);

    // Enable as Swarm Workspace Git from the panel request
    const root = before.workspace!.path;
    const enabled = await worker.request('swarm.workspace.init', { root });
    assert.equal(enabled.workspace?.isSwarmWorkspace, true);
    assert.equal(enabled.workspace?.dirty, true);
    assert.ok(enabled.workspace?.gitChanges?.includes('?? multi-repo-swarm/config.json'));
    assert.ok(!('config' in enabled.workspace!));
    const file = path.join(root, 'multi-repo-swarm', 'repos.json');
    const readList = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    await worker.request('swarm.repo.edit', {
      root,
      change: { action: 'add', name: 'panel', repoPath: subRepo, access: 'write' },
    });
    assert.equal(readList()[0].access, 'write');
    const changed = await worker.request('swarm.repo.edit', {
      root,
      change: { action: 'access', name: 'panel', access: 'read-only' },
    });
    assert.equal(readList()[0].access, 'read-only');
    assert.equal(changed.workspace?.swarmableCount, 0);
    await worker.request('swarm.repo.edit', { root, change: { action: 'remove', name: 'panel' } });
    assert.deepEqual(readList(), []);
    assert.ok(fs.existsSync(path.join(subRepo, '.git')));
    await assert.rejects(
      worker.request('swarm.repo.edit', { root: subRepo, change: { action: 'add', name: 'wrong' } })
    );
    assert.deepEqual(readList(), []);
    assert.ok(!fs.existsSync(path.join(subRepo, 'multi-repo-swarm')));

    // Register & mount a business sub-repo via CLI
    const env = { PATH: process.env.PATH, HOME: home, MULTI_REPO_SWARM_HOME: home };
    await execFileAsync(process.execPath, [cliBin, 'repo', 'add', 'api', '--path', subRepo, '--json'], {
      cwd: wsDir,
      env,
    });

    const withRepo = (await worker.request('swarm.snapshot')) as View;
    assert.equal(withRepo.workspace?.swarmableCount, 1);
    assert.equal(withRepo.workspace?.repos[0].name, 'api');
    assert.equal(withRepo.workspace?.repos[0].swarmable, true);
    assert.equal(withRepo.workspace?.repos[0].branch, 'feat/demo');

    // Submit a real hold job + report via CLI over Unix socket
    const { stdout: subOut } = await execFileAsync(
      process.execPath,
      [cliBin, 'submit', '--target', 'staging-a', '--hold', '--goal', 'Smoke test embedded worker', '--json'],
      { cwd: wsDir, env }
    );
    const job = JSON.parse(subOut);
    assert.equal(job.state, 'held');
    await execFileAsync(process.execPath, [cliBin, 'lease', job.id, '--release', '--json'], { cwd: wsDir, env });
    host.respond('workspace.list', {
      workspaces: [{ id: 'ws-1', kind: 'folder', name: 'folder', path: tmp, branch: null, hostId: 'local' }],
      truncated: false,
    });
    const plain = await worker.request('swarm.snapshot');
    assert.equal(plain.workspace?.isGitRepo, false);
    await assert.rejects(worker.request('swarm.workspace.init', { root: tmp }));
    assert.ok(!fs.existsSync(path.join(tmp, 'multi-repo-swarm')));
  } finally {
    await worker.deactivate();
    if (prevHome === undefined) delete process.env.MULTI_REPO_SWARM_HOME;
    else process.env.MULTI_REPO_SWARM_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
