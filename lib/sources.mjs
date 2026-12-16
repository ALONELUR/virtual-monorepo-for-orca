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

function validateUrl(url) {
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
    if (!ref) refs.push('+HEAD:refs/vmo/default');
    await transfer(src, name, 'fetch', '--atomic', '--no-tags', '--no-recurse-submodules', 'origin', ...refs);
  }
  const defaultRef = refresh ? 'refs/vmo/default' : 'refs/remotes/origin/HEAD';
  const target = sha ? ref : branch ? tracking : defaultRef;
  const base = await git(src, 'rev-parse', '--verify', '--end-of-options', target + '^{commit}');
  if (!base) throw new Error('Missing remote base for ' + name + ': ' + (ref || 'HEAD'));
  return base;
}

// Only a linked Run owns a separate mount destination. Assignment setup already supplies
// an exact --source and SHA and must never read the network or advance a baseline.
export async function syncSource(ws, spec, opts) {
  const { sourceRepo: url, name } = spec;
  if (opts.source || spec.sourcePath || !remoteKey(url)) return null;
  validateUrl(url);
  const list = await runGit(ws.path, 'worktree', 'list', '--porcelain', '-z');
  const primary = list.split('\0', 1)[0].slice('worktree '.length);
  if (primary === ws.path) return null;
  if (!path.isAbsolute(primary) || (await git(primary, 'rev-parse', '--show-toplevel')) !== primary)
    throw new Error('Missing primary team checkout.');
  const dir = localDirectory(primary, ws.config.reposDir);
  const src = path.join(dir, name);
  const ref = opts.base || spec.baseBranch;
  return locked('source:' + src, async () => {
    if ((await git(primary, 'check-ignore', '-q', '--', src)) === null)
      throw new Error('Ignore the persistent source directory in the primary team repository first.');
    const existing = stat(src);
    if (existing) {
      if (
        !existing.isDirectory() ||
        !stat(path.join(src, '.git'))?.isDirectory() ||
        (await git(src, 'rev-parse', '--show-toplevel')) !== src
      )
        throw new Error('Unsafe source checkout: ' + src);
      const origin = await git(src, 'config', '--get', 'remote.origin.url');
      if (remoteKey(origin) !== remoteKey(url)) throw new Error('Source origin mismatch: ' + src);
      return { src, base: await baseline(src, name, ref, true) };
    }
    localDirectory(primary, ws.config.reposDir, true);
    const temp = fs.mkdtempSync(path.join(dir, '.vmo-clone-'));
    try {
      await transfer(dir, name, 'clone', '--no-local', '--origin', 'origin', '--', url, temp);
      const base = await baseline(temp, name, ref, false);
      if (stat(src)) throw new Error('Source path appeared during clone: ' + src);
      fs.renameSync(temp, src);
      return { src, base };
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}
