import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { userUninstall } from '../lib/install.mjs';

const bin = fileURLToPath(new URL('../bin/vmono.mjs', import.meta.url));

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-uninstall-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const args = ['uninstall-cli', '--json'];
  const spawn = (...extra) => spawnSync(process.execPath, [bin, ...args, ...extra], {
    cwd: home, env: { ...process.env, HOME: home }, encoding: 'utf8',
  });
  const run = (...extra) => {
    const result = spawn(...extra);
    assert.equal(result.status, 0, result.stderr);
    const { cli, skill } = JSON.parse(result.stdout);
    return [cli.status, skill.status];
  };
  const install = (...options) => JSON.parse(execFileSync(
    process.execPath, [bin, 'install-cli', '--json', ...options],
    { cwd: home, env: { ...process.env, HOME: home }, encoding: 'utf8' }
  ));
  return { home, run, spawn, install };
}

test('uninstall checks, scopes and retries user link removal outside Git', (t) => {
  const { home, install, spawn, run } = fixture(t);
  const options = ['--bin-dir', path.join(home, 'bin'), '--skills-dir', path.join(home, 'skills')];
  const { cli, skill } = install(...options);
  const invalid = [
    ['stray'], ['--path', home], ['--dry-run'], ['--bin-dir='], ['--cli-only', '--skill-only'], ['--not-a-flag'],
  ];
  for (const flags of invalid) {
    assert.notEqual(spawn(...options, ...flags).status, 0);
    assert.ok(fs.lstatSync(cli.path).isSymbolicLink());
    assert.ok(fs.lstatSync(skill.path).isSymbolicLink());
  }
  assert.deepEqual(run(...options, '--check'), ['installed', 'installed']);
  assert.deepEqual(run(...options, '--skill-only'), ['installed', 'removed']);
  assert.deepEqual(run(...options, '--cli-only'), ['removed', 'missing']);
  assert.deepEqual(run(...options), ['missing', 'missing']);
  install();
  assert.deepEqual(run(), ['removed', 'removed']);
  assert.ok(fs.statSync(bin).isFile());
});

test('only canonical links backed by a matching plugin manifest are eligible', (t) => {
  const { home, install, run } = fixture(t);
  const { cli, skill } = install();
  const packageSkill = fs.readlinkSync(skill.path);
  const alias = path.join(home, 'alias');
  fs.symlinkSync(bin, alias);
  fs.unlinkSync(cli.path);
  fs.symlinkSync(alias, cli.path);
  assert.deepEqual(run('--cli-only'), ['conflict', 'installed']);
  assert.equal(fs.readlinkSync(cli.path), alias);
  const previous = path.join(home, 'old');
  fs.mkdirSync(path.join(previous, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(previous, 'skills'));
  const manifest = path.join(previous, 'orca-plugin.json');
  const previousCli = path.join(previous, 'bin', 'vmono.mjs');
  const previousSkill = path.join(previous, 'skills', 'vmono');
  fs.writeFileSync(manifest, JSON.stringify({ id: 'other-plugin' }));
  fs.unlinkSync(cli.path);
  fs.symlinkSync(path.relative(path.dirname(cli.path), previousCli), cli.path);
  fs.unlinkSync(skill.path);
  fs.symlinkSync(previousSkill, skill.path);
  assert.deepEqual(run(), ['conflict', 'conflict']);
  fs.writeFileSync(manifest, JSON.stringify({ id: 'virtual-monorepo', version: '0.1.0' }));
  fs.symlinkSync(packageSkill, previousSkill);
  assert.deepEqual(run(), ['removed', 'conflict']);
  assert.ok(fs.lstatSync(previousSkill).isSymbolicLink());
  fs.unlinkSync(skill.path);
  fs.writeFileSync(skill.path, 'Keep this file');
  assert.deepEqual(run(), ['missing', 'conflict']);
  assert.equal(fs.readFileSync(skill.path, 'utf8'), 'Keep this file');
  fs.unlinkSync(skill.path);
  fs.mkdirSync(skill.path);
  fs.writeFileSync(path.join(skill.path, 'SKILL.md'), 'My own skill');
  fs.symlinkSync(path.join(home, 'lost', 'bin', 'vmono.mjs'), cli.path);
  assert.deepEqual(run(), ['conflict', 'conflict']);
  assert.ok(fs.lstatSync(cli.path).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(skill.path, 'SKILL.md'), 'utf8'), 'My own skill');
});

test('uninstall leaves a link alone if it changes after ownership is read', (t) => {
  const { home, install } = fixture(t);
  const { cli, skill } = install();
  fs.unlinkSync(skill.path);
  const manifest = fileURLToPath(new URL('../orca-plugin.json', import.meta.url));
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    const content = read(file, ...args);
    if (file === manifest) {
      fs.unlinkSync(cli.path);
      fs.symlinkSync('replacement', cli.path);
    }
    return content;
  });
  assert.equal(userUninstall({ home, kind: 'cli' }).cli.status, 'conflict');
  assert.equal(fs.readlinkSync(cli.path), 'replacement');
});
