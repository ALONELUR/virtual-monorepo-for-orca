import { assert, mockHost, mount, test } from 'orca/testing';
import * as panel from './panel';
import type { View } from './protocol';

const example = (enabled = true, git = true, branch = 'main', dynamic = false): View => ({
  language: 'en',
  online: true,
  mode: 'embedded',
  updated: Date.now(),
  workspace: {
    path: '/tmp/demo-ws',
    displayName: 'demo-ws',
    isGitRepo: git,
    branch,
    sha: 'abcdef123456',
    dirty: false,
    isSwarmWorkspace: enabled,
    hasSwarmDir: enabled,
    swarmDir: enabled ? '/tmp/demo-ws/multi-repo-swarm' : null,
    staticSource: 'repos.json',
    dynamicSource: dynamic ? 'data/release.json' : null,
    gitChanges: enabled ? ['?? multi-repo-swarm/repos.json'] : [],
    ignoredPaths: [],
    errors: [],
    declarations: enabled ? [{ name: 'api-svc', path: '', access: 'write' }] : [],
    configSummary: {
      name: 'demo',
      file: 'config.json',
      reposFrom: null,
      observers: ['deploy'],
      aliases: 2,
      docs: true,
      skillsDirs: 1,
      maps: [],
    },
    level: !enabled ? null : branch.startsWith('release/') ? 'release' : 'main',
    reposDir: '/tmp/demo-ws/repos',
    swarmableCount: enabled ? 1 : 0,
    mountedCount: enabled ? 2 : 0,
    repos: enabled
      ? [
          {
            name: 'api-svc',
            path: '/tmp/demo-ws/repos/api-svc',
            mounted: true,
            access: 'write',
            swarmable: true,
            branch: 'feat/demo',
            sha: '1234567890',
            dirty: false,
          },
          {
            name: 'contracts',
            path: '/tmp/demo-ws/repos/contracts',
            mounted: true,
            access: 'read-only',
            swarmable: false,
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
            swarmable: false,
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
  snapshot: {
    seq: 3,
    leases: [{ resource: 'staging/lane-a', owner: 'J12345678', expires: Date.now() + 60000 }],
    jobs: [
      {
        id: 'J12345678',
        state: 'held',
        actor: 'sess-1',
        cwd: '/tmp/demo-ws',
        goal: 'Verify UTF-8 report rendering and staging checkout',
        target: 'staging/lane-a',
        warnings: ['Prior receipt unconfirmed'],
      },
    ],
    reports: [
      {
        seq: 2,
        job: 'J12345678',
        actor: 'sess-1',
        run: '',
        kind: 'result',
        summary: '\u5217\u8868\u6b63\u5e38',
        extra: '{"missing":["browser-build"]}',
        late: true,
      },
    ],
    modules: [
      {
        module: 'web-ui',
        type: 'web',
        task: 'staging-job',
        status: 'succeeded',
        commit: 'abcdef123456',
        lane: 'staging/lane-a',
        missing: '["browser-build"]',
      },
    ],
    timeline: [
      {
        seq: 3,
        at: Date.now(),
        kind: 'report',
        actor: 'sess-1',
        detail: '\u5217\u8868\u6b63\u5e38',
        possible: 'Inferred · J123456',
        late: true,
      },
    ],
  },
});

test('shows workspace Git opt-in toggle and mounted swarmable sub-repos across all 4 tabs', async () => {
  let enabled = false;
  let git = false;
  let dynamic = false;
  const edits: unknown[] = [];
  const roots: string[] = [];
  const makeView = () => example(enabled, git, dynamic ? 'release/1' : 'main', dynamic);
  const host = mockHost({
    requests: {
      'swarm.snapshot': () => makeView(),
      'swarm.workspace.init': () => {
        enabled = true;
        return makeView();
      },
      'swarm.repo.edit': ({ root, change }) => {
        edits.push(change);
        roots.push(root);
        return makeView();
      },
    },
  });

  const view = await mount(panel, { host });
  assert.ok(view.find({ text: 'Regular Workspace' }));
  assert.ok(view.find({ text: /must be in a Git repository/ }));
  assert.ok(!view.find({ text: 'Enable Multi-Repo Swarm' }));
  git = true;
  await view.post('swarm.changed', makeView());

  // Opt-in the workspace as a Swarm Workspace Git
  await view.press({ text: 'Enable Multi-Repo Swarm' });
  assert.ok(view.find({ text: /Swarm Workspace · main/ }));
  assert.ok(view.find({ text: 'api-svc' }));
  assert.ok(view.find({ text: 'write' }));
  assert.ok(!view.find({ text: 'contracts' }));
  assert.ok(view.find({ text: /\?\? multi-repo-swarm/ }));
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
  await view.post('swarm.changed', makeView());
  assert.ok(view.find({ text: /data\/release.json/ }));
  assert.ok(!view.find({ text: 'Remove' }));
  assert.ok(view.find({ text: 'contracts' }));
  assert.ok(view.find({ text: 'read-only' }));
  assert.ok(view.find({ text: 'No agent writes' }));
  assert.ok(view.find({ text: /feat\/demo · 12345678 · clean/ }));
  assert.ok(!view.find({ text: 'web-ui' }));
  await view.press({ text: 'Other (1)' });
  assert.ok(view.find({ text: 'web-ui' }));
  assert.ok(!view.find({ text: 'api-svc' }));
  assert.ok(!view.find({ text: 'Remove' }));
  await view.press({ text: 'Edit static fallback' });
  assert.ok(view.find({ text: 'Remove' }));
  assert.ok(!view.find({ text: 'web-ui' }));
  assert.ok(view.find({ text: /\u5217\u8868\u6b63\u5e38/ }));

  await view.press({ text: 'Swarm' });
  assert.ok(view.find({ text: /API worker/ }));
  assert.ok(view.find({ text: /Prior receipt unconfirmed/ }));

  await view.press({ text: 'Lanes' });
  assert.ok(view.find({ text: /staging\/lane-a/ }));
  assert.ok(view.find({ text: /browser-build/ }));

  await view.press({ text: 'Timeline' });
  assert.ok(view.find({ text: /late/ }));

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
  const host = mockHost({ settings: { language: 'en' }, requests: { 'swarm.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    for (const branch of ['main', 'master']) {
      await view.post('swarm.changed', { ...data, workspace: { ...ws, branch } });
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
    await view.post('swarm.changed', { ...data, language: 'zh', workspace: { ...ws, branch: 'master' } });
    await view.press({ text: '取消' });
    assert.ok(view.find({ text: 'project-72' }));
    await view.press({ text: '协作' });
    assert.ok(view.find({ text: '工作中' }));
    assert.ok(view.find({ text: '上次回执未确认' }));
    await view.press({ text: '测试环境' });
    assert.ok(view.find({ text: '部署观测' }));
    await view.press({ text: '时间线' });
    assert.ok(view.find({ text: /推测关联/ }));
    await view.press({ text: 'English' });
    assert.equal(host.data().settings.language, 'en');
    assert.ok(view.find({ text: 'Timeline' }));
    await view.press({ text: 'Workspace' });
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(host.refusals, []);
  } finally {
    await view.unmount();
  }
});

test('development tabs separate live mounts from unmounted and static-only repos on every branch change', async () => {
  const data = example(true, true, 'release/1', true);
  const ws = data.workspace!;
  ws.declarations.push({ name: 'static-svc', path: '', access: 'read-only' });
  const host = mockHost({ requests: { 'swarm.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    for (const branch of ['release/1', 'task/1/demo', 'feature/cart', 'detached']) {
      await view.post('swarm.changed', { ...data, workspace: { ...ws, branch } });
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
    await view.post('swarm.changed', {
      ...data,
      language: 'zh',
      workspace: { ...ws, branch: 'feature/new', repos: [], mountedCount: 0 },
    });
    assert.ok(view.find({ text: '当前工作区没有挂载子仓库。' }));
    assert.ok(!view.find({ text: 'static-svc' }));
    await view.press({ text: '其他仓库 (2)' });
    assert.ok(view.find({ text: '编辑静态备用清单' }));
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
    cli: { status: 'conflict', path: '/tmp/other-cli' },
    skill: { status: 'installed', path: '/tmp/skill' },
    repo: { status: 'missing', path: '/tmp/local-skill' },
  };
  const calls: unknown[] = [];
  const host = mockHost({
    requests: {
      'swarm.snapshot': () => data,
      'swarm.skill.install': ({ root }) => {
        assert.equal(root, data.workspace!.path);
        data.installs!.repo!.status = 'installed';
        return data;
      },
      'swarm.mount': ({ root, change }) => {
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
    data.workspace = example(true, true, 'release/2', true).workspace;
    data.installs.repo!.status = 'outdated';
    await view.post('swarm.changed', data);
    await view.press({ text: 'Update repo skill' });
    await view.press({ text: 'Make read-only' });
    await view.press(view.findAll({ text: 'Unmount' })[0]);
    await view.press({ text: 'Other (1)' });
    await view.press({ text: 'Mount (read-only)' });
    data.language = 'zh';
    await view.post('swarm.changed', data);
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
