import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { bin, fixture } from './fixture.mjs';

test('SQLite links isolated tasks to immutable PRs, protects snapshots, rejects conflict and accepts repair', (t) => {
  const { parent, worker, repo, save, git, command, dir } = fixture(t);
  save(
    parent,
    '.vmono/config.json',
    JSON.stringify({ verifyCommand: 'test -f repos/docs/seed && test -f repos/web/seed' })
  );
  const scope = ['--repo', '.', '--repo', 'api', '--repo', 'docs', '--repo', 'web'];
  const a = worker('alpha'),
    b = worker('beta');
  const api = repo(parent, 'api'),
    web = repo(parent, 'web');
  assert.equal(git(parent, 'status', '--porcelain'), '');
  assert.ok(fs.existsSync(path.join(dir, 'state/vmono.db')));
  assert.equal(fs.existsSync(path.join(a, '.local.json')), false);
  assert.throws(() => command(a, 'bind', '--task', 'task-alpha', '--dispatch', 'wrong'));
  save(repo(a, 'web'), 'seed', 'first');
  save(repo(b, 'api'), 'beta', 'second');
  save(repo(b, 'web'), 'seed', 'second');
  fs.writeFileSync(path.join(a, 'repos/docs/extra'), 'uncommitted');
  assert.throws(() => command(a, 'pr', 'create', ...scope, '--target', parent), /docs/);
  fs.unlinkSync(path.join(a, 'repos/docs/extra'));
  const first = command(a, 'pr', 'create', ...scope, '--target', parent);
  assert.throws(() => command(parent, 'unmount', 'api'), /Active PR/);
  assert.equal(first.id, command(a, 'pr', 'create', ...scope, '--target', parent).id);
  const beta = command(b, 'pr', 'create', ...scope, '--target', parent, '--dispatch', 'dispatch-beta');
  assert.equal(command(parent, 'pr', 'merge', String(beta.id), '--dry-run').state, 'preview');
  const before = git(web, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(parent, 'unrelated'), 'local');
  assert.throws(() => command(parent, 'pr', 'merge', String(first.id)), /clean configured/);
  assert.equal(command(parent, 'pr', 'show', String(first.id)).id, first.id);
  fs.unlinkSync(path.join(parent, 'unrelated'));
  command(parent, 'pr', 'merge', String(first.id), '--dry-run');
  assert.equal(git(web, 'rev-parse', 'HEAD'), before);
  command(parent, 'pr', 'merge', String(first.id));
  command(a, 'cleanup');
  assert.equal(fs.existsSync(repo(a, 'web')), false);
  assert.equal(fs.readFileSync(path.join(web, 'seed'), 'utf8'), 'first');
  const baseline = git(api, 'rev-parse', 'HEAD');
  assert.throws(() => command(parent, 'pr', 'merge', String(beta.id)), /dispatch-beta/);
  assert.equal(git(api, 'rev-parse', 'HEAD'), baseline);
  const rejected = command(parent, 'pr', 'show', String(beta.id));
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.rejection.repo, 'web');
  assert.deepEqual(rejected.rejection.files, ['seed']);
  assert.match(rejected.rejection.origin.dispatchId, /dispatch-beta/);
  const fix = repo(b, 'web');
  git(fix, 'reset', '--hard', git(web, 'rev-parse', 'HEAD'));
  save(fix, 'seed', 'resolved');
  const fixed = command(b, 'pr', 'create', ...scope, '--target', parent);
  assert.equal(fixed.previousPr, beta.id);
  command(parent, 'pr', 'merge', String(fixed.id), '--no-squash');
  assert.equal(fs.readFileSync(path.join(web, 'seed'), 'utf8'), 'resolved');
  assert.equal(fs.readFileSync(path.join(api, 'beta'), 'utf8'), 'second');
});

test('a dead coordinator leaves a visible checkpoint and a live one excludes other integrations', async (t) => {
  const { parent, worker, repo, save, git, command, dir, env } = fixture(t);
  const marker = path.join(dir, 'started');
  const config = {
    verifyCommand: 'touch "' + marker + '"; while [ ! -e "' + marker + '.exit" ]; do sleep 0.1; done',
  };
  save(parent, '.vmono/config.json', JSON.stringify(config));
  const child = worker('retry');
  const before = git(repo(parent, 'api'), 'rev-parse', 'HEAD');
  save(repo(child, 'api'), 'new-file', 'new-content');
  const submitted = command(child, 'pr', 'create', '--repo', 'api', '--target', parent);
  const proc = spawn(process.execPath, [bin, 'pr', 'merge', String(submitted.id)], {
    cwd: parent,
    env,
    stdio: 'ignore',
  });
  const exited = new Promise((resolve) => proc.on('exit', resolve));
  try {
    for (let i = 0; i < 300 && !fs.existsSync(marker) && proc.exitCode === null; i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(marker));
    assert.equal(command(parent, 'recovery', 'status').checkpoint.pr, submitted.id);
    assert.throws(() => command(parent, 'pr', 'merge', String(submitted.id)), /Busy/);
    assert.throws(() => command(parent, 'recovery', 'abort'), /Busy/);
  } finally {
    proc.kill('SIGKILL');
    fs.writeFileSync(marker + '.exit', '');
    await exited;
  }
  assert.throws(() => command(parent, 'pr', 'merge', String(submitted.id)), /Interrupted/);
  assert.equal(command(parent, 'recovery', 'abort').aborted, submitted.id);
  assert.equal(git(repo(parent, 'api'), 'rev-parse', 'HEAD'), before);
  assert.equal(command(parent, 'recovery', 'status').checkpoint, null);
  assert.equal(command(parent, 'pr', 'merge', String(submitted.id)).state, 'merged');
});

test('manual sibling worktrees merge root and the complete write set without a plan or agent', (t) => {
  const { parent, dir, git, repo, save, command } = fixture(t);
  const side = (name) => {
    const root = path.join(dir, name);
    git(parent, 'worktree', 'add', '-b', name, root);
    for (const key of ['api', 'web', 'docs'])
      command(root, 'repo', 'mount', key, '--source', path.join(dir, key));
    return root;
  };
  const a = side('manual-a'),
    b = side('manual-b');
  save(a, 'feature', 'root');
  save(repo(a, 'api'), 'feature', 'backend');
  save(repo(a, 'web'), 'feature', 'frontend');
  save(repo(a, 'docs'), 'feature', 'documentation');
  const create = () =>
    command(parent, 'pr', 'create', '--source', a, '--target', b, '--repo', 'web', '--repo', 'api',
      '--repo', '.', '--repo', 'docs');
  command(b, 'repo', 'unmount', 'web');
  assert.throws(create, /target: web/);
  command(b, 'repo', 'mount', 'web', '--source', path.join(dir, 'api'));
  assert.throws(create, /target: web/);
  command(b, 'repo', 'unmount', 'web');
  command(b, 'repo', 'mount', 'web', '--source', path.join(dir, 'web'));
  const pr = create(),
    id = String(pr.id);
  assert.equal(create().id, pr.id);
  assert.deepEqual(
    pr.slices.map((s) => s.name),
    ['.', 'api', 'docs', 'web']
  );
  assert.ok(!('inputs' in pr));
  assert.equal(pr.origin, null);
  assert.throws(() => command(parent, 'pr', 'merge', id), /Unknown/);
  const diff = command(b, 'pr', 'diff', id);
  assert.deepEqual(
    diff.files.map((f, i) => f.patch.includes('+' + ['root', 'backend', 'documentation', 'frontend'][i])),
    [true, true, true, true]
  );
  const result = command(b, 'pr', 'merge', id);
  for (const c of result.results) assert.equal(git(c.parent, 'rev-parse', 'HEAD'), c.after);
  assert.equal(command(b, 'pr', 'merge', id).state, 'merged');
  assert.equal(create().state, 'merged');
  assert.equal(git(repo(b, 'docs'), 'show', 'HEAD:feature'), 'documentation');
});
test('reject, resubmit, close and source snapshot drift', (t) => {
  const { parent, worker, repo, save, command } = fixture(t),
    a = worker('edit');
  const create = () => command(a, 'pr', 'create', '--repo', 'api', '--target', parent);
  save(repo(a, 'api'), 'file', 'one');
  const id = String(create().id);
  command(parent, 'pr', 'reject', id, '--reason', 'tests');
  assert.equal(create().state, 'rejected');
  save(repo(a, 'api'), 'file', 'two');
  const second = create();
  assert.equal(second.previousPr, Number(id));
  save(repo(a, 'api'), 'file', 'three');
  assert.throws(() => command(parent, 'pr', 'merge', String(second.id)), /snapshot/);
  assert.match(command(a, 'pr', 'diff', String(second.id)).files[0].patch, /two/);
  assert.equal(command(a, 'pr', 'close', String(second.id)).state, 'closed');
  assert.throws(() => command(a, 'cleanup'), /Preserving/);
});

for (const action of ['prepare', 'resume', 'abort'])
  test('recover from process exit: ' + action, (t) => {
    const { parent, worker, repo, save, git, dir, env, command } = fixture(t);
    if (action === 'prepare')
      save(parent, '.vmono/config.json', JSON.stringify({ verifyCommand: 'exit 1' }));
    const child = worker('interrupted');
    const head = (root) => git(root, 'rev-parse', 'HEAD');
    const api = repo(parent, 'api'),
      before = [head(parent), head(api)];
    save(child, 'new', 'root');
    save(repo(child, 'api'), 'new', 'api');
    const id = String(command(child, 'pr', 'create', '--repo', '.', '--repo', 'api', '--target', parent).id);
    // Fault injection stays entirely in the ephemeral CLI process.
    const fault = path.join(dir, 'interrupt.mjs');
    fs.writeFileSync(
      fault,
      `
 import { DatabaseSync } from 'node:sqlite';
 const prepare=DatabaseSync.prototype.prepare;
 DatabaseSync.prototype.prepare=function(sql){
   const stmt=prepare.call(this,sql);
   if(sql.startsWith('UPDATE integrations SET phase=?,plans=')){
     const run=stmt.run.bind(stmt);
     stmt.run=(...args)=>{
       if(process.env.STOP_AT==='prepare' && args[0]==='preparing' && JSON.parse(args[1])[0]?.after){
         run(...args);
         process.exit(77);
       }
       if(args[0]==='applying'&&JSON.parse(args[1])[0]?.phase==='applied')process.exit(77);
       return run(...args);
     };
   }
   return stmt;
 };
 `
    );
    const proc = spawnSync(process.execPath, ['--import', fault, bin, 'pr', 'merge', id], {
      cwd: parent,
      env: { ...env, STOP_AT: action },
      encoding: 'utf8',
    });
    assert.equal(proc.status, 77, proc.stderr);
    if (action === 'prepare') {
      assert.equal(command(parent, 'recovery', 'status').checkpoint.plans.length, 1);
      assert.throws(() => command(parent, 'recovery', 'resume'), /verification failed/);
      assert.deepEqual([head(parent), head(api)], before);
      assert.equal(command(parent, 'pr', 'show', id).state, 'rejected');
      return;
    }
    const updated = head(parent);
    assert.notEqual(updated, before[0]);
    assert.equal(head(api), before[1]);
    assert.equal(command(parent, 'recovery', 'status').checkpoint.phase, 'applying');
    if (action === 'abort') {
      const file = path.join(parent, 'new');
      fs.writeFileSync(file, 'valuable');
      assert.throws(() => command(parent, 'recovery', 'abort'), /Rollback incomplete/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'valuable');
      fs.writeFileSync(file, 'root');
      command(parent, 'recovery', 'abort');
      assert.deepEqual([head(parent), head(api)], before);
    } else {
      const pr = command(parent, 'recovery', 'resume');
      assert.equal(pr.state, 'merged');
      assert.equal(head(parent), updated);
      assert.notEqual(head(api), before[1]);
      assert.equal(head(api), pr.results.find((x) => x.name === 'api').after);
    }
    assert.equal(command(parent, 'recovery', 'status').checkpoint, null);
  });

for (const cut of ['first removal', 'merged commit'])
  test('candidate cleanup survives exit after ' + cut, (t) => {
    const { parent, worker, repo, save, git, dir, env, command } = fixture(t);
    env.TMPDIR = dir;
    const child = worker('cleanup');
    const targets = [parent, repo(parent, 'api')];
    const worktrees = () =>
      targets.map((root) =>
        git(root, 'worktree', 'list', '--porcelain', '-z')
          .split('\0')
          .filter((s) => s.startsWith('worktree '))
      );
    const original = worktrees();
    save(child, 'new', 'root');
    save(repo(child, 'api'), 'new', 'api');
    const id = String(command(child, 'pr', 'create', '--target', parent, '--repo', '.', '--repo', 'api').id);
    const hook = path.join(dir, 'stop.mjs');
    fs.writeFileSync(hook, `
      import fs from 'node:fs';
      import path from 'node:path';
      import { DatabaseSync } from 'node:sqlite';
      if (process.env.CUT === 'first removal') {
        const remove = fs.rmdirSync;
        fs.rmdirSync = function (dir, ...args) {
          const result = remove(dir, ...args);
          if (path.basename(dir).startsWith('vmono-integrate-')) process.exit(77);
          return result;
        };
      } else {
        const exec = DatabaseSync.prototype.exec;
        DatabaseSync.prototype.exec = function (sql) {
          const result = exec.call(this, sql);
          if (sql === 'COMMIT' && this.prepare("SELECT id FROM prs WHERE state='merged'").get())
            process.exit(77);
          return result;
        };
      }
    `);
    const proc = spawnSync(process.execPath, ['--import', hook, bin, 'pr', 'merge', id], {
      cwd: parent,
      env: { ...env, CUT: cut },
      encoding: 'utf8',
    });
    assert.equal(proc.status, 77, proc.stderr);
    const status = () => command(parent, 'recovery', 'status').checkpoint;
    if (cut === 'first removal') {
      const pending = status();
      assert.equal(pending?.pr, Number(id));
      assert.deepEqual(pending.plans.map((p) => fs.existsSync(p.stage)), [false, true]);
      assert.equal(command(parent, 'recovery', 'resume').state, 'merged');
    }
    const pr = command(parent, 'pr', 'show', id);
    assert.equal(pr.state, 'merged');
    assert.equal(pr.results.length, targets.length);
    assert.equal(status(), null);
    assert.deepEqual(worktrees(), original);
    assert.deepEqual(fs.readdirSync(dir).filter((p) => p.startsWith('vmono-integrate-')), []);
    assert.deepEqual(command(parent, 'pr', 'merge', id).results, pr.results);
    for (const { parent, before, after } of pr.results) {
      assert.notEqual(after, before);
      assert.equal(git(parent, 'rev-parse', 'HEAD'), after);
    }
  });

test('an earlier open PR does not block a later compatible PR', (t) => {
  const { parent, worker, repo, save, command } = fixture(t);
  const submit = (name, key) => {
    const child = worker(name);
    save(repo(child, key), 'file', name);
    return String(command(child, 'pr', 'create', '--repo', key, '--target', parent).id);
  };
  const first = submit('one', 'api'),
    second = submit('two', 'web');
  assert.equal(command(parent, 'pr', 'merge', second).state, 'merged');
  assert.equal(command(parent, 'pr', 'show', first).state, 'open');
  assert.equal(command(parent, 'pr', 'merge', first).state, 'merged');
});
