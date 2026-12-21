import { focusedWorkspacePath } from './worktrees.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { git, runGit, stat, localDirectory, requireRoot, assertGitIdle } from './local.mjs';
import { inspectWorkspace, resolveRef, workspaceState } from './workspace.mjs';
import { assertRemovable, deleteMount, locked, mounts, putMount } from './db.mjs';
import { localBase, remoteKey, syncSource, sourceLocation, checkSource } from './sources.mjs';

async function checkoutRoot(dir) {
  const root = await git(dir, 'rev-parse', '--show-toplevel');
  return root && root === fs.realpathSync(dir) ? root : null;
}

// Relative paths in configuration are relative to the parent Git root.
// Relative paths in a map belong to that file. An explicit override is authoritative.
async function sourceFor(ws, spec, override) {
  const checked = new Set();
  const candidates = new Set();
  const add = (dir, value) => {
    if (typeof value === 'string' && value.trim()) candidates.add(resolveRef(dir, value));
  };
  if (override || spec.sourcePath) add(override ? process.cwd() : ws.path, override || spec.sourcePath);
  else {
    const keys = [...new Set([spec.sourceRepo, spec.name].filter(Boolean))];
    for (const ref of ws.config.sourceMapFiles) {
      const file = resolveRef(ws.path, ref);
      checked.add(file);
      try {
        const map = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const key of keys) if (map && Object.hasOwn(map, key)) add(path.dirname(file), map[key]);
      } catch {
        /* Try the remaining local sources. */
      }
    }
    for (const ref of ws.config.sourceRoots) {
      for (const key of keys) {
        if (path.isAbsolute(key) || key.split(/[\\/]/).includes('..')) continue;
        candidates.add(path.join(resolveRef(ws.path, ref), key));
      }
    }
  }
  for (const dir of candidates) {
    checked.add(dir);
    const src = await checkoutRoot(dir);
    if (!src || src === ws.path) continue;
    return src;
  }
  throw new Error(
    'No local source found. Set --source, sourcePath, sourceMapFiles or sourceRoots. Checked: ' +
      ([...checked].join(', ') || '—')
  );
}

async function baseRef(src, base, explicit) {
  if (explicit) {
    const local = await localBase(src, explicit);
    if (local) return local;
  }
  const ref = explicit || base;
  const immutable = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(ref);
  const qualified = ref?.startsWith('origin/') || ref?.startsWith('refs/');
  const refs = ref ? (immutable || qualified ? [ref] : ['origin/' + ref, ref]) : [];
  if (!ref) refs.push('origin/HEAD', 'HEAD');
  for (const candidate of refs) {
    const sha = await git(src, 'rev-parse', '--verify', '--end-of-options', candidate + '^{commit}');
    if (sha) return sha;
  }
  throw new Error('No local base commit: ' + (ref || 'HEAD'));
}

function branchPart(value) {
  return (
    value
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'work'
  );
}

async function addWorktree(ws, spec, dest, opts) {
  const synced = opts.source ? null : await syncSource(ws, spec, opts);
  const src = synced?.src ?? (await sourceFor(ws, spec, opts.source));
  await assertGitIdle(src);
  if (remoteKey(spec.sourceRepo) && !synced) {
    const { src: canonical } = await sourceLocation(ws, spec);
    await checkSource(canonical, spec.sourceRepo);
    if (
      (await git(src, 'rev-parse', '--path-format=absolute', '--git-common-dir')) !==
      path.join(canonical, '.git')
    )
      throw new Error('Expected the primary source for ' + spec.name);
  }
  const resolveBase = () => synced?.base ?? baseRef(src, spec.baseBranch, opts.base);
  let base;
  const args = ['worktree', 'add'];
  const branch =
    opts.branch ||
    spec.devBranch ||
    ['vmono', branchPart(ws.branch || 'work'), branchPart(spec.name)].join('/');
  if (
    typeof branch !== 'string' ||
    branch.startsWith('-') ||
    (await git(src, 'check-ref-format', '--branch', branch)) !== branch
  )
    throw new Error('Invalid work branch: ' + branch);
  const listing = await runGit(src, 'worktree', 'list', '--porcelain', '-z');
  for (const record of listing.split('\0\0')) {
    const lines = record.split('\0');
    if (lines.includes('branch refs/heads/' + branch))
      throw new Error('Branch already checked out: ' + branch + ' · ' + lines[0].slice('worktree '.length));
  }
  const tip = await git(src, 'rev-parse', '--verify', 'refs/heads/' + branch + '^{commit}');
  if (tip) {
    if (opts.base && tip !== (await resolveBase()))
      throw new Error('Existing branch does not match requested base: ' + branch);
    if (synced && (await git(src, 'merge-base', '--is-ancestor', synced.base, tip)) === null)
      throw new Error(
        'Existing branch predates or diverges from the fetched base. Use a fresh --branch: ' + branch
      );
    base = tip;
    args.push(dest, branch);
  } else {
    base = await resolveBase();
    args.push('-b', branch, dest, base);
  }
  localDirectory(ws.path, ws.config.reposDir, true);
  if (stat(dest)) throw new Error('Mount path already exists: ' + dest);
  await runGit(src, ...args);
  // Another workspace can advance an existing branch between inspection and checkout.
  if (
    ((opts.base || synced) && (await git(dest, 'rev-parse', '--verify', 'HEAD')) !== base) ||
    (opts.common &&
      (await git(dest, 'rev-parse', '--path-format=absolute', '--git-common-dir')) !== opts.common)
  ) {
    await runGit(src, 'worktree', 'remove', dest);
    throw new Error('Checkout does not match requested base: ' + base);
  }
  return {
    name: spec.name,
    branch,
    base,
    src,
    path: dest,
    ...(opts.from && { from: opts.from, common: opts.common }),
  };
}

async function linkedCheckout(src, dest) {
  if (!stat(dest)?.isDirectory() || !(await checkoutRoot(dest)))
    throw new Error('Not a local mount: ' + dest);
  const common = await runGit(dest, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const admin = await runGit(dest, 'rev-parse', '--absolute-git-dir');
  if (
    common !== (await git(src, 'rev-parse', '--path-format=absolute', '--git-common-dir')) ||
    !stat(path.join(dest, '.git'))?.isFile() ||
    path.dirname(admin) !== path.join(common, 'worktrees') ||
    !(await runGit(common, 'worktree', 'list', '--porcelain', '-z')).split('\0').includes('worktree ' + dest)
  ) {
    throw new Error('Not a linked Git worktree: ' + dest);
  }
  return common;
}

async function removeWorktree(mount, force) {
  if (!stat(mount.path)) {
    const listing = await runGit(mount.src, 'worktree', 'list', '--porcelain', '-z');
    if (listing.split('\0').includes('worktree ' + mount.path))
      await runGit(mount.src, 'worktree', 'remove', mount.path);
    return;
  }
  const common = await checkRemoval(mount, force);
  await runGit(common, 'worktree', 'remove', ...(force ? ['--force'] : []), mount.path);
}

async function checkRemoval(mount, force) {
  const common = await linkedCheckout(mount.src, mount.path);
  await assertGitIdle(mount.path);
  const branch = await runGit(mount.path, 'branch', '--show-current');
  if (!branch && (await runGit(mount.path, 'rev-parse', 'HEAD')) !== mount.base)
    throw new Error('Preserving detached changes: ' + mount.name);
  if (
    !force &&
    (await runGit(
      mount.path,
      'status',
      '--porcelain',
      '--ignored',
      '--untracked-files=all',
      '--ignore-submodules=none'
    ))
  )
    throw new Error('Uncommitted or untracked files prevent unmount: ' + mount.path);
  return common;
}

async function attach(ws, spec, dest, change) {
  const root = ws.path;
  const added = await addWorktree(ws, spec, dest, change);
  try {
    putMount(root, added);
  } catch (error) {
    await runGit(added.src, 'worktree', 'remove', dest);
    throw error;
  }
}

const commonDir = (root) => runGit(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');

// Resolve the source once. No relationship with the source worktree is required after checkout.
async function inheritedInputs(root, from, names) {
  const source = focusedWorkspacePath(path.resolve(root, from));
  if (
    !source ||
    source === root ||
    (await requireRoot(source)) !== source ||
    (await commonDir(source)) !== (await commonDir(root))
  )
    throw new Error('--from requires another worktree of this same Git repository.');
  await assertGitIdle(source);
  const ws = await inspectWorkspace(source);
  if (!ws?.isVmonoWorkspace) throw new Error('Source is not a Virtual Monorepo workspace.');
  const records = mounts(source);
  const inputs = new Map();
  for (const name of names) {
    const m = records.find((r) => r.name === name);
    const live = ws.repos.find((r) => r.name === name);
    if (!m || !live?.mounted || !live.sha || live.reason === 'drift' || !ws.config.catalog.has(name))
      throw new Error('Missing or invalid source mount: ' + name + '. Mount it in ' + source + ' first.');
    await assertGitIdle(m.path);
    // Only the committed HEAD is inherited, never the index or working files.
    inputs.set(name, { from: source, source: m.src, base: live.sha, common: await commonDir(m.path) });
  }
  return inputs;
}

async function registerPrimary(ws, spec, dest, opts) {
  if (opts.branch || opts.source || opts.base)
    throw new Error(
      'Explicit starting points require a linked worktree. The primary clone will not be switched.'
    );
  const { src } = await syncSource(ws, spec, {});
  await assertGitIdle(src);
  const branch = (await runGit(src, 'branch', '--show-current')) || null;
  if (!branch) throw new Error('Expected the primary clone on a branch: ' + spec.name);
  const base = await runGit(src, 'rev-parse', '--verify', 'HEAD');
  putMount(ws.path, { name: spec.name, branch, base, src, path: dest, persistent: true });
}

function validateName(name) {
  if (
    !name ||
    typeof name !== 'string' ||
    name.trim() !== name ||
    /[\\/\0\r\n]/.test(name) ||
    ['.', '..', '.git'].includes(name.toLowerCase())
  )
    throw new Error('Use a nonempty repository name without path separators.');
}

export function changeMount(dir, change, expectedRoot) {
  return changeMounts(dir, [change.name], change, expectedRoot);
}

export async function changeMounts(dir, names, change, expectedRoot) {
  const root = await requireRoot(dir, expectedRoot);
  const { action, from } = change;
  if (!names.length || new Set(names).size !== names.length)
    throw new Error('Specify distinct repository names.');
  names.forEach(validateName);
  if (!['mount', 'unmount'].includes(action)) throw new Error('Unknown mount action');
  if (from !== undefined && (!from || change.base !== undefined || change.source !== undefined))
    throw new Error('Use --from without --base or --source.');
  if (change.base === '' || change.branch === '' || change.source === '')
    throw new Error('A Git ref, branch or source cannot be empty.');
  if (names.length > 1 && (change.source || change.branch))
    throw new Error('--source and --branch require a single repository.');
  return locked('mount:' + root, async () => {
    assertRemovable(root, names);
    const ws = await inspectWorkspace(root);
    if (!ws?.isVmonoWorkspace || ws.path !== root) throw new Error('Enable Virtual Monorepo first.');
    if (action === 'mount') {
      await assertGitIdle(root);
      localDirectory(root, ws.config.reposDir);
      if (ws.errors.length) throw new Error(ws.errors.join('\n'));
    }
    const records = mounts(root);
    const requests = [];
    for (const name of names) {
      const spec = ws.config.catalog.get(name);
      const record = records.find((r) => r.name === name);
      if (action === 'mount') {
        if (!spec) throw new Error('Repository not declared: ' + name);
        const dest = path.join(localDirectory(root, ws.config.reposDir), name);
        const primary = remoteKey(spec.sourceRepo) && (await sourceLocation(ws, spec)).primary === root;
        if (record || (!primary && stat(dest))) throw new Error('Mount path already exists: ' + dest);
        requests.push({ name, spec, dest, primary });
      } else {
        if (!record) throw new Error('Not a local mount: ' + name);
        localDirectory(root, path.relative(root, path.dirname(record.path)));
        if (!record.persistent && stat(record.path)) await checkRemoval(record, change.force === true);
        requests.push({ name, record });
      }
    }
    const inputs = from ? await inheritedInputs(root, from, names) : new Map();
    const completed = [];
    for (const { name, spec, record, dest, primary } of requests) {
      try {
        if (action === 'mount') {
          const options = { ...change, ...inputs.get(name) };
          if (primary) await registerPrimary(ws, spec, dest, options);
          else await attach(ws, spec, dest, options);
        } else {
          if (!record.persistent) await removeWorktree(record, change.force === true);
          deleteMount(root, name);
        }
        completed.push(name);
      } catch (error) {
        if (!completed.length) throw error;
        throw new Error(
          action + ' completed for ' + completed.join(', ') + '; failed for ' + name + ': ' + error.message
        );
      }
    }
    return workspaceState(await inspectWorkspace(root));
  });
}
