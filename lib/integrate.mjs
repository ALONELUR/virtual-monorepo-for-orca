import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { git, runGit, stat, assertGitIdle } from './local.mjs';

const shell = promisify(exec);
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const tip = (dir) => runGit(dir, 'rev-parse', 'HEAD');
const common = (dir) => runGit(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
const tree = (dir, rev) => runGit(dir, 'rev-parse', rev + '^{tree}');
const branch = (dir) => git(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD');
const ancestor = async (dir, a, b) => (await git(dir, 'merge-base', '--is-ancestor', a, b)) === '';

async function clean(dir) {
  if ((await runGit(dir, 'rev-parse', '--show-toplevel')) !== fs.realpathSync(dir))
    throw new Error('Expected a Git worktree root: ' + dir);
  await assertGitIdle(dir);
  if (
    await runGit(
      dir,
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=normal',
      '--ignore-submodules=none'
    )
  )
    throw new Error('Dirty worktree: ' + dir);
}

async function checkChild(p) {
  await clean(p.child);
  if ((await branch(p.child)) !== p.branch || (await tip(p.child)) !== p.head)
    throw new Error('Child branch or HEAD changed: ' + p.name);
}

async function parentTip(p) {
  await clean(p.parent);
  if (p.common && (await common(p.parent)) !== p.common)
    throw new Error('Repository identity changed: ' + p.name);
  if (!p.parentBranch || (await branch(p.parent)) !== p.parentBranch)
    throw new Error('Parent branch changed or detached: ' + p.name);
  return tip(p.parent);
}

async function candidate(p, squash, message) {
  const stage = p.stage;
  await runGit(p.parent, 'worktree', 'add', '--detach', stage, p.head);
  if (await ancestor(stage, p.head, p.before)) {
    await runGit(stage, 'checkout', '--detach', p.before);
    return p.before;
  }
  if (!(await ancestor(stage, p.before, p.head))) {
    try {
      await runGit(
        stage,
        '-c',
        'commit.gpgSign=false',
        '-c',
        'rerere.enabled=false',
        '-c',
        'rebase.updateRefs=false',
        'rebase',
        '--rebase-merges',
        '--no-autosquash',
        '--no-autostash',
        '--no-fork-point',
        p.before
      );
    } catch (cause) {
      const files = (await runGit(stage, 'diff', '--name-only', '--diff-filter=U', '-z'))
        .split('\0')
        .filter(Boolean);
      if (!files.length) throw cause;
      throw Object.assign(new Error('Rebase conflict in ' + p.name + ': ' + files.join(', '), { cause }), {
        files,
      });
    }
  }
  const rebased = await tip(stage);
  if (!(await ancestor(stage, p.before, rebased)))
    throw new Error('Rebase did not advance the parent: ' + p.name);
  if (!squash) return rebased;
  const content = await tree(stage, 'HEAD');
  let result = p.before;
  if (content !== (await tree(stage, p.before))) {
    result = await runGit(
      stage,
      '-c',
      'commit.gpgSign=false',
      'commit-tree',
      content,
      '-p',
      p.before,
      '-m',
      message || 'Integrate ' + p.branch
    );
  }
  await runGit(stage, 'checkout', '--detach', result);
  return result;
}

async function verifyCandidates(plans, command) {
  const root = plans.find((p) => p.name === '.') || plans[0];
  const dirs = Object.fromEntries(plans.map((p) => [p.name, p.stage]));
  for (const p of plans) {
    const rel = p.relative ?? path.relative(root.parent, p.parent);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
    let dir = root.stage;
    for (const part of path.dirname(rel).split(path.sep)) {
      dir = path.join(dir, part);
      if (!stat(dir)) fs.mkdirSync(dir);
      if (!stat(dir).isDirectory()) throw new Error('Verification mount crosses a file or symlink: ' + rel);
    }
    fs.symlinkSync(p.stage, path.join(root.stage, rel), 'dir');
  }
  await shell(command, {
    cwd: root.stage,
    env: { ...process.env, VMONO_VERIFY_REPOS: JSON.stringify(dirs) },
    maxBuffer: 8 * 1024 * 1024,
  });
}

export async function prepare(
  slices,
  { squash = true, message, verifyCommand, readInputs = [], dryRun = false, checkpoint = () => {} } = {}
) {
  if (!slices.length) throw new Error('No repositories to integrate');
  const plans = [];
  const parents = new Set();
  let repo;
  try {
    for (const slice of slices) {
      repo = slice.name;
      if (!slice.branch || !oid.test(slice.base) || !oid.test(slice.head))
        throw new Error('Expected child branch and immutable commit IDs');
      const parent = fs.realpathSync(slice.parent);
      if (parents.has(parent)) throw new Error('Repeated parent checkout: ' + parent);
      parents.add(parent);
      const p = {
        ...slice,
        parentBranch: slice.parentBranch ?? (await branch(parent)),
        phase: 'prepared',
        dryRun,
      };
      p.before = await parentTip(p);
      await checkChild(p);
      if (
        fs.realpathSync(await common(p.child)) !== fs.realpathSync(await common(parent)) ||
        p.branch === p.parentBranch ||
        !(await ancestor(parent, p.base, p.head)) ||
        !(await ancestor(parent, p.base, p.before))
      )
        throw new Error('Base, child and parent do not belong to the assigned branches: ' + repo);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-integrate-'));
      p.stage = path.join(dir, 'checkout');
      plans.push(p);
      checkpoint(plans);
      p.after = await candidate(p, squash, message);
      checkpoint(plans);
    }
    if (verifyCommand) {
      repo = plans.find((p) => p.name === '.')?.name || plans[0].name;
      for (const { name, path: parent, sha, relative } of readInputs) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-integrate-'));
        const stage = path.join(dir, 'checkout');
        // This checkpoint phase marks temporary verification inputs, never user mounts.
        plans.push({ name, stage, parent, relative, sha, phase: 'read-only' });
        checkpoint(plans);
        await runGit(parent, 'worktree', 'add', '--detach', stage, sha);
      }
      try {
        await verifyCandidates(plans, verifyCommand);
      } catch (error) {
        throw Object.assign(
          new Error(
            'Candidate verification failed (exit ' +
              (error.code ?? 'unknown') +
              '). Review verifyCommand locally.'
          ),
          { verificationFailed: true, cause: error }
        );
      }
    }
    return plans;
  } catch (error) {
    error.repo = repo;
    await dispose(plans);
    throw error;
  }
}

export async function apply(plans, checkpoint = () => {}) {
  for (const p of plans) {
    if (p.phase === 'read-only') continue;
    if (p.dryRun) throw new Error('Cannot publish a dry run');
    await checkChild(p);
    const current = await parentTip(p);
    if (['applying', 'applied'].includes(p.phase) && current === p.after) continue;
    if (p.before !== current || p.phase === 'applied') throw new Error('Parent HEAD changed: ' + p.name);
  }
  for (const p of plans) {
    if (p.phase === 'read-only') continue;
    await checkChild(p);
    const current = await parentTip(p);
    if (p.phase !== 'prepared' && current === p.after) {
      p.phase = 'applied';
      checkpoint(plans);
      continue;
    }
    if (current !== p.before) throw new Error('Parent HEAD changed: ' + p.name);
    p.phase = 'applying';
    checkpoint(plans);
    if ((await parentTip(p)) !== p.before) throw new Error('Parent HEAD changed: ' + p.name);
    if (p.before !== p.after)
      await runGit(
        p.parent,
        '-c',
        'submodule.recurse=false',
        'merge',
        '--no-overwrite-ignore',
        '--ff-only',
        p.after
      );
    p.phase = 'applied';
    checkpoint(plans);
  }
}

// reset --keep protects tracked edits but can overwrite ignored local files.
async function guardRollbackFiles(p) {
  const names = await runGit(
    p.parent,
    'diff',
    '--no-renames',
    '--name-only',
    '--diff-filter=AT',
    '-z',
    p.after,
    p.before
  );
  for (const file of names.split('\0').filter(Boolean)) {
    let entry = p.parent;
    for (const component of file.split('/')) {
      entry = path.join(entry, component);
      const info = stat(entry);
      if (!info) break;
      if (info.isDirectory() && entry !== path.join(p.parent, file)) continue;
      const other = await runGit(
        p.parent,
        '--literal-pathspecs',
        'ls-files',
        '--others',
        '--directory',
        '--no-empty-directory',
        '-z',
        '--',
        path.relative(p.parent, entry)
      );
      if (other) throw new Error('Local files obstruct rollback: ' + file);
      break;
    }
  }
}

export async function rollback(plans) {
  const failures = [];
  for (const p of [...plans].reverse()) {
    if (!['applying', 'applied'].includes(p.phase) || p.after === p.before) continue;
    try {
      const current = await parentTip(p);
      if (current === p.before) continue;
      if (current !== p.after) throw new Error('Parent HEAD changed: ' + p.name);
      await guardRollbackFiles(p);
      // A user may have restored identical contents with a different mtime.
      // Refresh stat data only, never stage changes or replace their edits.
      await runGit(p.parent, 'update-index', '--refresh');
      if ((await parentTip(p)) !== p.after) throw new Error('Parent changed during rollback: ' + p.name);
      await runGit(p.parent, '-c', 'submodule.recurse=false', 'reset', '--keep', p.before);
    } catch (error) {
      failures.push(error.message);
    }
  }
  if (failures.length) throw new Error('Rollback incomplete: ' + failures.join('\n'));
}

export async function dispose(plans) {
  for (const p of plans) {
    if (!p.stage) continue;
    const dir = path.dirname(p.stage);
    if (
      path.basename(p.stage) !== 'checkout' ||
      path.dirname(dir) !== os.tmpdir() ||
      !path.basename(dir).startsWith('vmono-integrate-')
    )
      throw new Error('Unexpected staging path: ' + p.stage);
    if (stat(p.stage)) await runGit(p.parent, 'worktree', 'remove', '--force', p.stage);
    if (stat(dir)) fs.rmdirSync(dir);
  }
}
