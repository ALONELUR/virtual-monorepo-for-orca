import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { bin, fixture } from './fixture.mjs';

test('SQLite links isolated tasks to immutable PRs, enforces FIFO, rejects conflict and accepts repair', (t) => {
  const { parent, worker, repo, save, git, command, dir } = fixture(t);
  save(
    parent,
    'virtual-monorepo/config.json',
    JSON.stringify({ verifyCommand: 'test -f repos/docs/seed && test -f repos/web/seed' })
  );
  const a = worker('alpha'),
    b = worker('beta');
  const api = repo(parent, 'api'),
    web = repo(parent, 'web');
  assert.equal(git(parent, 'status', '--porcelain'), '');
  assert.ok(fs.existsSync(path.join(dir, 'state/vmo.db')));
  assert.equal(fs.existsSync(path.join(a, '.local.json')), false);
  assert.throws(() => command(a, 'bind', '--task', 'task-alpha', '--dispatch', 'wrong'));
  save(repo(a, 'web'), 'seed', 'first');
  save(repo(b, 'api'), 'beta', 'second');
  save(repo(b, 'web'), 'seed', 'second');
  fs.writeFileSync(path.join(a, 'repos/docs/extra'), 'unauthorized');
  assert.throws(() => command(a, 'pr', 'submit'), /docs/);
  fs.unlinkSync(path.join(a, 'repos/docs/extra'));
  assert.throws(() => command(parent, 'repo', 'unmount', 'api'), /active task/);
  const first = command(a, 'pr', 'submit');
  assert.equal(first.id, command(a, 'pr', 'submit').id);
  command(b, 'pr', 'submit');
  assert.throws(() => command(parent, 'integrate', 'beta'), /alpha/);
  const before = git(web, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(parent, 'unrelated'), 'local');
  assert.throws(() => command(parent, 'integrate', 'alpha'), /parent workspace/);
  assert.equal(command(parent, 'integrate', '--status').queue[0].id, first.id);
  fs.unlinkSync(path.join(parent, 'unrelated'));
  command(parent, 'integrate', 'alpha', '--dry-run');
  assert.equal(git(web, 'rev-parse', 'HEAD'), before);
  command(parent, 'integrate', 'alpha', '--cleanup');
  assert.equal(fs.existsSync(repo(a, 'web')), false);
  assert.equal(fs.readFileSync(path.join(web, 'seed'), 'utf8'), 'first');
  const baseline = git(api, 'rev-parse', 'HEAD');
  assert.throws(() => command(parent, 'integrate', 'beta'), /dispatch-beta/);
  assert.equal(git(api, 'rev-parse', 'HEAD'), baseline);
  const rejected = command(parent, 'pr', 'list').at(-1);
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.lastRejection.repo, 'web');
  assert.deepEqual(rejected.lastRejection.files, ['seed']);
  assert.match(rejected.lastRejection.send, /dispatch:dispatch-beta/);
  const fix = repo(b, 'web');
  git(fix, 'reset', '--hard', git(web, 'rev-parse', 'HEAD'));
  save(fix, 'seed', 'resolved');
  command(b, 'pr', 'submit');
  command(parent, 'integrate', 'beta', '--no-squash');
  assert.equal(fs.readFileSync(path.join(web, 'seed'), 'utf8'), 'resolved');
  assert.equal(fs.readFileSync(path.join(api, 'beta'), 'utf8'), 'second');
});

test('a dead coordinator leaves a visible checkpoint and a live one excludes other integrations', async (t) => {
  const { parent, worker, repo, save, git, command, dir, env } = fixture(t);
  const marker = path.join(dir, 'started');
  const config = {
    verifyCommand: 'touch "' + marker + '"; while [ ! -e "' + marker + '.exit" ]; do sleep 0.1; done',
  };
  save(parent, 'virtual-monorepo/config.json', JSON.stringify(config));
  const child = worker('retry');
  const before = git(repo(parent, 'api'), 'rev-parse', 'HEAD');
  save(repo(child, 'api'), 'new-file', 'new-content');
  const submitted = command(child, 'pr', 'submit');
  const proc = spawn(process.execPath, [bin, 'integrate', 'retry'], { cwd: parent, env, stdio: 'ignore' });
  const exited = new Promise((resolve) => proc.on('exit', resolve));
  try {
    for (let i = 0; i < 300 && !fs.existsSync(marker) && proc.exitCode === null; i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(marker));
    assert.equal(command(parent, 'integrate', '--status').checkpoint.pr, submitted.id);
    assert.throws(() => command(parent, 'integrate', 'retry'), /Busy/);
    assert.throws(() => command(parent, 'integrate', '--abort'), /Busy/);
  } finally {
    proc.kill('SIGKILL');
    fs.writeFileSync(marker + '.exit', '');
    await exited;
  }
  assert.throws(() => command(parent, 'integrate', 'retry'), /Interrupted/);
  assert.equal(command(parent, 'integrate', '--abort').aborted, submitted.id);
  assert.equal(git(repo(parent, 'api'), 'rev-parse', 'HEAD'), before);
  assert.equal(command(parent, 'integrate', '--status').checkpoint, null);
  assert.equal(command(parent, 'integrate', 'retry').state, 'merged');
});

test('review rejection releases the queue, a changed PR cannot publish and read-only review cannot submit', (t) => {
  const { parent, worker, repo, save, git, command, dir } = fixture(t);
  const child = worker('review');
  save(repo(child, 'api'), 'review', 'one');
  command(child, 'pr', 'submit');
  const result = command(parent, 'pr', 'reject', 'review', '--reason', "Missing tester's evidence");
  assert.equal(result.dispatchId, 'dispatch-review');
  assert.equal(command(parent, 'integrate', '--status').queue.length, 0);
  command(child, 'pr', 'submit');
  save(repo(child, 'api'), 'review', 'two');
  assert.throws(() => command(parent, 'integrate', 'review'), /changed after PR/);
  assert.ok(!fs.existsSync(path.join(repo(parent, 'api'), 'review')));
  assert.throws(() => command(parent, 'assign', 'rm', 'review'), /Preserving/);
  assert.ok(fs.existsSync(path.join(repo(child, 'api'), 'review')));
  command(parent, 'assign', 'audit', '--read', 'api');
  const audit = path.join(dir, 'audit');
  git(parent, 'worktree', 'add', '-b', 'audit', audit);
  command(audit, 'setup');
  command(audit, 'bind', '--task', 'audit', '--dispatch', 'audit-reader');
  assert.throws(() => command(audit, 'pr', 'submit'), /Read-only/);
  assert.throws(() => command(audit, 'repo', 'access', 'api', '--access', 'write'), /Assignment/);
  command(parent, 'assign', 'rm', 'audit');
  assert.equal(fs.existsSync(repo(audit, 'api')), false);
});
