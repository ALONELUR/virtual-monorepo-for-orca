import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';

export function mounts({ src, dst, cli, git, fail, save, read, write, head, repo, record }) {
  const srcApi = repo(src, 'api');
  const srcWeb = repo(src, 'web');
  const dstApi = repo(dst, 'api');
  const dstWeb = repo(dst, 'web');
  const commonDir = (cwd) => git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const branch = (cwd) => git(cwd, 'branch', '--show-current');
  const status = (cwd) => git(cwd, 'status', '--porcelain=v1', '--untracked-files=all');
  const from = path.relative(src, dst);

  function checkMount(name, expectedBranch, sha) {
    const child = repo(src, name);
    const primary = repo(dst, name);
    const state = cli(src, 'status').repos.find((entry) => entry.name === name);
    assert.equal(state.mounted, true, name);
    assert.equal(state.base, sha, name);
    assert.equal(state.sha, sha, name);
    assert.equal(state.branch, expectedBranch, name);
    assert.equal(head(child), sha, name);
    assert.equal(branch(child), expectedBranch, name);
    assert.notEqual(branch(child), branch(primary), name);
    const common = commonDir(child);
    assert.equal(common, commonDir(primary), name);
    record({ check: 'mount', name, branch: expectedBranch, sha, common });
  }

  function checkRemoved(name) {
    const child = repo(src, name);
    const primary = repo(dst, name);
    const present = existsSync(child);
    const listed = git(primary, 'worktree', 'list', '--porcelain').split('\n').includes('worktree ' + child);
    record({ check: 'checkout removed', name, path: child, present, listed });
    assert.equal(present, false, name);
    assert.equal(listed, false, name);
  }

  assert.equal(commonDir(src), commonDir(dst));
  assert.equal(branch(src), 'feature');
  assert.equal(branch(dst), 'main');
  assert.equal(cli(src, 'status').mountedCount, 0);
  const remoteApi = head(dstApi);
  const remoteWeb = head(dstWeb);
  const apiSeed = read(dstApi, 'seed');
  const localApi = save(dstApi, 'committed.txt', 'local only\n');
  assert.notEqual(remoteApi, localApi);
  assert.equal(git(dstApi, 'ls-remote', 'origin', 'refs/heads/main'), remoteApi + '\trefs/heads/main');

  fail(src, /Repository not declared/, 'mount', 'web', 'missing');
  assert.equal(cli(src, 'status').mountedCount, 0);
  assert.equal(cli(src, 'mount', 'api', 'web').mountedCount, 2);
  checkMount('api', 'vmono/feature/api', remoteApi);
  checkMount('web', 'vmono/feature/web', remoteWeb);
  assert.equal(cli(src, 'unmount', 'api', 'web').mountedCount, 0);
  checkRemoved('api');
  checkRemoved('web');

  const explicitBranch = 'verify/base-api';
  cli(src, 'repo', 'mount', 'api', '--base', 'main', '--branch', explicitBranch);
  checkMount('api', explicitBranch, localApi);
  assert.equal(cli(src, 'repo', 'unmount', 'api').mountedCount, 0);
  checkRemoved('api');

  fail(src, /Use --from without --base/, 'mount', 'api', '--from', from, '--base', 'main');
  assert.equal(cli(dst, 'repo', 'unmount', 'web').mountedCount, 1);
  assert.equal(commonDir(dstWeb), path.join(dstWeb, '.git'));
  assert.equal(head(dstWeb), remoteWeb);
  fail(src, /Missing or invalid source mount: web/, 'mount', 'api', 'web', '--from', from);
  assert.equal(cli(src, 'status').mountedCount, 0);
  assert.equal(cli(dst, 'repo', 'mount', 'web').mountedCount, 2);

  const inheritedApi = save(dstApi, 'committed.txt', 'latest local HEAD\n');
  write(dstApi, 'committed.txt', 'staged only\n');
  git(dstApi, 'add', '--', 'committed.txt');
  write(dstApi, 'seed', 'modified only\n');
  write(dstApi, 'untracked.txt', 'untracked only\n');
  const sourceChanges = status(dstApi);
  assert.deepEqual(sourceChanges.split('\n').map((line) => line.trim()), [
    'M  committed.txt',
    'M seed',
    '?? untracked.txt',
  ]);
  assert.equal(git(dstApi, 'ls-remote', 'origin', 'refs/heads/main'), remoteApi + '\trefs/heads/main');
  const inheritedBranch = 'verify/from-api';
  cli(src, 'mount', 'api', '--from', from, '--branch', inheritedBranch);
  cli(src, 'mount', 'web', '--from', from);
  checkMount('api', inheritedBranch, inheritedApi);
  checkMount('web', 'vmono/feature/web', remoteWeb);
  assert.equal(read(srcApi, 'committed.txt'), 'latest local HEAD\n');
  assert.equal(read(srcApi, 'seed'), apiSeed);
  assert.equal(status(srcApi), '');
  assert.equal(status(dstApi), sourceChanges);
  assert.equal(read(dstApi, 'committed.txt'), 'staged only\n');
  assert.equal(read(dstApi, 'seed'), 'modified only\n');
  assert.equal(read(dstApi, 'untracked.txt'), 'untracked only\n');
  git(dstApi, 'restore', '--staged', '--worktree', '--', 'committed.txt', 'seed');
  git(dstApi, 'clean', '-f', '--', 'untracked.txt');

  write(srcWeb, 'seed', 'keep this draft\n');
  fail(src, /Uncommitted or untracked files prevent unmount/, 'unmount', 'api', 'web');
  fail(src, /Preserving changed files or commits/, 'cleanup');
  assert.equal(cli(src, 'status').mountedCount, 2);
  checkMount('api', inheritedBranch, inheritedApi);
  checkMount('web', 'vmono/feature/web', remoteWeb);
  assert.equal(read(srcWeb, 'seed'), 'keep this draft\n');
  git(srcWeb, 'restore', '--', 'seed');

  const childCommit = save(srcApi, 'local-child.txt', 'develop separately\n');
  assert.notEqual(childCommit, inheritedApi);
  assert.equal(head(dstApi), inheritedApi);
  assert.equal(status(dstApi), '');
  fail(src, /Preserving changed files or commits/, 'cleanup');
  assert.equal(cli(src, 'unmount', 'api').mountedCount, 1);
  assert.equal(git(dstApi, 'rev-parse', 'refs/heads/' + inheritedBranch), childCommit);
  checkRemoved('api');
  assert.deepEqual(cli(src, 'cleanup'), { removed: src });
  assert.equal(cli(src, 'status').mountedCount, 0);
  checkRemoved('web');
  assert.equal(cli(dst, 'status').mountedCount, 2);
  assert.equal(head(dstApi), inheritedApi);
  assert.equal(head(dstWeb), remoteWeb);
  record({ check: 'mounts complete', remoteApi, remoteWeb, localApi, inheritedApi, childCommit });
}
