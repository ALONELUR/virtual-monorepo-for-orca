import fs from 'node:fs';
import path from 'node:path';
import { git, runGit, stat, localDirectory, requireRoot } from './local.mjs';
import { inspectWorkspace, resolveRef, workspaceState } from './workspace.mjs';
import { assignedInput, deleteMount, locked, managed, mounts, putMount } from './db.mjs';
import { remoteKey, syncSource } from './sources.mjs';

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
  const remote = override || spec.sourcePath ? null : remoteKey(spec.sourceRepo);
  if (override || spec.sourcePath) add(override ? process.cwd() : ws.path, override || spec.sourcePath);
  else {
    const aliases = remote ? [remote, remote.slice(remote.indexOf('/') + 1)] : [];
    const keys = [...new Set([spec.sourceRepo, ...aliases, spec.name].filter(Boolean))];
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
    // A short local key can match the same repository path on a different host.
    if (remote && remoteKey(await git(src, 'remote', 'get-url', 'origin')) !== remote) continue;
    return src;
  }
  throw new Error(
    'No local source found. Set --source, sourcePath, sourceMapFiles or sourceRoots. Checked: ' +
      ([...checked].join(', ') || '—')
  );
}

async function baseRef(src, base, explicit) {
  const ref = explicit || base;
  const immutable = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(ref);
  const qualified = ref?.startsWith('origin/') || ref?.startsWith('refs/');
  const refs = ref ? (immutable || qualified ? [ref] : ['origin/' + ref, ref]) : [];
  if (!explicit) refs.push('HEAD');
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
  const synced = await syncSource(ws, spec, opts);
  const src = synced?.src ?? (await sourceFor(ws, spec, opts.source));
  const resolveBase = () => synced?.base ?? baseRef(src, spec.baseBranch, opts.base);
  const access = opts.access ?? spec.access;
  let branch = null;
  let base;
  const args = ['worktree', 'add'];
  if (access === 'read-only') {
    base = await resolveBase();
    args.push('--detach', dest, base);
  } else {
    branch =
      opts.branch ||
      spec.devBranch ||
      ['vmo', branchPart(ws.branch || 'work'), branchPart(spec.name)].join('/');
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
  }
  localDirectory(ws.path, ws.config.reposDir, true);
  if (stat(dest)) throw new Error('Mount path already exists: ' + dest);
  await runGit(src, ...args);
  // Another workspace can advance an existing branch between inspection and checkout.
  if ((opts.base || synced) && (await git(dest, 'rev-parse', '--verify', 'HEAD')) !== base) {
    await runGit(src, 'worktree', 'remove', dest);
    throw new Error('Checkout does not match requested base: ' + base);
  }
  return { name: spec.name, access, branch, base, src, path: dest };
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

const checkoutStatus = (dest) =>
  runGit(dest, 'status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none');

async function removeWorktree(mount, force) {
  if (!stat(mount.path)) {
    const listing = await runGit(mount.src, 'worktree', 'list', '--porcelain', '-z');
    if (listing.split('\0').includes('worktree ' + mount.path))
      await runGit(mount.src, 'worktree', 'remove', mount.path);
    return;
  }
  const common = await linkedCheckout(mount.src, mount.path);
  if ((await checkoutStatus(mount.path)) && !force)
    throw new Error('Uncommitted or untracked files prevent unmount: ' + mount.path);
  await runGit(common, 'worktree', 'remove', ...(force ? ['--force'] : []), mount.path);
}

async function recoverCheckout(ws, spec, dest, change, record) {
  const { access, base } = change;
  const branch = access === 'write' ? change.branch : null;
  if (
    !change.source ||
    !access ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(base) ||
    (access === 'write' && !branch)
  )
    throw new Error('Recovery requires the exact assignment source, base, branch and access.');
  const src = await sourceFor(ws, spec, change.source);
  const entry = { name: spec.name, access, base, branch, src, path: dest };
  if (record && Object.entries(entry).some(([key, value]) => record[key] !== value))
    throw new Error('Mount record differs from the requested assignment: ' + dest);
  await linkedCheckout(src, dest);
  const [actualBranch, sha, dirty] = await Promise.all([
    runGit(dest, 'branch', '--show-current'),
    runGit(dest, 'rev-parse', '--verify', 'HEAD'),
    checkoutStatus(dest),
  ]);
  if ((actualBranch || null) !== branch || sha !== base || dirty)
    throw new Error('Checkout differs from the requested assignment: ' + dest);
  return entry;
}

export async function changeMount(dir, change, expectedRoot, internal = false) {
  const root = await requireRoot(dir, expectedRoot);
  const { name, action, access } = change;
  if (
    !name ||
    typeof name !== 'string' ||
    name.trim() !== name ||
    /[\\/\0\r\n]/.test(name) ||
    name === '.' ||
    name === '..' ||
    name.toLowerCase() === '.git'
  )
    throw new Error('Use a nonempty repository name without path separators.');
  if ((access !== undefined || action === 'access') && !['write', 'read-only'].includes(access))
    throw new Error('Access must be write or read-only');
  if (!['mount', 'access', 'unmount'].includes(action)) throw new Error('Unknown mount action');
  return locked('mount:' + root, async () => {
    const assignment = managed(root);
    if (!internal && assignment) throw new Error('Assignment manages the mounts in this worktree.');
    if (action !== 'mount' && assignedInput(root, name)) throw new Error('An active task still uses ' + name);
    const ws = await inspectWorkspace(root);
    if (!ws?.isVmoWorkspace || ws.path !== root) throw new Error('Enable Virtual Monorepo first.');
    if (!internal) {
      const remoteHead = await git(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
      if (
        !ws.branch ||
        ['main', 'master', 'detached', remoteHead?.slice('origin/'.length)].includes(ws.branch)
      )
        throw new Error('Switch to a working branch to manage mounts.');
    }
    const spec = ws.config.catalog.get(name);
    const record = mounts(root).find((r) => r.name === name);
    if (access === 'write' && spec?.access !== 'write')
      throw new Error('Repository declaration does not allow write access: ' + name);
    if (action === 'mount') {
      if (!spec) throw new Error('Repository not declared: ' + name);
      const parent = localDirectory(root, ws.config.reposDir);
      const dest = path.join(parent, name);
      if (record || stat(dest)) {
        if (!internal || !assignment) throw new Error('Mount path already exists: ' + (record?.path || dest));
        putMount(root, await recoverCheckout(ws, spec, dest, change, record));
      } else {
        const added = await addWorktree(ws, spec, dest, change);
        try {
          putMount(root, added);
        } catch (error) {
          await runGit(added.src, 'worktree', 'remove', dest);
          throw error;
        }
      }
    } else {
      if (!record) throw new Error('Not a local mount: ' + name);
      localDirectory(root, path.relative(root, path.dirname(record.path)));
      if (action === 'unmount') {
        await removeWorktree(record, change.force === true);
        deleteMount(root, name);
      } else {
        if (
          access === 'write' &&
          (!record.branch || (await git(record.path, 'branch', '--show-current')) !== record.branch)
        )
          throw new Error('Write access requires the mounted work branch.');
        putMount(root, { ...record, access });
      }
    }
    return workspaceState(await inspectWorkspace(root));
  });
}
