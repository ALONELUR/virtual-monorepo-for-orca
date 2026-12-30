import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { mockHost, mountWorker } from 'orca/testing';
import * as plugin from './worker';
import { fixture } from '../test/fixture.mjs';

test('terminal dispatch preserves the original prompt without binding an identity or creating a PR', async (t) => {
  const { env, command, parent, worker, repo, save } = fixture(t);
  const root = worker('handoff');
  const identity = [
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_COMMITTER_NAME',
    'GIT_COMMITTER_EMAIL',
  ] as const;
  const previous = identity.map((key) => process.env[key]);
  for (const key of identity) process.env[key] = env[key];
  t.after(() =>
    identity.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    })
  );
  const before = process.env.VMONO_HOME;
  process.env.VMONO_HOME = env.VMONO_HOME;
  t.after(() => {
    if (before === undefined) delete process.env.VMONO_HOME;
    else process.env.VMONO_HOME = before;
  });
  const host = mockHost({ settings: { autoInstallSkill: false } });
  host.respond('workspace.list', {
    workspaces: [
      { id: 'parent', path: parent, kind: 'worktree', branch: 'run', name: 'parent', hostId: 'local' },
      { id: 'child', path: root, kind: 'worktree', branch: 'task/handoff', name: 'handoff', hostId: 'local' },
    ],
    truncated: false,
  });
  host.respond('workspace.readContext', {
    workspaceId: 'child',
    branch: 'task/handoff',
    displayName: 'handoff',
    terminals: [{ id: 'test-term' }],
  });
  // Deliver the event even with the hook removed from the manifest to check the worker independently.
  const active = await mountWorker(plugin, { host, hooks: ['agent.launch.before', 'agent.prompt.before'] });
  try {
    const prompt = 'Task ID: task-handoff\nDispatch ID: dispatch-handoff\nRun ID: run-handoff';
    const decision = await active.hooks.fire('agent.prompt.before', {
      agent: 'claude',
      inputKind: 'orchestration',
      terminalId: 'test-term',
      prompt,
    });
    assert.equal(decision.kind, 'continue');
    assert.equal(decision.event.prompt, prompt);
    save(repo(root, 'api'), 'data', 'version');
    assert.throws(() => command(root, 'bind'), /Invalid/);
    const view = await active.request('vmono.snapshot');
    assert.equal(view.prs?.length, 0);
    assert.deepEqual(
      view.runtime!.mounts.map((m) => m.name),
      ['api', 'docs', 'web']
    );
    assert.ok(!('assignment' in view.runtime!));
    await active.request('vmono.pr', { root, action: 'create', target: parent, repos: ['api'], summary: 'IPC' });
    const request = (action: 'diff' | 'preview' | 'merge') =>
      active.request('vmono.pr', { root: parent, id: 1, action });
    await assert.rejects(request('merge'), /Focused repository changed/);
    host.respond('workspace.readContext', {
      workspaceId: 'parent',
      branch: 'run',
      displayName: 'parent',
      terminals: [],
    });
    const instructions = '禁止合入未通过测试的变更。\nCheck compatibility.';
    const saveReview = (text: string, dir = parent) =>
      active.request('vmono.review.save', { root: dir, instructions: text });
    await assert.rejects(saveReview(instructions, root), /Focused repository changed/);
    assert.equal((await saveReview(instructions)).reviewInstructions, instructions);
    assert.equal(command(parent, 'pr', 'show', '1').reviewInstructions, instructions);
    assert.equal(command(root, 'pr', 'show', '1').reviewInstructions, undefined);
    assert.equal((await active.request('vmono.snapshot')).reviewInstructions, instructions);
    await saveReview('Block breaking changes.');
    assert.equal(command(parent, 'pr', 'show', '1').reviewInstructions, 'Block breaking changes.');
    assert.equal(command(parent, 'pr', 'show', '1').state, 'open');
    assert.equal((await saveReview('')).reviewInstructions, '');
    assert.equal(command(parent, 'pr', 'show', '1').reviewInstructions, undefined);
    assert.ok((await request('diff')).files?.some((f) => f.patch.includes('+version')));
    assert.match((await request('preview')).message!, /preview/);
    assert.match((await request('merge')).message!, /merged/);
    const pr = command(parent, 'pr', 'show', '1');
    assert.equal(pr.state, 'merged');
    assert.deepEqual(pr.slices.map((s: { name: string }) => s.name), ['api']);
  } finally {
    await active.deactivate();
  }
});

test('a fresh Orca group can mount via a real sibling and edit both branches', async (t) => {
  const { dir, env, parent, git, repo } = fixture(t);
  const before = process.env.VMONO_HOME;
  process.env.VMONO_HOME = env.VMONO_HOME;
  t.after(() => {
    if (before === undefined) delete process.env.VMONO_HOME;
    else process.env.VMONO_HOME = before;
  });
  const alias = path.join(dir, 'alias');
  fs.symlinkSync(parent, alias);
  const group = path.join(dir, 'group');
  const root = path.join(group, 'team');
  git(parent, 'worktree', 'add', '-b', 'review', root);
  fs.writeFileSync(
    path.join(group, '.orca-task-folder.json'),
    JSON.stringify({
      taskRootPath: group,
      members: [{ kind: 'git', relativePath: 'team', checkoutPath: root }],
    })
  );
  const host = mockHost({ settings: { autoInstallSkill: false } });
  host.respond('workspace.list', {
    workspaces: [
      {
        id: 'a',
        projectId: 'p',
        path: alias,
        kind: 'worktree',
        branch: 'run',
        name: 'Version',
        hostId: 'local',
      },
      {
        id: 'b',
        projectId: 'p',
        path: group,
        kind: 'folder',
        branch: 'review',
        name: 'Group',
        hostId: 'local',
      },
    ],
    truncated: false,
  });
  host.respond('workspace.readContext', {
    workspaceId: 'b',
    branch: 'review',
    displayName: 'Group',
    terminals: [{ id: 'term' }],
  });
  const active = await mountWorker(plugin, { host });
  try {
    const initial = await active.request('vmono.snapshot');
    assert.deepEqual(initial.runtime?.mounts, []);
    const view = await active.request('vmono.mount', {
      root,
      change: { action: 'mount', name: 'docs', from: parent },
    });
    assert.ok(view.workspaces?.some((w) => w.path === parent));
    assert.deepEqual(
      view.runtime?.mounts.map(({ name, path, branch }) => ({ name, path, branch })),
      [{ name: 'docs', path: repo(root, 'docs'), branch: 'vmono/review/docs' }]
    );
    for (const dir of [alias, root]) {
      fs.writeFileSync(path.join(repo(dir, 'docs'), 'seed'), dir);
    }
    for (const dir of [alias, root]) {
      assert.equal(fs.readFileSync(path.join(repo(dir, 'docs'), 'seed'), 'utf8'), dir);
    }
  } finally {
    await active.deactivate();
  }
});
