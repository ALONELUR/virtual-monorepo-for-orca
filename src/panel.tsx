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
const tabs = ['Workspace', 'Swarm', 'Lanes', 'Timeline'] as const;
const selected = atom<(typeof tabs)[number]>('Workspace');
const section = atom<'mounted' | 'other' | 'fallback'>('mounted');
const search = atom('');
const page = atom(0);
const pageSize = 8;

function filter(value: string) {
  set(search, value);
  set(page, 0);
}

function switchSection(next: 'mounted' | 'other' | 'fallback') {
  set(section, next);
  set(draft, null);
  set(actionError, null);
  filter('');
}

function accept(view: View) {
  const prior = read(state)?.workspace;
  const ws = view.workspace;
  if (prior?.path !== ws?.path || prior?.branch !== ws?.branch || prior?.dynamicSource !== ws?.dynamicSource)
    switchSection('mounted');
  set(state, view);
}

async function refresh() {
  set(actionError, null);
  try {
    accept(await plugin.request('swarm.snapshot'));
  } catch {
    set(state, { ...(read(state) || { language: 'en', agents: [], updated: 0 }), online: false, mode: 'offline' });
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
        ? plugin.request('swarm.repo.edit', { root, change })
        : plugin.request('swarm.workspace.init', { root }),
    change
  );
}

function mountAction(root: string, change: MountChange) {
  return perform(() => plugin.request('swarm.mount', { root, change }));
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
        {repo && item(t('Repo skill'), repo)}
      </Row>
      {!info.auto && (
        <Text size="xs" muted>
          {t('Automatic installation is off.')}
        </Text>
      )}
      {[info.skill, info.cli, repo].some((i) => i?.status === 'conflict') && (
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
          onPress={() => perform(() => plugin.request('swarm.skill.install', { root: ws.path }))}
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
          update(ws.path, { action: 'access', name: r.name, access: r.access === 'write' ? 'read-only' : 'write' })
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
      <Badge tone={r.swarmable ? 'success' : 'neutral'}>{t(r.swarmable ? 'Swarmable' : 'No agent writes')}</Badge>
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
  const staticList = main || tab === 'fallback';
  const editable = staticList || !ws.dynamicSource;
  const rows: RowData[] = staticList ? ws.declarations : other;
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
    <Button variant={(key === 'mounted') === showMounted ? 'solid' : 'ghost'} onPress={() => switchSection(key)}>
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
      {ws.dynamicSource && (
        <Text size="xs">
          {t('Active source')} · {ws.dynamicSource}
        </Text>
      )}
      {ws.configSummary.reposFrom && !ws.dynamicSource && (
        <Text muted size="xs">
          {t('Inactive source')} · {ws.configSummary.reposFrom}
        </Text>
      )}
      {showMounted ? (
        <Stack gap="sm">
          {!mounted.length && <Text muted>{t('No mounted repositories.')}</Text>}
          {mounted.map((r) => mountedCard(t, ws, r))}
        </Stack>
      ) : (
        <Stack gap="sm">
          <Text size="xs">
            {t(ws.dynamicSource ? 'Static fallback' : 'Static catalog')} · {ws.staticSource}
          </Text>
          {ws.dynamicSource && (
            <Text tone="warning" size="xs">
              {t('Edits only update repos.json. The active source stays unchanged.')}
            </Text>
          )}
          {ws.dynamicSource && !main && (
            <Button variant="ghost" onPress={() => switchSection(staticList ? 'other' : 'fallback')}>
              {t(staticList ? 'Back to active list' : 'Edit static fallback')}
            </Button>
          )}
          {editable && ws.staticSource !== 'repos.json' && (
            <Text muted size="xs">
              {t('Saving creates repos.json and keeps the original file.')}
            </Text>
          )}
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
            {editable && !form && (
              <Button
                disabled={disabled}
                onPress={() => set(draft, { root: ws.path, name: '', path: '', access: 'write' })}
              >
                {t('Add repository')}
              </Button>
            )}
          </Row>
          {editable && form && !form.previousName && repoEditor(t, form, disabled)}
          {!matches.length && (
            <Text muted>
              {t(
                term ? 'No matches.' : main || staticList ? 'No repositories declared.' : 'No other repositories.'
              )}
            </Text>
          )}
          {matches.slice(start, start + pageSize).map((r) => {
            const entry = editable && declared.get(r.name);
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
                {!staticList && ws.dynamicSource && (
                  <Text size="xs" muted>
                    {t(active.has(r.name) ? 'Active source' : 'Static only')}
                  </Text>
                )}
                {!staticList && !ws.dynamicSource && !entry && (
                  <Text size="xs" muted>
                    {t('Local discovery')}
                  </Text>
                )}
                {!staticList && (
                  <Row wrap gap="xs">
                    <Button
                      disabled={disabled || !!form}
                      onPress={() => mountAction(ws.path, { name: r.name, action: 'mount', access: 'write' })}
                    >
                      {t('Mount (write)')}
                    </Button>
                    <Button
                      disabled={disabled || !!form}
                      onPress={() => mountAction(ws.path, { name: r.name, action: 'mount', access: 'read-only' })}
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
        <Text muted>{t('Focus a local Git workspace in Orca to inspect its Swarm status and sub-repos.')}</Text>
      </Stack>
    );
  const summary = ws.configSummary;
  const branch = ws.branch === 'detached' ? t('detached') : ws.branch;
  return (
    <Stack gap="sm">
      <Card>
        <Row justify="between" wrap>
          <Text weight="semibold">{ws.displayName}</Text>
          <Badge tone={ws.isSwarmWorkspace ? 'success' : 'neutral'}>
            {ws.isSwarmWorkspace
              ? [t('Swarm Workspace'), ws.level && t(ws.level)].filter(Boolean).join(' · ')
              : t('Regular Workspace')}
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
          <Text tone="warning">{t('You must be in a Git repository to enable Multi-Repo Swarm.')}</Text>
        )}
        {ws.errors.map((e, i) => (
          <Text key={i} tone="warning">
            {diagnostic(t, e)}
          </Text>
        ))}
        {ws.isGitRepo && !ws.isSwarmWorkspace && (
          <>
            <Text muted size="xs">
              {t('Create multi-repo-swarm/config.json and repos.json for Git review.')}
            </Text>
            <Button variant="solid" disabled={read(busy)} onPress={() => update(ws.path)}>
              {t('Enable Multi-Repo Swarm')}
            </Button>
          </>
        )}
        {ws.isSwarmWorkspace && (
          <>
            <Row wrap justify="between">
              <Text weight="semibold">multi-repo-swarm/</Text>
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
            {isMain(ws) && (
              <>
                <Text size="xs" muted>
                  {[
                    summary.file || t('Defaults'),
                    summary.aliases + ' ' + t('aliases'),
                    summary.skillsDirs + ' ' + t('skill folders'),
                    summary.docs && t('Docs enabled'),
                    summary.maps.length + ' ' + t('maps'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <Text size="xs">
                  {t('Observers')} · {summary.observers.join(', ') || t('none')}
                </Text>
              </>
            )}
          </>
        )}
        {view && installations(t, view)}
      </Card>
      {ws.isSwarmWorkspace && repositories(t, ws)}
    </Stack>
  );
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('swarm.changed', accept));
  void refresh();
}

export default function Panel() {
  const view = read(state);
  const data = view?.snapshot;
  const language = view?.language || 'en';
  const t = translator(language);
  const tab = read(selected);
  const err = read(actionError);
  const queued = data?.jobs.filter((j) => j.state === 'queued').length || 0;
  const time = (ms: number) => new Date(ms).toLocaleTimeString(language === 'zh' ? 'zh-CN' : 'en-US');
  const short = (id?: string | null) => id?.slice(0, 8) || t('workspace');
  const eventText = (kind: string, detail: string) => {
    if (!detail) return t('recorded');
    if (kind === 'workspace' && language === 'zh')
      return detail.replace(/ (dirty|clean|unknown)(?= · |$)/g, (_, s) => ' ' + label(t, s));
    return ['receipt', 'interrupted'].includes(kind) ? diagnostic(t, detail) : detail;
  };

  const reports = (
    <Stack gap="sm">
      <Heading level={3}>{t('Recent Goals & Reports')}</Heading>
      {!data?.reports.length && (
        <Text muted>{t('Share context with')} · multi-repo-swarm report --summary "..."</Text>
      )}
      {data?.reports.slice(0, 5).map((r) => (
        <Card key={r.seq}>
          <Text muted size="xs">
            {[short(r.job), label(t, r.kind), r.actor || r.run || t('local'), r.late && t('late')]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <Text>{r.summary}</Text>
        </Card>
      ))}
    </Stack>
  );
  return (
    <Stack gap="md">
      <Row justify="between" wrap>
        <Heading>Multi-Repo Swarm</Heading>
        <Row gap="xs">
          <Button variant="ghost" disabled={!view} onPress={() => chooseLanguage(language === 'zh' ? 'en' : 'zh')}>
            {language === 'zh' ? 'English' : '中文'}
          </Button>
          <Button variant="ghost" onPress={refresh}>
            {t('Refresh')}
          </Button>
        </Row>
      </Row>
      <Row gap="sm" wrap>
        <Badge tone={view?.online ? 'success' : 'warning'}>
          {t(
            !view
              ? 'Connecting'
              : view.online
                ? view.mode === 'embedded'
                  ? 'Online · embedded'
                  : 'Online · socket'
                : 'Offline'
          )}
        </Badge>
        <Text muted size="xs">
          {view?.updated ? t('As of') + ' ' + time(view.updated) : t('Waiting for worker')}
        </Text>
      </Row>
      {err && <Text tone="danger">{diagnostic(t, err)}</Text>}
      <Row gap="xs" wrap>
        {tabs.map((name) => (
          <Button key={name} variant={tab === name ? 'solid' : 'ghost'} onPress={() => set(selected, name)}>
            {t(name)}
          </Button>
        ))}
      </Row>

      {tab === 'Workspace' && (
        <Stack gap="md">
          {workspace(t, view)}
          {reports}
        </Stack>
      )}

      {tab === 'Swarm' && (
        <Stack gap="md">
          <Heading level={3}>{t('Orca Agents (Focused Workspace)')}</Heading>
          {!view?.agents.length && <Text muted>{t('No active native agents reported.')}</Text>}
          {view?.agents.map((a, i) => (
            <Row key={i} justify="between">
              <Text>{a.title ? a.agent + ' · ' + a.title : a.agent}</Text>
              <Badge>{label(t, a.state)}</Badge>
            </Row>
          ))}
          {reports}
          <Heading level={3}>{t('Jobs & Sessions')}</Heading>
          {!data?.jobs.length && <Text muted>{t('No recorded jobs yet.')}</Text>}
          {data?.jobs.map((j) => (
            <Card key={j.id}>
              <Row justify="between">
                <Text weight="semibold">{(j.actor || t('local')) + ' · ' + short(j.id)}</Text>
                <Badge tone={j.state === 'held' || j.state === 'running' ? 'accent' : 'neutral'}>
                  {label(t, j.state)}
                </Badge>
              </Row>
              <Text>{j.goal === 'Holding shared lane' ? t('Holding shared lane') : j.goal}</Text>
              <Text muted size="xs">
                {j.target + (j.retryOf ? ' · ' + t('retry of') + ' ' + short(j.retryOf) : '')}
              </Text>
              {j.warnings.map((w, i) => (
                <Text key={i} tone="warning">
                  {diagnostic(t, w)}
                </Text>
              ))}
            </Card>
          ))}
          {data?.timeline
            .filter((e) => e.possible || e.kind === 'workspace')
            .map((e) => (
              <Text key={e.seq} muted size="xs">
                {(diagnostic(t, e.possible) || short(e.job)) + ' · ' + eventText(e.kind, e.detail)}
              </Text>
            ))}
        </Stack>
      )}

      {tab === 'Lanes' && (
        <Stack gap="md">
          <Heading level={3}>{t('Shared Lanes & Leases')}</Heading>
          <Text muted size="xs">
            {(data?.leases.length || 0) + ' ' + t('active leases') + ' · ' + queued + ' ' + t('queued')}
          </Text>
          {!data?.leases.length && (
            <Text muted>{t(view?.online ? 'All lanes free.' : 'Lane state unknown.')}</Text>
          )}
          {data?.leases.map((l) => (
            <Card key={l.resource}>
              <Text weight="semibold">{l.resource}</Text>
              <Text size="xs">
                {t('Owner') + ' ' + short(l.owner) + ' · ' + t('expires') + ' ' + time(l.expires)}
              </Text>
            </Card>
          ))}
          {data?.jobs
            .filter((j) => j.state === 'queued')
            .map((j) => (
              <Text key={j.id} size="xs">
                {t('Queued') + ' · ' + short(j.id) + ' · ' + j.target}
              </Text>
            ))}
          <Heading level={3}>{t('Deploy Observations')}</Heading>
          {!data?.modules.length && (
            <Text muted>
              {t('Report observations with')} · multi-repo-swarm observe --module ... --json | multi-repo-swarm
              report --kind deploy --file -
            </Text>
          )}
          {data?.modules.map((m) => (
            <Card key={m.module}>
              <Text weight="semibold">
                {[m.module, m.type, label(t, m.status || 'unknown')].filter(Boolean).join(' · ')}
              </Text>
              <Text size="xs">
                {[m.task, m.lane, m.run ? t('Run') + ' ' + m.run : ''].filter(Boolean).join(' · ') ||
                  t('No target metadata')}
              </Text>
              <Text size="xs">
                {t('Gate') +
                  ' ' +
                  (m.gateCommit || t('unknown')) +
                  ' · ' +
                  t('Build') +
                  ' ' +
                  (m.commit || t('unknown'))}
              </Text>
              {m.deployed && <Text size="xs">{m.deployed}</Text>}
              {m.missing && m.missing !== '[]' && <Text tone="warning">{t('Gaps') + ' · ' + m.missing}</Text>}
            </Card>
          ))}
        </Stack>
      )}

      {tab === 'Timeline' && (
        <Stack gap="sm">
          <Text muted size="xs">
            {t('Latest 50 events · newest first')}
          </Text>
          {!data?.timeline.length && <Text muted>{t('No events yet.')}</Text>}
          {data?.timeline.map((e) => (
            <Card key={e.seq}>
              <Text muted size="xs">
                {[time(e.at), short(e.job), label(t, e.kind), e.late && t('late')].filter(Boolean).join(' · ')}
              </Text>
              <Text>{eventText(e.kind, e.detail)}</Text>
              {e.possible && <Text tone="warning">{diagnostic(t, e.possible)}</Text>}
            </Card>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
