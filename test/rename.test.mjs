import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bin } from './fixture.mjs';

const legacyId = 'virtual-monorepo-orchestration';

function isolatedHome(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-rename-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const configDir = path.join(home, 'config');
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: configDir,
    XDG_CONFIG_HOME: configDir,
    VMONO_HOME: path.join(home, 'state'),
  };
  return { home, env };
}

for (const live of [true, false]) {
  test(`installation preserves a ${live ? 'live' : 'broken'} legacy short alias`, (t) => {
    const { home, env } = isolatedHome(t);
    const legacy = path.join(home, 'legacy-plugin');
    const target = path.join(legacy, 'bin', legacyId + '.mjs');
    const binDir = path.join(home, '.local/bin');
    const alias = path.join(binDir, 'vmo');
    const legacyLong = path.join(binDir, legacyId);
    const legacySkill = path.join(home, '.agents/skills', legacyId);

    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(legacySkill, { recursive: true });
    fs.writeFileSync(path.join(legacySkill, 'SKILL.md'), 'legacy Skill');
    fs.symlinkSync(target, alias);
    fs.symlinkSync(target, legacyLong);
    if (live) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, '#!/usr/bin/env node\n', { mode: 0o755 });
      fs.writeFileSync(path.join(legacy, 'orca-plugin.json'), JSON.stringify({ id: legacyId }));
    }

    const install = (...args) =>
      JSON.parse(
        execFileSync(process.execPath, [bin, 'install-cli', '--json', ...args], { env, encoding: 'utf8' })
      );
    assert.equal(install('--check').cli.status, 'missing');
    const result = install();
    assert.equal(result.cli.status, 'installed');
    assert.equal(result.skill.status, 'installed');
    assert.equal(result.cli.path, path.join(binDir, 'vmono'));
    assert.equal(result.skill.path, path.join(home, '.agents/skills/vmono'));
    assert.deepEqual(fs.readdirSync(binDir).sort(), [legacyId, 'vmo', 'vmono'].sort());
    assert.match(fs.readFileSync(path.join(result.skill.path, 'SKILL.md'), 'utf8'), /^name: vmono$/m);
    assert.match(
      execFileSync(process.execPath, [result.cli.path, '--help'], { env, encoding: 'utf8' }),
      /^Virtual Monorepo · vmono/m
    );
    assert.equal(fs.readlinkSync(alias), target);
    assert.equal(fs.readlinkSync(legacyLong), target);
    assert.equal(fs.readFileSync(path.join(legacySkill, 'SKILL.md'), 'utf8'), 'legacy Skill');
  });
}

test('default SQLite storage uses the new plugin ID and respects an explicit override', (t) => {
  const { home, env } = isolatedHome(t);
  const data = process.platform === 'darwin' ? path.join(home, 'Library/Application Support') : env.APPDATA;
  const plugins = path.join(data, 'orca/plugins-data');
  const old = path.join(plugins, legacyId, 'vmo-v3.db');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, 'legacy state');

  const db = new URL('../lib/db.mjs', import.meta.url).href;
  const query = `import { db, home } from ${JSON.stringify(db)}; db().close(); console.log(home());`;
  const location = (env) =>
    execFileSync(process.execPath, ['--input-type=module', '--eval', query], {
      env,
      encoding: 'utf8',
    }).trim();
  const { VMONO_HOME: override, ...defaultEnv } = env;
  const current = path.join(plugins, 'virtual-monorepo');
  assert.equal(location(defaultEnv), current);
  assert.equal(location(env), override);
  assert.ok(fs.existsSync(path.join(current, 'vmono.db')));
  assert.ok(fs.existsSync(path.join(override, 'vmono.db')));
  assert.equal(fs.readFileSync(old, 'utf8'), 'legacy state');
});
