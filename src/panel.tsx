import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  Select,
  plugin,
  read,
  CodeView,
  Row,
  Separator,
  set,
  settings,
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  type OrcaNode,
  type PanelContext,
} from 'orca';

import type {
  View,
  Review,
  CopyResult,
  Intent,
  RepoEdit,
  MountChange,
  Installation,
  Declaration,
  WorkspaceState,
  RepoEntry,
  Language,
} from './protocol';
import { diagnostic, isMain, label, translator, type Copy, type Translate } from './i18n';

const state = atom<View | null>(null);
const actionError = atom<string | null>(null);
const busy = atom(false);
type Draft = Declaration & { root: string; previousName?: string };
const draft = atom<Draft | null>(null);
const languageOpen = atom(false);
const selected = atom('navigation-tab', 'Workspace', { persist: 'plugin' });
const section = atom<'mounted' | 'other'>('mounted');
const search = atom('');
const page = atom(0);
const pageSize = 8;
const expanded = atom<{ name: string; mode: 'details' | 'mount'; from?: string; base?: string } | null>(null);

function changePage(index: number) {
  set(expanded, null);
  set(page, index);
}

function filter(value: string) {
  set(search, value);
  changePage(0);
}

function switchSection(next: 'mounted' | 'other') {
  set(section, next);
  set(draft, null);
  set(actionError, null);
  filter('');
}

const detail = atom<number | null>(null);
const report = atom<Review | null>(null);
const reason = atom('');
const summary = atom('');
const target = atom('');
const prRepos = atom<string[]>([]);
const pending = atom<Intent | null>(null);
const reviewDraft = atom<string | null>(null);
const copyResult = atom<CopyResult | null>(null);
let copyRevision = 0;

function reviewSettings(t: Translate, root: string, saved: string) {
  const value = read(reviewDraft) ?? saved;
  const instructions = value.trim() ? value : '';
  return (
    <Collapsible title={t('Review instructions')} defaultOpen={false}>
      <Text muted size="xs">
        {t('Local to this worktree. The Coordinator reads these instructions when reviewing incoming PRs.')}
      </Text>
      <Textarea
        label={t('Review instructions')}
        labelHidden
        placeholder={t('Example: Do not merge if tests fail or an API change breaks compatibility.')}
        rows={4}
        value={value}
        disabled={read(busy)}
        onChange={(value) => set(reviewDraft, value)}
      />
      <Button
        disabled={read(busy) || instructions === saved}
        onPress={() => perform(() => plugin.request('vmono.review.save', { root, instructions }), 'review')}
      >
        {t('Save')}
      </Button>
    </Collapsible>
  );
}

async function copyPrompt(root: string, id: number, language: Language) {
  if (read(busy)) return;
  const ticket = ++copyRevision;
  set(busy, true);
  set(actionError, null);
  set(copyResult, null);
  try {
    const result = await plugin.request('vmono.review.copy', { root, id, language });
    if (ticket === copyRevision) set(copyResult, result);
  } catch (e) {
    if (ticket === copyRevision) set(actionError, e instanceof Error ? e.message : String(e));
  } finally {
    set(busy, false);
  }
}

function agentReview(t: Translate, root: string, id: number) {
  const result = read(copyResult);
  return (
    <Stack gap="xs">
      <Row wrap align="center">
        <Text weight="medium">{t('Agent review')}</Text>
        <Button
          icon="copy"
          variant="outline"
          size="sm"
          tooltip={t('Copy PR details and the saved review instructions')}
          disabled={read(busy)}
          onPress={() => copyPrompt(root, id, t.language)}
        >
          {t('Copy')}
        </Button>
        {result?.copied && <Text tone="success">{t('Copied to clipboard.')}</Text>}
      </Row>
      {result && !result.copied && (
        <>
          <Text tone="warning">{t('Clipboard unavailable. Copy the text below manually.')}</Text>
          <Textarea label={t('Review prompt')} rows={8} value={result.text} />
        </>
      )}
    </Stack>
  );
}

let generation = 0;
let snapshotRevision = 0;
function clearReview() {
  ++copyRevision;
  set(copyResult, null);
  set(report, null);
  set(reason, '');
  set(pending, null);
}
function selectTab(name: string) {
  set(languageOpen, false);
  set(selected, name);
  clearReview();
}
async function operate(op: Intent) {
  if (read(busy)) return;
  const ticket = generation;
  set(busy, true);
  set(actionError, null);
  clearReview();
  try {
    const data = await plugin.request('vmono.pr', op);
    if (ticket !== generation) return;
    if (op.action !== 'diff') await refresh();
    if (ticket === generation) {
      set(report, data);
      if (op.action === 'create') {
        set(summary, '');
        set(target, '');
        set(prRepos, []);
      }
    }
  } catch (e) {
    if (ticket === generation) {
      await refresh();
      if (ticket === generation) set(actionError, e instanceof Error ? e.message : String(e));
    }
  } finally {
    set(busy, false);
  }
}

function pullRequests(t: Translate, view: View) {
  const root = view.workspace!.path,
    list = view.prs ?? [],
    selectedId = read(detail);
  const targets = view.workspaces.filter((w) => w.path !== root);
  const repos = read(prRepos);
  const candidates = [
    { name: '.', branch: view.workspace!.branch, sha: view.workspace!.sha },
    ...view.workspace!.repos.filter((r) => r.mounted && r.reason !== 'drift'),
  ];
  const focus = list.find((p) => p.id === selectedId);
  const disabled = read(busy),
    data = read(report),
    confirm = read(pending);
  const issue = view.recovery;
  const name = (path: string) =>
    view.workspaces.find((w) => w.path === path)?.name ?? path.split('/').pop() ?? path;
  const act = (title: Copy, op: Intent, blocked = false) => (
    <Button
      disabled={disabled || blocked}
      variant="outline"
      onPress={() => {
        if (['preview', 'diff', 'create'].includes(op.action)) void operate(op);
        else set(pending, op);
      }}
    >
      {t(title)}
    </Button>
  );
  const groups = [
    {
      title: t('Incoming'),
      rows: list.filter((p) => p.target === root && ['open', 'integrating'].includes(p.state)),
    },
    {
      title: t('Outgoing'),
      rows: list.filter((p) => p.source === root && ['open', 'integrating'].includes(p.state)),
    },
    { title: t('History'), rows: list.filter((p) => !['open', 'integrating'].includes(p.state)) },
  ];
  const confirmation = confirm && (
    <Callout tone="warning">
      <Text>{t('Confirm action') + ' · ' + label(t, confirm.action) + ' #' + confirm.id}</Text>
      <Text size="xs">{confirm.reason || root}</Text>
      <Row wrap>
        <Button disabled={disabled} onPress={() => operate(confirm)}>
          {t('Confirm')}
        </Button>
        <Button onPress={() => set(pending, null)}>{t('Cancel')}</Button>
      </Row>
    </Callout>
  );
  return (
    <Stack gap="sm">
      {issue && (
        <Card>
          <Text tone="warning">{t('Recovery') + ' · #' + issue.pr + ' · ' + issue.phase}</Text>
          <Text size="xs">{issue.target}</Text>
          {issue.target === root && (
            <Row wrap>
              {act('Resume', { root, action: 'resume', id: issue.pr }, issue.phase === 'rolling-back')}
              {act('Abort', { root, action: 'abort', id: issue.pr })}
            </Row>
          )}
        </Card>
      )}
      {confirmation}
      {data?.message && <Text tone="success">{data.message}</Text>}
      {!focus && targets.length > 0 && (
        <Collapsible title={t('Create PR')} defaultOpen={false}>
          <Select
            label={t('Target')}
            placeholder={t('Choose worktree')}
            options={targets.map((w) => ({ label: w.name + ' · ' + w.path, value: w.path }))}
            value={read(target)}
            onChange={(v) => set(target, v)}
          />
          <Text weight="medium">{t('Repositories to submit')}</Text>
          {candidates.map((repo) => (
            <Checkbox
              key={repo.name}
              label={repo.name === '.' ? t('Workspace root (.)') : repo.name}
              description={[repo.branch, repo.sha?.slice(0, 10)].filter(Boolean).join(' · ')}
              checked={repos.includes(repo.name)}
              disabled={disabled}
              onChange={(checked) => {
                const current = read(prRepos);
                set(prRepos, checked ? [...current, repo.name] : current.filter((n) => n !== repo.name));
              }}
            />
          ))}
          <Input label={t('Summary')} value={read(summary)} onChange={(v) => set(summary, v)} />
          {act(
            'Create PR',
            { root, action: 'create', repos, target: read(target), summary: read(summary) },
            !read(target) || !repos.length
          )}
        </Collapsible>
      )}
      {focus ? (
        <Stack gap="sm">
          <Button
            variant="ghost"
            onPress={() => {
              set(detail, null);
              clearReview();
            }}
          >
            {t('Back to list')}
          </Button>
          <Card>
            <Row wrap>
              <Heading level={3}>{'#' + focus.id + '  ' + focus.summary}</Heading>
              <Badge>{label(t, focus.state)}</Badge>
            </Row>
            <Text size="xs">{focus.source + ' → ' + focus.target}</Text>
            {focus.origin && (
              <Text size="xs">{t('Origin') + ' · ' + Object.values(focus.origin).join(' · ')}</Text>
            )}
            {focus.previousPr && <Text size="xs">{t('Previous PR') + ' #' + focus.previousPr}</Text>}
            {focus.rejection && (
              <Text tone="warning">
                {[focus.rejection.reason, focus.rejection.repo, ...(focus.rejection.files ?? [])]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            )}
            <Separator />
            {focus.slices.map((s) => {
              const r = focus.results?.find((r) => r.name === s.name);
              return (
                <Stack key={s.name} gap="xs">
                  <Text weight="semibold">{s.name + ' · ' + s.branch}</Text>
                  <Text size="xs">{s.base.slice(0, 10) + ' → ' + s.head.slice(0, 10)}</Text>
                  {r && (
                    <Text size="xs" tone="success">
                      {t('merged') + ' · ' + r.before.slice(0, 10) + ' → ' + r.after.slice(0, 10)}
                    </Text>
                  )}
                </Stack>
              );
            })}
            <Row wrap>
              {act('Diff', { root, action: 'diff', id: focus.id })}
              {focus.state === 'open' && focus.target === root && (
                <>
                  {act('Preview', { root, action: 'preview', id: focus.id })}
                  {act('Merge', { root, action: 'merge', id: focus.id })}
                </>
              )}
              {focus.state === 'open' && act('Close PR', { root, action: 'close', id: focus.id })}
            </Row>
            {focus.state === 'open' && focus.target === root && (
              <>
                {agentReview(t, root, focus.id)}
                <Input
                  label={t('Reason for rejection')}
                  value={read(reason)}
                  onChange={(v) => set(reason, v)}
                />
                {act(
                  'Reject',
                  { root, id: focus.id, action: 'reject', reason: read(reason) },
                  !read(reason).trim()
                )}
              </>
            )}
          </Card>
          {data?.files?.map((f) => (
            <Card key={f.name}>
              <Heading level={3}>{f.name}</Heading>
              <Text size="xs">{f.stat || t('No changes')}</Text>
              {f.patch && <CodeView code={f.patch} language="diff" wrap maxHeight="lg" />}
            </Card>
          ))}
        </Stack>
      ) : (
        <>
          {!list.length && <Text muted>{t('No pull requests.')}</Text>}
          {groups
            .filter((g) => g.rows.length > 0)
            .map((group) => (
              <Stack key={group.title} gap="xs">
                <Heading level={3}>{group.title + ' · ' + group.rows.length}</Heading>
                {group.rows.map((p) => (
                  <Card key={p.id}>
                    <Row justify="between" wrap>
                      <Button
                        disabled={disabled}
                        onPress={() => {
                          set(detail, p.id);
                          clearReview();
                        }}
                      >
                        {'PR #' + p.id}
                      </Button>
                      <Badge
                        tone={
                          p.state === 'merged' ? 'success' : p.state === 'rejected' ? 'warning' : 'accent'
                        }
                      >
                        {label(t, p.state)}
                      </Badge>
                    </Row>
                    <Text weight="medium">{p.summary}</Text>
                    <Text muted size="xs">
                      {name(p.source) +
                        ' → ' +
                        name(p.target) +
                        ' · ' +
                        p.slices.filter((s) => s.head !== s.base).length +
                        ' ' +
                        t('changed repos')}
                    </Text>
                  </Card>
                ))}
              </Stack>
            ))}
        </>
      )}
    </Stack>
  );
}
function checkoutPath(root: string, path: string) {
  const prefix = root.replace(/[\\/]$/, '') + (root.includes('\\') ? '\\' : '/');
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function accept(view: View) {
  // A worker push or mutation result supersedes any snapshot already in flight.
  ++snapshotRevision;
  const previous = read(state);
  const prior = previous?.workspace;
  const ws = view.workspace;
  const changed =
    prior?.path !== ws?.path || prior?.branch !== ws?.branch || prior?.isVmonoWorkspace !== ws?.isVmonoWorkspace;
  set(state, view);
  if (changed || read(reviewDraft) === view.reviewInstructions) set(reviewDraft, null);
  if (previous?.reviewInstructions !== view.reviewInstructions) {
    ++copyRevision;
    set(copyResult, null);
  }
  const lostSelection = read(prRepos).some(
    (name) => name !== '.' && !ws?.repos.some((r) => r.name === name && r.mounted && r.reason !== 'drift')
  );
  if (changed || lostSelection) set(prRepos, []);
  if (changed) {
    set(languageOpen, false);
    switchSection('mounted');
    ++generation;
    clearReview();
    set(detail, null);
    set(target, '');
    set(summary, '');
    set(actionError, null);
    if (read(selected) !== 'Worktree') {
      set(
        selected,
        view.recovery || view.prs?.some((p) => p.state === 'open' && p.target === ws?.path)
          ? 'Pull requests'
          : 'Workspace'
      );
    }
  }
}
async function refresh() {
  const revision = ++snapshotRevision;
  set(actionError, null);
  try {
    const view = await plugin.request('vmono.snapshot');
    if (revision === snapshotRevision) accept(view);
  } catch (e) {
    if (revision === snapshotRevision) set(actionError, String(e));
  }
}

async function chooseLanguage(language: Language) {
  set(languageOpen, false);
  if (read(state)?.language === language) return;
  try {
    await settings.set('language', language);
    const current = read(state);
    if (current) set(state, { ...current, language });
  } catch {
    set(actionError, 'Language update failed');
  }
}

async function perform(request: () => Promise<View>, change?: RepoEdit | 'review') {
  if (read(busy)) return;
  const ticket = generation;
  set(busy, true);
  set(actionError, null);
  try {
    const view = await request();
    if (ticket !== generation) return;
    accept(view);
    if (change === 'review') {
      set(reviewDraft, null);
      return;
    }
    set(expanded, null);
    set(draft, null);
    if (change?.action === 'add' || change?.action === 'edit') {
      const position = view.workspace?.declarations.findIndex((r) => r.name === change.name.trim()) ?? -1;
      if (position >= 0) {
        filter('');
        set(page, Math.floor(position / pageSize));
      }
    }
  } catch (err) {
    if (ticket === generation) {
      set(actionError, err instanceof Error ? err.message : 'Workspace update failed');
    }
  } finally {
    set(busy, false);
  }
}

function update(root: string, change?: RepoEdit) {
  return perform(
    () =>
      change
        ? plugin.request('vmono.repo.edit', { root, change })
        : plugin.request('vmono.workspace.init', { root }),
    change
  );
}

function mountAction(root: string, change: MountChange) {
  return perform(() => plugin.request('vmono.mount', { root, change }));
}

function uninstallControls(t: Translate, info: View['installs']) {
  if (!info) return null;
  const entries = (['cli', 'skill'] as const).filter((kind) =>
    ['installed', 'outdated'].includes(info[kind].status)
  );
  if (!entries.length) return null;
  return (
    <Row gap="xs" wrap>
      {entries.map((kind) => (
        <Button
          key={kind}
          variant="outline"
          size="xs"
          tooltip={info[kind].path}
          disabled={read(busy) || !!read(draft)}
          onPress={() => perform(() => plugin.request('vmono.installation.remove', { kind }))}
        >
          {t(kind === 'cli' ? 'Uninstall vmono CLI' : 'Uninstall Global Skill')}
        </Button>
      ))}
    </Row>
  );
}

function installations(t: Translate, view: View) {
  const info = view.installs;
  const ws = view.workspace;
  if (!info || !ws?.isVmonoWorkspace) return null;
  const root = ws.path;
  const { skill, repo, cli } = info;
  const needsSkill = skill.status !== 'installed' && repo?.status !== 'installed';
  const ignored = repo?.status === 'installed' && repo.ignored;
  if (!needsSkill && !ignored && cli.status === 'installed') return null;

  function issue(title: string, entry: Installation) {
    if (entry.status === 'installed') return null;
    return (
      <Text size="xs" tone="warning">
        {[title, t(entry.status), entry.path].join(' · ')}
      </Text>
    );
  }
  function option(scope: 'repo' | 'global', entry: Installation) {
    const global = scope === 'global';
    if (entry.status === 'conflict' || entry.status === 'error')
      return issue(t(global ? 'Global Skill' : 'Repository Skill'), entry);
    const update = entry.status === 'outdated';
    return (
      <Button
        icon={global ? 'globe' : 'folder'}
        variant="outline"
        tooltip={entry.path}
        disabled={read(busy) || !!read(draft)}
        onPress={() => perform(() => plugin.request('vmono.skill.install', { root, scope }))}
      >
        {global
          ? t(update ? 'Update globally' : 'Install globally')
          : t(update ? 'Update in repository' : 'Install in repository')}
      </Button>
    );
  }
  return (
    <Stack gap="sm">
      {needsSkill && (
        <Box background="muted" border radius="md" padding="sm" gap="sm">
          <Text weight="semibold">{t('Install Skill')}</Text>
          <Text size="xs" muted>
            {t(
              'Choose one location. A global link works across projects. A repository copy can be shared through Git.'
            )}
          </Text>
          <Row gap="xs" wrap>
            {option('global', skill)}
            {repo && option('repo', repo)}
          </Row>
        </Box>
      )}
      {issue('vmono', cli)}
      {ignored && (
        <Text size="xs" tone="warning">
          {t('Git ignores the repository Skill. Check your ignore rules.')}
        </Text>
      )}
    </Stack>
  );
}

function repoEditor(t: Translate, form: Draft, disabled: boolean) {
  const edit = Boolean(form.previousName);
  const change = (fields: Partial<Declaration>) => set(draft, { ...read(draft)!, ...fields });
  const save = () => {
    const current = read(draft);
    if (!current || current.root !== form.root) return;
    void update(current.root, {
      action: current.previousName ? 'edit' : 'add',
      name: current.name,
      ...(current.previousName ? { previousName: current.previousName } : {}),
      repoPath: current.path,
      ...(current.sourceRepo ? { url: current.sourceRepo } : {}),
      ...(current.baseBranch !== undefined ? { base: current.baseBranch } : {}),
    });
  };
  return (
    <Card>
      <Text weight="semibold">{t(edit ? 'Edit repository' : 'New repository')}</Text>
      <Input
        label={t('Repository name')}
        placeholder="web-client"
        value={form.name}
        onChange={(name) => change({ name })}
        disabled={disabled}
      />
      <Input
        label={t('Checkout path (optional)')}
        placeholder="repos/<name>"
        value={form.path}
        onChange={(path) => change({ path })}
        disabled={disabled}
      />
      <Input
        label={t('Git URL')}
        value={form.sourceRepo ?? ''}
        onChange={(sourceRepo) => change({ sourceRepo })}
        disabled={disabled}
      />
      <Input
        label={t('Base branch')}
        value={form.baseBranch ?? ''}
        onChange={(baseBranch) => change({ baseBranch })}
        disabled={disabled}
      />
      <Text size="xs" muted>
        {t('Relative paths start at the Git root. Saving changes the list only.')}
      </Text>
      <Row gap="xs" wrap>
        <Button
          icon="check"
          tone="accent"
          variant="solid"
          disabled={disabled || !form.name.trim()}
          onPress={save}
        >
          {t('Save')}
        </Button>
        <Button variant="outline" disabled={disabled} onPress={() => set(draft, null)}>
          {t('Cancel')}
        </Button>
      </Row>
    </Card>
  );
}

function repoToggle(
  t: Translate,
  name: string,
  mode: 'details' | 'mount',
  disabled: boolean,
  description?: string
) {
  const current = read(expanded);
  const open = current?.name === name && current.mode === mode;
  const label = t(mode === 'mount' ? 'Mount' : 'Repository details') + ' · ' + name;
  return (
    <IconButton
      size="xs"
      icon={open ? 'close' : mode === 'mount' ? 'plug' : 'more'}
      label={label}
      tooltip={description ? label + '\n' + description : label}
      variant={open ? 'solid' : 'outline'}
      tone={open ? 'accent' : 'neutral'}
      disabled={disabled}
      onPress={() => set(expanded, open ? null : { name, mode })}
    />
  );
}

function editButton(t: Translate, ws: WorkspaceState, r: Declaration, disabled: boolean) {
  return (
    <IconButton
      size="xs"
      variant="outline"
      icon="edit"
      label={t('Edit') + ' · ' + r.name}
      tooltip={t('Edit')}
      disabled={disabled}
      onPress={() => {
        set(expanded, null);
        set(draft, { ...r, root: ws.path, previousName: r.name });
      }}
    />
  );
}

function gitState(t: Translate, dirty: boolean | null) {
  return t(dirty === null ? 'unknown' : dirty ? 'changed' : 'clean');
}

function repositoryHeader(
  t: Translate,
  r: RowData,
  description: string | undefined,
  disabled: boolean,
  action?: OrcaNode
) {
  return (
    <Box direction="row" align="center" gap="sm" wrap={false}>
      <Box grow minWidth={0} gap="none">
        <Text truncate weight="semibold">
          {r.name}
        </Text>
        {description && (
          <Text truncate size="xs" muted>
            {description}
          </Text>
        )}
      </Box>
      <Box direction="row" shrink={false} align="center" gap="xs">
        {action}
        {repoToggle(t, r.name, 'details', disabled, description)}
      </Box>
    </Box>
  );
}

function mountedRepository(t: Translate, ws: WorkspaceState, r: RepoEntry, entry?: Declaration) {
  const disabled = read(busy);
  const open = read(expanded);
  const detached = !r.branch || r.branch === 'detached';
  return (
    <Box key={r.name} background="muted" border radius="md" padding="sm" gap="xs">
      {repositoryHeader(t, r, entry?.description, disabled)}
      <Row gap="xs" wrap>
        <Text size="xs" muted>
          {[detached ? t('detached') : r.branch, r.sha?.slice(0, 8) || t('unknown')].join(' · ')}
        </Text>
        {r.dirty !== false && <Badge tone="warning">{gitState(t, r.dirty)}</Badge>}
      </Row>
      {open?.name === r.name && open.mode === 'details' && (
        <>
          {entry?.description && <Text size="xs">{entry.description}</Text>}
          <Row gap="xs" wrap>
            <Text size="xs" muted>
              {checkoutPath(ws.path, r.path)}
            </Text>
            {r.dirty === false && <Badge tone="success">{t('clean')}</Badge>}
          </Row>
          {r.localMount === false ? (
            <Text muted size="xs">
              {t('External checkout. Manage it at its original path.')}
            </Text>
          ) : (
            <Row wrap gap="xs">
              <Button
                size="xs"
                icon="remove"
                variant="outline"
                disabled={disabled}
                tone="danger"
                onPress={() => mountAction(ws.path, { name: r.name, action: 'unmount' })}
              >
                {t('Unmount')}
              </Button>
            </Row>
          )}
        </>
      )}
    </Box>
  );
}

type RowData = {
  name: string;
  path: string;
  sourceRepo?: string | null;
  baseBranch?: string | null;
  devBranch?: string | null;
};

function catalogRow(
  t: Translate,
  ws: WorkspaceState,
  r: RowData,
  entry: Declaration | undefined,
  disabled: boolean
) {
  const main = isMain(ws);
  const open = read(expanded);
  const mode = open?.name === r.name ? open.mode : null;
  const sources = (read(state)?.worktrees ?? []).filter((w) => !w.current && w.mountedCount);
  const ref = open?.base?.trim();
  const mount = () =>
    mountAction(ws.path, {
      name: r.name,
      action: 'mount',
      ...(open?.from ? { from: open.from } : ref ? { base: ref } : {}),
    });
  return (
    <Box key={r.name} border radius="md" padding="sm" gap="sm">
      {repositoryHeader(
        t,
        r,
        entry?.description,
        disabled,
        main ? entry && editButton(t, ws, entry, disabled) : repoToggle(t, r.name, 'mount', disabled)
      )}
      {mode === 'mount' && !main && open && (
        <Stack gap="xs">
          {sources.length > 0 && (
            <Select
              label={t('Start from')}
              value={open.from || 'ref'}
              options={[
                { label: t('Branch or commit'), value: 'ref' },
                ...sources.map((w) => ({ label: w.name + ' · ' + w.path, value: w.path })),
              ]}
              onChange={(v) => set(expanded, { ...open, from: v === 'ref' ? undefined : v })}
            />
          )}
          {!open.from && (
            <Input
              label={t('Branch or commit')}
              placeholder={r.baseBranch || t('Repository default')}
              value={open.base ?? ''}
              onChange={(base) => set(expanded, { ...open, base })}
            />
          )}
          <Row gap="xs">
            <Button size="xs" icon="plug" variant="outline" disabled={disabled} onPress={mount}>
              {t('Mount')}
            </Button>
          </Row>
        </Stack>
      )}
      {mode === 'details' && (
        <Stack gap="xs">
          {entry?.description && <Text size="xs">{entry.description}</Text>}
          {r.sourceRepo && (
            <Text muted size="xs">
              {r.sourceRepo}
            </Text>
          )}
          <Text muted size="xs">
            {[
              entry ? ws.staticSource : t('Local discovery'),
              r.baseBranch ? t('Base') + ' ' + r.baseBranch : r.devBranch,
              checkoutPath(ws.path, r.path),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {entry && (
            <Row gap="xs" wrap>
              {!main && editButton(t, ws, entry, disabled)}
              <IconButton
                size="xs"
                icon="delete"
                label={t('Remove') + ' · ' + entry.name}
                tooltip={t('Remove')}
                variant="outline"
                tone="danger"
                disabled={disabled}
                onPress={() => update(ws.path, { action: 'remove', name: entry.name })}
              />
            </Row>
          )}
        </Stack>
      )}
    </Box>
  );
}

function repositories(t: Translate, ws: WorkspaceState) {
  const main = isMain(ws);
  const tab = read(section);
  const form = read(draft);
  const disabled = read(busy);
  const declared = new Map(ws.declarations.map((r) => [r.name, r]));
  const active = new Map(ws.repos.map((r) => [r.name, r]));
  const mounted = ws.repos.filter((r) => r.mounted);
  // The other tab includes active but unmounted entries plus catalog-only names, once each.
  const other = [
    ...ws.repos.filter((r) => !r.mounted),
    ...ws.declarations.filter((r) => !active.has(r.name)),
  ];
  const showMounted = !main && tab === 'mounted';
  const rows: RowData[] = main ? ws.declarations : other;
  const term = read(search).trim().toLowerCase();
  const matches = term
    ? rows.filter((r) =>
        [r.name, declared.get(r.name)?.description, r.sourceRepo, r.path, r.baseBranch, r.devBranch].some(
          (v) => v?.toLowerCase().includes(term)
        )
      )
    : rows;
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const index = Math.min(read(page), pages - 1);
  const start = index * pageSize;
  const toggle = (key: 'mounted' | 'other', count: number) => (
    <Button
      variant={(key === 'mounted') === showMounted ? 'solid' : 'outline'}
      tone={(key === 'mounted') === showMounted ? 'accent' : 'neutral'}
      icon={(key === 'mounted') === showMounted ? 'check' : undefined}
      size="sm"
      onPress={() => switchSection(key)}
    >
      {t(key === 'mounted' ? 'Mounted' : 'Other') + ' (' + count + ')'}
    </Button>
  );
  return (
    <Stack gap="sm">
      <Row align="center" justify="between" wrap>
        {main ? (
          <Heading level={3}>{t('Repository catalog') + ' (' + ws.declarations.length + ')'}</Heading>
        ) : (
          <Row gap="xs" wrap>
            {toggle('mounted', mounted.length)}
            {toggle('other', other.length)}
          </Row>
        )}
        {!showMounted && !form && (
          <IconButton
            icon="add"
            variant="outline"
            label={t('Add repository')}
            tooltip={t('Add repository')}
            disabled={disabled}
            onPress={() => {
              set(expanded, null);
              set(draft, { root: ws.path, name: '', path: '' });
            }}
          />
        )}
      </Row>
      {showMounted ? (
        <Stack gap="sm">
          {!mounted.length && <Text muted>{t('No mounted repositories.')}</Text>}
          {mounted.map((r) => mountedRepository(t, ws, r, declared.get(r.name)))}
        </Stack>
      ) : (
        <Stack gap="sm">
          <Input
            type="search"
            labelHidden
            label={t('Search repositories')}
            placeholder={t('Name, description, source or path')}
            value={read(search)}
            onChange={filter}
            disabled={!!form}
          />
          {!!read(search) && (
            <Row justify="between" align="center">
              <Text muted size="xs">
                {matches.length + ' / ' + rows.length + ' · ' + t('matches')}
              </Text>
              <IconButton
                size="xs"
                icon="close"
                label={t('Clear')}
                tooltip={t('Clear')}
                disabled={!!form}
                onPress={() => filter('')}
              />
            </Row>
          )}
          {form && !form.previousName && repoEditor(t, form, disabled)}
          {!matches.length && (
            <Text muted>
              {t(term ? 'No matches.' : main ? 'No repositories declared.' : 'No other repositories.')}
            </Text>
          )}
          {matches.slice(start, start + pageSize).map((r) => {
            const entry = declared.get(r.name);
            if (entry && form?.previousName === r.name) return repoEditor(t, form, disabled);
            return catalogRow(t, ws, r, entry, disabled || !!form);
          })}
          {pages > 1 && (
            <Row justify="between" wrap>
              <Button disabled={!!form || !index} onPress={() => changePage(index - 1)}>
                {t('Previous')}
              </Button>
              <Text size="xs">{index + 1 + ' / ' + pages}</Text>
              <Button disabled={!!form || index + 1 === pages} onPress={() => changePage(index + 1)}>
                {t('Next')}
              </Button>
            </Row>
          )}
        </Stack>
      )}
    </Stack>
  );
}

function workspace(t: Translate, view?: View | null) {
  const ws = view?.workspace;
  if (!ws) return (
    <Stack gap="sm">
      <Text muted>{t('Select a local Git workspace.')}</Text>
      {uninstallControls(t, view?.installs)}
    </Stack>
  );
  const branch = ws.branch === 'detached' ? t('detached') : ws.branch;
  return (
    <Stack gap="sm">
      <Box background={ws.isVmonoWorkspace ? 'accent' : 'muted'} border radius="md" padding="sm" gap="xs">
        <Row justify="between" wrap>
          <Text weight="semibold">{ws.displayName}</Text>
          <Badge tone={ws.isVmonoWorkspace ? 'success' : 'neutral'}>
            {ws.isVmonoWorkspace ? t('Virtual Monorepo workspace') : t('Regular Workspace')}
          </Badge>
        </Row>
        <Text size="xs">
          {ws.isGitRepo
            ? [branch !== ws.displayName && branch, ws.sha?.slice(0, 8), gitState(t, ws.dirty)]
                .filter(Boolean)
                .join(' · ')
            : t('Not a Git repo')}
        </Text>
        {!ws.isGitRepo && (
          <Text tone="warning">{t('You must be in a Git repository to enable Virtual Monorepo.')}</Text>
        )}
        {ws.errors.map((e, i) => (
          <Text key={i} tone="warning">
            {diagnostic(t, e)}
          </Text>
        ))}
        {ws.isGitRepo && !ws.isVmonoWorkspace && (
          <>
            <Text muted size="xs">
              {t(
                'Create config.json and repos.json in .vmono/ to manage repositories and mounts. No commits are made.'
              )}
            </Text>
            <Button
              variant="outline"
              tone="accent"
              icon="play"
              size="xs"
              disabled={read(busy)}
              onPress={() => update(ws.path)}
            >
              {t('Enable Virtual Monorepo')}
            </Button>
          </>
        )}
        {ws.isVmonoWorkspace && (
          <>
            <Row wrap justify="between">
              <Text weight="semibold">.vmono/</Text>
              <Badge tone={ws.ignoredPaths.length ? 'warning' : ws.gitChanges?.length ? 'accent' : 'neutral'}>
                {ws.ignoredPaths.length
                  ? t('Ignored paths')
                  : gitState(t, ws.gitChanges === null ? null : !!ws.gitChanges.length)}
              </Badge>
            </Row>
            {ws.gitChanges?.slice(0, 8).map((line) => (
              <Text key={line} size="xs">
                {line}
              </Text>
            ))}
          </>
        )}
      </Box>
      {ws.isVmonoWorkspace && reviewSettings(t, ws.path, view.reviewInstructions ?? '')}
      {ws.isVmonoWorkspace && installations(t, view)}
      {uninstallControls(t, view.installs)}
      {ws.isVmonoWorkspace && <Separator />}
      {ws.isVmonoWorkspace && repositories(t, ws)}
    </Stack>
  );
}

function worktrees(t: Translate, view: View) {
  const entries = [...(view.worktrees ?? [])].sort(
    (a, b) => Number(b.primary) - Number(a.primary) || Number(b.current) - Number(a.current)
  );
  return (
    <Stack gap="sm">
      {view.worktreeError && <Callout tone="warning">{diagnostic(t, view.worktreeError)}</Callout>}
      {!entries.length && !view.worktreeError && (
        <EmptyState title={t('No worktrees found.')} icon="branch" />
      )}
      {entries.map((entry) => (
        <Box
          key={entry.path}
          background={entry.current ? 'muted' : 'card'}
          border={entry.current ? 'accent' : true}
          radius="md"
          padding="sm"
          gap="xs"
          minWidth={0}
        >
          <Row gap="xs" align="center" wrap>
            <Text weight="semibold">{entry.name}</Text>
            {entry.primary && <Badge>{t('Primary worktree')}</Badge>}
            {entry.current && <Badge tone="accent">{t('Current worktree')}</Badge>}
          </Row>
          <Text size="xs">
            {t('Branch') +
              ' · ' +
              (!entry.branch || entry.branch === 'detached' ? t('detached') : entry.branch)}
          </Text>
          <Text size="xs" muted>
            {entry.path}
          </Text>
          <Row gap="xs" align="center" wrap>
            <Text size="xs" muted>
              {entry.mountedCount +
                ' ' +
                t(entry.mountedCount === 1 ? 'mounted repository' : 'mounted repositories')}
            </Text>
          </Row>
        </Box>
      ))}
    </Stack>
  );
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('vmono.changed', accept));
  void refresh();
  return () => {
    ++generation;
    ++snapshotRevision;
  };
}

export default function Panel() {
  const view = read(state);
  const language = view?.language || 'en';
  const t = translator(language);
  const err = read(actionError);
  const open = read(languageOpen);
  const tab = read(selected);
  return (
    <Stack gap="sm">
      <Row justify="between" align="center" wrap>
        <Heading level={2}>Virtual Monorepo</Heading>
        <Row gap="xs">
          <IconButton
            icon="globe"
            label={t('Language')}
            tooltip={t('Language')}
            tone={open ? 'accent' : 'neutral'}
            variant="outline"
            disabled={!view}
            onPress={() => set(languageOpen, !open)}
          />
          <IconButton
            icon="refresh"
            label={t('Refresh')}
            tooltip={t('Refresh')}
            variant="outline"
            onPress={refresh}
          />
        </Row>
      </Row>
      {open && (
        <Stack align="end">
          <Box background="card" border radius="md" padding="xs">
            <List label={t('Language')}>
              {(['zh', 'en'] as const).map((code) => (
                <ListItem
                  key={code}
                  title={code === 'zh' ? '简体中文' : 'English'}
                  current={language === code}
                  icon={language === code ? 'check' : undefined}
                  onPress={() => chooseLanguage(code)}
                />
              ))}
            </List>
          </Box>
        </Stack>
      )}
      {err && <Callout tone="danger">{diagnostic(t, err)}</Callout>}
      {view?.workspace?.isVmonoWorkspace ? (
        <Tabs label="Virtual Monorepo" value={tab} onChange={selectTab}>
          <Tab label={t('Workspace')} value="Workspace" icon={tab === 'Workspace' ? 'check' : 'folder'}>
            {tab === 'Workspace' && workspace(t, view)}
          </Tab>
          <Tab label={t('Worktree')} value="Worktree" icon={tab === 'Worktree' ? 'check' : 'branch'}>
            {tab === 'Worktree' && worktrees(t, view)}
          </Tab>
          <Tab
            label={t('Pull requests')}
            value="Pull requests"
            icon={tab === 'Pull requests' ? 'check' : 'layers'}
          >
            {tab === 'Pull requests' && pullRequests(t, view)}
          </Tab>
        </Tabs>
      ) : (
        workspace(t, view)
      )}
    </Stack>
  );
}
