import {
  atom,
  Badge,
  Button,
  Card,
  Heading,
  Input,
  Select,
  plugin,
  read,
  Row,
  set,
  settings,
  Stack,
  Text,
  type PanelContext,
} from 'orca';
import type {
  View,
  RepoEdit,
  MountChange,
  Installation,
  Access,
  Declaration,
  WorkspaceState,
  RepoEntry,
  Language,
} from './protocol';
import { diagnostic, isMain, label, translator, type Translate } from './i18n';

const state = atom<View | null>(null);
const actionError = atom<string | null>(null);
const busy = atom(false);
type Draft = Declaration & { root: string; previousName?: string };
const draft = atom<Draft | null>(null);
const tabs = ['Workspace', 'Orchestration'] as const;
const selected = atom<(typeof tabs)[number]>('Workspace');
const section = atom<'mounted' | 'other'>('mounted');
const search = atom('');
const page = atom(0);
const pageSize = 8;

function filter(value: string) {
  set(search, value);
  set(page, 0);
}

function switchSection(next: 'mounted' | 'other') {
  set(section, next);
  set(draft, null);
  set(actionError, null);
  filter('');
}

function accept(view: View) {
  const prior = read(state)?.workspace;
  const ws = view.workspace;
  if (prior?.path !== ws?.path || prior?.branch !== ws?.branch) switchSection('mounted');
  set(state, view);
}

async function refresh() {
  set(actionError, null);
  try {
    accept(await plugin.request('vmo.snapshot'));
  } catch (error) {
    set(actionError, error instanceof Error ? error.message : 'Workspace update failed');
  }
}

async function chooseLanguage(language: Language) {
  try {
    await settings.set('language', language);
    const current = read(state);
    if (current) set(state, { ...current, language });
  } catch {
    set(actionError, 'Language update failed');
  }
}

async function perform(request: () => Promise<View>, change?: RepoEdit) {
  if (read(busy)) return;
  set(busy, true);
  set(actionError, null);
  try {
    const view = await request();
    accept(view);
    set(draft, null);
    if (change?.action === 'add' || change?.action === 'edit') {
      const position = view.workspace?.declarations.findIndex((r) => r.name === change.name.trim()) ?? -1;
      if (position >= 0) {
        filter('');
        set(page, Math.floor(position / pageSize));
      }
    }
  } catch (err) {
    set(actionError, err instanceof Error ? err.message : 'Workspace update failed');
  } finally {
    set(busy, false);
  }
}

function update(root: string, change?: RepoEdit) {
  return perform(
    () =>
      change
        ? plugin.request('vmo.repo.edit', { root, change })
        : plugin.request('vmo.workspace.init', { root }),
    change
  );
}

function mountAction(root: string, change: MountChange) {
  return perform(() => plugin.request('vmo.mount', { root, change }));
}

function installations(t: Translate, view: View) {
  const info = view.installs;
  if (!info) return null;
  const ws = view.workspace;
  const repo = info.repo;
  function item(title: string, entry: Installation) {
    const warning = entry.status === 'conflict' || entry.status === 'error';
    return (
      <Text size="xs" tone={warning ? 'warning' : 'neutral'}>
        {title + ' · ' + t(entry.status) + (warning ? ' · ' + entry.path : '')}
      </Text>
    );
  }
  return (
    <Stack gap="xs">
      <Row gap="sm" wrap>
        {item(t('Global skill'), info.skill)}
        {item('CLI', info.cli)}
        {item('vmo', info.alias)}
        {repo && item(t('Repo skill'), repo)}
      </Row>
      {!info.auto && (
        <Text size="xs" muted>
          {t('Automatic installation is off.')}
        </Text>
      )}
      {[info.skill, info.cli, info.alias, repo].some((i) => i?.status === 'conflict') && (
        <Text size="xs" tone="warning">
          {t('Path conflict. Existing files and unrelated links were left untouched.')}
        </Text>
      )}
      {repo?.ignored && (
        <Text size="xs" tone="warning">
          {t('Git ignores the repository skill. Check your ignore rules.')}
        </Text>
      )}
      {ws?.isGitRepo && (repo?.status === 'outdated' || repo?.status === 'missing') && (
        <Button
          variant="ghost"
          disabled={read(busy) || !!read(draft)}
          onPress={() => perform(() => plugin.request('vmo.skill.install', { root: ws.path }))}
        >
          {t(repo.status === 'outdated' ? 'Update repo skill' : 'Install skill in repo')}
        </Button>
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
      access: current.access,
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
      <Select
        label={t('Access')}
        value={form.access}
        options={[
          { label: t('Write'), value: 'write' },
          { label: t('Read-only'), value: 'read-only' },
        ]}
        onChange={(access) => change({ access: access as Access })}
        disabled={disabled}
      />
      <Text size="xs" muted>
        {t('Relative paths start at the Git root. Saving changes the list only.')}
      </Text>
      <Row gap="xs" wrap>
        <Button variant="solid" disabled={disabled || !form.name.trim()} onPress={save}>
          {t('Save')}
        </Button>
        <Button variant="ghost" disabled={disabled} onPress={() => set(draft, null)}>
          {t('Cancel')}
        </Button>
      </Row>
    </Card>
  );
}

function actions(t: Translate, ws: WorkspaceState, r: Declaration, disabled: boolean) {
  return (
    <Row gap="xs" wrap>
      <Button
        variant="ghost"
        disabled={disabled}
        onPress={() => set(draft, { ...r, root: ws.path, previousName: r.name })}
      >
        {t('Edit')}
      </Button>
      <Button
        variant="ghost"
        disabled={disabled}
        onPress={() =>
          update(ws.path, {
            action: 'access',
            name: r.name,
            access: r.access === 'write' ? 'read-only' : 'write',
          })
        }
      >
        {t(r.access === 'write' ? 'Make read-only' : 'Allow writes')}
      </Button>
      <Button
        variant="ghost"
        disabled={disabled}
        onPress={() => update(ws.path, { action: 'remove', name: r.name })}
      >
        {t('Remove')}
      </Button>
    </Row>
  );
}

function gitState(t: Translate, dirty: boolean | null) {
  return t(dirty === null ? 'unknown' : dirty ? 'changed' : 'clean');
}

function mountedCard(t: Translate, ws: WorkspaceState, r: RepoEntry) {
  const disabled = read(busy);
  return (
    <Card key={r.name}>
      <Row justify="between" wrap>
        <Text weight="semibold">{r.name}</Text>
        <Badge>{t(r.access)}</Badge>
      </Row>
      <Text size="xs">
        {[
          !r.branch || r.branch === 'detached' ? t('detached') : r.branch,
          r.sha?.slice(0, 8) || t('unknown'),
          gitState(t, r.dirty),
        ].join(' · ')}
      </Text>
      <Text size="xs" muted>
        {r.path}
      </Text>
      <Badge tone={r.writable ? 'success' : 'neutral'}>
        {t(r.writable ? 'Worker writes' : 'No agent writes')}
      </Badge>
      {r.localMount === false ? (
        <Text muted size="xs">
          {t('External checkout. Manage it at its original path.')}
        </Text>
      ) : (
        <Row wrap gap="xs">
          <Button
            variant="ghost"
            disabled={disabled}
            onPress={() =>
              mountAction(ws.path, {
                name: r.name,
                action: 'access',
                access: r.access === 'write' ? 'read-only' : 'write',
              })
            }
          >
            {t(r.access === 'write' ? 'Make read-only' : 'Allow writes')}
          </Button>
          <Button
            variant="ghost"
            disabled={disabled}
            onPress={() => mountAction(ws.path, { name: r.name, action: 'unmount' })}
          >
            {t('Unmount')}
          </Button>
        </Row>
      )}
    </Card>
  );
}

type RowData = {
  name: string;
  path: string;
  access: Access;
  sourceRepo?: string | null;
  baseBranch?: string | null;
  devBranch?: string | null;
};

function repositories(t: Translate, ws: WorkspaceState) {
  const main = isMain(ws);
  const tab = read(section);
  const form = read(draft);
  const disabled = read(busy);
  const declared = new Map(ws.declarations.map((r) => [r.name, r]));
  const active = new Map(ws.repos.map((r) => [r.name, r]));
  const mounted = ws.repos.filter((r) => r.mounted);
  // The other tab includes active but unmounted entries plus catalog-only names, once each.
  const other = [...ws.repos.filter((r) => !r.mounted), ...ws.declarations.filter((r) => !active.has(r.name))];
  const showMounted = !main && tab === 'mounted';
  const rows: RowData[] = main ? ws.declarations : other;
  const term = read(search).trim().toLowerCase();
  const matches = term
    ? rows.filter((r) =>
        [r.name, r.sourceRepo, r.path, r.baseBranch, r.devBranch].some((v) => v?.toLowerCase().includes(term))
      )
    : rows;
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const index = Math.min(read(page), pages - 1);
  const start = index * pageSize;
  const toggle = (key: 'mounted' | 'other', count: number) => (
    <Button
      variant={(key === 'mounted') === showMounted ? 'solid' : 'ghost'}
      onPress={() => switchSection(key)}
    >
      {t(key === 'mounted' ? 'Mounted' : 'Other') + ' (' + count + ')'}
    </Button>
  );
  return (
    <Stack gap="sm">
      <Heading level={3}>
        {t(main ? 'Repository catalog' : 'Repositories')}
        {main ? ' (' + ws.declarations.length + ')' : ''}
      </Heading>
      {!main && (
        <Row gap="xs" wrap>
          {toggle('mounted', mounted.length)}
          {toggle('other', other.length)}
        </Row>
      )}
      {showMounted ? (
        <Stack gap="sm">
          {!mounted.length && <Text muted>{t('No mounted repositories.')}</Text>}
          {mounted.map((r) => mountedCard(t, ws, r))}
        </Stack>
      ) : (
        <Stack gap="sm">
          <Text size="xs">
            {t('Repository catalog')} · {ws.staticSource}
          </Text>
          <Input
            label={t('Search repositories')}
            placeholder={t('Name, source or path')}
            value={read(search)}
            onChange={filter}
            disabled={!!form}
          />
          <Row justify="between" wrap>
            <Text muted size="xs">
              {matches.length + ' / ' + rows.length + ' · ' + t('matches')}
            </Text>
            {!!read(search) && (
              <Button variant="ghost" disabled={!!form} onPress={() => filter('')}>
                {t('Clear')}
              </Button>
            )}
            {!form && (
              <Button
                disabled={disabled}
                onPress={() => set(draft, { root: ws.path, name: '', path: '', access: 'write' })}
              >
                {t('Add repository')}
              </Button>
            )}
          </Row>
          {form && !form.previousName && repoEditor(t, form, disabled)}
          {!matches.length && (
            <Text muted>
              {t(term ? 'No matches.' : main ? 'No repositories declared.' : 'No other repositories.')}
            </Text>
          )}
          {matches.slice(start, start + pageSize).map((r) => {
            const entry = declared.get(r.name);
            if (entry && form?.previousName === r.name) return repoEditor(t, form, disabled);
            const info = [r.sourceRepo, r.baseBranch ? t('Base') + ' ' + r.baseBranch : r.devBranch, r.path]
              .filter(Boolean)
              .join(' · ');
            return (
              <Card key={r.name}>
                <Row justify="between" wrap>
                  <Text weight="semibold">{r.name}</Text>
                  <Badge tone={r.access === 'write' ? 'accent' : 'neutral'}>{t(r.access)}</Badge>
                </Row>
                {!!info && (
                  <Text muted size="xs">
                    {info}
                  </Text>
                )}
                {!main && !entry && (
                  <Text size="xs" muted>
                    {t('Local discovery')}
                  </Text>
                )}
                {!main && (
                  <Row wrap gap="xs">
                    <Button
                      disabled={disabled || !!form}
                      onPress={() => mountAction(ws.path, { name: r.name, action: 'mount', access: 'write' })}
                    >
                      {t('Mount (write)')}
                    </Button>
                    <Button
                      disabled={disabled || !!form}
                      onPress={() =>
                        mountAction(ws.path, { name: r.name, action: 'mount', access: 'read-only' })
                      }
                    >
                      {t('Mount (read-only)')}
                    </Button>
                  </Row>
                )}
                {entry && actions(t, ws, entry, disabled || !!form)}
              </Card>
            );
          })}
          {pages > 1 && (
            <Row justify="between" wrap>
              <Button disabled={!!form || !index} onPress={() => set(page, index - 1)}>
                {t('Previous')}
              </Button>
              <Text size="xs">{index + 1 + ' / ' + pages}</Text>
              <Button disabled={!!form || index + 1 === pages} onPress={() => set(page, index + 1)}>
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
  if (!ws)
    return (
      <Stack>
        {view && installations(t, view)}
        <Text muted>{t('Select a local Git workspace.')}</Text>
      </Stack>
    );
  const branch = ws.branch === 'detached' ? t('detached') : ws.branch;
  return (
    <Stack gap="sm">
      <Card>
        <Row justify="between" wrap>
          <Text weight="semibold">{ws.displayName}</Text>
          <Badge tone={ws.isVmoWorkspace ? 'success' : 'neutral'}>
            {ws.isVmoWorkspace ? t('VMO workspace') : t('Regular Workspace')}
          </Badge>
        </Row>
        <Text size="xs">
          {ws.isGitRepo
            ? [branch, ws.sha?.slice(0, 8), gitState(t, ws.dirty)].filter(Boolean).join(' · ')
            : t('Not a Git repo')}
        </Text>
        <Text muted size="xs">
          {ws.path}
        </Text>
        {!ws.isGitRepo && (
          <Text tone="warning">
            {t('You must be in a Git repository to enable Virtual Monorepo Orchestration.')}
          </Text>
        )}
        {ws.errors.map((e, i) => (
          <Text key={i} tone="warning">
            {diagnostic(t, e)}
          </Text>
        ))}
        {ws.isGitRepo && !ws.isVmoWorkspace && (
          <>
            <Text muted size="xs">
              {t('Create virtual-monorepo/config.json and repos.json for Git review.')}
            </Text>
            <Button variant="solid" disabled={read(busy)} onPress={() => update(ws.path)}>
              {t('Enable Virtual Monorepo Orchestration')}
            </Button>
          </>
        )}
        {ws.isVmoWorkspace && (
          <>
            <Row wrap justify="between">
              <Text weight="semibold">virtual-monorepo/</Text>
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
        {view && installations(t, view)}
      </Card>
      {ws.isVmoWorkspace && repositories(t, ws)}
    </Stack>
  );
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('vmo.changed', accept));
  void refresh();
}

export default function Panel() {
  const view = read(state);
  const language = view?.language || 'en';
  const t = translator(language);
  const tab = read(selected);
  const err = read(actionError);
  const runtime = view?.runtime;
  return (
    <Stack gap="md">
      <Row justify="between" wrap>
        <Heading>{t('Virtual Monorepo Orchestration')}</Heading>
        <Row gap="xs">
          <Button
            variant="ghost"
            disabled={!view}
            onPress={() => chooseLanguage(language === 'zh' ? 'en' : 'zh')}
          >
            {language === 'zh' ? 'English' : '中文'}
          </Button>
          <Button variant="ghost" onPress={refresh}>
            {t('Refresh')}
          </Button>
        </Row>
      </Row>
      <Row gap="xs" wrap>
        {tabs.map((name) => (
          <Button key={name} variant={tab === name ? 'solid' : 'ghost'} onPress={() => set(selected, name)}>
            {t(name)}
          </Button>
        ))}
      </Row>
      {err && <Text tone="danger">{diagnostic(t, err)}</Text>}
      {tab === 'Workspace' ? (
        workspace(t, view)
      ) : (
        <Stack gap="sm">
          <Heading level={3}>{t('Assignments')}</Heading>
          {!runtime?.assignments.length && <Text muted>{t('No assignments.')}</Text>}
          {runtime?.assignments.map((a) => (
            <Card key={a.parent + '/' + a.name}>
              <Row justify="between">
                <Text weight="semibold">{a.name}</Text>
                <Badge>{label(t, a.state)}</Badge>
              </Row>
              <Text size="xs">{t('Origin') + ' · ' + a.parent}</Text>
              {a.child && <Text size="xs">{t('Worker workspace') + ' · ' + a.child}</Text>}
              {a.runId && <Text size="xs">{t('Run') + ' · ' + a.runId}</Text>}
              {a.taskId && <Text size="xs">{t('Task') + ' · ' + a.taskId}</Text>}
              {a.dispatchId && <Text size="xs">{t('Dispatch') + ' · ' + a.dispatchId}</Text>}
              <Text size="xs">{t('Write') + ' · ' + (a.write.join(', ') || t('none'))}</Text>
              <Text size="xs">{t('Read-only') + ' · ' + (a.read.join(', ') || t('none'))}</Text>
            </Card>
          ))}
          <Heading level={3}>{t('Pull requests')}</Heading>
          {!runtime?.prs.length && <Text muted>{t('No pull requests.')}</Text>}
          {runtime?.prs.map((pr) => (
            <Card key={pr.id}>
              <Row justify="between">
                <Text weight="semibold">{'#' + pr.id + ' ' + pr.name}</Text>
                <Badge>{label(t, pr.state)}</Badge>
              </Row>
              <Text size="xs">{t('Origin') + ' · ' + pr.child}</Text>
              <Text size="xs">{t('Target') + ' · ' + pr.parent}</Text>
              {pr.dispatchId && <Text size="xs">{t('Dispatch') + ' · ' + pr.dispatchId}</Text>}
              {pr.rejection && <Text tone="warning">{t('Reason for rejection') + ' · ' + pr.rejection}</Text>}
            </Card>
          ))}
          <Heading level={3}>{t('Orca workspaces')}</Heading>
          {!view?.workspaces.length && <Text muted>{t('No related workspaces.')}</Text>}
          {view?.workspaces.map((w) => (
            <Text key={w.path} size="xs">
              {w.name + ' · ' + w.path}
            </Text>
          ))}
          <Heading level={3}>{t('Agents in this workspace')}</Heading>
          {!view?.agents.length && <Text muted>{t('No active agents.')}</Text>}
          {view?.agents.map((a, i) => (
            <Text key={i}>{[a.title, a.agent, label(t, a.state)].filter(Boolean).join(' · ')}</Text>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
