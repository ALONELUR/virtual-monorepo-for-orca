#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const bin = join(root, 'bin/vmono.mjs');
const features = ['install', 'catalog', 'mounts', 'pr', 'recovery', 'panel'];
const [mode, ...extra] = process.argv.slice(2);
if (extra.length || !['doctor', 'all', ...features].includes(mode)) {
  console.error('Usage: verify.mjs doctor|all|' + features.join('|'));
  process.exit(2);
}

// Keep user Git settings, linked worktree overrides and credentials out of every child.
const base = {
  PATH: process.env.PATH, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file', GIT_OPTIONAL_LOCKS: '0',
  GIT_AUTHOR_NAME: 'Verifier', GIT_COMMITTER_NAME: 'Verifier',
  GIT_AUTHOR_EMAIL: 'verify@example.invalid', GIT_COMMITTER_EMAIL: 'verify@example.invalid',
};
function execute(env, record, cwd, argv, expected) {
  const [file, ...args] = argv;
  const r = spawnSync(file, args, { cwd, env, encoding: 'utf8', timeout: 90000, maxBuffer: 8 << 20 });
  record({ cwd, argv, exit: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr,
    error: r.error?.message, expectedError: expected?.source });
  if (r.error) throw r.error;
  assert.equal(r.status, expected ? 1 : 0, argv.join(' ') + '\n' + (r.stderr || r.stdout));
  if (expected) assert.match(JSON.parse(r.stderr.trim().split('\n').at(-1)).error, expected);
  return r.stdout.trim();
}

function doctor() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  assert.ok(major > 22 || (major === 22 && minor >= 13), 'Need Node.js >= 22.13');
  const check = (...args) => execute(base, () => {}, root, args);
  const help = check(process.execPath, bin, '--help');
  for (const flag of ['uninstall-cli', '--repo NAME', '--from WORKTREE', 'recovery status|resume|abort'])
    assert.ok(help.includes(flag), 'Unexpected checkout CLI, missing ' + flag);
  // A commit alone cannot identify an uncommitted implementation.
  const hash = createHash('sha256');
  for (const name of ['bin', 'lib', 'src', '.agents/skills/verify-vmono/scripts', 'orca-plugin.json', 'package.json']) {
    const files = name.endsWith('.json') ? [name] :
      fs.readdirSync(join(root, name), { recursive: true }).sort().map(f => join(name, f));
    for (const file of files) {
      const path = join(root, file);
      if (fs.lstatSync(path).isFile()) hash.update(file + '\0').update(fs.readFileSync(path));
    }
  }
  return { root, bin, node: process.version, git: check('git', '--version'),
    revision: check('git', 'rev-parse', 'HEAD'), sourceSHA256: hash.digest('hex') };
}

function context(dir, record) {
  const dst = join(dir, 'main'), src = join(dir, 'feature'), home = join(dir, 'state');
  const env = { ...base, HOME: dir, TMPDIR: dir, VMONO_HOME: home, XDG_CONFIG_HOME: join(dir, 'config') };
  const run = (cwd, ...argv) => execute(env, record, cwd, argv);
  const git = (cwd, ...args) => run(cwd, 'git', ...args);
  const head = cwd => git(cwd, 'rev-parse', 'HEAD');
  const repo = (cwd, name) => join(cwd, 'repos', name);
  const cli = (cwd, ...args) => JSON.parse(run(cwd, process.execPath, bin, ...args, '--json'));
  const fail = (cwd, expected, ...args) =>
    execute(env, record, cwd, [process.execPath, bin, ...args, '--json'], expected);
  function read(cwd, file) {
    const text = fs.readFileSync(join(cwd, file), 'utf8');
    record({ cwd, read: file, text });
    return text;
  }
  function write(cwd, file, text) {
    fs.writeFileSync(join(cwd, file), text);
    record({ cwd, write: file, text });
  }
  function save(cwd, file, text) {
    write(cwd, file, text);
    git(cwd, 'add', '--', file);
    git(cwd, 'commit', '-m', file);
    return head(cwd);
  }
  return { root, bin, dir, dst, src, home, env, record, run, git, head, repo, cli, fail, read, write, save };
}

function seed({ dir, home, dst, src, git, save, read, cli, record }) {
  assert.ok(!fs.existsSync(home));
  git(dir, 'init', '-b', 'main', dst);
  save(dst, 'seed', 'root');
  cli(dst, 'init', '--with-orca-setup');
  assert.match(read(dst, 'orca.yaml'), /setup: "vmono setup"/);
  for (const name of ['api', 'web']) {
    const upstream = join(dir, name);
    git(dir, 'init', '-b', 'main', upstream);
    save(upstream, 'seed', name);
    cli(dst, 'repo', 'add', name, '--url', pathToFileURL(upstream).href, '--base', 'main');
  }
  git(dst, 'add', '.vmono', '.gitignore', 'orca.yaml');
  git(dst, 'commit', '-m', 'catalog');
  cli(dst, 'mount', 'api', 'web');
  git(dst, 'worktree', 'add', '-b', 'feature', src);
  for (const cwd of [dst, src]) {
    const ws = cli(cwd, 'status');
    assert.equal(ws.path, cwd);
    assert.ok(ws.isVmonoWorkspace && !ws.dirty);
    assert.deepEqual(ws.errors, []);
    assert.deepEqual(ws.repos.filter(r => r.mounted).map(r => r.name).sort(), cwd === dst ? ['api', 'web'] : []);
  }
  assert.ok(fs.statSync(join(home, 'vmono.db')).size > 0);
  record({ ready: true, src, dst, home });
}

async function drive(feature, out) {
  const log = join(out, feature + '.jsonl');
  const record = event => fs.appendFileSync(log, JSON.stringify({ at: new Date(), feature, ...event }) + '\n');
  const dir = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'verify-vmono-')));
  const result = { feature, log, scratch: dir, status: 'FAIL' };
  try {
    record({ scratch: dir });
    const ctx = context(dir, record);
    if (feature !== 'panel') seed(ctx);
    const journey = await import('./lib/' + feature + '.mjs');
    await journey[feature](ctx);
    result.status = 'PASS';
  } catch (error) {
    result.error = error.stack;
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      result.cleaned = !fs.existsSync(dir);
      assert.ok(result.cleaned && fs.statSync(log).size > 0);
    } catch (error) {
      result.status = 'FAIL';
      result.cleanupError = error.message;
    }
    record({ ...result });
  }
  return result;
}

const build = doctor();
if (mode === 'doctor') {
  console.log(JSON.stringify(build, null, 2));
} else {
  const parent = join(root, '.orca/verify-vmono');
  fs.mkdirSync(parent, { recursive: true });
  const out = fs.mkdtempSync(join(parent, 'run-'));
  console.error('Evidence: ' + out);
  const report = { build, results: [] };
  for (const feature of mode === 'all' ? features : [mode]) {
    const result = await drive(feature, out);
    report.results.push(result);
    fs.writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(result));
    if (result.status !== 'PASS') process.exitCode = 1;
  }
}
