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
  Stack,
  Text,
  type PanelContext,
} from 'orca';
import type { View, RepoEdit, Access, Declaration, WorkspaceState } from './protocol';

const state = atom<View | null>(null);
const actionError = atom<string | null>(null);
const busy = atom(false);
type Draft = Declaration & { root: string; previousName?: string };
const draft = atom<Draft | null>(null);
const showFallback = atom(false);
function accept(view: View) {
  if (read(state)?.workspace?.path !== view.workspace?.path) {
    set(draft, null);
    set(actionError, null);
    set(showFallback, false);
  }
  set(state, view);
}
const tabs = ['Workspace', 'Swarm', 'Lanes', 'Timeline'] as const;
type Tab = (typeof tabs)[number];
const selected = atom<Tab>('Workspace');

const short = (id?: string | null) => id?.slice(0, 8) || 'workspace';
const time = (ms: number) => new Date(ms).toLocaleTimeString();

async function refresh() {
  set(actionError, null);
  try {
    accept(await plugin.request('swarm.snapshot'));
  } catch {
    set(state, {
      ...(read(state) || { agents: [], updated: 0, mode: 'offline' }),
      online: false,
      mode: 'offline',
    });
  }
}

async function update(root: string, change?: RepoEdit) {
  if (read(busy)) return;
  set(busy, true);
  set(actionError, null);
  try {
    const view = change
      ? await plugin.request('swarm.repo.edit', { root, change })
      : await plugin.request('swarm.workspace.init', { root });
    accept(view);
    set(draft, null);
  } catch (err) {
    set(actionError, err instanceof Error ? err.message : 'Workspace update failed');
  } finally {
    set(busy, false);
  }
}

function repoEditor(ws: WorkspaceState, form: Draft | null, disabled: boolean) {
  const root = ws.path;
  if (!form || root !== form.root)
    return (
      <Button disabled={disabled} onPress={() => set(draft, { root, name: '', path: '', access: 'write' })}>
        Add repository
      </Button>
    );
  const edit = Boolean(form.previousName);
  const change = (fields: Partial<Declaration>) => set(draft, { ...read(draft)!, ...fields });
  const save = () => {
    const current = read(draft);
    if (!current || current.root !== root) return;
    void update(root, {
      action: edit ? 'edit' : 'add',
      name: current.name,
      ...(current.previousName ? { previousName: current.previousName } : {}),
      repoPath: current.path,
      access: current.access,
    });
  };
  return (
    <Card>
      <Text weight="semibold">{edit ? 'Edit repository' : 'New repository'}</Text>
      <Input
        label="Repository name"
        placeholder="web-client"
        value={form.name}
        onChange={(name) => change({ name })}
        disabled={disabled}
      />
      <Input
        label="Checkout path (optional)"
        placeholder="repos/<name>"
        value={form.path}
        onChange={(path) => change({ path })}
        disabled={disabled}
      />
      <Select
        label="Access"
        value={form.access}
        options={[
          { label: 'Write', value: 'write' },
          { label: 'Read-only', value: 'read-only' },
        ]}
        onChange={(access) => change({ access: access as Access })}
        disabled={disabled}
      />
      <Text size="xs" muted>
        Relative paths start at the Git root. Saving changes the list only.
      </Text>
      <Row gap="xs" wrap>
        <Button variant="solid" disabled={disabled || !form.name.trim()} onPress={save}>
          Save
        </Button>
        <Button variant="ghost" disabled={disabled} onPress={() => set(draft, null)}>
          Cancel
        </Button>
      </Row>
    </Card>
  );
}

function actions(ws: WorkspaceState, r: Declaration, disabled: boolean) {
  return (
    <Row gap="xs" wrap>
      <Button
        variant="ghost"
        disabled={disabled}
        onPress={() => set(draft, { ...r, root: ws.path, previousName: r.name })}
      >
        Edit
      </Button>
      <Button
        variant="ghost"
        disabled={disabled}
        onPress={() =>
          update(ws.path, { action: 'access', name: r.name, access: r.access === 'write' ? 'read-only' : 'write' })
        }
      >
        {r.access === 'write' ? 'Make read-only' : 'Allow writes'}
      </Button>
      <Button
        variant="ghost"
        disabled={disabled}
        onPress={() => update(ws.path, { action: 'remove', name: r.name })}
      >
        Remove
      </Button>
    </Row>
  );
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('swarm.changed', accept));
  void refresh();
}

export default function Panel() {
  const view = read(state);
  const data = view?.snapshot;
  const ws = view?.workspace;
  const tab = read(selected);
  const isBusy = read(busy);
  const err = read(actionError);
  const queued = data?.jobs.filter((j) => j.state === 'queued').length || 0;
  const form = read(draft);
  const editingFallback = read(showFallback);

  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Multi-Repo Swarm</Heading>
        <Button variant="ghost" onPress={refresh}>
          Refresh
        </Button>
      </Row>

      <Row gap="sm" wrap>
        <Badge tone={view?.online ? 'success' : 'warning'}>
          {!view
            ? 'Connecting'
            : view.online
              ? view.mode === 'embedded'
                ? 'Online · embedded'
                : 'Online · socket'
              : 'Offline'}
        </Badge>
        <Text muted size="xs">
          {view?.updated ? 'As of ' + time(view.updated) : 'Waiting for worker'}
        </Text>
      </Row>

      {err && <Text tone="danger">{err}</Text>}

      <Row gap="xs" wrap>
        {tabs.map((name) => (
          <Button key={name} variant={tab === name ? 'solid' : 'ghost'} onPress={() => set(selected, name)}>
            {name}
          </Button>
        ))}
      </Row>

      {tab === 'Workspace' && (
        <Stack gap="md">
          <Heading level={3}>Workspace Git</Heading>
          {!ws && (
            <Card>
              <Text muted>Focus a local Git workspace in Orca to inspect its Swarm status and sub-repos.</Text>
            </Card>
          )}
          {ws && (
            <Card>
              <Row justify="between">
                <Text weight="semibold">{ws.displayName}</Text>
                <Badge tone={ws.isSwarmWorkspace ? 'success' : 'neutral'}>
                  {ws.isSwarmWorkspace
                    ? `Swarm Workspace${ws.level ? ' · ' + ws.level : ''}`
                    : 'Regular Workspace'}
                </Badge>
              </Row>
              <Text muted size="xs">
                {[
                  ws.isGitRepo
                    ? `Git: ${ws.branch || 'detached'}${ws.sha ? ' (' + ws.sha.slice(0, 7) + ')' : ''}`
                    : 'Not a Git repo',
                  ws.dirty === true ? 'dirty' : ws.dirty === false ? 'clean' : null,
                  ws.release ? `release=${ws.release}` : null,
                  ws.task ? `task=${ws.task}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <Text muted size="xs">
                {ws.path}
              </Text>
              {!ws.isGitRepo && (
                <Text tone="warning">You must be in a Git repository to enable Multi-Repo Swarm.</Text>
              )}
              {ws.errors.map((e, i) => (
                <Text key={i} tone="warning">
                  {e}
                </Text>
              ))}
              {ws.isGitRepo && !ws.isSwarmWorkspace && (
                <>
                  <Text muted size="xs">
                    Create multi-repo-swarm/config.json and repos.json for Git review.
                  </Text>
                  <Button variant="solid" disabled={isBusy} onPress={() => update(ws.path)}>
                    Enable Multi-Repo Swarm
                  </Button>
                </>
              )}
            </Card>
          )}

          {ws?.isSwarmWorkspace && (
            <Stack gap="sm">
              <Card>
                <Row wrap justify="between">
                  <Text weight="semibold">multi-repo-swarm/</Text>
                  <Badge tone={ws.ignoredPaths.length ? 'warning' : ws.gitChanges?.length ? 'accent' : 'neutral'}>
                    {ws.ignoredPaths.length
                      ? 'Ignored paths'
                      : ws.gitChanges === null
                        ? 'Unknown'
                        : ws.gitChanges.length
                          ? 'Changed'
                          : 'Clean'}
                  </Badge>
                </Row>
                {ws.gitChanges?.slice(0, 8).map((line) => (
                  <Text key={line} size="xs">
                    {line}
                  </Text>
                ))}
                <Text size="xs" muted>
                  {[
                    ws.configSummary.file || 'Defaults',
                    ws.configSummary.aliases + ' aliases',
                    ws.configSummary.skillsDirs + ' skill folders',
                    ws.configSummary.docs ? 'Docs enabled' : '',
                    ws.configSummary.maps.length + ' maps',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <Text size="xs">Observers: {ws.configSummary.observers.join(', ') || 'none'}</Text>
              </Card>
              <Heading level={3}>Repositories</Heading>
              <Text weight="semibold">
                {ws.dynamicSource ? 'From reposFrom · ' + ws.dynamicSource : 'Static · ' + ws.staticSource}
              </Text>
              {ws.configSummary.reposFrom && !ws.dynamicSource && (
                <Text size="xs" muted>
                  Inactive source: {ws.configSummary.reposFrom}
                </Text>
              )}
              <Text muted size="xs">
                {ws.swarmableCount} writable mounts · {ws.mountedCount} mounted · {ws.repos.length} total
              </Text>
              {ws.dynamicSource && (
                <>
                  <Text tone="warning">
                    The active list comes from another file. Edits only change the static fallback.
                  </Text>
                  <Button
                    variant="ghost"
                    onPress={() => {
                      set(showFallback, !editingFallback);
                      set(draft, null);
                    }}
                  >
                    {editingFallback ? 'Hide fallback' : 'Edit static fallback'}
                  </Button>
                </>
              )}
              {(!ws.dynamicSource || editingFallback) && (
                <>
                  <Text size="xs" muted>
                    Writes to multi-repo-swarm/repos.json. Removing a declaration keeps its checkout.
                  </Text>
                  {ws.staticSource !== 'repos.json' && (
                    <Text tone="warning">
                      Saving creates repos.json. It takes precedence over {ws.staticSource}, which stays intact.
                    </Text>
                  )}
                  {repoEditor(ws, form, isBusy)}
                  {ws.dynamicSource &&
                    ws.declarations.map((r) => (
                      <Card key={r.name}>
                        <Text weight="semibold">
                          {r.name} · {r.access}
                        </Text>
                        <Text muted size="xs">
                          {r.path || 'Default path'}
                        </Text>
                        {actions(ws, r, isBusy)}
                      </Card>
                    ))}
                </>
              )}
              {ws.dynamicSource && editingFallback && <Heading level={3}>Active repositories</Heading>}
              {!ws.repos.length && <Text muted>No repositories detected.</Text>}
              {ws.repos.map((r) => {
                const entry = !ws.dynamicSource && ws.declarations.find((d) => d.name === r.name);
                return (
                  <Card key={r.name}>
                    <Row justify="between" wrap>
                      <Text weight="semibold">{r.name}</Text>
                      <Badge tone={r.swarmable ? 'success' : 'neutral'}>{r.access}</Badge>
                    </Row>
                    <Text size="xs">
                      {r.mounted
                        ? [
                            r.branch || 'detached',
                            r.sha?.slice(0, 8),
                            r.dirty === true ? 'changed' : r.dirty === false ? 'clean' : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : 'Not mounted'}
                    </Text>
                    <Text muted size="xs">
                      {r.path}
                    </Text>
                    {entry && r.access !== entry.access && (
                      <Text tone="warning">Local mount limits access. Declared: {entry.access}</Text>
                    )}
                    {entry
                      ? actions(ws, entry, isBusy)
                      : !ws.dynamicSource && (
                          <Text size="xs" muted>
                            Detected locally · undeclared
                          </Text>
                        )}
                  </Card>
                );
              })}
            </Stack>
          )}

          <Heading level={3}>Recent Goals &amp; Reports</Heading>
          {!data?.reports.length && (
            <Text muted>Use `multi-repo-swarm report --summary "..."` to share context.</Text>
          )}
          {data?.reports.slice(0, 5).map((r) => (
            <Card key={r.seq}>
              <Text muted size="xs">
                {`${short(r.job)} · ${r.kind} · ${r.actor || r.run || 'local'}${r.late ? ' · late' : ''}`}
              </Text>
              <Text>{r.summary}</Text>
            </Card>
          ))}
        </Stack>
      )}

      {tab === 'Swarm' && (
        <Stack gap="md">
          <Heading level={3}>Orca Agents (Focused Workspace)</Heading>
          {!view?.agents.length && <Text muted>No active native agents reported.</Text>}
          {view?.agents.map((a, i) => (
            <Row key={i} justify="between">
              <Text>{a.title ? `${a.agent} · ${a.title}` : a.agent}</Text>
              <Badge>{a.state}</Badge>
            </Row>
          ))}

          <Heading level={3}>Jobs &amp; Sessions</Heading>
          {!data?.jobs.length && <Text muted>No recorded jobs yet.</Text>}
          {data?.jobs.map((j) => (
            <Card key={j.id}>
              <Row justify="between">
                <Text weight="semibold">{`${j.actor || 'local'} · ${short(j.id)}`}</Text>
                <Badge tone={j.state === 'held' || j.state === 'running' ? 'accent' : 'neutral'}>{j.state}</Badge>
              </Row>
              <Text>{j.goal}</Text>
              <Text muted size="xs">
                {`${j.target}${j.retryOf ? ' · retry of ' + short(j.retryOf) : ''}`}
              </Text>
              {j.warnings.map((w, i) => (
                <Text key={i} tone="warning">
                  {w}
                </Text>
              ))}
            </Card>
          ))}

          {data?.timeline
            .filter((e) => e.possible || e.kind === 'workspace')
            .map((e) => (
              <Text key={e.seq} muted size="xs">
                {`${e.possible || short(e.job)} · ${e.detail}`}
              </Text>
            ))}
        </Stack>
      )}

      {tab === 'Lanes' && (
        <Stack gap="md">
          <Heading level={3}>Shared Lanes &amp; Leases</Heading>
          <Text muted size="xs">{`${data?.leases.length || 0} active lease(s) · ${queued} queued`}</Text>
          {!data?.leases.length && <Text muted>{view?.online ? 'All lanes free.' : 'Lane state unknown.'}</Text>}
          {data?.leases.map((l) => (
            <Card key={l.resource}>
              <Text weight="semibold">{l.resource}</Text>
              <Text size="xs">{`Owner ${short(l.owner)} · expires ${time(l.expires)}`}</Text>
            </Card>
          ))}
          {data?.jobs
            .filter((j) => j.state === 'queued')
            .map((j) => (
              <Text key={j.id} size="xs">{`Queued · ${short(j.id)} · ${j.target}`}</Text>
            ))}

          <Heading level={3}>Deploy Observations</Heading>
          {!data?.modules.length && (
            <Text muted>
              Pipe `multi-repo-swarm observe --module ... --json | multi-repo-swarm report --kind deploy --file -`.
            </Text>
          )}
          {data?.modules.map((m, i) => (
            <Card key={i}>
              <Text weight="semibold">{`${m.module}${m.type ? ' · ' + m.type : ''} · ${m.status || 'unknown'}`}</Text>
              <Text size="xs">
                {[m.task, m.lane, m.run ? 'Run ' + m.run : ''].filter(Boolean).join(' · ') || 'No target metadata'}
              </Text>
              <Text size="xs">{`Gate ${m.gateCommit || 'unknown'} · Build ${m.commit || 'unknown'}`}</Text>
              {m.deployed && <Text size="xs">{m.deployed}</Text>}
              {m.missing && m.missing !== '[]' && <Text tone="warning">{`Gaps: ${m.missing}`}</Text>}
            </Card>
          ))}
        </Stack>
      )}

      {tab === 'Timeline' && (
        <Stack gap="sm">
          <Text muted size="xs">
            Latest 50 events · newest first
          </Text>
          {!data?.timeline.length && <Text muted>No events yet.</Text>}
          {data?.timeline.map((e) => (
            <Card key={e.seq}>
              <Text
                muted
                size="xs"
              >{`${time(e.at)} · ${short(e.job)} · ${e.kind}${e.late ? ' · late' : ''}`}</Text>
              <Text>{e.detail || 'recorded'}</Text>
              {e.possible && <Text tone="warning">{e.possible}</Text>}
            </Card>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
