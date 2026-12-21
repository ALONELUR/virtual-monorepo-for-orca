import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function runGit(cwd, ...args) {
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_PREFIX',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    delete env[key];
  const { stdout } = await exec(
    'git',
    [
      '--no-optional-locks',
      '-c',
      'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      ...args,
    ],
    {
      cwd,
      env,
      timeout: ['clone', 'fetch'].includes(args[0])
        ? 600000
        : args.some((a) => ['worktree', 'rebase', 'merge', 'reset', 'checkout', 'status'].includes(a))
          ? 120000
          : 10000,
      maxBuffer: 8 * 1024 * 1024,
    }
  );
  return args[0] === 'diff' && args.includes('--no-textconv') ? stdout : stdout.trimEnd();
}

export function git(cwd, ...args) {
  return runGit(cwd, ...args).catch(() => null);
}

export async function requireRoot(dir, expectedRoot) {
  const root = dir && (await git(dir, 'rev-parse', '--show-toplevel'));
  if (!root) throw new Error('Virtual Monorepo requires a Git repository. Initialize Git first.');
  if (expectedRoot && expectedRoot !== root)
    throw new Error('Focused repository changed. Refresh and try again.');
  return root;
}

export const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

// Verify each component before following it, including the parent of a link to be removed.
export function localDirectory(root, relative, create = false) {
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative.split(/[\\/]/).some((s) => s === '..' || s.toLowerCase() === '.git')
  )
    throw new Error('Unsafe workspace path: ' + relative);
  let dir = root;
  for (const part of relative.split(path.sep)) {
    if (part === '.' || !part) continue;
    dir = path.join(dir, part);
    if (create && !stat(dir)) fs.mkdirSync(dir);
    const info = stat(dir);
    if (info && (!info.isDirectory() || stat(path.join(dir, '.git'))))
      throw new Error('Unsafe workspace path: ' + dir);
  }
  if (dir === root) throw new Error('Unsafe workspace path: ' + relative);
  return dir;
}

export function atomicWrite(file, content, mode) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export async function assertGitIdle(dir) {
  const admin = await runGit(dir, 'rev-parse', '--absolute-git-dir');
  const markers = [
    'rebase-apply',
    'rebase-merge',
    'sequencer',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
  ];
  for (const marker of markers) {
    if (stat(path.join(admin, marker))) throw new Error('Git operation in progress: ' + dir);
  }
}
