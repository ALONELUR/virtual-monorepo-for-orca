import fs from 'node:fs';
import path from 'node:path';
import { all } from './db.mjs';
import { runGit, stat } from './local.mjs';

function realpath(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return null;
  }
}

function groupMembers(root) {
  const file = path.join(root, '.orca-task-folder.json');
  if (stat(path.join(root, '.git')) || !stat(file)) return null;
  try {
    if (!stat(file).isFile()) return [];
    const { taskRootPath, members } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof taskRootPath !== 'string' || !path.isAbsolute(taskRootPath) || realpath(taskRootPath) !== root)
      return [];
    if (!Array.isArray(members)) return [];
    const paths = new Set();
    for (const member of members) {
      const { kind, relativePath, checkoutPath } = member ?? {};
      if (
        kind !== 'git' ||
        typeof relativePath !== 'string' ||
        !relativePath ||
        relativePath === '.' ||
        relativePath === '..' ||
        path.basename(relativePath) !== relativePath ||
        typeof checkoutPath !== 'string' ||
        !path.isAbsolute(checkoutPath) ||
        path.join(taskRootPath, relativePath) !== checkoutPath
      )
        continue;
      const candidate = path.join(root, relativePath);
      if (stat(candidate)?.isDirectory() && stat(path.join(candidate, '.git'))) paths.add(candidate);
    }
    return [...paths];
  } catch {
    return [];
  }
}

export function focusedWorkspacePath(dir) {
  if (!path.isAbsolute(dir)) return null;
  const root = realpath(dir);
  if (!root) return null;
  const members = groupMembers(root);
  if (members === null) return root;
  const configured = members.filter(
    (member) => stat(path.join(member, '.vmono'))?.isDirectory() === true
  );
  return configured.length === 1 ? configured[0] : null;
}

function registeredCommonDir(root) {
  try {
    const dotGit = path.join(root, '.git');
    const metadata = stat(dotGit);
    if (metadata?.isDirectory()) return realpath(dotGit);
    if (!metadata?.isFile()) return null;
    const pointer = fs.readFileSync(dotGit, 'utf8').replace(/\r?\n$/, '');
    if (!pointer.startsWith('gitdir: ')) return null;
    const gitDir = path.resolve(root, pointer.slice('gitdir: '.length));
    const marker = path.join(gitDir, 'commondir');
    return realpath(
      stat(marker)?.isFile()
        ? path.resolve(gitDir, fs.readFileSync(marker, 'utf8').replace(/\r?\n$/, ''))
        : gitDir
    );
  } catch {
    return null;
  }
}

function gitWorktrees(output, common) {
  const worktrees = new Map();
  for (const [index, entry] of output.split('\0\0').entries()) {
    const [header, ...fields] = entry.split('\0');
    if (!header.startsWith('worktree ') || fields.includes('bare')) continue;
    const raw = header.slice('worktree '.length);
    if (!path.isAbsolute(raw)) continue;
    const root = realpath(raw);
    // A stale registration can point at a missing checkout or one replaced by another clone.
    if (!root || worktrees.has(root) || registeredCommonDir(root) !== common) continue;
    const branch = fields.find((field) => field.startsWith('branch refs/heads/'));
    worktrees.set(root, {
      path: root,
      branch: branch?.slice('branch refs/heads/'.length) ?? null,
      primary: index === 0,
    });
  }
  return worktrees;
}

function workspaceRegistrations(worktrees, focus, workspaces) {
  const registrations = new Map();
  const groupPaths = new Set([...worktrees.keys()].map((root) => path.dirname(root)));
  for (const workspace of workspaces) {
    if (workspace.hostId && workspace.hostId !== 'local') continue;
    if (!path.isAbsolute(workspace.path)) continue;
    const normalized = path.resolve(workspace.path);
    const sameProject = Boolean(focus.projectId && focus.projectId === workspace.projectId);
    const focused = workspace.id === focus.id;
    // Only probe aliases from this project. Unrelated host rows need no filesystem scan.
    const root = sameProject || focused ? (realpath(normalized) ?? normalized) : normalized;
    const direct = worktrees.has(root);
    const members = direct ? [root] : groupPaths.has(root) ? groupMembers(root) : null;
    const hits = members?.filter((member) => worktrees.has(member)) ?? [];
    if (hits.length !== 1) continue;
    const [checkout] = hits;
    const existing = registrations.get(checkout);
    const otherProject = Boolean(focus.projectId && workspace.projectId && !sameProject);
    const priority = (focused ? 8 : 0) + (sameProject ? 4 : 0) + (direct ? 1 : 0);
    const name = otherProject ? undefined : workspace.name;
    registrations.set(checkout, {
      belongs: existing?.belongs || sameProject || focused,
      otherProject: existing?.otherProject || otherProject,
      ...(name && (!existing?.name || priority > existing.priority)
        ? { name, priority }
        : { name: existing?.name, priority: existing?.priority ?? -1 }),
    });
  }
  return registrations;
}

export async function listWorktrees(root, focus, workspaces, git = runGit) {
  const commonDir = await git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const common = realpath(commonDir);
  if (!common) throw new Error('Could not resolve the Git common directory.');
  const output = await git(root, 'worktree', 'list', '--porcelain', '-z');
  const worktrees = gitWorktrees(output, common);
  const registered = workspaceRegistrations(worktrees, focus, workspaces);
  const paths = [...worktrees.keys()].filter((dir) => {
    const registration = registered.get(dir);
    return !registration?.otherProject || registration.belongs;
  });
  const stats = all(
    `SELECT value AS path,
      (SELECT COUNT(*) FROM mounts WHERE root = value) AS mountedCount
      FROM json_each(?)`,
    JSON.stringify(paths)
  );
  const byPath = new Map(stats.map((row) => [row.path, row]));
  const current = realpath(root);
  return paths.map((dir) => ({
    ...worktrees.get(dir),
    name: registered.get(dir)?.name || path.basename(dir),
    current: dir === current,
    mountedCount: byPath.get(dir).mountedCount,
  }));
}
