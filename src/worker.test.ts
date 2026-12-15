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

  const prevUser = process.env.HOME;
  process.env.HOME = home;
  const prevHome = process.env.MULTI_REPO_SWARM_HOME;
  process.env.MULTI_REPO_SWARM_HOME = home;
  const host = mockHost({
    settings: { language: 'zh', leaseSeconds: 60, associationWindowSeconds: 120 },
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

  let setAuto!: (on: boolean) => Promise<void>;
  let changeLanguage!: (language: string) => Promise<void>;
  const worker = await mountWorker(
    {
      default(api) {
        setAuto = (on) => api.settings.set('autoInstallSkill', on);
        changeLanguage = (language) => api.settings.set('language', language);
        main.default(api);
      },
      deactivate: main.deactivate,
    },
    { host }
  );
  try {
    const before = (await worker.request('swarm.snapshot')) as View;
    assert.equal(before.online, true);
    assert.equal(before.installs?.skill.status, 'installed');
    assert.equal(before.installs?.cli.status, 'installed');
    const bin = path.join(home, '.local/bin/multi-repo-swarm');
    assert.equal(fs.realpathSync(bin), cliBin);
    await setAuto(false);
    const off = await worker.request('swarm.snapshot');
    assert.equal(off.installs?.auto, false);
    fs.unlinkSync(bin);
    assert.equal((await worker.request('swarm.snapshot')).installs?.cli.status, 'missing');
    await setAuto(true);
    for (let i = 0; i < 60 && !fs.existsSync(bin); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(fs.realpathSync(bin), cliBin);
    assert.equal(before.installs?.repo?.status, 'missing');
    assert.equal(before.language, 'zh');
    assert.ok(JSON.stringify(host.callsOf('statusBar.update')).includes('协作'));
    await changeLanguage('en');
    for (let i = 0; i < 60 && (worker.posts.at(-1)?.payload as View)?.language !== 'en'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal((worker.posts.at(-1)?.payload as View)?.language, 'en');
    assert.ok(JSON.stringify(host.callsOf('statusBar.update')).includes('Swarm: idle'));
    assert.equal(before.mode, 'embedded');
    assert.equal(before.workspace?.isGitRepo, true);
    assert.equal(before.workspace?.isSwarmWorkspace, false);

    // Enable as Swarm Workspace Git from the panel request
    const root = before.workspace!.path;
    await assert.rejects(worker.request('swarm.skill.install', { root: subRepo }), /Focused/);
    const installed = await worker.request('swarm.skill.install', { root });
    assert.equal(installed.installs?.repo?.status, 'installed');
    assert.ok(fs.lstatSync(installed.installs!.repo!.path).isFile());
    fs.appendFileSync(installed.installs!.repo!.path, 'outdated');
    assert.equal((await worker.request('swarm.snapshot')).installs?.repo?.status, 'outdated');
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

    await assert.rejects(
      worker.request('swarm.mount', { root, change: { name: 'api', action: 'unmount' } }),
      /working branch/
    );
    execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/release/1'], { cwd: root });
    const link = path.join(root, 'repos', 'library');
    fs.mkdirSync(path.dirname(link));
    fs.symlinkSync(subRepo, link);
    const access = await worker.request('swarm.mount', {
      root,
      change: { name: 'library', action: 'access', access: 'write' },
    });
    assert.equal(access.workspace?.swarmableCount, 2);
    fs.writeFileSync(path.join(subRepo, 'dirty'), 'test');
    const unsafe = { name: 'library', action: 'unmount' as const, force: true };
    await assert.rejects(worker.request('swarm.mount', { root, change: unsafe }), /Uncommitted/);
    fs.unlinkSync(path.join(subRepo, 'dirty'));
    await worker.request('swarm.mount', { root, change: unsafe });
    assert.ok(!fs.existsSync(link));
    assert.ok(fs.existsSync(subRepo));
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
    if (prevUser === undefined) delete process.env.HOME;
    else process.env.HOME = prevUser;
    assert.ok(fs.existsSync(path.join(home, '.local/bin/multi-repo-swarm')));
    if (prevHome === undefined) delete process.env.MULTI_REPO_SWARM_HOME;
    else process.env.MULTI_REPO_SWARM_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
