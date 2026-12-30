import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

export function install({ dir, src, root, bin, cli, read, write, record }) {
  const command = join(dir, '.local/bin/vmono');
  const skill = join(dir, '.agents/skills/vmono');
  const copy = '.agents/skills/vmono/SKILL.md';
  const links = () => {
    const target = file => fs.lstatSync(file, { throwIfNoEntry: false }) ? fs.readlinkSync(file) : null;
    const paths = [target(command), target(skill)];
    record({ links: paths });
    return paths;
  };
  cli(src, 'install-skill');
  const original = read(src, copy);
  const both = [bin, join(root, 'skills/vmono')];
  cli(dir, 'install-cli');
  assert.deepEqual(links(), both);
  cli(dir, 'uninstall-cli', '--check');
  assert.deepEqual(links(), both);
  cli(dir, 'uninstall-cli', '--skill-only');
  assert.deepEqual(links(), [bin, null]);
  cli(dir, 'install-cli');
  cli(dir, 'uninstall-cli', '--cli-only');
  assert.deepEqual(links(), [null, both[1]]);
  cli(dir, 'install-cli');
  for (let i = 0; i < 2; i++) {
    const result = cli(dir, 'uninstall-cli');
    assert.equal(result.cli.status, i ? 'missing' : 'removed');
    assert.equal(result.skill.status, i ? 'missing' : 'removed');
    assert.deepEqual(links(), [null, null]);
  }

  write(dir, '.local/bin/vmono', 'user command');
  const other = join(dir, 'another-skill');
  fs.symlinkSync(other, skill, 'dir');
  const result = cli(dir, 'uninstall-cli');
  assert.equal(result.cli.status, 'conflict');
  assert.equal(result.skill.status, 'conflict');
  assert.equal(read(dir, '.local/bin/vmono'), 'user command');
  assert.equal(fs.readlinkSync(skill), other);
  assert.equal(read(src, copy), original);
}
