import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const files = {
  script: 'recovery-gate.mjs', ready: 'recovery-ready', release: 'recovery-release', done: 'recovery-done',
};
const shellQuote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

async function waitFor(condition, description) {
  const deadline = performance.now() + 15_000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, `Timed out waiting for ${description}`);
    await delay(25);
  }
}

async function interrupt(ctx, id) {
  const { bin, dir, dst, env, cli, fail, write, record } = ctx;
  const args = [bin, 'pr', 'merge', id, '--json'];
  const command = { kind: 'command', cwd: dst, argv: [process.execPath, ...args] };
  const ready = path.join(dir, files.ready);
  const child = spawn(process.execPath, args, { cwd: dst, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', error = null, result;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.on('error', (cause) => { error = cause.message; });
  child.on('close', (exit, signal) => { result = { exit, signal }; });
  let checkpoint;
  try {
    await waitFor(() => existsSync(ready) || result, 'candidate verification');
    assert.ok(existsSync(ready), `Merge exited before candidate verification: ${error || stderr}`);
    checkpoint = cli(dst, 'recovery', 'status').checkpoint;
    assert.equal(String(checkpoint?.pr), id);
    assert.equal(checkpoint.phase, 'preparing');
    assert.deepEqual(checkpoint.plans.map((plan) => [plan.name, plan.phase]), [
      ['.', 'prepared'], ['api', 'prepared'], ['web', 'read-only'],
    ]);
    assert.equal(cli(dst, 'pr', 'show', id).state, 'integrating');
    fail(dst, /Busy/, 'pr', 'merge', id);
    fail(dst, /Busy/, 'recovery', 'abort');
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    try {
      await waitFor(() => result, 'merge process exit');
    } finally {
      write(dir, files.release, '');
      record({ ...command, stdout, stderr, exit: result?.exit ?? null, signal: result?.signal ?? null, error });
      if (existsSync(ready)) {
        await waitFor(() => existsSync(path.join(dir, files.done)), 'fixture verifier release');
      }
    }
  }
  assert.equal(result.signal, 'SIGKILL');
  assert.deepEqual(cli(dst, 'recovery', 'status').checkpoint, checkpoint);
  fail(dst, /Interrupted/, 'pr', 'merge', id);
  return checkpoint.plans;
}

export async function recovery(ctx) {
  const { src, dst, dir, cli, git, save, read, write, head, repo, record } = ctx;
  const rootChange = 'recovery root\n';
  const apiChange = 'recovery api\n';
  // The verifier only reads the candidate checkouts and writes markers in this run's fixture.
  write(dir, files.script, `import assert from 'node:assert/strict';
import { existsSync, renameSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const repos = JSON.parse(process.env.VMONO_VERIFY_REPOS);
assert.equal(readFileSync(path.join(repos['.'], 'recovery-root.txt'), 'utf8'), ${JSON.stringify(rootChange)});
assert.equal(readFileSync(path.join(repos.api, 'recovery-api.txt'), 'utf8'), ${JSON.stringify(apiChange)});
assert.ok(existsSync(path.join(repos.web, 'seed')));
const [ready, release, done] = process.argv.slice(2);
writeFileSync(ready + '.tmp', JSON.stringify(repos));
renameSync(ready + '.tmp', ready);
const deadline = performance.now() + 60_000;
while (!existsSync(release)) {
  assert.ok(performance.now() < deadline, 'Fixture verifier timed out waiting for release');
  await delay(25);
}
writeFileSync(done, '');
`);
  const verifyCommand = [process.execPath, ...Object.values(files).map((name) => path.join(dir, name))]
    .map(shellQuote).join(' ');
  const config = '.vmono/config.json';
  save(dst, config, JSON.stringify({ ...JSON.parse(read(dst, config)), verifyCommand }, null, 2) + '\n');
  cli(src, 'mount', 'api', '--from', dst);
  const sourceRoots = [src, repo(src, 'api')];
  const sourceHeads = [save(src, 'recovery-root.txt', rootChange), save(sourceRoots[1], 'recovery-api.txt', apiChange)];
  const targets = [dst, repo(dst, 'api'), repo(dst, 'web')];
  const targetHeads = () => targets.map(head);
  const worktrees = () => targets.map((target) =>
    git(target, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')));
  const before = targetHeads();
  const beforeWorktrees = worktrees();
  const expectDisposal = (stages) => {
    const remaining = stages.map((stage) => path.dirname(stage)).filter(existsSync);
    record({ kind: 'candidate-cleanup', stages, remaining });
    assert.deepEqual(remaining, []);
    assert.deepEqual(worktrees(), beforeWorktrees);
  };
  assert.equal(cli(dst, 'recovery', 'status').checkpoint, null);
  const id = String(cli(src, 'pr', 'create', '--target', dst, '--repo', '.', '--repo', 'api').id);

  const abortedPlans = await interrupt(ctx, id);
  assert.deepEqual(targetHeads(), before);
  assert.equal(String(cli(dst, 'recovery', 'abort').aborted), id);
  assert.equal(cli(dst, 'pr', 'show', id).state, 'open');
  assert.equal(cli(dst, 'recovery', 'status').checkpoint, null);
  assert.deepEqual(targetHeads(), before);
  expectDisposal(abortedPlans.map((plan) => plan.stage));
  for (const name of [files.ready, files.release, files.done]) rmSync(path.join(dir, name));

  const interruptedPlans = await interrupt(ctx, id);
  assert.deepEqual(targetHeads(), before);
  const previousCandidates = JSON.parse(read(dir, files.ready));
  const result = cli(dst, 'recovery', 'resume');
  assert.equal(String(result.id), id);
  assert.equal(result.state, 'merged');
  assert.deepEqual(result.results.map((row) => row.name), ['.', 'api']);
  assert.deepEqual(result.results.map((row) => row.before), before.slice(0, 2));
  assert.deepEqual(targetHeads(), [...result.results.map((row) => row.after), before[2]]);
  assert.notEqual(head(dst), before[0]);
  assert.notEqual(head(targets[1]), before[1]);
  assert.deepEqual(sourceRoots.map(head), sourceHeads);
  assert.equal(read(dst, 'recovery-root.txt'), rootChange);
  assert.equal(read(targets[1], 'recovery-api.txt'), apiChange);
  assert.equal(cli(dst, 'pr', 'show', id).state, 'merged');
  assert.equal(cli(dst, 'recovery', 'status').checkpoint, null);
  const rebuiltCandidates = JSON.parse(read(dir, files.ready));
  assert.notEqual(rebuiltCandidates['.'], previousCandidates['.']);
  expectDisposal([...interruptedPlans.map((plan) => plan.stage), ...Object.values(rebuiltCandidates)]);
}
