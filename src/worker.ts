import type { OrcaWorkerApi } from 'orca/worker';
import { userInstall, userUninstall, repoSkill, installSkill } from '../lib/install.mjs';
import { changeMount } from '../lib/mounts.mjs';
import { requireRoot } from '../lib/local.mjs';
import { editWorkspace, workspaceState, inspectWorkspace } from '../lib/workspace.mjs';
import { focusedWorkspacePath, listWorktrees } from '../lib/worktrees.mjs';
import { configured, registerHooks } from './hooks';
import { copyReview } from './review';
import type { View } from './protocol';

let stop: (() => void) | undefined;

export default function activate(orca: OrcaWorkerApi) {
  let active = true;
  let autoInstall: boolean | undefined;
  let pendingInstallation = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const backend = () => import('../lib/runtime.mjs');
  const inspections = new Map<
    string,
    { branch: string | undefined; expires: number; result: ReturnType<typeof inspectWorkspace> }
  >();

  function invalidateInspections() {
    inspections.clear();
  }

  function inspect(root: string, branch: string | undefined, refresh: boolean) {
    const previous = inspections.get(root);
    inspections.delete(root);
    if (!refresh && previous && previous.branch === branch && previous.expires > Date.now()) {
      inspections.set(root, previous);
      return previous.result;
    }
    const result = inspectWorkspace(root).catch((error) => {
      if (inspections.get(root)?.result === result) inspections.delete(root);
      throw error;
    });
    inspections.set(root, { branch, expires: Date.now() + 15_000, result });
    if (inspections.size > 8) inspections.delete(inspections.keys().next().value!);
    return result;
  }

  async function context() {
    const [focus, list] = await Promise.all([
      orca.host.call('workspace.readContext'),
      orca.host.call('workspace.list'),
    ]);
    const local = list.workspaces.filter((w) => !w.hostId || w.hostId === 'local');
    const focused = local.find((w) => w.id === focus?.workspaceId);
    return {
      local,
      focused,
      root: focused ? focusedWorkspacePath(focused.path) : null,
      branch: focus?.branch,
    };
  }

  function changeInstallation(apply: () => Promise<void>) {
    const result = pendingInstallation.then(async () => {
      if (active) await apply();
    });
    pendingInstallation = result.catch((error) => {
      if (active) orca.log(String(error));
    });
    return result;
  }

  async function syncCli() {
    const enabled = (await orca.settings.get('autoInstallSkill')) === true;
    if (!active || enabled === autoInstall) return;
    const previous = autoInstall;
    autoInstall = enabled;
    if (enabled) userInstall({ write: true, writeSkill: false });
    else if (previous) {
      const { cli } = userUninstall({ kind: 'cli' });
      if (cli.status === 'error') throw new Error('Could not uninstall vmono CLI.');
    }
  }

  async function snapshot(refresh: boolean): Promise<View> {
    const [settings, { local, focused, root, branch }] = await Promise.all([orca.settings.get(), context()]);
    await pendingInstallation;
    const auto = autoInstall ?? settings.autoInstallSkill === true;
    const links = userInstall();
    const summary = workspaceState(root ? await inspect(root, branch, refresh) : null);
    const workspace = summary && { ...summary, displayName: focused?.name || summary.displayName };
    const vmonoRoot = workspace?.isVmonoWorkspace ? workspace.path : null;
    const [runtime, repo, prs, recovery, instructions, worktreeView] = vmonoRoot
      ? await Promise.all([
          backend().then((api) => api.runtime(vmonoRoot)),
          repoSkill(vmonoRoot),
          import('../lib/pr.mjs').then((api) => api.list(vmonoRoot)),
          import('../lib/db.mjs').then((api) => api.checkpoint(vmonoRoot)),
          import('../lib/review.mjs').then((api) => api.reviewInstructions(vmonoRoot)),
          listWorktrees(vmonoRoot, focused!, local)
            .then((worktrees) => ({ worktrees }))
            .catch(() => ({ worktreeError: 'Could not load Git worktrees.' })),
        ] as const)
      : ([undefined, undefined, [], null, '', {}] as const);
    // PR destinations still need a local Orca registration. Never probe unrelated projects.
    const registered = new Set(
      local.map((w) =>
        w.projectId && focused?.projectId && w.projectId !== focused.projectId
          ? null
          : focusedWorkspacePath(w.path)
      )
    );
    const candidates =
      'worktrees' in worktreeView
        ? worktreeView.worktrees
            .filter(({ path }) => registered.has(path) && configured(path))
            .map(({ name, path }) => ({ name, path }))
        : [];
    return {
      language: settings.language === 'zh' ? 'zh' : 'en',
      reviewInstructions: instructions,
      installs: { ...links, auto, ...(repo && { repo }) },
      workspace,
      ...(runtime && { runtime }),
      updated: Date.now(),
      workspaces: candidates,
      ...worktreeView,
      prs: [...prs],
      recovery: recovery && { pr: recovery.pr, phase: recovery.phase, target: recovery.target },
    };
  }

  let revision = 0;
  let latest: { revision: number; result: Promise<View> } | undefined;
  function startSnapshot(refresh = false) {
    clearTimeout(timer);
    timer = undefined;
    const current = ++revision;
    const result = snapshot(refresh).then((view) => {
      if (active && revision === current) orca.panels.post('vmono.changed', view);
      return view;
    });
    latest = { revision: current, result };
    return latest;
  }
  async function publish(refresh = false): Promise<View> {
    let pending = startSnapshot(refresh);
    for (;;) {
      try {
        const view = await pending.result;
        if (!active || pending.revision === revision) return view;
      } catch (error) {
        if (!active || pending.revision === revision) throw error;
      }
      pending = latest?.revision === revision ? latest : startSnapshot();
    }
  }
  let focusedId: string | undefined;
  let focusedBranch: string | undefined;
  function changed(immediate = false) {
    if (!active || (timer && !immediate)) return;
    if (immediate) {
      ++revision;
      clearTimeout(timer);
    }
    timer = setTimeout(
      () => {
        timer = undefined;
        const pending = startSnapshot();
        void pending.result.catch((err) => {
          if (active && pending.revision === revision) orca.log(String(err));
        });
      },
      immediate ? 0 : 100
    );
    timer.unref();
  }

  async function mutate(root: string, apply: (dir: string) => Promise<unknown>) {
    if (!root) throw new Error('Refresh the workspace before editing.');
    const { root: dir } = await context();
    if (!dir) throw new Error('Focus a local Git workspace first.');
    if (dir !== root) throw new Error('Focused repository changed. Refresh and try again.');
    try {
      await apply(dir);
    } finally {
      invalidateInspections();
    }
    return publish(true);
  }
  orca.panels.handle('vmono.snapshot', () => publish(true));
  orca.panels.handle('vmono.review.save', ({ root, instructions }) =>
    mutate(root, async (dir) => {
      if (!configured(dir)) throw new Error('Enable Virtual Monorepo first.');
      const { saveReviewInstructions } = await import('../lib/review.mjs');
      saveReviewInstructions(dir, instructions);
    })
  );
  orca.panels.handle('vmono.review.copy', async (request) => {
    const { root } = await context();
    if (!root || root !== request.root || !configured(root))
      throw new Error('Focused repository changed. Refresh and try again.');
    const { reviewDetails } = await import('../lib/review.mjs');
    return copyReview(reviewDetails(root, request.id), request);
  });
  orca.panels.handle('vmono.pr', async ({ root, action, id, summary, target, repos, reason }) => {
    const { root: dir, local } = await context();
    if (!root || dir !== root || !configured(root))
      throw new Error('Focused repository changed. Refresh and try again.');
    await requireRoot(dir, root);
    const pr = await import('../lib/pr.mjs');
    if (action === 'diff' && id) return pr.diff(root, id);
    try {
      if (
        action === 'create' &&
        target &&
        local.some((w) => focusedWorkspacePath(w.path) === target && configured(target))
      ) {
        const added = await pr.create(root, target, { repos, summary });
        return { message: '#' + added.id + ' · ' + added.state };
      }
      if ((action === 'close' || action === 'reject') && id) await pr.transition(root, id, action, reason);
      else if ((action === 'merge' || action === 'preview') && id) {
        const result = await (
          await import('../lib/transaction.mjs')
        ).merge(root, id, { dryRun: action === 'preview' });
        return { message: '#' + id + ' · ' + result.state };
      } else if (action === 'abort' || action === 'resume') {
        const api = await import('../lib/transaction.mjs');
        if (!id || (await api.recover(root, 'status')).checkpoint?.pr !== id)
          throw new Error('Recovery state changed.');
        await api.recover(root, action, id);
      } else throw new Error('Invalid PR action.');
      return {};
    } finally {
      if (action !== 'preview') invalidateInspections();
    }
  });
  orca.panels.handle('vmono.workspace.init', ({ root }) =>
    mutate(root, (dir) => editWorkspace(dir, { action: 'init' }, root))
  );
  orca.panels.handle('vmono.repo.edit', ({ root, change }) =>
    mutate(root, (dir) => editWorkspace(dir, change, root))
  );
  orca.panels.handle('vmono.skill.install', ({ root, scope }) =>
    mutate(root, async (dir) => {
      if (!configured(root)) throw new Error('Enable Virtual Monorepo first.');
      await requireRoot(dir, root);
      if ((await repoSkill(root)).status === 'installed' || userInstall().skill.status === 'installed')
        return;
      if (scope === 'repo') return installSkill(dir, root);
      if (scope !== 'global') throw new Error('Invalid Skill scope.');
      if (userInstall({ writeSkill: true }).skill.status !== 'installed')
        throw new Error('Could not install the global Skill. Check the path and permissions.');
    })
  );
  orca.panels.handle('vmono.installation.remove', async ({ kind }) => {
    if (kind !== 'cli' && kind !== 'skill') throw new Error('Invalid uninstall selection.');
    try {
      await changeInstallation(async () => {
        if (kind === 'cli' && (await orca.settings.get('autoInstallSkill')) === true) {
          if (!active) return;
          await orca.settings.set('autoInstallSkill', false);
          autoInstall = false;
        }
        if (!active) return;
        const result = userUninstall({ kind })[kind];
        if (result.status === 'conflict' || result.status === 'error') {
          throw new Error(kind === 'cli' ? 'Could not uninstall vmono CLI.' : 'Could not uninstall the global Skill.');
        }
      });
    } catch (error) {
      changed(true);
      throw error;
    }
    return publish();
  });
  orca.panels.handle('vmono.mount', ({ root, change: { action, name, base, from } }) =>
    mutate(root, (dir) => changeMount(dir, { action, name, base, from }, root))
  );

  const subs = [
    ...registerHooks(orca, backend, changed),
    orca.events.on('workspace.changed', ({ context }) => {
      const nextId = context?.workspaceId;
      const nextBranch = context?.branch;
      const moved = focusedId !== nextId || focusedBranch !== nextBranch;
      focusedId = nextId;
      focusedBranch = nextBranch;
      changed(moved);
    }),
    orca.events.on('workspace.removed', ({ path }) => {
      inspections.delete(path);
    }),
    orca.settings.onDidChange(({ key }) => {
      if (key === 'autoInstallSkill') {
        void changeInstallation(syncCli);
        changed(true);
      } else changed();
    }),
  ];
  void changeInstallation(syncCli);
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
