import type { Language, View, WorkspaceState } from './protocol';

// English copy is the key. User content, repository names and API identifiers stay verbatim.
const zh = {
  'Global skill': '全局技能',
  'Repo skill': '仓内技能',
  installed: '已安装',
  missing: '未安装',
  outdated: '可更新',
  conflict: '路径冲突',
  error: '安装异常',
  'Automatic installation is off.': '已关闭自动安装。',
  'Path conflict. Existing files and unrelated links were left untouched.':
    '目标路径存在冲突，已保留原文件及其他链接。',
  'Git ignores the repository skill. Check your ignore rules.': 'Git 已忽略仓内技能，请检查忽略规则。',
  'Install skill in repo': '将技能安装到仓库',
  'Update repo skill': '更新仓内技能',
  'Mount (write)': '挂载（可写）',
  'Mount (read-only)': '挂载（只读）',
  Unmount: '卸载',
  'External checkout. Manage it at its original path.': '外部检出目录，请在原路径管理。',
  'Enable Multi-Repo Swarm first.': '请先启用 Multi-Repo Swarm。',
  'Unsafe or invalid .local.json. Existing data was left intact.': '.local.json 路径或格式异常，已保留原数据。',
  'Switch to a working branch to manage mounts.': '请切换到工作分支后管理挂载。',
  'Unknown repository action': '无法识别仓库操作',
  'Access must be write or read-only': '权限仅支持可写或只读',
  Workspace: '工作区',
  Swarm: '协作',
  Lanes: '测试环境',
  Timeline: '时间线',
  Refresh: '刷新',
  Connecting: '连接中',
  'Online · embedded': '在线 · 内嵌服务',
  'Online · socket': '在线 · 本地连接',
  Offline: '离线',
  'As of': '更新于',
  'Waiting for worker': '等待后台服务',
  'Language update failed': '语言设置更新失败',
  'Workspace update failed': '工作区更新失败',
  'Focus a local Git workspace in Orca to inspect its Swarm status and sub-repos.':
    '请在 Orca 中选择本地 Git 工作区，查看协作状态和子仓库。',
  'Swarm Workspace': '协作工作区',
  'Regular Workspace': '普通工作区',
  'Not a Git repo': '非 Git 仓库',
  'You must be in a Git repository to enable Multi-Repo Swarm.': '必须先是 Git 仓库才能启用 Multi-Repo Swarm。',
  'Enable Multi-Repo Swarm': '启用 Multi-Repo Swarm',
  'Create multi-repo-swarm/config.json and repos.json for Git review.':
    '将创建 multi-repo-swarm/config.json 和 repos.json，供 Git 审阅。',
  'Ignored paths': '有路径被忽略',
  Defaults: '默认配置',
  'Docs enabled': '文档已启用',
  aliases: '个别名',
  'skill folders': '个技能目录',
  maps: '张映射表',
  Observers: '观测器',
  none: '无',
  'Repository catalog': '仓库目录',
  Repositories: '子仓库',
  Mounted: '已挂载',
  Other: '其他仓库',
  'Active source': '生效来源',
  'Inactive source': '未启用的来源',
  'Static catalog': '静态目录',
  'Static only': '仅静态目录',
  'Local discovery': '本地发现',
  'Static fallback': '静态备用清单',
  'Edit static fallback': '编辑静态备用清单',
  'Back to active list': '返回生效清单',
  'Edits only update repos.json. The active source stays unchanged.':
    '编辑仅写入 repos.json，当前生效来源保持不变。',
  'Saving creates repos.json and keeps the original file.': '保存时会创建 repos.json 并保留原文件。',
  'Search repositories': '搜索仓库',
  'Name, source or path': '名称、来源或路径',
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
  Access: '访问权限',
  Write: '可写',
  'Read-only': '只读',
  write: '可写',
  'read-only': '只读',
  'Relative paths start at the Git root. Saving changes the list only.':
    '相对路径以 Git 根目录为起点。保存仅修改清单。',
  Save: '保存',
  Cancel: '取消',
  Edit: '编辑',
  Remove: '移除',
  'Make read-only': '设为只读',
  'Allow writes': '设为可写',
  'Local mount limits access. Declared': '本地挂载限制了访问权限，声明权限为',
  Swarmable: '可协作开发',
  'No agent writes': '智能体只读',
  Base: '基线',
  'Recent Goals & Reports': '近期目标与报告',
  'Share context with': '使用以下命令分享上下文',
  'Orca Agents (Focused Workspace)': '当前工作区的 Orca 智能体',
  'No active native agents reported.': '暂无活跃的原生智能体。',
  'Jobs & Sessions': '任务与会话',
  'No recorded jobs yet.': '暂无任务记录。',
  'retry of': '重试自',
  'Shared Lanes & Leases': '共享泳道与租约',
  'active leases': '个生效租约',
  'All lanes free.': '所有泳道均空闲。',
  'Lane state unknown.': '泳道状态未知。',
  Owner: '持有者',
  expires: '到期时间',
  Queued: '排队中',
  'Deploy Observations': '部署观测',
  'Report observations with': '使用以下命令上报观测结果',
  Run: '运行',
  'No target metadata': '缺少目标信息',
  Gate: '关卡',
  Build: '构建',
  Gaps: '缺失项',
  'Latest 50 events · newest first': '最近 50 条事件 · 时间倒序',
  'No events yet.': '暂无事件。',
  'Shared lanes and workspace repositories': '共享泳道与工作区仓库',
  'Swarm: offline': '协作：离线',
  'Swarm: idle': '协作：空闲',
  'Holding shared lane': '占用共享泳道',
  'Same session': '同一会话',
  Inferred: '推测关联',
  main: '主分支',
  release: '版本',
  task: '任务',
  subtask: '子任务',
  workspace: '工作区',
  local: '本地',
  detached: '分离头指针',
  unknown: '未知',
  clean: '干净',
  dirty: '有改动',
  changed: '有改动',
  working: '工作中',
  blocked: '受阻',
  waiting: '等待中',
  done: '已完成',
  queued: '排队中',
  held: '持有中',
  running: '运行中',
  stopping: '停止中',
  canceled: '已取消',
  failed: '失败',
  succeeded: '成功',
  interrupted: '已中断',
  released: '已释放',
  renewed: '已续期',
  expired: '已过期',
  'manual-unlock': '手动解锁',
  submitted: '已提交',
  acquired: '已获取',
  intent: '执行意图',
  receipt: '执行回执',
  stdout: '标准输出',
  stderr: '错误输出',
  late: '补报',
  recorded: '已记录',
  note: '备注',
  report: '报告',
  plan: '计划',
  progress: '进度',
  result: '结果',
  deploy: '部署',
  'Force push is not supported by managed execution': '托管命令不支持强制推送',
  'Prior job is still active': '上一任务仍在执行',
  'Prior receipt unconfirmed': '上次回执未确认',
  'Previous command receipt unconfirmed': '上次命令回执未确认',
  'Working directory changed since previous attempt': '工作目录与上次执行时不同',
  'Discarded private arguments and input from the previous attempt': '已舍弃上次执行的私密参数和输入',
  'Private parameters are kept in memory only. Resubmit after a restart.':
    '私密参数仅保存在内存中。重启后请重新提交。',
  'Private parameters were not persisted': '私密参数未持久化',
  'Check prior intent and remote state before retry': '重试前请核对上次操作意图和远端状态',
  'Process exited without a receipt': '进程已退出，未收到回执',
  'Focused repository changed. Refresh and try again.': '当前仓库已切换，请刷新后重试。',
  'Focus a local Git workspace first.': '请先选择本地 Git 工作区。',
  'Refresh the workspace before editing.': '请刷新工作区后再编辑。',
  'Multi-Repo Swarm requires a Git repository. Initialize Git first.':
    '启用 Multi-Repo Swarm 前请先初始化 Git 仓库。',
  'Use a nonempty repository name without path separators.': '仓库名称不能为空或包含路径分隔符。',
  'multi-repo-swarm must be a local directory, not a link or file.':
    'multi-repo-swarm 必须是本地目录，不能是链接或文件。',
  'Expected an array of repositories or an object with a repos array.': '需要仓库数组或带有 repos 数组的对象。',
  'Invalid repository list. Existing configuration was left intact.': '仓库清单格式错误。已保留原配置。',
  'Expected a regular file, not a link or directory': '请提供普通文件，不能是链接或目录',
  'Enable a local multi-repo-swarm/ directory in the parent Git repository first. Links and nested repositories are not writable.':
    '请先在父 Git 仓库中启用本地 multi-repo-swarm/ 目录。无法写入链接或嵌套仓库。',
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
    .replace(/^EEXIST: .*\.edit\.lock.*$/, '正在编辑工作区，请稍后重试。')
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

export function statusText(view: View) {
  const t = translator(view.language);
  const cn = view.language === 'zh';
  if (!view.online) return t('Swarm: offline');
  const held = view.snapshot?.leases.length || 0;
  const queued = view.snapshot?.jobs.filter((j) => j.state === 'queued').length || 0;
  if (held || queued) return cn ? `协作：占用 ${held} · 排队 ${queued}` : `Swarm: ${held} held · ${queued} queued`;
  const ws = view.workspace;
  if (!ws?.isSwarmWorkspace) return t('Swarm: idle');
  if (isMain(ws)) return cn ? `协作：${ws.declarations.length} 个仓库` : `Swarm: ${ws.declarations.length} repos`;
  return cn ? `协作：已挂载 ${ws.mountedCount}` : `Swarm: ${ws.mountedCount} mounted`;
}
