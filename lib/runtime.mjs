import path from 'node:path';
import { assertRemovable, assertAvailable, all, mounts, locked, deleteMount } from './db.mjs';
import { saveReviewInstructions } from './review.mjs';
import { changeMounts } from './mounts.mjs';
import { git, runGit, stat } from './local.mjs';
import { inspectWorkspace } from './workspace.mjs';

export async function runtime(root) {
  return { mounts: mounts(root) };
}

// Optional convenience for catalog defaults. A new worktree needs no registration.
export async function setup(root) {
  return locked('setup:' + root, async () => {
    assertAvailable(root);
    const ws = await inspectWorkspace(root);
    if (!ws?.isVmonoWorkspace || ws.errors.length)
      throw new Error(ws?.errors.join('\n') || 'Expected a configured Virtual Monorepo workspace.');
    const names = ws.repos.filter((r) => r.autoMount && !r.mounted).map((r) => r.name);
    if (names.length) await changeMounts(root, names, { action: 'mount' }, root);
    return runtime(root);
  });
}

export async function cleanup(root) {
  return locked('setup:' + root, async () => {
    assertRemovable(root);
    const records = mounts(root).filter((m) => !m.persistent);
    // A source can deliver different subrepositories in successive PRs.
    const delivered = new Map();
    for (const row of all(
      "SELECT snapshot FROM prs WHERE source=? AND state='merged' ORDER BY mergedAt DESC, id DESC",
      root
    )) {
      for (const s of JSON.parse(row.snapshot).slices)
        if (!delivered.has(s.name)) delivered.set(s.name, s);
    }
    for (const m of records) {
      if (!stat(m.path)) continue;
      const slice = delivered.get(m.name);
      const sha = slice?.child === m.path && slice.branch === m.branch ? slice.head : m.base;
      if (
        (await git(m.path, 'rev-parse', 'HEAD')) !== sha ||
        (await git(
          m.path,
          'status',
          '--porcelain',
          '--ignored',
          '--untracked-files=all',
          '--ignore-submodules=none'
        )) !== ''
      )
        throw new Error('Preserving changed files or commits in ' + m.path);
    }
    if (records.length && stat(root))
      await changeMounts(
        root,
        records.map((m) => m.name),
        { action: 'unmount' },
        root
      );
    else for (const m of records) await forgetMissing(root, m);
    return { removed: root };
  });
}

async function forgetMissing(root, m) {
  if (stat(m.path)) throw new Error('Preserving checkout: ' + m.path);
  const list = await runGit(m.src, 'worktree', 'list', '--porcelain', '-z');
  if (list.split('\0').includes('worktree ' + m.path)) await runGit(m.src, 'worktree', 'remove', m.path);
  deleteMount(root, m.name);
}

export async function removed(root) {
  if (!path.isAbsolute(root)) return;
  saveReviewInstructions(root, '');
  if (mounts(root).length) return cleanup(root);
}
