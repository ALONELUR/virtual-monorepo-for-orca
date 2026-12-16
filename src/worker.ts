import type { OrcaWorkerApi } from 'orca/worker';
import { userInstall, repoSkill, installSkill } from '../lib/install.mjs';
import { changeMount } from '../lib/mounts.mjs';
import { editWorkspace, workspaceState, inspectWorkspace } from '../lib/workspace.mjs';
import { registerHooks } from './hooks';
import type { View } from './protocol';

let stop: (() => void) | undefined;

export default function activate(orca: OrcaWorkerApi) {
  let active = true;
  let ensureLinks = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const backend = () => import('../lib/runtime.mjs');

  async function context() {
    const [focus, list] = await Promise.all([
      orca.host.call('workspace.readContext'),
      orca.host.call('workspace.list'),
    ]);
    const local = list.workspaces.filter((w) => !w.hostId || w.hostId === 'local');
    const focused = local.find((w) => w.id === focus?.workspaceId);
    return { local, focused };
  }

  async function snapshot(): Promise<View> {
    const [settings, { local, focused }] = await Promise.all([orca.settings.get(), context()]);
    const auto = settings.autoInstallSkill !== false;
    const links = userInstall({ write: ensureLinks && auto && active });
    ensureLinks = false;
    const [inspection, native] = await Promise.all([
      focused ? inspectWorkspace(focused.path, { displayName: focused.name }) : null,
      focused ? orca.host.call('agents.list', { workspaceId: focused.id }) : null,
    ]);
    const workspace = workspaceState(inspection);
    const runtime = workspace?.isVmoWorkspace ? await (await backend()).runtime(workspace.path) : undefined;
    const related = new Set([workspace?.path]);
    for (const record of [...(runtime?.assignments ?? []), ...(runtime?.prs ?? [])]) {
      related.add(record.parent);
      if (record.child) related.add(record.child);
    }
    return {
      language: settings.language === 'zh' ? 'zh' : 'en',
      installs: { ...links, auto, ...(workspace?.isGitRepo && { repo: await repoSkill(workspace.path) }) },
      workspace,
      ...(runtime && { runtime }),
      updated: Date.now(),
      workspaces: local.filter((w) => related.has(w.path)).map(({ name, path }) => ({ name, path })),
      agents: (native?.agents ?? []).map((a) => ({
        agent: a.agent ?? 'Agent',
        title: a.task?.title ?? a.title ?? null,
        state: a.state,
      })),
    };
  }

  let revision = 0;
  async function publish() {
    const current = ++revision;
    const view = await snapshot();
    if (active && revision === current) orca.panels.post('vmo.changed', view);
    return view;
  }
  function changed() {
    if (!active || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void publish().catch((err) => orca.log(String(err)));
    }, 100);
    timer.unref();
  }

  async function mutate(root: string, apply: (dir: string) => Promise<unknown>) {
    if (!root) throw new Error('Refresh the workspace before editing.');
    const { focused } = await context();
    if (!focused) throw new Error('Focus a local Git workspace first.');
    await apply(focused.path);
    return publish();
  }
  orca.panels.handle('vmo.snapshot', snapshot);
  orca.panels.handle('vmo.workspace.init', ({ root }) =>
    mutate(root, (dir) => editWorkspace(dir, { action: 'init' }, root))
  );
  orca.panels.handle('vmo.repo.edit', ({ root, change }) =>
    mutate(root, (dir) => editWorkspace(dir, change, root))
  );
  orca.panels.handle('vmo.skill.install', ({ root }) => mutate(root, (dir) => installSkill(dir, root)));
  orca.panels.handle('vmo.mount', ({ root, change: { action, name, access } }) =>
    mutate(root, (dir) => changeMount(dir, { action, name, access }, root))
  );

  const subs = [
    ...registerHooks(orca, backend, changed),
    orca.events.on('workspace.changed', changed),
    orca.settings.onDidChange(({ key }) => {
      if (key === 'autoInstallSkill') ensureLinks = true;
      changed();
    }),
  ];
  changed();
  stop = () => {
    active = false;
    clearTimeout(timer);
    for (const sub of subs) sub.dispose();
  };
}

export function deactivate() {
  stop?.();
  stop = undefined;
}
