import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './fixture.mjs';
test('Orca group setup selects the configured worktree and rejects ambiguous members', (t) => {
  const { dir, parent, command, git, save } = fixture(t);
  const group = path.join(dir, 'group');
  fs.mkdirSync(group);
  const members = [];
  function addMember(name, branch) {
    const checkoutPath = path.join(group, name);
    git(parent, 'worktree', 'add', '-b', branch, checkoutPath);
    members.push({ kind: 'git', relativePath: name, checkoutPath });
    fs.writeFileSync(
      path.join(group, '.orca-task-folder.json'),
      JSON.stringify({ taskRootPath: group, members })
    );
    return checkoutPath;
  }
  const child = addMember('team', 'group');
  command(group, 'setup');
  assert.equal(command(child, 'status').mountedCount, 0);
  const alias = path.join(dir, 'group-alias');
  fs.symlinkSync(group, alias);
  command(parent, 'setup', '--workspace', alias);
  command(group, 'mount', 'api', '--from', parent);
  assert.equal(command(child, 'status').mountedCount, 1);
  assert.equal(command(alias, 'status').path, child);
  assert.equal(command(group, 'repo', 'list').mountedCount, 1);
  save(child, 'from-group', 'revision');
  const pr = command(alias, 'pr', 'create', '--repo', '.', '--target', parent);
  assert.equal(pr.source, child);
  assert.equal(command(group, 'pr', 'list')[0].id, pr.id);
  command(group, 'pr', 'close', String(pr.id));
  command(group, 'cleanup');
  assert.equal(command(alias, 'status').mountedCount, 0);
  addMember('second', 'sibling');
  for (const action of ['setup', 'status', 'cleanup'])
    assert.throws(() => command(group, action), /one Virtual Monorepo member/);
});
