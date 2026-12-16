import { assert, mockHost, mount, test } from 'orca/testing';
import * as panel from './panel';
import type { View } from './protocol';

const example = (enabled = true, git = true, branch = 'main'): View => ({
  language: 'en',
  updated: Date.now(),
  workspace: {
    path: '/tmp/demo-ws',
    displayName: 'demo-ws',
    isGitRepo: git,
    branch,
    sha: 'abcdef123456',
    dirty: false,
    isVmoWorkspace: enabled,
    hasVmoDir: enabled,
    vmoDir: enabled ? '/tmp/demo-ws/virtual-monorepo' : null,
    staticSource: 'repos.json',
    gitChanges: enabled ? ['?? virtual-monorepo/repos.json'] : [],
    ignoredPaths: [],
    errors: [],
    declarations: enabled ? [{ name: 'api-svc', path: '', access: 'write' }] : [],
    configSummary: {
      name: 'demo',
      file: 'config.json',
      docs: true,
      skillsDirs: 1,
      maps: [],
    },
    reposDir: '/tmp/demo-ws/repos',
    writableCount: enabled ? 1 : 0,
    mountedCount: enabled ? 2 : 0,
    repos: enabled
      ? [
          {
            name: 'api-svc',
            path: '/tmp/demo-ws/repos/api-svc',
            mounted: true,
            access: 'write',
            writable: true,
            branch: 'feat/demo',
            sha: '1234567890',
            dirty: false,
          },
          {
            name: 'contracts',
            path: '/tmp/demo-ws/repos/contracts',
            mounted: true,
            access: 'read-only',
            writable: false,
            reason: 'read-only',
            branch: 'main',
            sha: 'fedcba9876',
            dirty: false,
          },
          {
            name: 'web-ui',
            path: '/tmp/demo-ws/repos/web-ui',
            mounted: false,
            access: 'write',
            writable: false,
            reason: 'not-mounted',
            branch: null,
            sha: null,
            dirty: null,
            devBranch: 'feat/demo',
          },
        ]
      : [],
  },
  agents: [{ agent: 'codex', state: 'working', title: 'API worker' }],
  workspaces: [{ name: 'parent', path: '/tmp/parent' }],
  runtime: {
    expected: false,
    assignment: null,
    mounts: [],
    assignments: [
      {
        name: 'worker',
        parent: '/tmp/parent',
        child: '/tmp/child',
        runId: 'run1',
        taskId: 'task1',
        dispatchId: 'dispatch1',
        state: 'ready',
        read: ['contracts'],
        write: ['api-svc'],
      },
    ],
    prs: [
      {
        id: 42,
        name: 'api-svc',
        child: '/tmp/child',
        parent: '/tmp/parent',
        dispatchId: 'dispatch1',
        state: 'rejected',
        rejection: 'Missing changelog',
      },
    ],
  },
});

test('edits the workspace catalog and displays assignments and PR origin', async () => {
  let enabled = false;
  let git = false;
  let dynamic = false;
  const edits: unknown[] = [];
  const roots: string[] = [];
  const makeView = () => example(enabled, git, dynamic ? 'release/1' : 'main');
  const host = mockHost({
    requests: {
      'vmo.snapshot': () => makeView(),
      'vmo.workspace.init': () => {
        enabled = true;
        return makeView();
      },
      'vmo.repo.edit': ({ root, change }) => {
        edits.push(change);
        roots.push(root);
        return makeView();
      },
    },
  });

  const view = await mount(panel, { host });
  assert.ok(view.find({ text: 'Regular Workspace' }));
  assert.ok(view.find({ text: /must be in a Git repository/ }));
  assert.ok(!view.find({ text: 'Enable Virtual Monorepo Orchestration' }));
  git = true;
  await view.post('vmo.changed', makeView());

  await view.press({ text: 'Enable Virtual Monorepo Orchestration' });
  assert.ok(view.find({ text: 'VMO workspace' }));
  assert.ok(view.find({ text: 'api-svc' }));
  assert.ok(view.find({ text: 'write' }));
  assert.ok(!view.find({ text: 'contracts' }));
  assert.ok(view.find({ text: /\?\? virtual-monorepo/ }));
  await view.press({ text: 'Add repository' });
  await view.type({ label: 'Repository name' }, 'client');
  await view.type({ label: 'Checkout path (optional)' }, '../client');
  await view.select({ label: 'Access' }, 'read-only');
  await view.press({ text: 'Save' });
  await view.press({ text: 'Edit' });
  await view.type({ label: 'Repository name' }, 'api-v2', { replace: true });
  await view.press({ text: 'Save' });
  await view.press({ text: 'Make read-only' });
  await view.press({ text: 'Remove' });
  assert.deepEqual(JSON.parse(JSON.stringify(edits)), [
    { action: 'add', name: 'client', repoPath: '../client', access: 'read-only' },
    { action: 'edit', name: 'api-v2', previousName: 'api-svc', repoPath: '', access: 'write' },
    { action: 'access', name: 'api-svc', access: 'read-only' },
    { action: 'remove', name: 'api-svc' },
  ]);
  assert.ok(roots.every((r) => r === '/tmp/demo-ws'));
  dynamic = true;
  await view.post('vmo.changed', makeView());
  assert.ok(view.find({ text: 'contracts' }));
  assert.ok(view.find({ text: 'read-only' }));
  await view.press({ text: 'Orchestration' });
  assert.ok(view.find({ text: 'Origin · /tmp/parent' }));
  assert.ok(view.find({ text: 'Origin · /tmp/child' }));
  assert.ok(view.find({ text: 'Reason for rejection · Missing changelog' }));
  assert.ok(view.find({ text: /API worker/ }));
  await view.press({ text: 'Workspace' });
  assert.deepEqual(view.warnings, []);
  assert.deepEqual(view.errors, []);
  await view.unmount();
});

test('main and master search all pages of the declared catalog and keep drafts across language changes', async () => {
  const data = example();
  const ws = data.workspace!;
  ws.declarations = Array.from({ length: 76 }, (_, i) => ({
    name: 'project-' + i,
    access: 'write',
    sourceRepo: (i === 75 ? 'Special' : 'Org') + '/repo-' + i,
    path: 'src/' + i,
  }));
  const host = mockHost({ settings: { language: 'en' }, requests: { 'vmo.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    for (const branch of ['main', 'master']) {
      await view.post('vmo.changed', { ...data, workspace: { ...ws, branch } });
      assert.ok(view.find({ text: 'Repository catalog (76)' }));
      assert.ok(view.find({ text: 'project-0' }));
      assert.ok(!view.find({ text: 'project-75' }));
      assert.ok(!view.find({ text: /Not mounted|writable mounts|Mounted \(/ }));
      await view.press({ text: 'Next' });
      assert.ok(view.find({ text: 'project-8' }));
      await view.type({ label: 'Search repositories' }, 'sPeCiAl');
      assert.ok(view.find({ text: 'project-75' }));
      assert.ok(!view.find({ text: 'project-8' }));
      await view.type({ label: 'Search repositories' }, 'unknown-path', { replace: true });
      assert.ok(view.find({ text: 'No matches.' }));
      await view.type({ label: 'Search repositories' }, 'src/72', { replace: true });
      assert.ok(view.find({ text: 'project-72' }));
    }
    await view.press({ text: 'Edit' });
    await view.type({ label: 'Repository name' }, 'renamed', { replace: true });
    await view.press({ text: '中文' });
    assert.equal(host.data().settings.language, 'zh');
    assert.ok(view.find({ text: '仓库目录 (76)' }));
    assert.ok(view.find({ text: '保存' }));
    assert.ok(JSON.stringify(view.tree()).includes('renamed'));
    await view.post('vmo.changed', { ...data, language: 'zh', workspace: { ...ws, branch: 'master' } });
    await view.press({ text: '取消' });
    assert.ok(view.find({ text: 'project-72' }));
    await view.press({ text: '编排' });
    assert.ok(view.find({ text: /工作中/ }));
    assert.ok(view.find({ text: '已驳回' }));
    assert.ok(view.find({ text: '派发 · dispatch1' }));
    assert.ok(view.find({ text: '驳回原因 · Missing changelog' }));
    await view.press({ text: 'English' });
    assert.equal(host.data().settings.language, 'en');
    assert.ok(view.find({ text: 'Orchestration' }));
    await view.press({ text: 'Workspace' });
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(host.refusals, []);
  } finally {
    await view.unmount();
  }
});

test('development tabs separate live mounts from unmounted and static-only repos on every branch change', async () => {
  const data = example(true, true, 'feature/worker');
  const ws = data.workspace!;
  ws.declarations.push({ name: 'static-svc', path: '', access: 'read-only' });
  const host = mockHost({ requests: { 'vmo.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    for (const branch of ['release/1', 'task/1/demo', 'feature/cart', 'detached']) {
      await view.post('vmo.changed', { ...data, workspace: { ...ws, branch } });
      assert.ok(view.find({ text: 'Mounted (2)' }));
      assert.ok(view.find({ text: 'api-svc' }));
      assert.ok(!view.find({ text: 'static-svc' }));
      assert.ok(!view.find({ text: 'web-ui' }));
      await view.press({ text: 'Other (2)' });
      assert.ok(view.find({ text: 'static-svc' }));
      assert.ok(view.find({ text: 'web-ui' }));
      assert.ok(!view.find({ text: 'contracts' }));
      await view.press({ text: 'Mounted (2)' });
      assert.ok(view.find({ text: 'contracts' }));
      await view.press({ text: 'Other (2)' });
    }
    await view.post('vmo.changed', {
      ...data,
      language: 'zh',
      workspace: { ...ws, branch: 'feature/new', repos: [], mountedCount: 0 },
    });
    assert.ok(view.find({ text: '当前工作区没有挂载子仓库。' }));
    assert.ok(!view.find({ text: 'static-svc' }));
    await view.press({ text: '其他仓库 (2)' });
    assert.ok(view.find({ text: '添加仓库' }));
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('installation, local access and worktree controls distinguish a catalog from a working branch', async () => {
  const data = example();
  data.installs = {
    auto: true,
    alias: { status: 'installed', path: '/tmp/vmo' },
    cli: { status: 'conflict', path: '/tmp/other-cli' },
    skill: { status: 'installed', path: '/tmp/skill' },
    repo: { status: 'missing', path: '/tmp/local-skill' },
  };
  const calls: unknown[] = [];
  const host = mockHost({
    requests: {
      'vmo.snapshot': () => data,
      'vmo.skill.install': ({ root }) => {
        assert.equal(root, data.workspace!.path);
        data.installs!.repo!.status = 'installed';
        return data;
      },
      'vmo.mount': ({ root, change }) => {
        assert.equal(root, data.workspace!.path);
        calls.push(change);
        return data;
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    assert.ok(view.find({ text: /Global skill · installed/ }));
    assert.ok(view.find({ text: /CLI · conflict/ }));
    assert.ok(!view.find({ text: 'Mount (write)' }));
    await view.press({ text: 'Install skill in repo' });
    assert.ok(view.find({ text: /Repo skill · installed/ }));
    data.workspace = example(true, true, 'feature/worker').workspace;
    data.installs.repo!.status = 'outdated';
    await view.post('vmo.changed', data);
    await view.press({ text: 'Update repo skill' });
    await view.press({ text: 'Make read-only' });
    await view.press(view.findAll({ text: 'Unmount' })[0]);
    await view.press({ text: 'Other (1)' });
    await view.press({ text: 'Mount (read-only)' });
    data.language = 'zh';
    await view.post('vmo.changed', data);
    assert.ok(view.find({ text: /路径冲突/ }));
    assert.ok(view.find({ text: /仓内技能 · 已安装/ }));
    await view.press({ text: '挂载（可写）' });
    await view.press({ text: '已挂载 (2)' });
    assert.ok(view.find({ text: '卸载' }));
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      { name: 'api-svc', action: 'access', access: 'read-only' },
      { name: 'api-svc', action: 'unmount' },
      { name: 'web-ui', action: 'mount', access: 'read-only' },
      { name: 'web-ui', action: 'mount', access: 'write' },
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});
