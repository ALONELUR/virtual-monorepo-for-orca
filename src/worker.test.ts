import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { rejects } from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { assert, mockHost, mountWorker, test } from 'orca/testing';
import * as plugin from './worker';
import { registerHooks } from './hooks';
import type { View } from './protocol';

test('worker only installs the selected Skill after enabling the focused workspace', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-skill-')));
  const original = { HOME: process.env.HOME, VMONO_HOME: process.env.VMONO_HOME };
  try {
    for (const scope of ['repo', 'global'] as const) {
      const home = path.join(dir, scope);
      const root = path.join(home, 'team');
      fs.mkdirSync(root, { recursive: true });
      process.env.HOME = home;
      process.env.VMONO_HOME = path.join(home, 'state');
      assert.equal(os.homedir(), home);
      execFileSync('git', ['init', '-q', '-b', 'main', root]);
      const host = mockHost({ settings: { autoInstallSkill: true } });
      host.respond('workspace.list', {
        workspaces: [
          { id: 'ws', name: 'team', path: root, kind: 'worktree', branch: 'main', hostId: 'local' },
        ],
        truncated: false,
      });
      host.respond('workspace.readContext', {
        workspaceId: 'ws',
        displayName: 'team',
        branch: 'main',
        terminals: [],
      });
      host.respond('agents.list', { agents: [] });
      const worker = await mountWorker(plugin, { host });
      try {
        const fresh = await worker.request('vmono.snapshot');
        assert.deepEqual(Object.keys(fresh.installs!).sort(), ['auto', 'cli', 'skill']);
        assert.equal(fresh.installs?.cli.status, 'installed');
        assert.equal(fresh.installs?.cli.path, path.join(home, '.local', 'bin', 'vmono'));
        assert.equal(fresh.installs?.skill.status, 'missing');
        await rejects(worker.request('vmono.skill.install', { root, scope }), /Enable Virtual Monorepo/);
        const enabled = await worker.request('vmono.workspace.init', { root });
        assert.equal(enabled.workspace?.isVmonoWorkspace, true);
        assert.equal(enabled.workspace?.hasVmonoDir, true);
        assert.equal(enabled.workspace?.vmonoDir, path.join(root, '.vmono'));
        assert.equal(enabled.installs?.repo?.status, 'missing');
        assert.equal(enabled.installs?.skill.status, 'missing');
        await rejects(
          worker.request('vmono.skill.install', { root: dir, scope }),
          /Focused repository changed/
        );
        await worker.request('vmono.skill.install', { root, scope });
        const again = await worker.request('vmono.skill.install', {
          root,
          scope: scope === 'global' ? 'repo' : 'global',
        });
        assert.equal(again.installs?.skill.status, scope === 'global' ? 'installed' : 'missing');
        assert.equal(again.installs?.repo?.status, scope === 'repo' ? 'installed' : 'missing');
        const removed = await worker.request('vmono.installation.remove', { kind: 'skill' });
        assert.equal(removed.installs?.skill.status, 'missing');
        assert.equal(removed.installs?.repo?.status, scope === 'repo' ? 'installed' : 'missing');
        assert.equal(removed.installs?.cli.status, 'installed');
        assert.equal(removed.installs?.auto, true);
      } finally {
        await worker.deactivate();
      }
    }
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uses the focused group member for worktrees and edits, and rejects stale focus responses', async () => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-worker-focus-')));
  const previousHome = process.env.VMONO_HOME;
  process.env.VMONO_HOME = path.join(sandbox, 'state');
  const root = path.join(sandbox, 'team');
  const group = path.join(sandbox, 'group');
  const child = path.join(group, 'team');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd,
      env: { ...process.env, HOME: sandbox, GIT_CONFIG_NOSYSTEM: '1' },
      stdio: 'pipe',
    });
  const host = mockHost({ settings: { autoInstallSkill: false } });
  const rows = [
    {
      id: 'main',
      name: 'Team',
      path: root,
      kind: 'worktree',
      branch: 'main',
      hostId: 'local',
      projectId: 'team',
    },
    {
      id: 'child',
      name: 'Sidebar title',
      path: group,
      kind: 'folder',
      branch: 'task',
      hostId: null,
      projectId: 'team',
    },
  ];
  const ctx = (index: number) => ({
    workspaceId: rows[index].id,
    displayName: rows[index].name,
    branch: rows[index].branch,
    terminals: [],
  });
  const independent = path.join(sandbox, 'other-clone');
  host.respond('workspace.list', {
    workspaces: [...rows, { ...rows[0], id: 'other-clone', path: independent }],
    truncated: false,
  });
  host.respond('workspace.readContext', ctx(1));
  let worker: Awaited<ReturnType<typeof mountWorker>> | undefined;
  try {
    git(sandbox, 'init', '-b', 'main', root);
    fs.mkdirSync(path.join(root, '.vmono'));
    fs.writeFileSync(path.join(root, '.vmono', 'repos.json'), '[]');
    git(root, 'add', '.');
    git(root, 'commit', '-m', 'fixture');
    git(sandbox, 'clone', root, independent);
    fs.mkdirSync(group);
    git(root, 'worktree', 'add', '-b', 'task', child);
    const freshPath = path.join(sandbox, 'manual-update');
    fs.writeFileSync(
      path.join(group, '.orca-task-folder.json'),
      JSON.stringify({
        taskRootPath: group,
        members: [{ kind: 'git', relativePath: 'team', checkoutPath: child }],
      })
    );
    worker = await mountWorker(plugin, { host });
    const first = await worker.request('vmono.snapshot');
    assert.equal(first.workspace?.path, child);
    assert.equal(first.workspace?.displayName, 'Sidebar title');
    assert.deepEqual(
      first.worktrees?.filter((w) => w.current).map((w) => w.path),
      [child]
    );
    assert.deepEqual(first.workspaces, [{ name: 'Team', path: root }, { name: 'Sidebar title', path: child }]);
    await rejects(
      worker.request('vmono.repo.edit', { root: group, change: { action: 'add', name: 'api' } }),
      /Focused repository changed/
    );
    await rejects(
      worker.request('vmono.pr', { root: group, action: 'diff', id: 1 }),
      /Focused repository changed/
    );
    const edited = await worker.request('vmono.repo.edit', {
      root: child,
      change: { action: 'add', name: 'api' },
    });
    assert.deepEqual(
      edited.workspace?.declarations.map((repo) => repo.name),
      ['api']
    );
    assert.equal(fs.readFileSync(path.join(root, '.vmono', 'repos.json'), 'utf8'), '[]');

    async function focus(index: number) {
      const before = worker!.posts.length;
      host.respond('workspace.readContext', ctx(index));
      let eventError: unknown;
      void worker!.emit('workspace.changed', { context: ctx(index) }).catch((error) => {
        eventError = error;
      });
      for (let count = 0; count < 100; count++) {
        if (eventError) throw eventError;
        const next = worker!.posts.slice(before).find((post) => post.event === 'vmono.changed');
        if (next) return next.payload as View;
        await delay(10);
      }
      throw new Error('Missing focus update');
    }

    assert.equal((await focus(0)).workspace?.path, root);
    fs.writeFileSync(path.join(child, '.vmono', 'repos.json'), '["outside"]');
    const cached = await focus(1);
    assert.deepEqual(
      cached.workspace?.declarations.map((repo) => repo.name),
      ['api']
    );
    git(root, 'worktree', 'add', '-b', 'manual-update', freshPath);
    const refreshed = await worker.request('vmono.snapshot');
    assert.deepEqual(
      refreshed.workspace?.declarations.map((repo) => repo.name),
      ['outside']
    );
    assert.equal(
      refreshed.worktrees?.some((entry) => entry.path === freshPath),
      true
    );

    let release: (value: ReturnType<typeof ctx>) => void = () => {};
    let signalStarted: () => void = () => {};
    const oldFocus = new Promise<ReturnType<typeof ctx>>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    host.respond('workspace.readContext', () => {
      signalStarted();
      return oldFocus;
    });
    const delayed = worker.request('vmono.snapshot');
    await Promise.race([
      started,
      delay(1000).then(() => {
        throw new Error('Snapshot did not start');
      }),
    ]);
    const before = worker.posts.length;
    try {
      assert.equal((await focus(0)).workspace?.path, root);
    } finally {
      release(ctx(1));
    }
    assert.equal((await delayed).workspace?.path, root);
    assert.deepEqual(
      worker.posts.slice(before).map((post) => (post.payload as View).workspace?.path),
      [root]
    );
  } finally {
    await worker?.deactivate();
    if (previousHome === undefined) delete process.env.VMONO_HOME;
    else process.env.VMONO_HOME = previousHome;
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('scopes launch and cleanup to the target local workspace', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-worker-'));
  const sandbox = fs.realpathSync(temp);
  const root = path.join(sandbox, 'child');
  const other = path.join(sandbox, 'ordinary');
  for (const dir of [other, path.join(root, '.git'), path.join(root, '.vmono')])
    fs.mkdirSync(dir, { recursive: true });
  const removals: string[] = [];
  const host = mockHost({ settings: { autoInstallSkill: true } });
  host.respond('workspace.list', {
    workspaces: [root, other].map((p, i) => ({
      id: 'ws' + i,
      kind: 'worktree',
      name: path.basename(p),
      path: p,
      branch: 'work',
      hostId: 'local',
    })),
    truncated: false,
  });
  host.respond('workspace.readContext', {
    workspaceId: 'ws1',
    displayName: 'ordinary',
    branch: 'work',
    terminals: [{ id: 'other' }],
  });
  host.respond('terminal.list', { terminals: [{ id: 'restored' }], truncated: false });
  const worker = await mountWorker(
    {
      default(api) {
        registerHooks(
          api,
          async () => ({
            async removed(dir) {
              removals.push(dir);
            },
          }),
          () => {}
        );
      },
    },
    { host }
  );
  try {
    const launch = {
      agent: 'claude',
      workspaceId: 'project::' + root,
      workspaceKind: 'worktree' as const,
      terminalId: 'child-term',
      command: 'claude',
      env: { PATH: '/usr/bin', KEEP: 'one' },
    };
    const started = await worker.hooks.fire('agent.launch.before', launch);
    assert.equal(started.kind, 'continue');
    if (started.kind === 'continue') {
      assert.equal(started.event.env.KEEP, 'one');
      assert.equal(started.event.env.VMONO_WORKSPACE_ROOT, root);
      assert.ok(!('VMONO_WRITE_REPOS' in started.event.env));
      assert.ok(!('VMONO_READONLY_REPOS' in started.event.env));
      assert.ok(started.event.env.PATH.endsWith(path.delimiter + '/usr/bin'));
    }
    const ordinary = await worker.hooks.fire('agent.launch.before', {
      ...launch, workspaceId: 'ws1', terminalId: 'other',
    });
    assert.ok(ordinary.kind === 'continue');
    assert.deepEqual(ordinary.event.env, launch.env);
    const byTerminal = await worker.hooks.fire('agent.launch.before', {
      ...launch, workspaceId: null, terminalId: 'restored',
    });
    assert.ok(byTerminal.kind === 'continue');
    assert.equal(byTerminal.event.env.VMONO_WORKSPACE_ROOT, root);
    await worker.emit('workspace.removed', { workspaceId: 'ws0', kind: 'worktree', path: root });
    assert.deepEqual(removals, [root]);
    assert.deepEqual(worker.refusals, []);
    assert.deepEqual(worker.logs, []);
  } finally {
    await worker.deactivate();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('uninstalling CLI disables auto-install and refresh leaves manually installed links alone', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-uninstall-worker-')));
  const original = process.env.HOME;
  process.env.HOME = home;
  assert.equal(os.homedir(), home);
  const host = mockHost({ settings: { autoInstallSkill: false } });
  host.respond('workspace.list', { workspaces: [], truncated: false });
  host.respond('workspace.readContext', null);
  const { userInstall } = await import('../lib/install.mjs');
  const { cli, skill } = userInstall({ write: true });
  const worker = await mountWorker({
    ...plugin,
    default(orca) {
      plugin.default(orca);
      orca.panels.handle('test.autoInstall', async (value) => {
        await orca.settings.set('autoInstallSkill', value === true);
        return null;
      });
    },
  }, { host });
  try {
    assert.equal((await worker.request('vmono.snapshot')).installs?.cli.status, 'installed');
    await worker.request('test.autoInstall', true);
    assert.equal((await worker.request('vmono.snapshot')).installs?.auto, true);
    await worker.request('test.autoInstall', false);
    assert.equal((await worker.request('vmono.snapshot')).installs?.cli.status, 'missing');
    assert.ok(fs.lstatSync(skill.path).isSymbolicLink());

    await worker.request('test.autoInstall', true);
    assert.equal((await worker.request('vmono.snapshot')).installs?.cli.status, 'installed');
    const [removed] = await Promise.all([
      worker.request('vmono.installation.remove', { kind: 'cli' }),
      worker.request('vmono.snapshot'),
    ]);
    assert.equal(removed.installs?.cli.status, 'missing');
    assert.equal(host.data().settings.autoInstallSkill, false);
    assert.ok(!fs.lstatSync(cli.path, { throwIfNoEntry: false }));
    assert.equal((await worker.request('vmono.snapshot')).installs?.cli.status, 'missing');
    const updated = await worker.request('vmono.installation.remove', { kind: 'skill' });
    assert.equal(updated.installs?.skill.status, 'missing');
    assert.ok(!fs.lstatSync(skill.path, { throwIfNoEntry: false }));
    fs.writeFileSync(cli.path, 'user command');
    await rejects(worker.request('vmono.installation.remove', { kind: 'cli' }), /Could not uninstall/);
    await worker.request('test.autoInstall', true);
    assert.equal((await worker.request('vmono.snapshot')).installs?.cli.status, 'conflict');
    await worker.request('test.autoInstall', false);
    assert.equal((await worker.request('vmono.snapshot')).installs?.cli.status, 'conflict');
    assert.equal(fs.readFileSync(cli.path, 'utf8'), 'user command');
  } finally {
    await worker.deactivate();
    if (original === undefined) delete process.env.HOME;
    else process.env.HOME = original;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
