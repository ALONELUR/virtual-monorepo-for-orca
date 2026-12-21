import fs from 'node:fs';
import path from 'node:path';
import { locked } from './db.mjs';
import { git, runGit, localDirectory, stat } from './local.mjs';

export function remoteKey(value) {
  if (typeof value !== 'string') return null;
  if (/^file:\/\/\/[^?#]+$/.test(value)) return value;
  const match = /^(?:git@([^/:]+):|(?:https?|ssh):\/\/(?:[^/@]+@)?([^/]+)\/)(.+)$/.exec(value);
  if (!match) return null;
  return (match[1] || match[2]).toLowerCase() + '/' + match[3].replace(/\/$/, '').replace(/\.git$/, '');
}

export function validateUrl(url) {
  if (/[\x00-\x20\x7f?#]/.test(url)) throw new Error('Invalid Git URL. Use a credential-free URL.');
  if (url.startsWith('git@')) {
    if (!/^git@[\w.-]+:[^:]+$/.test(url)) throw new Error('Invalid Git SSH URL.');
    return;
  }
  if (!URL.canParse(url)) throw new Error('Invalid Git URL.');
  const parsed = new URL(url);
  if (parsed.password || (parsed.username && parsed.protocol !== 'ssh:'))
    throw new Error('Use a credential-free Git URL and Git credential helper.');
}

async function transfer(cwd, name, action, ...args) {
  try {
    await runGit(cwd, action, '--quiet', ...args);
  } catch (err) {
    const detail = err.killed ? 'timed out' : 'check origin access, connectivity and base branch';
    throw new Error('Git ' + action + ' failed for ' + name + ': ' + detail);
  }
}

export async function localBase(src, ref) {
  const name = ref.replace(/^refs\/heads\//, '');
  if (/^(?:[a-f0-9]{7,40}|[a-f0-9]{64})$/i.test(ref)) {
    const sha = await git(src, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
    if (sha) return sha;
  }
  if (name === 'HEAD' || (await git(src, 'check-ref-format', '--branch', name)) !== name) return null;
  return git(src, 'rev-parse', '--verify', '--end-of-options', 'refs/heads/' + name + '^{commit}');
}

async function baseline(src, name, ref, refresh) {
  if (ref && typeof ref !== 'string') throw new Error('Invalid base branch for ' + name);
  if (['HEAD', 'origin/HEAD', 'refs/remotes/origin/HEAD'].includes(ref)) ref = null;
  const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(ref);
  const branch = ref && !sha && ref.replace(/^(?:refs\/remotes\/origin\/|refs\/heads\/|origin\/)/, '');
  if (branch && ((await git(src, 'check-ref-format', '--branch', branch)) !== branch || branch === 'HEAD'))
    throw new Error('Invalid base branch for ' + name);
  const tracking = 'refs/remotes/origin/' + branch;
  if (refresh) {
    // Request the named branch explicitly: a deleted branch must not resolve to a stale tracking ref.
    const refs = branch
      ? ['+refs/heads/' + branch + ':' + tracking]
      : ['+refs/heads/*:refs/remotes/origin/*'];
    if (!ref) refs.push('+HEAD:refs/vmono/default');
    await transfer(src, name, 'fetch', '--atomic', '--no-tags', '--no-recurse-submodules', 'origin', ...refs);
  }
  const defaultRef =
    refresh || (!ref && (await git(src, 'rev-parse', '--verify', 'refs/vmono/default')))
      ? 'refs/vmono/default'
      : 'refs/remotes/origin/HEAD';
  const target = sha ? ref : branch ? tracking : defaultRef;
  const base = await git(src, 'rev-parse', '--verify', '--end-of-options', target + '^{commit}');
  if (!base) throw new Error('Missing remote base for ' + name + ': ' + (ref || 'HEAD'));
  return base;
}

// Git lists the primary checkout first, regardless of branch name or Orca grouping.
export async function sourceLocation(ws, spec) {
  const { name, sourceRepo: url } = spec;
  if (!remoteKey(url)) throw new Error('A Git URL is required for automatic checkout: ' + name);
  validateUrl(url);
  if (
    !name ||
    name.trim() !== name ||
    name === '.' ||
    name === '..' ||
    name.toLowerCase() === '.git' ||
    /[\\/\0\r\n]/.test(name)
  )
    throw new Error('Invalid catalog name.');
  const list = await runGit(ws.path, 'worktree', 'list', '--porcelain', '-z');
  const primary = list.split('\0', 1)[0].slice('worktree '.length);
  if (!path.isAbsolute(primary) || (await git(primary, 'rev-parse', '--show-toplevel')) !== primary)
    throw new Error('Missing primary team checkout.');
  const config = path.join(primary, '.vmono', 'config.json');
  const reposDir = stat(config)?.isFile()
    ? JSON.parse(fs.readFileSync(config, 'utf8')).reposDir || 'repos'
    : 'repos';
  const dir = localDirectory(primary, reposDir);
  if (dir !== localDirectory(primary, ws.config.reposDir))
    throw new Error('reposDir differs from the primary workspace.');
  return { primary, src: path.join(dir, name), dir };
}

export async function checkSource(src, url) {
  if (
    !stat(src)?.isDirectory() ||
    !stat(path.join(src, '.git'))?.isDirectory() ||
    (await git(src, 'rev-parse', '--show-toplevel')) !== src ||
    (await git(src, 'rev-parse', '--path-format=absolute', '--git-common-dir')) !== path.join(src, '.git')
  )
    throw new Error('Unsafe source checkout: ' + src);
  if (remoteKey(await git(src, 'config', '--get', 'remote.origin.url')) !== remoteKey(url))
    throw new Error('Source origin mismatch: ' + src);
}

export async function syncSource(ws, spec, opts) {
  const { sourceRepo: url, name } = spec;
  if (!remoteKey(url)) return null;
  const { primary, dir, src } = await sourceLocation(ws, spec);
  const ref = opts.base || spec.baseBranch;
  return locked('source:' + src, async () => {
    if ((await git(primary, 'check-ignore', '-q', '--', src)) === null)
      throw new Error('Ignore the persistent source directory in the primary team repository first.');
    if (stat(src)) {
      await checkSource(src, url);
      if (primary === ws.path && !opts.fetchOnly)
        return { src, base: await runGit(src, 'rev-parse', '--verify', 'HEAD') };
      // An explicit local branch (including an unpublished one) or commit is usable offline.
      if (opts.base && !opts.fetchOnly && !/^(origin\/|refs\/remotes\/)/.test(ref)) {
        const local = await localBase(src, ref);
        if (local) return { src, base: local };
      }
      return { src, base: await baseline(src, name, ref, true) };
    }
    localDirectory(primary, ws.config.reposDir, true);
    const temp = fs.mkdtempSync(path.join(dir, '.vmono-clone-'));
    try {
      await transfer(dir, name, 'clone', '--no-local', '--origin', 'origin', '--', url, temp);
      const base =
        (opts.base && !opts.fetchOnly && (await localBase(temp, ref))) ||
        (await baseline(temp, name, ref, false));
      // Select a non-default catalog branch only inside the newly cloned directory.
      const branch = spec.baseBranch?.replace(/^(?:refs\/remotes\/origin\/|refs\/heads\/|origin\/)/, '');
      if (branch && branch !== 'HEAD' && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(branch)) {
        if ((await git(temp, 'check-ref-format', '--branch', branch)) !== branch)
          throw new Error('Invalid base branch: ' + name);
        await baseline(temp, name, spec.baseBranch, false);
        await runGit(temp, 'switch', '--', branch);
      } else if (branch && branch !== 'HEAD') await runGit(temp, 'checkout', '--detach', branch);
      await checkSource(temp, url);
      if (stat(src)) throw new Error('Source path appeared during clone: ' + src);
      fs.renameSync(temp, src);
      return { src, base };
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}
