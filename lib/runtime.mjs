import path from 'node:path';
import { all, get, run, tx, mounts, locked, deleteMount } from './db.mjs';
import { changeMount } from './mounts.mjs';
import { git, runGit, stat } from './local.mjs';
import { inspectWorkspace } from './workspace.mjs';

const active = "SELECT * FROM assignments WHERE state!='removed'";
function decode(row) {
  if (!row) return null;
  const { spec, ...fields } = row;
  return { ...fields, ...JSON.parse(spec) };
}
const project = (root) => runGit(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
export const assignment = (root) => decode(get(active + ' AND child=?', root));
const assigned = (parent, name) => decode(get(active + ' AND parent=? AND name=?', parent, name));
export const assignments = (root) => all(active + ' AND parent=? ORDER BY id', root).map(decode);

export function prs(root) {
  return all(
    'SELECT p.*, a.name,a.child,a.runId,a.taskId FROM prs p JOIN assignments a ON a.id=p.assignment WHERE p.parent=? OR a.child=? ORDER BY p.id',
    root,
    root
  ).map((p) => {
    const lastRejection = p.rejection ? JSON.parse(p.rejection) : null;
    return { ...p, slices: JSON.parse(p.slices), lastRejection, rejection: lastRejection?.reason ?? null };
  });
}

async function match(root, name) {
  const common = await project(root);
  const branch = await runGit(root, 'branch', '--show-current');
  const keys = name ? [name] : [path.basename(root), branch, branch.split('/').pop()];
  const rows = all(active + ' AND project=? AND parent!=?', common, root).filter((a) => keys.includes(a.name));
  if (rows.length > 1) throw new Error('Ambiguous task. Run vmo setup <name>.');
  return decode(rows[0]);
}

export async function runtime(root) {
  const current = assignment(root);
  const expected =
    !current && !!stat(path.join(root, 'virtual-monorepo'))?.isDirectory() && !!(await match(root));
  return {
    assignments: assignments(root),
    prs: prs(root),
    mounts: mounts(root),
    assignment: current,
    expected,
  };
}

function identity(id) {
  if (!id || !/^[a-zA-Z0-9_.:-]{1,256}$/.test(id)) throw new Error('Invalid or missing Orca identity.');
  return id;
}

export async function bind(root, { runId, taskId, dispatchId }) {
  const a = assignment(root);
  if (a?.state !== 'ready') throw new Error('Run vmo setup before binding a dispatch.');
  identity(taskId);
  identity(dispatchId);
  if (runId) identity(runId);
  const result = run(
    "UPDATE assignments SET runId=coalesce(runId,?),taskId=?,dispatchId=? WHERE id=? AND state='ready' AND (taskId IS NULL OR taskId=?) AND (dispatchId IS NULL OR dispatchId=?) AND (runId IS NULL OR ? IS NULL OR runId=?)",
    runId || null,
    taskId,
    dispatchId,
    a.id,
    taskId,
    dispatchId,
    runId || null,
    runId || null
  );
  if (!result.changes) throw new Error('Orca task or dispatch does not match this assignment.');
  return assignment(root);
}

async function workspace(root) {
  const ws = await inspectWorkspace(root);
  if (!ws?.isVmoWorkspace || ws.errors.length || !ws.sha || !ws.branch || ws.branch === 'detached')
    throw new Error(ws?.errors.join('\n') || 'Expected a configured VMO Git worktree on a branch.');
  return ws;
}

export function assign(parent, name, options) {
  return locked('mount:' + parent, () => recordAssignment(parent, name, options));
}

async function recordAssignment(
  parent,
  name,
  { write = [], read = [], base = null, taskId = null, runId = null }
) {
  if (!name || !/^[\p{L}\p{N}_][\p{L}\p{N}._-]*$/u.test(name) || ['list', 'rm'].includes(name))
    throw new Error('Use a unique short worktree name.');
  if (taskId) identity(taskId);
  if (runId) identity(runId);
  const ws = await workspace(parent);
  if (ws.dirty !== false) throw new Error('Commit or stash parent changes before assigning a task.');
  const names = [...write, ...read];
  if (!names.length || new Set(names).size !== names.length)
    throw new Error('Specify distinct --write or --read repositories.');
  const inputs = [];
  for (const key of names) {
    const r = ws.repos.find((r) => r.name === key);
    if (!r?.mounted || !r.sha || r.dirty !== false || !ws.config.catalog.has(key))
      throw new Error('Mount a clean baseline first: ' + key);
    const access = write.includes(key) ? 'write' : 'read-only';
    if (
      access === 'write' &&
      (!r.writable || !r.branch || r.branch === 'detached' || ws.config.catalog.get(key).access !== 'write')
    )
      throw new Error('No writable baseline for ' + key);
    const sha = base
      ? await runGit(r.path, 'rev-parse', '--verify', '--end-of-options', base + '^{commit}')
      : r.sha;
    await runGit(r.path, 'merge-base', '--is-ancestor', sha, r.sha);
    inputs.push({ name: key, access, path: r.path, branch: r.branch, sha });
  }
  const spec = JSON.stringify({ write, read, inputs, branch: ws.branch, base: ws.sha });
  const common = await project(parent);
  return tx(() => {
    const existing = get(active + ' AND project=? AND name=?', common, name);
    if (existing) {
      if (
        existing.parent === parent &&
        existing.spec === spec &&
        (!taskId || taskId === existing.taskId) &&
        (!runId || runId === existing.runId)
      )
        return decode(existing);
      throw new Error('Assignment exists. Choose another child name.');
    }
    run(
      "INSERT INTO assignments(project,name,parent,spec,runId,taskId,state) VALUES(?,?,?,?,?,?,'pending')",
      common,
      name,
      parent,
      spec,
      runId,
      taskId
    );
    return assigned(parent, name);
  });
}

export async function setup(root, name) {
  return locked('setup:' + root, async () => {
    const ws = await workspace(root);
    const a = assignment(root) || (await match(root, name));
    if (!a) {
      if (name) throw new Error('Unknown assignment: ' + name);
      const defaults = ws.repos.filter((r) => r.autoMount && !r.mounted);
      for (const r of defaults) await changeMount(root, { action: 'mount', name: r.name }, root);
      return { unassigned: true, mounts: mounts(root) };
    }
    if (
      (name && name !== a.name) ||
      (a.child && a.child !== root) ||
      a.state === 'merged' ||
      a.project !== (await project(root))
    )
      throw new Error('Assignment belongs to another worktree or has closed.');
    if (
      a.state === 'pending' &&
      (['main', 'master'].includes(ws.branch) || !stat(path.join(root, '.git'))?.isFile())
    )
      throw new Error('Only a child worktree on a working branch can claim a task.');
    if (a.state === 'pending' && ws.sha !== a.base)
      throw new Error('Create this child from the assigned parent HEAD.');
    if (
      a.state === 'pending' &&
      !run("UPDATE assignments SET child=?,state='setting-up' WHERE id=? AND state='pending'", root, a.id)
        .changes
    )
      throw new Error('Assignment already claimed.');
    const existing = mounts(root);
    for (const m of existing) {
      const input = a.inputs.find((i) => i.name === m.name);
      if (
        !input ||
        input.sha !== m.base ||
        input.access !== m.access ||
        m.src !== input.path ||
        !ws.repos.find((r) => r.name === m.name)?.mounted
      )
        throw new Error('Unexpected or missing mount: ' + m.name);
    }
    for (const input of a.inputs) {
      if (existing.some((m) => m.name === input.name)) continue;
      await changeMount(
        root,
        {
          action: 'mount',
          name: input.name,
          source: input.path,
          access: input.access,
          base: input.sha,
          branch: 'vmo/task-' + a.id + '/' + input.name,
        },
        root,
        true
      );
    }
    run("UPDATE assignments SET state='ready' WHERE id=? AND state='setting-up'", a.id);
    return assignment(root);
  });
}

export async function cleanup(root) {
  return locked('setup:' + root, async () => {
    const a = assignment(root);
    if (!a) return;
    const records = mounts(root);
    const merged = prs(root).find((p) => p.assignment === a.id && p.state === 'merged');
    if (get("SELECT 1 FROM prs WHERE assignment=? AND state IN ('queued','integrating')", a.id))
      throw new Error('PR still open for ' + a.name);
    for (const m of records) {
      if (!stat(m.path)) continue;
      const sha = merged?.slices.find((s) => s.name === m.name)?.head || m.base;
      if (
        (await git(m.path, 'rev-parse', 'HEAD')) !== sha ||
        (await git(m.path, 'status', '--porcelain', '--ignored')) !== ''
      )
        throw new Error('Preserving changed files or commits in ' + m.path);
    }
    for (const m of records) {
      if (stat(root)) await changeMount(root, { action: 'unmount', name: m.name }, root, true);
      else await forgetMissing(root, m);
    }
    run("UPDATE assignments SET state='removed' WHERE id=?", a.id);
    return { removed: a.name };
  });
}

export async function removeAssignment(parent, name) {
  const a = assigned(parent, name);
  if (!a) throw new Error('Unknown assignment');
  if (a.child) return cleanup(a.child);
  if (!run("UPDATE assignments SET state='removed' WHERE id=? AND state='pending'", a.id).changes)
    throw new Error('Assignment already claimed.');
  return { removed: name };
}

async function forgetMissing(root, m) {
  if (stat(m.path)) throw new Error('Preserving checkout: ' + m.path);
  const list = await runGit(m.src, 'worktree', 'list', '--porcelain', '-z');
  if (list.split('\0').includes('worktree ' + m.path)) await runGit(m.src, 'worktree', 'remove', m.path);
  deleteMount(root, m.name);
}

export async function removed(root) {
  if (!path.isAbsolute(root)) return;
  if (assignment(root)) return cleanup(root);
  if (!stat(root)) {
    for (const m of mounts(root)) if (!stat(m.path)) await forgetMissing(root, m);
  }
}
