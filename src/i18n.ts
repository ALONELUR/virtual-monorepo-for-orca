import type { Language, WorkspaceState } from './protocol';

// English copy is the key. User content, repository names and API identifiers stay verbatim.
const zh = {
  'Start from': '起始版本',
  'Branch or commit': '分支或提交',
  'Repository default': '仓库默认基准',
  Language: '语言',
  'Global Skill': '全局 Skill',
  'Repository Skill': '仓库 Skill',
  installed: '已安装',
  missing: '未安装',
  outdated: '可更新',
  conflict: '路径冲突',
  error: '安装异常',
  'Git ignores the repository Skill. Check your ignore rules.': 'Git 已忽略仓库 Skill，请检查忽略规则。',
  'Install Skill': '安装 Skill',
  'Uninstall vmono CLI': '卸载 vmono CLI',
  'Uninstall Global Skill': '卸载全局 Skill',
  'Could not uninstall vmono CLI.': '无法卸载 vmono CLI。',
  'Could not uninstall the global Skill.': '无法卸载全局 Skill。',
  'Invalid uninstall selection.': '无效的卸载选项。',
  'Choose one location. A global link works across projects. A repository copy can be shared through Git.':
    '选择一个位置。全局安装可跨项目使用，安装到仓库可通过 Git 与团队共享。',
  'Install globally': '全局安装',
  'Install in repository': '安装到仓库',
  'Update globally': '更新全局 Skill',
  'Update in repository': '更新仓库 Skill',
  'Could not install the global Skill. Check the path and permissions.':
    '全局 Skill 安装失败，请检查路径和权限。',
  'Invalid Skill scope.': '无效的 Skill 安装位置。',
  Mount: '挂载',
  'Repository details': '仓库详情',
  Unmount: '卸载',
  'External checkout. Manage it at its original path.': '外部检出目录，请在原路径管理。',
  'Enable Virtual Monorepo first.': '请先启用 Virtual Monorepo。',
  'Switch to a working branch to manage mounts.': '请切换到工作分支后管理挂载。',
  'Unknown repository action': '无法识别仓库操作',
  Workspace: '工作区',
  Worktree: '工作树',
  'Primary worktree': '主工作树',
  'Current worktree': '当前工作树',
  Branch: '分支',
  'mounted repository': '个已挂载仓库',
  'mounted repositories': '个已挂载仓库',
  'No worktrees found.': '未找到工作树。',
  'Could not load Git worktrees.': '无法加载 Git 工作树。',
  Refresh: '刷新',
  'Language update failed': '语言设置更新失败',
  'Workspace update failed': '工作区更新失败',
  'Regular Workspace': '普通工作区',
  'Not a Git repo': '非 Git 仓库',
  'You must be in a Git repository to enable Virtual Monorepo.':
    '必须先是 Git 仓库才能启用 Virtual Monorepo。',
  'Enable Virtual Monorepo': '启用 Virtual Monorepo',
  'Create config.json and repos.json in .vmono/ to manage repositories and mounts. No commits are made.':
    '在 .vmono/ 下创建 config.json 和 repos.json，用于管理子仓库和挂载。不会自动提交。',
  'Ignored paths': '有路径被忽略',
  none: '无',
  'Repository catalog': '仓库目录',
  Repositories: '子仓库',
  Mounted: '已挂载',
  Other: '其他仓库',
  'Search repositories': '搜索仓库',
  'Name, description, source or path': '名称、描述、来源或路径',
  Clear: '清空',
  'No repositories declared.': '尚未声明仓库。',
  'No matches.': '没有匹配的仓库。',
  'No mounted repositories.': '当前工作区没有挂载子仓库。',
  'No other repositories.': '没有其他仓库。',
  Previous: '上一页',
  Next: '下一页',
  matches: '项匹配',
  'New repository': '新仓库',
  'Add repository': '添加仓库',
  'Edit repository': '编辑仓库',
  'Repository name': '仓库名称',
  'Checkout path (optional)': '检出路径（可选）',
  'Relative paths start at the Git root. Saving changes the list only.':
    '相对路径以 Git 根目录为起点。保存仅修改清单。',
  Save: '保存',
  Cancel: '取消',
  Edit: '编辑',
  Remove: '移除',
  'Git URL': 'Git 地址',
  'Base branch': '基准分支',
  'Create PR': '创建合并请求',
  'Choose worktree': '选择工作树',
  Summary: '摘要',
  Incoming: '待接收',
  Outgoing: '已发出',
  History: '历史',
  'Confirm action': '确认操作',
  Confirm: '确认',
  'Back to list': '返回列表',
  'changed repos': '个仓有变更',
  Diff: '差异',
  'Agent review': 'Agent 审查',
  'Review instructions': '审阅指令',
  'Local to this worktree. The Coordinator reads these instructions when reviewing incoming PRs.':
    '仅保存在本机当前工作树。Coordinator 审查收到的 PR 时会读取这些指令。',
  'Example: Do not merge if tests fail or an API change breaks compatibility.':
    '例如，测试失败或接口变更破坏兼容性时，禁止合入。',
  'Copy PR details and the saved review instructions': '复制 PR 信息和已保存的审阅指令',
  Copy: '复制',
  'Copied to clipboard.': '已复制到剪贴板。',
  'Clipboard unavailable. Copy the text below manually.': '剪贴板不可用，请手动复制下方文本。',
  'Review prompt': '审阅提示词',
  'This PR is no longer open in the target workspace.': '此 PR 已关闭或不属于当前目标工作区。',
  'Review this local VMono PR': '请审查这条本地 VMono PR',
  'Source worktree': '来源工作树',
  'Target worktree': '目标工作树',
  'Review the listed commits. Report blockers and their locations. Merge only when authorized and all review conditions are met.':
    '审查下列提交范围，指出阻塞问题及其位置。只有已获授权且满足全部审阅条件时才能合入。',
  'Inspect the diff in the target worktree with': '在目标工作树中查看差异',
  'Before merging, check the latest review instructions in': '合入前请核对最新的审阅指令',
  Preview: '合入预演',
  Merge: '合入',
  'Close PR': '关闭请求',
  Reject: '打回',
  Recovery: '中断恢复',
  Abort: '回滚',
  Resume: '继续',
  'No changes': '无改动',
  merge: '合入',
  abort: '回滚',
  resume: '继续',
  close: '关闭',
  reject: '打回',
  'Select a local Git workspace.': '请选择本地 Git 工作区。',
  'Virtual Monorepo workspace': 'Virtual Monorepo 工作区',
  integrating: '合入中',
  Origin: '来源',
  'Local discovery': '本地发现',
  'Worker workspace': '执行工作区',
  'Pull requests': '合并请求',
  'No pull requests.': '暂无合并请求。',
  Target: '目标',
  'Repositories to submit': '选择要提交的仓库',
  'Workspace root (.)': '公共仓 (.)',
  'Previous PR': '上次打回的 PR',
  'Reason for rejection': '驳回原因',
  'Orca workspaces': 'Orca 工作区',
  'No related workspaces.': '没有关联工作区。',
  'Agents in this workspace': '当前工作区的智能体',
  open: '待审阅',
  rejected: '已驳回',
  merged: '已合并',
  closed: '已关闭',
  removed: '已移除',
  Base: '基线',
  detached: '分离头指针',
  unknown: '未知',
  clean: '干净',
  dirty: '有改动',
  changed: '有改动',
  working: '工作中',
  blocked: '受阻',
  waiting: '等待中',
  done: '已完成',
  'Focused repository changed. Refresh and try again.': '当前仓库已切换，请刷新后重试。',
  'Focus a local Git workspace first.': '请先选择本地 Git 工作区。',
  'Refresh the workspace before editing.': '请刷新工作区后再编辑。',
  'Virtual Monorepo requires a Git repository. Initialize Git first.':
    '启用 Virtual Monorepo 前请先初始化 Git 仓库。',
  'Use a nonempty repository name without path separators.': '仓库名称不能为空或包含路径分隔符。',
  '.vmono must be a local directory, not a link or file.':
    '.vmono 必须是本地目录，不能是链接或文件。',
  'Expected an array of repositories or an object with a repos array.':
    '需要仓库数组或带有 repos 数组的对象。',
  'Invalid repository list. Existing configuration was left intact.': '仓库清单格式错误。已保留原配置。',
  'Expected a regular file, not a link or directory': '请提供普通文件，不能是链接或目录',
  'Enable a local .vmono/ directory in the parent Git repository first. Links and nested repositories are not writable.':
    '请先在父 Git 仓库中启用本地 .vmono/ 目录。无法写入链接或嵌套仓库。',
};
export type Copy = keyof typeof zh;
export type Translate = ((key: Copy) => string) & { language: Language };
export function translator(language: Language): Translate {
  return Object.assign((key: Copy) => (language === 'zh' ? zh[key] : key), { language });
}

export function label(t: Translate, value: string): string {
  return Object.hasOwn(zh, value) ? t(value as Copy) : value;
}

// Wrap diagnostics in the selected language without translating paths or command output.
export function diagnostic(t: Translate, value: string): string {
  if (t.language === 'en') return value;
  return label(t, value)
    .replace(/^Local paths visible to Git: /, '以下本地路径未被 Git 忽略：')
    .replace(/^Unsafe workspace path: /, '工作区路径不安全：')
    .replace(
      /^No local source found\. Set --source, sourcePath, sourceMapFiles or sourceRoots\. Checked: /,
      '未找到本地源码仓。请配置 --source、sourcePath、sourceMapFiles 或 sourceRoots。已检查：'
    )
    .replace(/^No local base commit: /, '未找到本地基线提交：')
    .replace(/^Invalid work branch: /, '工作分支名称无效：')
    .replace(/^Branch already checked out: /, '分支已被其他工作树占用：')
    .replace(/^Mount path already exists: /, '挂载路径已存在：')
    .replace(/^Not a local mount: /, '未找到可管理的本地挂载：')
    .replace(/^Not a linked Git worktree: /, '只能卸载独立 Git 工作树或挂载链接：')
    .replace(/^Uncommitted or untracked files prevent unmount: /, '存在未提交或未跟踪的文件，无法卸载：')
    .replace(/^Repository not declared: /, '仓库尚未声明：')
    .replace(/^Command failed: /, 'Git 操作失败：')
    .replace(
      /^Ignored by Git: (.+)\. Review your ignore rules to share these files\.$/,
      'Git 已忽略 $1。请检查忽略规则。'
    )
    .replace(/^Missing (.+)\. Using the static list\.$/, '找不到 $1，已使用静态清单。')
    .replace(/^Cannot read (.+)\. Using the static list\.$/, '无法读取 $1，已使用静态清单。')
    .replace(/^Resolve duplicate entries for (.+) before editing\.$/, '请先处理 $1 的重复声明。')
    .replace(/^Repository already declared: /, '仓库已声明：')
    .replace(/^Not in the static list: /, '静态清单中没有此仓库：')
    .replace(/^Cannot safely edit the configuration: /, '无法安全修改配置：')
    .replace(/^Changed input: /, '输入有变化：')
    .replace(/^Same session · /, '同一会话 · ')
    .replace(/^Inferred · /, '推测关联 · ')
    .replace(/^exit /, '退出码 ')
    .replace(/^(\S+\.(?:json|ya?ml)): (.*)$/, '$1 配置读取失败：$2');
}

export function isMain(ws: WorkspaceState) {
  return ws.branch === 'main' || ws.branch === 'master';
}
