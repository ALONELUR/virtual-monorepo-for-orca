import fs from 'node:fs';
import { focusedWorkspacePath } from '../lib/worktrees.mjs';
import os from 'node:os';
import path from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import type { removed } from '../lib/runtime.mjs';

type Backend = { removed: typeof removed };

export function configured(root: string) {
  return (
    fs.existsSync(path.join(root, '.git')) &&
    fs.lstatSync(path.join(root, '.vmono'), { throwIfNoEntry: false })?.isDirectory() === true
  );
}

export function registerHooks(orca: OrcaWorkerApi, backend: () => Promise<Backend>, changed: () => void) {
  const terminals = new Map<string, string>();
  const identities = new Map<string, string>();
  async function localWorkspaces() {
    const { workspaces } = await orca.host.call('workspace.list');
    return workspaces.filter((w) => !w.hostId || w.hostId === 'local');
  }
  async function rootFor(id: string | null, terminalId?: string) {
    const listed = await localWorkspaces();
    let root = listed.find((w) => w.id === id || w.path === id || id?.endsWith('::' + w.path))?.path;
    if (!root && id) root = identities.get(id);
    if (!root && terminalId) root = terminals.get(terminalId);
    if (root && !listed.some((w) => w.path === root)) root = undefined;
    if (!root && terminalId) {
      const focused = await orca.host.call('workspace.readContext');
      if (focused?.terminals.some((t) => t.id === terminalId))
        root = listed.find((w) => w.id === focused.workspaceId)?.path;
      if (!root && orca.host.has('terminal.list')) {
        // Only enumerate terminals in opted-in workspaces.
        const candidates = listed.filter((w) => configured(focusedWorkspacePath(w.path) ?? w.path));
        const matches = await Promise.all(
          candidates.map(async (w) => {
            const rows = await orca.host.call('terminal.list', { workspaceId: w.id }).catch(() => null);
            return rows?.terminals.some((t) => t.id === terminalId) ? w.path : undefined;
          })
        );
        root = matches.find(Boolean);
      }
    }
    const member = root && focusedWorkspacePath(root);
    if (!root || !member || !configured(member)) return;
    if (terminalId) terminals.set(terminalId, root);
    return member;
  }

  return [
    orca.events.on('agent.status.changed', (e) => {
      if (e.workspaceListId && e.workspaceId) {
        void localWorkspaces()
          .then((list) => {
            const root = list.find((w) => w.id === e.workspaceListId)?.path;
            if (root && configured(focusedWorkspacePath(root) ?? root)) {
              identities.set(e.workspaceId!, root);
              if (e.terminalId) terminals.set(e.terminalId, root);
            }
          })
          .catch(() => {});
      }
      changed();
    }),
    orca.events.on('workspace.removed', async (e) => {
      for (const cache of [identities, terminals]) {
        for (const [key, value] of cache) if (value === e.path) cache.delete(key);
      }
      if (path.isAbsolute(e.path)) {
        const list = await localWorkspaces();
        if (!list.some((w) => w.path === e.path && w.id !== (e.workspaceListId ?? e.workspaceId)))
          await (await backend()).removed(e.path);
      }
      changed();
    }),
    orca.hooks.on('agent.launch.before', async (e, next) => {
      const root = await rootFor(e.workspaceId, e.terminalId);
      if (!root) return next();
      const bin = path.join(os.homedir(), '.local', 'bin');
      const currentPath = (e.env.PATH ?? process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
      return next({
        ...e,
        env: {
          ...e.env,
          PATH: [bin, ...currentPath.filter((p) => p !== bin)].join(path.delimiter),
          VMONO_WORKSPACE_ROOT: root,
        },
      });
    }),
  ];
}
