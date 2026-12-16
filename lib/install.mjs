import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite, git, localDirectory, requireRoot, stat } from './local.mjs';

const id = 'virtual-monorepo-orchestration';
const root = fileURLToPath(new URL('../', import.meta.url));
const skillDir = path.join(root, 'skills', id);
const skillFile = path.join(skillDir, 'SKILL.md');
const cliFile = path.join(root, 'bin', id + '.mjs');

function linkStatus(file, src, write) {
  const result = (status) => ({ path: file, status });
  try {
    const existing = stat(file);
    if (existing) {
      if (!existing.isSymbolicLink()) return result('conflict');
      const target = path.resolve(path.dirname(file), fs.readlinkSync(file));
      const live = fs.statSync(target, { throwIfNoEntry: false });
      if (live && fs.realpathSync(target) === fs.realpathSync(src)) return result('installed');
      if (live) {
        // Only replace a previous installation, never a user's unrelated link.
        const previous = path.dirname(path.dirname(target));
        const expected = path.join(previous, path.relative(root, src));
        if (expected !== target) return result('conflict');
        try {
          const manifest = JSON.parse(fs.readFileSync(path.join(previous, 'orca-plugin.json'), 'utf8'));
          if (manifest.id !== id) return result('conflict');
        } catch {
          return result('conflict');
        }
      }
      if (!write) return result('outdated');
    } else if (!write) return result('missing');

    fs.accessSync(
      src === skillDir ? skillFile : cliFile,
      src === skillDir ? fs.constants.R_OK : fs.constants.X_OK
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (existing) {
      const check = stat(file);
      if (!check?.isSymbolicLink() || check.ino !== existing.ino || check.dev !== existing.dev)
        return result('conflict');
      fs.unlinkSync(file);
    }
    fs.symlinkSync(src, file, src === skillDir ? 'dir' : 'file');
    return result('installed');
  } catch (error) {
    return { ...result(error.code === 'EEXIST' ? 'conflict' : 'error'), code: error.code };
  }
}

export function userInstall({ home = os.homedir(), binDir, skillsDir, write = false } = {}) {
  return {
    skill: linkStatus(path.resolve(skillsDir || path.join(home, '.agents', 'skills'), id), skillDir, write),
    alias: linkStatus(path.resolve(binDir || path.join(home, '.local', 'bin'), 'vmo'), cliFile, write),
    cli: linkStatus(path.resolve(binDir || path.join(home, '.local', 'bin'), id), cliFile, write),
  };
}

const repoFolder = path.join('.agents', 'skills', id);
const repoFile = path.join(repoFolder, 'SKILL.md');
export async function repoSkill(root) {
  const file = path.join(root, repoFile);
  try {
    localDirectory(root, repoFolder);
    const info = stat(file);
    if (info && !info.isFile()) return { path: file, status: 'conflict' };
    const status = !info
      ? 'missing'
      : fs.readFileSync(file).equals(fs.readFileSync(skillFile))
        ? 'installed'
        : 'outdated';
    return { path: file, status, ignored: Boolean(await git(root, 'check-ignore', '--', repoFile)) };
  } catch (error) {
    return { path: file, status: error.code ? 'error' : 'conflict', code: error.code };
  }
}

export async function installSkill(dir, expectedRoot) {
  const root = await requireRoot(dir, expectedRoot);
  const current = await repoSkill(root);
  if (current.status === 'installed') return current;
  if (current.status === 'conflict' || current.status === 'error')
    throw new Error('Unsafe workspace path: ' + current.path);
  localDirectory(root, repoFolder, true);
  const info = stat(current.path);
  if (info && !info.isFile()) throw new Error('Unsafe workspace path: ' + current.path);
  atomicWrite(current.path, fs.readFileSync(skillFile));
  return repoSkill(root);
}
