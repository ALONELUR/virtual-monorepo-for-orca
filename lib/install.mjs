import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite, git, localDirectory, requireRoot, stat } from './local.mjs';

const id = 'virtual-monorepo';
const command = 'vmono';
const root = fileURLToPath(new URL('../', import.meta.url));
const skillDir = path.join(root, 'skills', command);
const skillFile = path.join(skillDir, 'SKILL.md');
const cliFile = path.join(root, 'bin', command + '.mjs');

function classifyLink(file, src, existing) {
  if (!existing) return { status: 'missing' };
  if (!existing.isSymbolicLink()) return { status: 'conflict' };
  const raw = fs.readlinkSync(file);
  const parent = fs.realpathSync(path.dirname(file));
  const target = path.resolve(parent, raw);
  const owner = path.dirname(path.dirname(target));
  if (
    raw !== (path.isAbsolute(raw) ? target : path.relative(parent, target)) ||
    target !== path.join(owner, path.relative(root, src)) ||
    !stat(owner)?.isDirectory() ||
    fs.realpathSync(owner) !== owner
  ) return { status: 'conflict' };

  const manifest = path.join(owner, 'orca-plugin.json');
  try {
    if (!stat(manifest)?.isFile() || JSON.parse(fs.readFileSync(manifest, 'utf8')).id !== id)
      return { status: 'conflict' };
  } catch {
    return { status: 'conflict' };
  }
  const folder = stat(path.dirname(target));
  if (folder && !folder.isDirectory()) return { status: 'conflict' };
  const leaf = stat(target);
  if (leaf && !(src === skillDir ? leaf.isDirectory() : leaf.isFile())) return { status: 'conflict' };
  return { raw, status: target === src && leaf ? 'installed' : 'outdated' };
}

function linkStatus(file, src, action) {
  const result = (status) => ({ path: file, status });
  try {
    const existing = stat(file);
    const { status, raw } = classifyLink(file, src, existing);
    if (
      action === 'check' || status === 'conflict' ||
      (action === 'remove' && status === 'missing') ||
      (action === 'install' && status === 'installed')
    ) return result(status);

    if (action === 'install') {
      fs.accessSync(
        src === skillDir ? skillFile : cliFile,
        src === skillDir ? fs.constants.R_OK : fs.constants.X_OK
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
    }
    if (existing) {
      const check = stat(file);
      if (!check && action === 'remove') return result('missing');
      if (!check?.isSymbolicLink() || check.ino !== existing.ino || check.dev !== existing.dev ||
          fs.readlinkSync(file) !== raw) return result('conflict');
      fs.unlinkSync(file);
    }
    if (action === 'remove') return result('removed');
    fs.symlinkSync(src, file, src === skillDir ? 'dir' : 'file');
    return result('installed');
  } catch (error) {
    return { ...result(error.code === 'EEXIST' ? 'conflict' : 'error'), code: error.code };
  }
}

function userLinks({ home = os.homedir(), binDir, skillsDir }, cli, skill) {
  return {
    skill: linkStatus(path.resolve(skillsDir || path.join(home, '.agents', 'skills'), command), skillDir, skill),
    cli: linkStatus(path.resolve(binDir || path.join(home, '.local', 'bin'), command), cliFile, cli),
  };
}

export function userInstall({ write = false, writeSkill = write, ...paths } = {}) {
  return userLinks(paths, write ? 'install' : 'check', writeSkill ? 'install' : 'check');
}

export function userUninstall({ kind, ...paths }) {
  const action = (link) => kind === 'both' || kind === link ? 'remove' : 'check';
  return userLinks(paths, action('cli'), action('skill'));
}

const repoFolder = path.join('.agents', 'skills', command);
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
