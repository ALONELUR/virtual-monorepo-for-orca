import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { publicData } from '../lib/context.mjs';
import { parseConfig } from '../lib/config.mjs';

const execFileAsync = promisify(execFile);
const cliBin = fileURLToPath(new URL('../bin/multi-repo-swarm.mjs', import.meta.url));

function sandbox(t, leaseSeconds = 60) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-core-'));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ leaseSeconds }));
  const env = { PATH: process.env.PATH, HOME: home, MULTI_REPO_SWARM_HOME: home };
  const run = async (...args) =>
    JSON.parse(
      (await execFileAsync(process.execPath, [cliBin, '--json', ...args], { cwd: home, env, timeout: 12000 }))
        .stdout
    );
  t.after(async () => {
    const pidfile = path.join(home, 'swarm.pid');
    if (fs.existsSync(pidfile)) {
      const pid = Number(fs.readFileSync(pidfile, 'utf8'));
      if (pid > 1) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {}
        for (let i = 0; i < 40 && fs.existsSync(pidfile); i++) await delay(40);
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  return { home, env, run };
}

test('zero-dep YAML/JSON parser handles nested plans and rejects unsafe directives', () => {
  const parsed = parseConfig(`---
target: [staging-a, staging-b] # pair
argv:
  - node
  - -e
  - "console.log('hi, #1')"
input:
  url: https://ci.example.com/runs?id=99
  flags: [1, true, null, { nested: "001" }]
...`);
  assert.deepEqual(parsed, {
    target: ['staging-a', 'staging-b'],
    argv: ['node', '-e', "console.log('hi, #1')"],
    input: { url: 'https://ci.example.com/runs?id=99', flags: [1, true, null, { nested: '001' }] },
  });
  assert.throws(() => parseConfig('target: &anchor staging'), /Invalid or unsupported YAML/);
});

test('redaction preserves natural language and ordinary URLs while masking secrets and signed URLs', () => {
  assert.equal(publicData('token expired in staging'), 'token expired in staging');
  assert.equal(
    publicData('https://ci.example.com/task?project=42&page=2'),
    'https://ci.example.com/task?project=42&page=2'
  );
  assert.equal(
    publicData('https://files.example.com/a.mp4?id=1&x-amz-signature=secret123&expires=999'),
    'https://files.example.com/a.mp4?id=1&x-amz-signature=[redacted]&expires=[redacted]'
  );
  assert.equal(publicData('Authorization: Bearer supersecretvalue'), 'Authorization: [redacted]');
  assert.equal(publicData('Bearer supersecretvalue'), 'Bearer [redacted]');
  assert.equal(publicData('api_key=abc12345'), 'api_key=[redacted]');
});

test('FIFO shared lane mutex, renewal, late reports, manual unlock, and write-ahead intent', async (t) => {
  const { run } = sandbox(t);
  const j1 = await run('submit', '--target', 'staging-a', '--hold', '--goal', 'First checkout test');
  const j2 = await run('submit', '--target', 'staging-a', '--hold', '--goal', 'Second checkout test');
  assert.equal(j1.state, 'held');
  assert.equal(j2.state, 'queued');

  const renewed = await run('lease', j1.id, '--renew');
  assert.ok(renewed.leases[0].expires >= j1.leases[0].expires);

  await run('unlock', 'staging-a', '--reason', 'manual takeover');
  const j2Now = await run('status', j2.id);
  assert.equal(j2Now.state, 'held');

  const lateReport = await run('report', '--job', j1.id, '--kind', 'result', '--summary', 'Late screenshot');
  assert.equal(lateReport.late, true);

  await run('lease', j2.id, '--release');
  const status = await run('daemon-status');
  assert.equal(status.leases.length, 0);

  // Managed program logs intent before execution
  const prog = await run('submit', '--target', 'staging-a', '--', process.execPath, '-e', 'console.log("ran-ok")');
  const done = await run('status', prog.id, '--wait', '--evidence');
  assert.equal(done.state, 'done');
  assert.ok(done.events.some((e) => e.kind === 'intent'));
  assert.ok(done.events.some((e) => e.kind === 'receipt' && e.payload.code === 0));
});

test('canonical keys survive focus changes, alias conflicts and unlock across independent roots', async (t) => {
  const { home, run } = sandbox(t);
  const roots = ['north', 'south'].map((n) => path.join(home, n));
  for (const [i, root] of roots.entries()) {
    fs.mkdirSync(root);
    await execFileAsync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    await run('init', '--path', root);
    fs.writeFileSync(
      path.join(root, 'multi-repo-swarm', 'config.json'),
      JSON.stringify({
        aliases: [{ pattern: '^shared$', template: i ? 'lanes/b' : 'lanes/a' }],
      })
    );
  }
  const submit = (root, target = 'shared') => run('submit', '--workspace', root, '--target', target, '--hold');
  const a = await submit(roots[0]);
  const next = await submit(roots[0]);
  const b = await submit(roots[1]);
  assert.deepEqual([a.state, next.state, b.state], ['held', 'queued', 'held']);
  assert.equal((await run('status', next.id)).state, 'queued');
  assert.equal((await run('list', '--workspace', roots[0], '--target', 'shared')).jobs.length, 2);
  const direct = await submit(roots[1], 'lanes/a');
  assert.equal(direct.state, 'queued');
  await run('unlock', 'shared', '--workspace', roots[0], '--reason', 'switch tests');
  assert.equal((await run('status', next.id)).leases[0].resource, 'lanes/a');
  assert.equal((await run('status', b.id)).leases[0].resource, 'lanes/b');
  await run('cancel', direct.id);
  await run('lease', next.id, '--release');
  await run('lease', b.id, '--release');
});
