import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import type { bind, removed, runtime, Runtime } from '../lib/runtime.mjs';

type Backend = { runtime: typeof runtime; bind: typeof bind; removed: typeof removed };

function configured(root: string) {
  return (
    fs.existsSync(path.join(root, '.git')) &&
    fs.lstatSync(path.join(root, 'virtual-monorepo'), { throwIfNoEntry: false })?.isDirectory() === true
  );
}

function canonical(target: string): string {
  let ancestor = target;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return target;
    ancestor = parent;
  }
  return path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, target));
}

function within(target: string, root: string) {
  return target === root || target.startsWith(root + path.sep);
}

function editPaths(tool: string, input: unknown): string[] | undefined {
  const name = tool.split('.').at(-1)?.toLowerCase();
  if (!name || !['write', 'edit', 'multiedit', 'notebookedit', 'apply_patch'].includes(name)) return;
  const data = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  if (name === 'apply_patch') {
    const patch = typeof input === 'string' ? input : (data.patch ?? data.input);
    return typeof patch === 'string'
      ? Array.from(patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm), (m) =>
          m[1].trim()
        )
      : [];
  }
  const filename = data.file_path ?? data.notebook_path ?? data.path;
  return typeof filename === 'string' && filename ? [filename] : [];
}

function guard(root: string, state: Runtime, paths: string[]) {
  const mounts = state.mounts.filter((m) => m.access === 'read-only');
  if (!mounts.length) return;
  if (!paths.length) return { deny: 'VMO could not determine the target of this edit.' };
  for (const target of paths) {
    const full = path.resolve(root, target);
    const actual = canonical(full);
    const mount = mounts.find((m) => within(full, m.path) || within(actual, canonical(m.path)));
    if (mount) return { deny: 'VMO read-only mount: ' + mount.name };
  }
}

function dispatchIds(prompt: string) {
  const lines = prompt.split(/\r?\n/).map((line) =>
    line
      .trim()
      .replace(/^[-*]\s+/, '')
      .replace(/\*\*|`/g, '')
  );
  const id = (kind: string) => {
    const field = new RegExp('^' + kind + '[ _-]?ID\\s*[:=]\\s*"?([\\w.-]+)"?\\s*$', 'i');
    const marker = new RegExp('(?:^|\\s)VMO_' + kind + '=([\\w.-]+)(?=\\s|$)', 'i');
    for (const line of lines) {
      const value = field.exec(line)?.[1] || marker.exec(line)?.[1];
      if (value) return value;
    }
    return undefined;
  };
  return { runId: id('run'), taskId: id('task'), dispatchId: id('dispatch') };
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
        // Restored sessions have no launch event. Only enumerate terminals in opted-in workspaces.
        const candidates = listed.filter((w) => configured(w.path));
        const matches = await Promise.all(
          candidates.map(async (w) => {
            const rows = await orca.host.call('terminal.list', { workspaceId: w.id }).catch(() => null);
            return rows?.terminals.some((t) => t.id === terminalId) ? w.path : undefined;
          })
        );
        root = matches.find(Boolean);
      }
    }
    if (!root || !configured(root)) return;
    if (terminalId) terminals.set(terminalId, root);
    return root;
  }

  async function checkEdit(root: string, paths: string[]) {
    try {
      const { runtime } = await backend();
      return guard(root, await runtime(root), paths);
    } catch (err) {
      return { deny: 'VMO could not verify mount access: ' + String(err) };
    }
  }

  return [
    orca.events.on('agent.status.changed', (e) => {
      if (e.workspaceListId && e.workspaceId) {
        void localWorkspaces()
          .then((list) => {
            const root = list.find((w) => w.id === e.workspaceListId)?.path;
            if (root && configured(root)) {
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
      const state = await (await backend()).runtime(root);
      const bin = path.join(os.homedir(), '.local', 'bin');
      const currentPath = (e.env.PATH ?? process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
      return next({
        ...e,
        env: {
          ...e.env,
          PATH: [bin, ...currentPath.filter((p) => p !== bin)].join(path.delimiter),
          VMO_WORKSPACE_ROOT: root,
          VMO_WRITE_REPOS: JSON.stringify(state.mounts.filter((m) => m.access === 'write').map((m) => m.name)),
          VMO_READONLY_REPOS: JSON.stringify(
            state.mounts.filter((m) => m.access === 'read-only').map((m) => m.name)
          ),
        },
      });
    }),
    orca.hooks.on('agent.prompt.before', async (e, next) => {
      if (e.inputKind !== 'orchestration') return next();
      const root = await rootFor(null, e.terminalId);
      if (!root) return next();
      try {
        const api = await backend();
        const state = await api.runtime(root);
        const a = state.assignment;
        if (!a && !state.expected) return next();
        if (!a || a.state !== 'ready')
          return { deny: 'VMO assignment is not ready. Run its workspace setup and retry the dispatch.' };
        const required = [
          ...a.write.map((name) => ({ name, access: 'write' })),
          ...a.read.map((name) => ({ name, access: 'read-only' })),
        ];
        for (const repo of required) {
          const m = state.mounts.find((m) => m.name === repo.name && m.access === repo.access);
          if (!m || !fs.existsSync(path.join(m.path, '.git')))
            return { deny: 'VMO assignment mount is missing or has the wrong access: ' + repo.name };
        }
        const ids = dispatchIds(e.prompt);
        const taskId = ids.taskId || a.taskId;
        const dispatchId = ids.dispatchId || a.dispatchId;
        if (!taskId || !dispatchId)
          return {
            deny: 'VMO needs the Orca task and dispatch IDs. Run vmo bind --task <id> --dispatch <id> in the worker workspace, then retry.',
          };
        await api.bind(root, { runId: ids.runId ?? a.runId ?? undefined, taskId, dispatchId });
        changed();
        const mounts = state.mounts.map(
          (m) => m.access + ' ' + m.name + ' ' + m.path + ' @ ' + (m.branch || m.base)
        );
        return next({
          ...e,
          prompt: [
            e.prompt,
            '',
            'VMO workspace: ' + root,
            'Read AGENTS.md and run vmo context overview. Edit only write mounts.',
            ...mounts,
          ].join('\n'),
        });
      } catch (err) {
        return { deny: 'VMO dispatch setup failed: ' + (err instanceof Error ? err.message : String(err)) };
      }
    }),
    orca.hooks.on('agent.tool.before', async (e, next) => {
      const paths = editPaths(e.tool, e.input);
      if (!paths) return next();
      const root = await rootFor(e.workspaceId, e.terminalId);
      return root ? ((await checkEdit(root, paths)) ?? next()) : next();
    }),
    orca.hooks.on('editor.save.before', async (e, next) => {
      const root = await rootFor(e.workspaceId);
      return root ? ((await checkEdit(root, [e.path])) ?? next()) : next();
    }),
  ];
}
