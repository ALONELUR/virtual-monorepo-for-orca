import assert from 'node:assert/strict';

const englishTabs = ['Workspace', 'Worktree', 'Pull requests'];
const chineseTabs = ['工作区', '工作树', '合并请求'];
const worktreeRows = [
  ['Text', 'Checkout'], ['Text', '/tmp/checkout'],
  ['Text', 'Release checkout'], ['Text', '/tmp/workspace-rel-1'],
  ['Text', 'Shared checkout schema review'],
  ['Text', '/tmp/orca/workspaces/checkout/shared-checkout-schema-review'],
];
const scenarios = {
  fresh: {
    controls: ['Language', 'Refresh'],
    text: [['Text', 'Select a local Git workspace.']],
  },
  catalog: {
    controls: ['Language', 'Refresh', 'Add repository', 'Edit · web-client', 'Repository details · web-client'],
    tabs: englishTabs,
    selected: 'Workspace',
    search: 'Search repositories',
    text: [
      ['Heading', 'Repository catalog (76)'], ['Text', 'web-client'], ['Text', '1 / 10'],
      ['Button', 'Uninstall vmono CLI'], ['Button', 'Uninstall Global Skill'],
      ['Button', 'Previous'], ['Button', 'Next'],
    ],
  },
  populated: {
    controls: ['语言', '刷新'],
    tabs: chineseTabs,
    selected: 'Pull requests',
    text: [
      ['Heading', '待接收 · 1'], ['Button', 'PR #12'], ['Badge', '待审阅'],
      ['Text', '同步接口与客户端'], ['Text', 'feature → workspace-rel-1 · 3 个仓有变更'],
    ],
  },
  worktrees: {
    controls: ['语言', '刷新'],
    tabs: chineseTabs,
    selected: 'Worktree',
    text: [
      ...worktreeRows,
      ['Badge', '主工作树'], ['Badge', '当前工作树'], ['Text', '分支 · run/checkout'],
      ['Text', '0 个已挂载仓库'], ['Text', '3 个已挂载仓库'], ['Text', '1 个已挂载仓库'],
    ],
  },
  'worktrees-en': {
    controls: ['Language', 'Refresh'],
    tabs: englishTabs,
    selected: 'Worktree',
    text: [
      ...worktreeRows,
      ['Badge', 'Primary worktree'], ['Badge', 'Current worktree'], ['Text', 'Branch · run/checkout'],
      ['Text', '0 mounted repositories'], ['Text', '3 mounted repositories'], ['Text', '1 mounted repository'],
    ],
  },
  'worktrees-empty': {
    controls: ['Language', 'Refresh'],
    tabs: englishTabs,
    selected: 'Worktree',
    empty: 'No worktrees found.',
    text: [],
  },
};

function *components(node) {
  if (typeof node !== 'object' || node === null) return;
  yield node;
  for (const child of node.children ?? []) yield *components(child);
}

export function panel({ root, run, record }) {
  const orca = process.env.ORCA_CLI_COMMAND ||
    (process.env.ORCA_DEV_REPO_ROOT ? 'orca-dev'
      : process.platform === 'linux' && !process.env.ORCA_TERMINAL_HANDLE ? 'orca-ide' : 'orca');

  const plugin = command => {
    const envelope = JSON.parse(run(root, orca, 'plugin', command, '.', '--json'));
    assert.equal(envelope.ok, true, 'Orca plugin ' + command + ' envelope');
    const report = envelope.result;
    assert.equal(report.kind, 'plugin');
    assert.equal(report.valid, true);
    assert.deepEqual(report.errors, []);
    assert.equal(report.plugin.name, 'Virtual Monorepo');
    assert.equal(report.plugin.pluginKey, 'local.virtual-monorepo');
    assert.ok(report.plugin.grants.contributions.some(
      ({ kind, name }) => kind === 'panels' && name === 'Virtual Monorepo',
    ), 'Virtual Monorepo panel is registered');
    return report;
  };

  plugin('validate');
  const { panels, editors } = plugin('check');
  assert.deepEqual(editors, []);
  const checked = new Set();
  for (const report of panels) {
    const { scenario, issues, warnings, tree } = report;
    assert.equal(report.panel, 'virtual-monorepo');
    assert.equal(report.entry, 'src/panel.tsx');
    assert.deepEqual(issues, [], scenario + ' issues');
    assert.deepEqual(warnings, [], scenario + ' warnings');
    assert.ok(!checked.has(scenario), 'Duplicate scenario: ' + scenario);
    checked.add(scenario);

    const nodes = [...components(tree)];
    const has = (type, test) => nodes.some(node => node.type === type && test(node));
    const hasText = (type, value) => has(type, node => node.children?.includes(value));
    const hasLabel = (type, value) => has(type, node => node.props?.label === value);
    assert.ok(hasText('Heading', 'Virtual Monorepo'), scenario + ' panel heading');
    if (!Object.hasOwn(scenarios, scenario)) continue;
    const expected = scenarios[scenario];
    for (const label of expected.controls) {
      assert.ok(hasLabel('IconButton', label), scenario + ' control: ' + label);
    }
    assert.equal(has('Tabs', node => node.props?.label === 'Virtual Monorepo' &&
      node.props?.value === expected.selected), Boolean(expected.selected), scenario + ' active tab');
    if (!expected.selected) assert.ok(!hasLabel('Tabs', 'Virtual Monorepo'), scenario + ' empty navigation');
    for (const label of expected.tabs ?? []) {
      assert.ok(hasLabel('Tab', label), scenario + ' tab: ' + label);
    }
    for (const [type, value] of expected.text) {
      assert.ok(hasText(type, value), scenario + ' ' + type + ': ' + value);
    }
    if (expected.search) assert.ok(hasLabel('Input', expected.search), scenario + ' search input');
    if (expected.empty) {
      assert.ok(has('EmptyState', node => node.props?.title === expected.empty), scenario + ' empty worktrees');
    }
  }
  for (const scenario of Object.keys(scenarios)) {
    assert.ok(checked.has(scenario), 'Missing scenario: ' + scenario);
  }
  record({ event: 'panel-assertions', surface: 'offline Orca component render', scenarios: [...checked] });
}
