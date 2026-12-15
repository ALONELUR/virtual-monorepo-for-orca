import fs from 'node:fs';
import path from 'node:path';
import { git, runGit, stat, localDirectory, requireRoot, atomicWrite } from './local.mjs';
import { inspectWorkspace, resolveRef, workspaceState } from './workspace.mjs';

const id = 'multi-repo-swarm';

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
    const keys = [...new Set([spec.sourceRepo, spec.name].filter((k) => typeof k === 'string' && k))];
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
    if (src && src !== ws.path) return src;
  }
  throw new Error(
    'No local source found. Set --source, sourcePath, sourceMapFiles or sourceRoots. Checked: ' +
      ([...checked].join(', ') || '—')
  );
}

async function baseRef(src, base, explicit) {
  const ref = explicit || base;
  const refs = ref ? (ref.startsWith('origin/') || ref.startsWith('refs/') ? [ref] : ['origin/' + ref, ref]) : [];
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
  const src = await sourceFor(ws, spec, opts.source);
  const access = opts.access ?? spec.access;
  let branch = null;
  const args = ['worktree', 'add'];
  if (access === 'read-only') {
    args.push('--detach', dest, await baseRef(src, spec.baseBranch, opts.base));
  } else {
    branch =
      opts.branch || spec.devBranch || ['swarm', branchPart(ws.branch || 'work'), branchPart(spec.name)].join('/');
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
    if ((await git(src, 'show-ref', '--verify', '--quiet', 'refs/heads/' + branch)) !== null) {
      args.push(dest, branch);
    } else {
      args.push('-b', branch, dest, await baseRef(src, spec.baseBranch, opts.base));
    }
  }
  localDirectory(ws.path, ws.config.reposDir, true);
  if (stat(dest)) throw new Error('Mount path already exists: ' + dest);
  await runGit(src, ...args);
  return { access, branch, src, mountedBy: id };
}

function localState(file) {
  const info = stat(file);
  if (!info) return { repos: {} };
  if (info.isFile()) {
    try {
      const current = JSON.parse(fs.readFileSync(file, 'utf8'));
      const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
      if (object(current) && (!Object.hasOwn(current, 'repos') || object(current.repos))) {
        current.repos ??= {};
        return current;
      }
    } catch {}
  }
  throw new Error('Unsafe or invalid .local.json. Existing data was left intact.');
}

async function removeWorktree(dest, force) {
  const info = stat(dest);
  if (!info || !(await checkoutRoot(dest))) throw new Error('Not a local mount: ' + dest);
  const dirty = await runGit(
    dest,
    'status',
    '--porcelain=v1',
    '--untracked-files=all',
    '--ignore-submodules=none'
  );
  if (dirty && !force) throw new Error('Uncommitted or untracked files prevent unmount: ' + dest);
  if (info.isSymbolicLink()) {
    fs.unlinkSync(dest);
    return;
  }
  const common = await runGit(dest, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const admin = await runGit(dest, 'rev-parse', '--absolute-git-dir');
  if (
    !stat(path.join(dest, '.git'))?.isFile() ||
    path.dirname(admin) !== path.join(common, 'worktrees') ||
    !(await runGit(common, 'worktree', 'list', '--porcelain', '-z')).split('\0').includes('worktree ' + dest)
  ) {
    throw new Error('Not a linked Git worktree: ' + dest);
  }
  await runGit(common, 'worktree', 'remove', ...(force ? ['--force'] : []), dest);
}

export async function changeMount(dir, change, expectedRoot) {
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
  const swarm = localDirectory(root, id);
  if (!stat(swarm)) throw new Error('Enable Multi-Repo Swarm first.');
  const lock = path.join(swarm, '.edit.lock');
  const fd = fs.openSync(lock, 'wx');
  try {
    const ws = await inspectWorkspace(root);
    if (!ws?.isSwarmWorkspace || ws.path !== root) throw new Error('Enable Multi-Repo Swarm first.');
    if (!ws.branch || ['main', 'master'].includes(ws.branch))
      throw new Error('Switch to a working branch to manage mounts.');
    const parent = localDirectory(root, ws.config.reposDir);
    const dest = path.join(parent, name);
    const file = path.join(root, '.local.json');
    localState(file); // Check existing metadata before starting a Git operation.
    const entry = ws.repos.find((r) => r.name === name);
    let added;
    if (action === 'mount') {
      if (entry?.mounted || stat(dest))
        throw new Error('Mount path already exists: ' + (entry?.mounted ? entry.path : dest));
      const spec = ws.config.catalog.get(name);
      if (!spec) throw new Error('Repository not declared: ' + name);
      added = await addWorktree(ws, spec, dest, change);
    } else {
      if (!entry?.mounted || entry.path !== dest) throw new Error('Not a local mount: ' + name);
      if (action === 'unmount') await removeWorktree(dest, change.force === true);
      else if (action !== 'access') throw new Error('Unknown repository action');
    }
    try {
      // Another tool may have advanced its own cursor during checkout.
      const state = localState(file);
      if (action === 'unmount') delete state.repos[name];
      else {
        const previous = Object.hasOwn(state.repos, name) ? state.repos[name] : {};
        state.repos = { ...state.repos, [name]: { ...previous, ...(added || { access }) } };
      }
      atomicWrite(file, JSON.stringify(state, null, 2) + '\n', 0o600);
    } catch (error) {
      // If metadata cannot be saved, only roll back our own clean checkout.
      if (added) await runGit(added.src, 'worktree', 'remove', dest);
      throw error;
    }
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
  return workspaceState(await inspectWorkspace(root));
}
