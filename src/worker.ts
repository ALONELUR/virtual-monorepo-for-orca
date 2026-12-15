import { userInstall, repoSkill, installSkill } from '../lib/install.mjs';
import { changeMount } from '../lib/mounts.mjs';
import { get, type ClientRequest } from 'node:http';
import type { OrcaWorkerApi } from 'orca/worker';
import { createDaemon } from '../lib/server.mjs';
import { resolveHome, resolveSocket } from '../lib/context.mjs';
import { editWorkspace, workspaceState, inspectWorkspace, type WorkspaceInspection } from '../lib/workspace.mjs';
import { translator, statusText } from './i18n';
import type { Snapshot, View, Language } from './protocol';

type DaemonHandle = {
  homeDir: string;
  socketPath: string;
  snapshot: () => Snapshot;
  close: () => void;
};

let dispose: (() => void) | undefined;

function fetchSnapshot(socketPath: string): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const req = get({ socketPath, path: '/v1/snapshot' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (s) => {
        body += s;
        if (body.length > 240000) res.destroy(new Error('Large snapshot'));
      });
      res.on('error', reject);
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error('multi-repo-swarm unavailable');
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(1800, () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
  });
}

export default function activate(orca: OrcaWorkerApi) {
  const homeDir = resolveHome();
  const socketPath = resolveSocket(homeDir);
  let daemon: DaemonHandle | undefined;
  let bootPromise: Promise<void> | undefined;
  let stream: ClientRequest | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let last: View = { language: 'en', online: false, mode: 'offline', updated: 0, agents: [], workspace: null };
  let loading: Promise<View> | undefined;
  let dirty = false;
  let ensureLinks = true;
  let current: WorkspaceInspection | null = null;

  async function resolveFocusedWorkspacePath(): Promise<{ path: string; displayName?: string } | null> {
    const ctx = await orca.host.call('workspace.readContext').catch(() => null);
    if (!ctx) return null;
    const listed = await orca.host.call('workspace.list').catch(() => null);
    const matched = listed?.workspaces?.find((w) => w.id === ctx.workspaceId);
    if (matched?.path && (!matched.hostId || matched.hostId === 'local'))
      return { path: matched.path, displayName: ctx.displayName || matched.name };
    return null;
  }

  function updateStatusBar(view: View) {
    if (!orca.host.has('statusBar.update')) return;
    const held = view.snapshot?.leases.length || 0;
    const text = statusText(view);
    const tooltip = translator(view.language)('Shared lanes and workspace repositories');
    const tone = !view.online ? 'warning' : held ? 'accent' : 'neutral';
    void orca.host.call('statusBar.update', { id: 'swarm-status', text, tone, tooltip }).catch(() => {});
  }

  function schedule(delay: number) {
    if (stopped || timer) return;
    timer = setTimeout(async () => {
      timer = undefined;
      const view = await refresh();
      if (!stopped) {
        updateStatusBar(view);
        orca.panels.post('swarm.changed', view);
      }
    }, delay);
    timer.unref();
  }

  function subscribe(seq: number) {
    if (daemon || stream || stopped) return;
    stream = get(
      { socketPath, path: '/v1/events?after=' + seq, headers: { Accept: 'text/event-stream' } },
      (res) => {
        res.on('error', () => stream?.destroy());
        let pending = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          const lines = (pending + chunk).split(/\r\n|\r|\n/);
          pending = lines.pop() || '';
          if (lines.some((line) => line.startsWith('data:'))) schedule(150);
        });
      }
    );
    stream.on('error', () => {});
    stream.on('close', () => {
      stream = undefined;
      schedule(1800);
    });
    stream.setTimeout(35000, () => stream?.destroy());
  }

  async function ensureEmbedded(settings: Record<string, unknown>) {
    if (daemon || stopped) return;
    if (bootPromise) return bootPromise;
    bootPromise = (async () => {
      if (process.env.MULTI_REPO_SWARM_CLIENT_ONLY === '1') return;
      try {
        daemon = await createDaemon({
          homeDir,
          leaseSeconds: typeof settings.leaseSeconds === 'number' ? settings.leaseSeconds : undefined,
          associationWindowSeconds:
            typeof settings.associationWindowSeconds === 'number' ? settings.associationWindowSeconds : undefined,
          getAliases: () => current?.config.aliases || [],
          onChange: () => schedule(100),
        });
      } catch {
        // Another daemon already owns the socket; fall back to socket client mode.
      }
    })().finally(() => {
      bootPromise = undefined;
    });
    return bootPromise;
  }

  async function load(): Promise<View> {
    const settings: Record<string, unknown> = await orca.settings
      .get()
      .catch(() => ({ language: last.language, autoInstallSkill: false }));
    const language: Language = settings.language === 'zh' ? 'zh' : 'en';
    const auto = settings.autoInstallSkill !== false;
    const links = userInstall({ write: ensureLinks && auto && !stopped });
    ensureLinks = false;
    await ensureEmbedded(settings);
    const [nativeAgents, focused] = await Promise.all([
      orca.host.call('agents.list').catch(() => null),
      resolveFocusedWorkspacePath(),
    ]);
    const agents = (nativeAgents?.agents || [])
      .slice(0, 32)
      .map((a) => ({ agent: a.agent || 'Agent', state: a.state, title: a.title }));
    current = focused
      ? await inspectWorkspace(focused.path, { displayName: focused.displayName }).catch(() => null)
      : null;

    const workspace = workspaceState(current);
    const installs = { ...links, auto, ...(workspace?.isGitRepo && { repo: await repoSkill(workspace.path) }) };
    if (daemon) {
      last = {
        language,
        installs,
        online: true,
        mode: 'embedded',
        agents,
        workspace,
        snapshot: daemon.snapshot(),
        updated: Date.now(),
      };
      updateStatusBar(last);
      return last;
    }

    try {
      const data = await fetchSnapshot(socketPath);
      last = {
        language,
        installs,
        online: true,
        mode: 'client',
        agents,
        workspace,
        snapshot: data,
        updated: Date.now(),
      };
      subscribe(data.seq);
    } catch {
      last = { ...last, language, installs, online: false, mode: 'offline', agents, workspace };
      schedule(3000);
    }
    updateStatusBar(last);
    return last;
  }

  function refresh() {
    if (loading) {
      dirty = true;
      return loading;
    }
    loading = load().finally(() => {
      loading = undefined;
      if (dirty) {
        dirty = false;
        schedule(150);
      }
    });
    return loading;
  }

  orca.panels.handle('swarm.snapshot', refresh);
  async function mutate(root: string, apply: (dir: string) => Promise<unknown>) {
    if (!root) throw new Error('Refresh the workspace before editing.');
    const focused = await resolveFocusedWorkspacePath();
    if (!focused) throw new Error('Focus a local Git workspace first.');
    await apply(focused.path);
    // A snapshot started before the write may still contain the old Git state.
    if (loading) await loading;
    const view = await refresh();
    if (!stopped) orca.panels.post('swarm.changed', view);
    return view;
  }
  orca.panels.handle('swarm.workspace.init', ({ root }) =>
    mutate(root, (dir) => editWorkspace(dir, { action: 'init' }, root))
  );
  orca.panels.handle('swarm.repo.edit', ({ root, change }) =>
    mutate(root, (dir) => editWorkspace(dir, change, root))
  );
  orca.panels.handle('swarm.skill.install', ({ root }) => mutate(root, (dir) => installSkill(dir, root)));
  orca.panels.handle('swarm.mount', ({ root, change: { action, name, access } }) =>
    mutate(root, (dir) => changeMount(dir, { action, name, access }, root))
  );

  const settingsSub = orca.settings.onDidChange(({ key }) => {
    if (key === 'autoInstallSkill') ensureLinks = true;
    if (key === 'language' || key === 'autoInstallSkill') schedule(0);
  });
  const agentSub = orca.events.on('agent.status.changed', () => schedule(150));
  const wsSub = orca.events.on('workspace.changed', () => schedule(150));

  void refresh();

  dispose = () => {
    stopped = true;
    settingsSub.dispose();
    agentSub.dispose();
    wsSub.dispose();
    clearTimeout(timer);
    stream?.destroy();
    daemon?.close();
    daemon = undefined;
  };
}

export function deactivate() {
  dispose?.();
  dispose = undefined;
}
