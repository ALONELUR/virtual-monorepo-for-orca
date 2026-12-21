#!/usr/bin/env node
// Concrete witness independent of the ref-state explorer. Only the merge CLI
// runs with the observer. Re-open the database through fresh CLI processes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixture, bin } from '../../../../test/fixture.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const out = path.join(root, '.orca/verify-vmono-recovery');
fs.mkdirSync(out, { recursive: true });
const log = path.join(fs.mkdtempSync(path.join(out, 'cleanup-')), 'report.json');
console.log('Evidence', log);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-cleanup-')));
const report = { scratch: dir, status: 'ERROR' };
for (const key of Object.keys(process.env)) if (key !== 'PATH') delete process.env[key];
Object.assign(process.env, { TMPDIR: dir, HOME: dir, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '/dev/null' });
try {
  const { parent, worker, save, command, git, repo, env } = fixture({ after() {} });
  const child = worker('cleanup');
  save(child, 'change', 'root');
  save(repo(child, 'api'), 'change', 'api');
  const id = String(command(child, 'pr', 'create', '--target', parent, '--repo', '.', '--repo', 'api').id);
  const hook = path.join(dir, 'stop.mjs');
  fs.writeFileSync(hook, `
    import { DatabaseSync } from 'node:sqlite';
    const proto = DatabaseSync.prototype;
    const exec = proto.exec;
    proto.exec = function(sql) {
      const result = exec.call(this, sql);
      if (sql === 'COMMIT' && this.prepare("SELECT id FROM prs WHERE state='merged'").get())
        process.exit(77);
      return result;
    };
  `);
  const argv = ['--import', hook, bin, 'pr', 'merge', id, '--json'];
  const r = spawnSync(process.execPath, argv, { env, cwd: parent, encoding: 'utf8', timeout: 60000 });
  report.interrupt = { argv, exit: r.status, stderr: r.stderr, signal: r.signal };
  assert.equal(r.status, 77, r.stderr);
  const pr = command(parent, 'pr', 'show', id);
  assert.equal(pr.state, 'merged');
  report.pr = pr;
  report.checkpoint = command(parent, 'recovery', 'status').checkpoint;
  assert.equal(report.checkpoint, null);
  const inspect = () => pr.results.map(({ name, parent, before, after }) => {
    assert.notEqual(before, after);
    const head = git(parent, 'rev-parse', 'HEAD');
    assert.equal(head, after);
    const paths = git(parent, 'worktree', 'list', '--porcelain', '-z').split('\0')
      .filter(line => line.startsWith('worktree ' + path.join(dir, 'vmono-integrate-')))
      .map(line => line.slice('worktree '.length));
    return { name, head, stages: paths.map(stage => ({ stage, exists: fs.existsSync(stage) })) };
  });
  report.beforeRetry = inspect();
  assert.equal(command(parent, 'pr', 'merge', id).state, 'merged');
  report.afterRetry = inspect();
  const leaked = [...report.beforeRetry, ...report.afterRetry].some(r => r.stages.length);
  report.status = leaked ? 'LEAK' : 'NO_LEAK_AFTER_RETRY';
  if (report.status === 'LEAK') process.exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  report.cleaned = !fs.existsSync(dir);
  fs.writeFileSync(log, JSON.stringify(report, null, 2) + '\n');
  console.log(report.status, 'cleaned', report.cleaned);
}
