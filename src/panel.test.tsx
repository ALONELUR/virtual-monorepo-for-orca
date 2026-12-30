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
    isVmonoWorkspace: enabled,
    hasVmonoDir: enabled,
    vmonoDir: enabled ? '/tmp/demo-ws/.vmono' : null,
    staticSource: 'repos.json',
    gitChanges: enabled ? ['?? .vmono/repos.json'] : [],
    ignoredPaths: [],
    errors: [],
    declarations: enabled ? [{ name: 'api-svc', path: '' }] : [],
    configSummary: {
      name: 'demo',
      file: 'config.json',
    },
    reposDir: '/tmp/demo-ws/repos',
    mountedCount: enabled ? 2 : 0,
    repos: enabled
      ? [
          {
            name: 'api-svc',
            path: '/tmp/demo-ws/repos/api-svc',
            mounted: true,
            branch: 'feat/demo',
            sha: '1234567890',
            dirty: false,
          },
          {
            name: 'contracts',
            path: '/tmp/demo-ws/repos/contracts',
            mounted: true,
            branch: 'main',
            sha: 'fedcba9876',
            dirty: false,
          },
          {
            name: 'web-ui',
            path: '/tmp/demo-ws/repos/web-ui',
            mounted: false,
            reason: 'not-mounted',
            branch: null,
            sha: null,
            dirty: null,
            devBranch: 'feat/demo',
          },
        ]
      : [],
  },
  workspaces: [],
});

test('edits the workspace catalog', async () => {
  let enabled = false;
  let git = false;
  let dynamic = false;
  const edits: unknown[] = [];
  const roots: string[] = [];
  const makeView = () => example(enabled, git, dynamic ? 'release/1' : 'main');
  const host = mockHost({
    requests: {
      'vmono.snapshot': () => makeView(),
      'vmono.workspace.init': () => {
        enabled = true;
        return makeView();
      },
      'vmono.repo.edit': ({ root, change }) => {
        edits.push(change);
        roots.push(root);
        return makeView();
      },
    },
  });

  const view = await mount(panel, { host });
  assert.ok(view.find({ text: 'Regular Workspace' }));
  assert.ok(view.find({ text: /must be in a Git repository/ }));
  assert.ok(!view.find({ text: 'Enable Virtual Monorepo' }));
  git = true;
  await view.post('vmono.changed', makeView());

  await view.press({ text: 'Enable Virtual Monorepo' });
  assert.ok(view.find({ text: 'Virtual Monorepo workspace' }));
  assert.ok(view.find({ text: 'api-svc' }));
  assert.ok(!view.find({ text: 'write' }));
  assert.ok(!view.find({ text: 'contracts' }));
  assert.ok(view.find({ text: /\?\? \.vmono\/repos\.json/ }));
  await view.press({ label: 'Add repository' });
  await view.type({ label: 'Repository name' }, 'client');
  await view.type({ label: 'Checkout path (optional)' }, '../client');
  assert.ok(!view.find({ label: 'Access' }));
  await view.press({ text: 'Save' });
  await view.press({ label: 'Edit · api-svc' });
  await view.type({ label: 'Repository name' }, 'api-v2', { replace: true });
  await view.press({ text: 'Save' });
  await view.press({ label: 'Repository details · api-svc' });
  assert.ok(!view.find({ text: 'Make read-only' }));
  await view.press({ label: 'Remove · api-svc' });
  assert.deepEqual(JSON.parse(JSON.stringify(edits)), [
    { action: 'add', name: 'client', repoPath: '../client' },
    { action: 'edit', name: 'api-v2', previousName: 'api-svc', repoPath: '' },
    { action: 'remove', name: 'api-svc' },
  ]);
  assert.ok(roots.every((r) => r === '/tmp/demo-ws'));
  dynamic = true;
  await view.post('vmono.changed', makeView());
  assert.ok(view.find({ text: 'contracts' }));
  assert.ok(!view.find({ text: 'read-only' }));
  assert.deepEqual(view.warnings, []);
  assert.deepEqual(view.errors, []);
  await view.unmount();
});

test('main and master search all pages of the declared catalog and keep drafts across language changes', async () => {
  const data = example();
  const ws = data.workspace!;
  ws.declarations = Array.from({ length: 76 }, (_, i) => ({
    name: 'project-' + i,
    sourceRepo: (i === 75 ? 'Special' : 'Org') + '/repo-' + i,
    path: 'src/' + i,
  }));
  const host = mockHost({ settings: { language: 'en' }, requests: { 'vmono.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    for (const branch of ['main', 'master']) {
      await view.post('vmono.changed', { ...data, workspace: { ...ws, branch } });
      assert.ok(view.find({ text: 'Repository catalog (76)' }));
      assert.ok(view.find({ text: 'project-0' }));
      assert.ok(!view.find({ text: 'project-75' }));
      assert.ok(!view.find({ text: /Not mounted|writable mounts|Mounted \(/ }));
      await view.press({ label: 'Repository details · project-0' });
      assert.ok(view.find({ text: 'Org/repo-0' }));
      await view.press({ text: 'Next' });
      assert.ok(view.find({ text: 'project-8' }));
      await view.press({ text: 'Previous' });
      assert.ok(!view.find({ text: 'Org/repo-0' }));
      await view.type({ label: 'Search repositories' }, 'sPeCiAl');
      assert.ok(view.find({ text: 'project-75' }));
      assert.ok(!view.find({ text: 'project-8' }));
      await view.type({ label: 'Search repositories' }, 'unknown-path', { replace: true });
      assert.ok(view.find({ text: 'No matches.' }));
      await view.type({ label: 'Search repositories' }, 'src/72', { replace: true });
      assert.ok(view.find({ text: 'project-72' }));
    }
    await view.press({ label: 'Edit · project-72' });
    await view.type({ label: 'Repository name' }, 'renamed', { replace: true });
    assert.ok(!view.find({ label: '简体中文' }));
    await view.press({ label: 'Language' });
    await view.press({ label: '简体中文' });
    assert.ok(!view.find({ label: 'English' }));
    assert.ok(view.find({ text: 'Virtual Monorepo' }));
    assert.equal(host.data().settings.language, 'zh');
    assert.ok(view.find({ text: '仓库目录 (76)' }));
    assert.ok(view.find({ text: '保存' }));
    assert.ok(JSON.stringify(view.tree()).includes('renamed'));
    await view.post('vmono.changed', { ...data, language: 'zh', workspace: { ...ws, branch: 'master' } });
    await view.press({ text: '取消' });
    assert.ok(view.find({ text: 'project-72' }));
    await view.press({ label: '语言' });
    await view.press({ label: 'English' });
    assert.equal(host.data().settings.language, 'en');
    assert.ok(view.find({ label: 'Pull requests' }));
    await view.select({ label: 'Virtual Monorepo' }, 'Workspace');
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
  ws.declarations.push({ name: 'static-svc', path: '' });
  const host = mockHost({ requests: { 'vmono.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    for (const branch of ['release/1', 'task/1/demo', 'feature/cart', 'detached']) {
      await view.post('vmono.changed', { ...data, workspace: { ...ws, branch } });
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
    await view.post('vmono.changed', {
      ...data,
      language: 'zh',
      workspace: { ...ws, branch: 'feature/new', repos: [], mountedCount: 0 },
    });
    assert.ok(view.find({ text: '当前工作区没有挂载子仓库。' }));
    assert.ok(!view.find({ text: 'static-svc' }));
    await view.press({ text: '其他仓库 (2)' });
    assert.ok(view.find({ label: '添加仓库' }));
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('mount controls send only the selected starting point', async () => {
  const data = example(true, true, 'feature/picker');
  data.worktrees = [
    { name: 'Version', path: '/tmp/version', branch: 'version', current: false, primary: false, mountedCount: 1 },
  ];
  const calls: unknown[] = [];
  const host = mockHost({ requests: {
    'vmono.snapshot': () => data,
    'vmono.mount': ({ change }) => { calls.push(change); return data; },
  }});
  const view = await mount(panel, { host });
  try {
    await view.press({ text: 'Other (1)' });
    await view.press({ label: 'Mount · web-ui' });
    await view.type({ label: 'Branch or commit' }, 'stable');
    await view.press({ text: 'Mount' });
    await view.press({ label: 'Mount · web-ui' });
    await view.type({ label: 'Branch or commit' }, 'old');
    await view.select({ label: 'Start from' }, '/tmp/version');
    await view.press({ text: 'Mount' });
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      { action: 'mount', name: 'web-ui', base: 'stable' },
      { action: 'mount', name: 'web-ui', from: '/tmp/version' },
    ]);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('installation and worktree controls distinguish a catalog from a working branch', async () => {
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
      'vmono.snapshot': () => data,
      'vmono.skill.install': ({ root }) => {
        assert.equal(root, data.workspace!.path);
        data.installs!.repo!.status = 'installed';
        return data;
      },
      'vmono.mount': ({ root, change }) => {
        assert.equal(root, data.workspace!.path);
        calls.push(change);
        return data;
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    assert.ok(!view.find({ text: /installed|Install Skill/ }));
    assert.ok(view.find({ text: /vmono · conflict/ }));
    assert.ok(!view.find({ text: 'Mount' }));
    assert.ok(!view.find({ text: 'Install in repository' }));
    data.workspace = example(true, true, 'feature/worker').workspace;
    data.installs.repo!.status = 'outdated';
    await view.post('vmono.changed', data);
    assert.ok(!view.find({ text: 'Update in repository' }));
    data.installs.skill.status = 'missing';
    await view.post('vmono.changed', { ...data });
    await view.press({ text: 'Update in repository' });
    await view.press({ label: 'Repository details · api-svc' });
    assert.ok(!view.find({ text: 'Make read-only' }));
    await view.press({ text: 'Unmount' });
    await view.press({ text: 'Other (1)' });
    await view.press({ label: 'Mount · web-ui' });
    await view.press({ text: 'Mount' });
    data.language = 'zh';
    await view.post('vmono.changed', data);
    assert.ok(view.find({ text: /vmono · 路径冲突/ }));
    assert.ok(!view.find({ text: /已安装|安装 Skill/ }));
    await view.press({ label: '挂载 · web-ui' });
    await view.press({ text: '挂载' });
    await view.press({ text: '已挂载 (2)' });
    await view.press({ label: '仓库详情 · api-svc' });
    assert.ok(view.find({ text: '卸载' }));
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      { name: 'api-svc', action: 'unmount' },
      { name: 'web-ui', action: 'mount' },
      { name: 'web-ui', action: 'mount' },
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('enabling a regular workspace offers exactly one Skill location and hides completed installs', async () => {
  for (const scope of ['repo', 'global'] as const) {
    const installs: NonNullable<View['installs']> = {
      auto: true,
      cli: { status: 'installed', path: '/tmp/cli' },
      skill: { status: 'missing', path: '/tmp/global' },
      repo: { status: 'missing', path: '/tmp/local' },
    };
    const enabled = { ...example(), installs };
    const calls: string[] = [];
    const host = mockHost({
      requests: {
        'vmono.snapshot': () => ({ ...example(false), installs }),
        'vmono.workspace.init': () => enabled,
        'vmono.skill.install': (input) => {
          assert.equal(input.root, enabled.workspace!.path);
          calls.push(input.scope);
          const entry = input.scope === 'global' ? 'skill' : 'repo';
          return {
            ...enabled,
            installs: { ...installs, [entry]: { ...installs[entry], status: 'installed' } },
          };
        },
      },
    });
    const view = await mount(panel, { host });
    try {
      assert.ok(!view.find({ type: 'Tabs' }));
      assert.ok(!view.find({ text: /Skill|installed/ }));
      assert.ok(view.find({ text: /config.json and repos.json/ }));
      await view.press({ text: 'Enable Virtual Monorepo' });
      assert.ok(view.find({ text: 'Install globally' }));
      assert.ok(view.find({ text: 'Install in repository' }));
      await view.press({ text: scope === 'global' ? 'Install globally' : 'Install in repository' });
      assert.deepEqual(calls, [scope]);
      assert.ok(!view.find({ text: /Install|installed|missing/ }));
      assert.ok(view.find({ text: 'Uninstall vmono CLI' }));
      assert.equal(!!view.find({ text: 'Uninstall Global Skill' }), scope === 'global');
      assert.deepEqual(view.warnings, []);
      assert.deepEqual(view.errors, []);
    } finally {
      await view.unmount();
    }
  }
});

test('compact repository menus hide redundant metadata and offer one mount action', async () => {
  const data = example(true, true, 'feat/ui');
  const ws = data.workspace!;
  ws.repos[1].branch = 'detached';
  ws.repos[1].dirty = true;
  ws.declarations.push({ name: 'docs', sourceRepo: 'example/docs', path: 'repos/docs' });
  const host = mockHost({ requests: { 'vmono.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    assert.ok(view.find({ text: 'changed' }));
    assert.ok(!view.find({ text: /No agent writes|Worker writes|repos\/contracts/ }));
    await view.press({ label: 'Repository details · contracts' });
    assert.ok(view.find({ text: /repos\/contracts/ }));
    assert.ok(!view.find({ text: 'Allow writes' }));
    await view.press({ text: 'Other (2)' });
    assert.ok(!view.find({ text: 'Mount' }));
    assert.ok(!view.find({ text: /example\/docs|^repos\.json/ }));
    await view.press({ label: 'Mount · docs' });
    assert.ok(!view.find({ text: /Mount \(/ }));
    assert.ok(view.find({ text: 'Mount' }));
    await view.press({ label: 'Repository details · docs' });
    assert.ok(!view.find({ text: 'Mount' }));
    assert.ok(view.find({ text: 'example/docs' }));
    assert.ok(view.find({ label: 'Edit · docs' }));
    await view.type({ label: 'Search repositories' }, 'example/docs');
    assert.ok(view.find({ text: 'docs' }));
    assert.ok(!view.find({ text: 'web-ui' }));
    assert.ok(!view.find({ label: 'Edit · docs' }));
    await view.press({ label: 'Clear' });
    assert.ok(view.find({ text: 'web-ui' }));
    await view.press({ label: 'Mount · web-ui' });
    await view.press({ label: 'Mount · web-ui' });
    assert.ok(!view.find({ text: 'Mount' }));
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('catalog, mounted and other rows keep long text separate from fixed controls', async () => {
  const data = example();
  const ws = data.workspace!;
  const name = 'infrastructure_resource_capacity_controller';
  const description = '资源中心容量控制服务，负责跨区域的资源调度、容量规划、配额计算和告警。';
  ws.declarations[0] = { name, description, path: '' };
  ws.repos[0].name = name;
  const host = mockHost({ requests: { 'vmono.snapshot': () => data } });
  const view = await mount(panel, { host });
  const checkRow = () => {
    assert.equal(view.find({ type: 'Text', text: name })?.props.truncate, true);
    const desc = view.find({ type: 'Text', text: description });
    assert.equal(desc?.props.truncate, true);
    assert.equal(desc?.props.size, 'xs');
    assert.equal(desc?.props.muted, true);
    assert.equal(
      view.find({ label: 'Repository details · ' + name })?.props.tooltip,
      'Repository details · ' + name + '\n' + description
    );
    assert.ok(!view.find({ text: 'write' }));
    const layout = JSON.stringify(view.tree());
    assert.ok(layout.includes('"wrap":false'));
    assert.ok(layout.includes('"minWidth":0'));
    assert.ok(layout.includes('"shrink":false'));
  };
  try {
    checkRow();
    await view.post('vmono.changed', { ...data, workspace: { ...ws, branch: 'feature' } });
    checkRow();
    await view.post('vmono.changed', {
      ...data,
      workspace: { ...ws, branch: 'feature', repos: ws.repos.map((r) => ({ ...r, mounted: false })) },
    });
    await view.press({ text: 'Other (3)' });
    await view.type({ label: 'Search repositories' }, '容量规划');
    assert.ok(!view.find({ text: 'web-ui' }));
    checkRow();
    assert.ok(view.find({ label: 'Mount · ' + name }));
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('PR creation sends only checked repositories and clears the selection after submission', async () => {
  const data = example(true, true, 'feature/checkout');
  data.workspaces = [{ name: 'Destination', path: '/tmp/dst' }];
  const submitted: unknown[] = [];
  const host = mockHost({
    requests: {
      'vmono.snapshot': () => data,
      'vmono.pr': (op) => {
        submitted.push(op);
        return { message: 'created' };
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    await view.select({ label: 'Virtual Monorepo' }, 'Pull requests');
    await view.toggle({ type: 'Collapsible' });
    await view.select({ label: 'Target' }, '/tmp/dst');
    const create = { type: 'Button', text: 'Create PR' } as const;
    assert.equal(view.find(create)?.props.disabled, true);
    assert.ok(!view.find({ type: 'Checkbox', label: 'web-ui' }));
    assert.equal(view.find({ type: 'Checkbox', label: 'Workspace root (.)' })?.props.checked, false);
    await view.toggle({ type: 'Checkbox', label: 'api-svc' });
    await view.toggle({ type: 'Checkbox', label: 'contracts' });
    await view.toggle({ type: 'Checkbox', label: 'contracts' });
    await view.press(create);
    assert.deepEqual(submitted, [
      { root: data.workspace!.path, action: 'create', repos: ['api-svc'], target: '/tmp/dst', summary: '' },
    ]);
    assert.equal(view.find({ type: 'Checkbox', label: 'api-svc' })?.props.checked, false);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('PR panel scopes actions by worktree and confirms writes', async () => {
  const data = example(true, true, 'topic'),
    root = data.workspace!.path;
  const requests: string[] = [];
  data.prs = [
    {
      id: 22,
      source: '/tmp/client',
      target: root,
      summary: 'Update contract',
      state: 'open',
      created: 1,
      origin: { dispatchId: 'ctx_demo' },
      slices: [{ name: '.', branch: 'dev', base: 'aaa', head: 'bbb' }],
    },
  ];
  const host = mockHost({
    requests: {
      'vmono.snapshot': () => data,
      'vmono.pr': (req) => {
        requests.push(req.action);
        return { files: [{ name: 'api', patch: '+example', stat: '1 insertion' }] };
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    await view.select({ label: 'Virtual Monorepo' }, 'Pull requests');
    await view.press({ text: 'PR #22' });
    assert.ok(view.find({ text: /ctx_demo/ }));
    await view.press({ text: 'Diff' });
    assert.ok(JSON.stringify(view.tree()).includes('+example'));
    await view.press({ text: 'Preview' });
    await view.press({ text: 'Merge' });
    assert.deepEqual(requests, ['diff', 'preview']);
    await view.press({ text: 'Confirm' });
    assert.deepEqual(requests, ['diff', 'preview', 'merge']);
    await view.post('vmono.changed', { ...data, workspace: { ...data.workspace!, path: '/tmp/client' } });
    await view.select({ label: 'Virtual Monorepo' }, 'Pull requests');
    await view.press({ text: 'PR #22' });
    assert.ok(!view.find({ text: 'Merge' }));
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('Worktree lists the focused project in both languages and keeps PR targets independent', async () => {
  const data = example(true, true, 'feature/checkout');
  data.worktrees = [
    {
      name: 'Checkout redesign',
      path: '/tmp/demo-ws',
      branch: 'feature/checkout',
      current: true,
      primary: false,
      mountedCount: 2,
    },
    {
      name: 'Project main',
      path: '/tmp/project-main',
      branch: 'main',
      current: false,
      primary: true,
      mountedCount: 0,
    },
    {
      name: 'Independent Git worktree',
      path: '/tmp/independent',
      branch: null,
      current: false,
      primary: false,
      mountedCount: 1,
    },
  ];
  data.workspaces = [{ name: 'PR target', path: '/tmp/pr-target' }];
  const host = mockHost({ requests: { 'vmono.snapshot': () => data } });
  const view = await mount(panel, { host });
  try {
    await view.select({ label: 'Virtual Monorepo' }, 'Worktree');
    assert.ok(view.find({ type: 'Badge', text: 'Primary worktree' }));
    assert.ok(view.find({ type: 'Badge', text: 'Current worktree' }));
    assert.ok(view.find({ type: 'Text', text: 'Checkout redesign' }));
    assert.ok(view.find({ type: 'Text', text: 'Branch · feature/checkout' }));
    assert.ok(view.find({ type: 'Text', text: '/tmp/demo-ws' }));
    assert.ok(view.find({ type: 'Text', text: '2 mounted repositories' }));
    assert.ok(view.find({ type: 'Text', text: '0 mounted repositories' }));
    assert.ok(view.find({ type: 'Text', text: '1 mounted repository' }));
    assert.ok(!view.find({ text: 'PR target' }));

    await view.post('vmono.changed', { ...data, language: 'zh' });
    assert.ok(view.find({ label: '工作树' }));
    assert.ok(view.find({ text: '主工作树' }));
    assert.ok(view.find({ text: '当前工作树' }));
    assert.ok(view.find({ text: '分支 · 分离头指针' }));
    assert.ok(view.find({ text: '2 个已挂载仓库' }));

    await view.post('vmono.changed', data);
    await view.select({ label: 'Virtual Monorepo' }, 'Pull requests');
    const create = view.find({ type: 'Collapsible' });
    assert.ok(create);
    assert.equal(create.props.title, 'Create PR');
    await view.toggle(create);
    const target = view.find({ type: 'Select', label: 'Target' });
    assert.ok(target);
    assert.equal(target.props.placeholder, 'Choose worktree');
    assert.deepEqual(target.props.options, [
      { label: 'PR target · /tmp/pr-target', value: '/tmp/pr-target' },
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('Worktree keeps the tab on focus changes, discards an older refresh and still supports manual refresh', async () => {
  const first = example();
  first.worktrees = [
    {
      name: 'Old project',
      path: '/tmp/demo-ws',
      branch: 'main',
      primary: true,
      current: true,
      mountedCount: 0,
    },
  ];
  const next = example(true, true, 'feature/new');
  next.workspace!.path = '/tmp/new-project';
  next.worktrees = [];
  const updated = {
    ...first,
    worktrees: first.worktrees.map((entry) => ({ ...entry, name: 'Updated worktree' })),
  };
  let finishOldRefresh!: (data: View) => void;
  let startOldRefresh!: () => void;
  const started = new Promise<void>((resolve) => {
    startOldRefresh = resolve;
  });
  const pendingRefresh = new Promise<View>((resolve) => {
    finishOldRefresh = resolve;
  });
  let requests = 0;
  const host = mockHost({
    requests: {
      'vmono.snapshot': () => {
        requests++;
        if (requests === 1) return first;
        if (requests === 2) {
          startOldRefresh();
          return pendingRefresh;
        }
        return {
          ...next,
          worktreeError: 'Git worktree list failed',
        };
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    await view.select({ label: 'Virtual Monorepo' }, 'Worktree');
    assert.ok(view.find({ text: 'Old project' }));
    const refresh = view.press({ label: 'Refresh' });
    await started;
    const push = view.post('vmono.changed', updated);
    finishOldRefresh(first);
    await Promise.all([refresh, push]);
    assert.ok(view.find({ text: 'Updated worktree' }));
    assert.ok(!view.find({ text: 'Old project' }));

    await view.post('vmono.changed', next);
    assert.equal(view.valueOf({ label: 'Virtual Monorepo' }), 'Worktree');
    assert.ok(view.find({ text: 'No worktrees found.' }));
    assert.ok(!view.find({ text: 'Updated worktree' }));

    await view.press({ label: 'Refresh' });
    assert.equal(requests, 3);
    assert.ok(view.find({ type: 'Callout', text: 'Git worktree list failed' }));
    assert.ok(!view.find({ text: 'No worktrees found.' }));
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('global installations have separate uninstall controls without a workspace', async () => {
  let data: View = {
    ...example(),
    workspace: null,
    installs: {
      auto: true,
      cli: { status: 'installed', path: '/tmp/cli' },
      skill: { status: 'outdated', path: '/tmp/skill' },
    },
  };
  const removals: unknown[] = [];
  const host = mockHost({
    requests: {
      'vmono.snapshot': () => data,
      'vmono.installation.remove': (input: { kind: 'cli' | 'skill' }) => {
        removals.push(input);
        const { kind } = input;
        data = {
          ...data,
          installs: { ...data.installs!, [kind]: { ...data.installs![kind], status: 'missing' } },
        };
        return data;
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    assert.ok(view.find({ text: 'Uninstall vmono CLI' }));
    assert.ok(view.find({ text: 'Uninstall Global Skill' }));
    await view.press({ text: 'Uninstall vmono CLI' });
    assert.ok(!view.find({ text: 'Uninstall vmono CLI' }));
    await view.post('vmono.changed', { ...data, language: 'zh' });
    await view.press({ text: '卸载全局 Skill' });
    assert.ok(!view.find({ text: '卸载全局 Skill' }));
    assert.deepEqual(removals, [{ kind: 'cli' }, { kind: 'skill' }]);
  } finally {
    await view.unmount();
  }
});

test('Review instructions are saved once per workspace and stay out of the PR form', async () => {
  const data = example();
  const root = data.workspace!.path;
  const instructions = 'Check 79.00 元\nDo not merge when tests fail';
  const saves: unknown[] = [];
  const host = mockHost({
    requests: {
      'vmono.snapshot': () => data,
      'vmono.review.save': (input) => {
        saves.push(input);
        return { ...data, reviewInstructions: input.instructions };
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    await view.select({ label: 'Virtual Monorepo' }, 'Workspace');
    await view.toggle({ type: 'Collapsible' });
    const field = { label: 'Review instructions' };
    await view.type(field, instructions);
    await view.post('vmono.changed', { ...data });
    assert.equal(view.find(field)?.props.value, instructions);
    await view.press({ text: 'Save' });
    assert.deepEqual(saves, [{ root, instructions }]);
    assert.equal(view.find(field)?.props.value, instructions);
    assert.equal(view.find({ text: 'Save' })?.props.disabled, true);
    await view.type(field, '', { replace: true });
    await view.press({ text: 'Save' });
    assert.deepEqual(saves[1], { root, instructions: '' });
    await view.type(field, 'unsaved');
    await view.post('vmono.changed', {
      ...data, language: 'zh', workspace: { ...data.workspace!, path: '/tmp/other' }, reviewInstructions: '仅审查',
    });
    if (!view.find({ label: '审阅指令' })) await view.toggle({ type: 'Collapsible' });
    assert.equal(view.find({ label: '审阅指令' })?.props.value, '仅审查');
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('Agent review copies only on demand alongside the existing incoming PR actions', async () => {
  const data = example();
  const root = data.workspace!.path;
  data.prs = [18, 19].map((id) => ({
    id, source: '/tmp/topic-' + id, target: root, summary: 'Review me',
    state: 'open', created: 1, slices: [{ name: 'api', branch: 'dev', base: 'abc', head: 'def' }],
  }));
  const requests: unknown[] = [];
  const host = mockHost({
    requests: {
      'vmono.snapshot': () => data,
      'vmono.review.copy': (input) => {
        requests.push(input);
        return requests.length === 1 ? { copied: true } : { copied: false, text: 'Copy this draft' };
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    await view.select({ label: 'Virtual Monorepo' }, 'Pull requests');
    await view.press({ text: 'PR #18' });
    for (const text of ['Diff', 'Preview', 'Merge', 'Reject']) assert.ok(view.find({ text }));
    assert.ok(!view.find({ text: 'Manual' }));
    assert.ok(!view.find({ label: 'Review instructions' }));
    assert.deepEqual(requests, []);
    await view.press({ text: 'Copy' });
    assert.deepEqual(requests, [{ root, id: 18, language: 'en' }]);
    assert.ok(view.find({ text: /Copied/ }));
    await view.press({ text: 'Copy' });
    assert.ok(JSON.stringify(view.tree()).includes('Copy this draft'));
    await view.press({ text: 'Back to list' });
    await view.post('vmono.changed', { ...data, language: 'zh' });
    await view.press({ text: 'PR #19' });
    assert.ok(!view.find({ label: '审阅指令' }));
    assert.ok(!JSON.stringify(view.tree()).includes('Copy this draft'));
    await view.press({ text: '复制' });
    assert.deepEqual(requests[2], { root, id: 19, language: 'zh' });
    await view.post('vmono.changed', { ...data, prs: data.prs.map(p => ({ ...p, state: 'merged' })) });
    assert.ok(!view.find({ text: 'Copy' }));
    await view.post('vmono.changed', { ...data, workspace: { ...data.workspace!, path: '/tmp/topic-18' } });
    await view.select({ label: 'Virtual Monorepo' }, 'Pull requests');
    await view.press({ text: 'PR #18' });
    assert.ok(!view.find({ text: 'Copy' }));
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});
