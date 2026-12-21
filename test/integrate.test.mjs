import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepare, apply, rollback, dispose } from '../lib/integrate.mjs';

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const head = (dir) => git(dir, 'rev-parse', 'HEAD');
const write = (dir, file, body) => fs.writeFileSync(path.join(dir, file), body);
function commit(dir, file, body) {
  write(dir, file, body);
  git(dir, 'add', file);
  git(dir, 'commit', '-m', body);
  return head(dir);
}
function fixture(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-integration-test-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  return (name, parent = path.join(tmp, name === '.' ? 'context' : name)) => {
    const child = path.join(tmp, name === '.' ? 'child' : 'child-' + name);
    fs.mkdirSync(parent, { recursive: true });
    git(parent, 'init', '-b', 'main');
    git(parent, 'config', 'user.email', 'test@example.invalid');
    git(parent, 'config', 'user.name', 'Integration Test');
    commit(parent, '.gitignore', '/repos/\n/ignored\n');
    const base = commit(parent, 'base.txt', 'base');
    git(parent, 'worktree', 'add', '-b', 'task', child, base);
    const head = commit(child, 'child.txt', 'child one');
    return { name, parent, child, branch: 'task', parentBranch: 'main', base, head };
  };
}

test('squash verifies the entire rebased candidate before moving either real parent', async (t) => {
  const repo = fixture(t);
  const context = repo('.');
  const api = repo('api', path.join(context.parent, 'repos', 'api'));
  context.head = commit(context.child, 'child.txt', 'child two');
  const current = commit(context.parent, 'parent.txt', 'parent update');
  const verifyCommand =
    'test -n "$VMONO_VERIFY_REPOS" && test "$(cat child.txt)" = "child two" && test "$(cat parent.txt)" = "parent update" && test "$(cat repos/api/child.txt)" = "child one"';
  const plans = await prepare([context, api], { verifyCommand, message: 'task complete' });
  try {
    assert.equal(head(context.parent), current);
    assert.equal(head(api.parent), api.base);
    await apply(plans);
    assert.equal(git(context.parent, 'log', '-1', '--format=%s'), 'task complete');
    assert.equal(git(context.parent, 'rev-parse', 'HEAD^'), current);
    assert.equal(git(api.parent, 'show', 'HEAD:child.txt'), 'child one');
    await apply(plans);
    assert.equal(git(context.parent, 'rev-list', '--count', current + '..HEAD'), '1');
    assert.equal(head(context.child), context.head);
    assert.equal(head(api.child), api.head);
  } finally {
    await dispose(plans);
  }
});

test('conflicts return repository and paths, leave child/parents intact and remove private worktrees', async (t) => {
  const repo = fixture(t);
  const a = repo('a'),
    b = repo('b');
  b.head = commit(b.child, 'base.txt', 'child edit');
  const old = commit(b.parent, 'base.txt', 'parent edit');
  const listings = [a, b].map((p) => git(p.parent, 'worktree', 'list', '--porcelain'));
  await assert.rejects(prepare([a, b]), (e) => e.repo === 'b' && e.files?.includes('base.txt'));
  assert.deepEqual(
    [a, b].map((p) => git(p.parent, 'worktree', 'list', '--porcelain')),
    listings
  );
  assert.equal(head(a.parent), a.base);
  assert.equal(head(b.parent), old);
  assert.equal(head(b.child), b.head);
});

test('no-squash preserves rebased history and rolls back only its own clean advancements', async (t) => {
  const repo = fixture(t);
  const a = repo('a'),
    b = repo('b');
  a.head = commit(a.child, 'child.txt', 'child two');
  const before = commit(a.parent, 'parent.txt', 'parent');
  const plans = await prepare([a, b], { squash: false });
  try {
    let journal;
    await assert.rejects(
      apply(plans, (rows) => {
        journal = JSON.parse(JSON.stringify(rows));
        if (rows[0].phase === 'applied') throw new Error('stop');
      }),
      /stop/
    );
    assert.equal(git(a.parent, 'log', '--format=%s', before + '..HEAD'), 'child two\nchild one');
    assert.equal(head(b.parent), b.base);
    write(a.parent, 'local.txt', 'retain me');
    await assert.rejects(rollback(journal), /Dirty worktree/);
    assert.equal(fs.readFileSync(path.join(a.parent, 'local.txt'), 'utf8'), 'retain me');
    fs.unlinkSync(path.join(a.parent, 'local.txt'));
    journal[0].phase = 'applying'; // Simulate process death after Git and before the second checkpoint.
    await rollback(journal);
    await rollback(journal);
    assert.equal(head(a.parent), before);
    assert.equal(head(a.child), a.head);
  } finally {
    await dispose(plans);
  }
});

test('stale inputs, dirty children, switched parents, failed verification and dry run cannot publish', async (t) => {
  const repo = fixture(t);
  const p = repo('a');
  await assert.rejects(prepare([{ ...p, head: p.base }]), /Child branch or HEAD changed/);
  await assert.rejects(prepare([{ ...p, parentBranch: 'other' }]), /Parent branch/);
  await assert.rejects(prepare([{ ...p, base: p.head }]), /assigned branches/);
  write(p.child, 'untracked', 'preserve');
  await assert.rejects(prepare([p]), /Dirty worktree/);
  fs.unlinkSync(path.join(p.child, 'untracked'));
  await assert.rejects(prepare([p], { verifyCommand: 'exit 7' }));
  const dry = await prepare([p], { dryRun: true });
  await assert.rejects(apply(dry), /dry run/);
  await dispose(dry);
  assert.equal(head(p.parent), p.base);
  const plans = await prepare([p]);
  const external = commit(p.parent, 'concurrent', 'new parent head');
  await assert.rejects(apply(plans), /Parent HEAD changed/);
  await rollback(plans);
  await dispose(plans);
  assert.equal(head(p.parent), external);
});

test('rollback preserves an ignored file recreated after the integration removed it', async (t) => {
  const repo = fixture(t);
  const p = repo('a');
  write(p.parent, 'ignored', 'tracked original');
  git(p.parent, 'add', '-f', 'ignored');
  git(p.parent, 'commit', '-m', 'tracked original');
  git(p.child, 'rebase', 'main');
  git(p.child, 'rm', 'ignored');
  git(p.child, 'commit', '-m', 'drop original');
  p.head = head(p.child);
  const plans = await prepare([p]);
  try {
    await apply(plans);
    write(p.parent, 'ignored', 'local content');
    await assert.rejects(rollback(plans), /obstruct rollback/);
    assert.equal(fs.readFileSync(path.join(p.parent, 'ignored'), 'utf8'), 'local content');
    fs.unlinkSync(path.join(p.parent, 'ignored'));
    await rollback(plans);
    assert.equal(fs.readFileSync(path.join(p.parent, 'ignored'), 'utf8'), 'tracked original');
  } finally {
    await dispose(plans);
  }
});

test('rebase skips commits already shared by both branches after the assigned base', async (t) => {
  const repo = fixture(t);
  const p = repo('a');
  git(p.parent, 'merge', '--ff-only', p.head);
  const current = commit(p.parent, 'child.txt', 'parent edited shared file');
  p.head = commit(p.child, 'other.txt', 'new child work');
  const plans = await prepare([p], { squash: false });
  try {
    await apply(plans);
    assert.equal(git(p.parent, 'log', '--format=%s', current + '..HEAD'), 'new child work');
    assert.equal(git(p.parent, 'show', 'HEAD:child.txt'), 'parent edited shared file');
  } finally {
    await dispose(plans);
  }
});
