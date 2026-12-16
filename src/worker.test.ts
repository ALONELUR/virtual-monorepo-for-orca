import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';
import { registerHooks } from './hooks';
import type { Runtime } from '../lib/runtime.mjs';

test('scopes launch, dispatch and read-only checks to the target local workspace', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vmo-worker-'));
  const sandbox = fs.realpathSync(temp);
  const root = path.join(sandbox, 'child');
  const other = path.join(sandbox, 'ordinary');
  const types = path.join(root, 'repos/types');
  const apiRepo = path.join(root, 'repos/api');
  for (const dir of [
    other,
    path.join(root, '.git'),
    path.join(root, 'virtual-monorepo'),
    path.join(types, '.git'),
    path.join(apiRepo, '.git'),
  ])
    fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(types, path.join(root, 'linked-types'));
  const state: Runtime = {
    expected: false,
    prs: [],
    assignments: [],
    assignment: {
      name: 'job',
      parent: sandbox,
      child: root,
      state: 'ready',
      write: ['api'],
      read: ['types'],
      runId: null,
      taskId: null,
      dispatchId: null,
    },
    mounts: [
      { name: 'api', path: apiRepo, access: 'write', branch: 'feature/one', base: 'a', src: apiRepo },
      { name: 'types', path: types, access: 'read-only', branch: null, base: 'b', src: types },
    ],
  };
  const bindings: unknown[] = [];
  const removals: string[] = [];
  const host = mockHost();
  host.respond('workspace.list', {
    workspaces: [root, other].map((p, i) => ({
      id: 'ws' + i,
      kind: 'worktree',
      name: path.basename(p),
      path: p,
      branch: 'work',
      hostId: 'local',
    })),
    truncated: false,
  });
  host.respond('workspace.readContext', {
    workspaceId: 'ws1',
    displayName: 'ordinary',
    branch: 'work',
    terminals: [{ id: 'other' }],
  });
  host.respond('terminal.list', { terminals: [{ id: 'restored' }], truncated: false });
  const worker = await mountWorker(
    {
      default(api) {
        registerHooks(
          api,
          async () => ({
            async runtime(dir) {
              assert.equal(dir, root);
              return state;
            },
            async bind(dir, ids) {
              bindings.push([dir, ids]);
            },
            async removed(dir) {
              removals.push(dir);
            },
          }),
          () => {}
        );
      },
    },
    { host }
  );
  const prompt = (terminalId: string, text: string) =>
    worker.hooks.fire('agent.prompt.before', {
      agent: 'claude',
      terminalId,
      prompt: text,
      inputKind: 'orchestration',
    });
  try {
    const launch = {
      agent: 'claude',
      workspaceId: 'project::' + root,
      workspaceKind: 'worktree' as const,
      terminalId: 'child-term',
      command: 'claude',
      env: { PATH: '/usr/bin', KEEP: 'one' },
    };
    const started = await worker.hooks.fire('agent.launch.before', launch);
    assert.equal(started.kind, 'continue');
    if (started.kind === 'continue') {
      assert.equal(started.event.env.KEEP, 'one');
      assert.equal(started.event.env.VMO_WORKSPACE_ROOT, root);
      assert.equal(started.event.env.VMO_WRITE_REPOS, '["api"]');
      assert.equal(started.event.env.VMO_READONLY_REPOS, '["types"]');
      assert.ok(started.event.env.PATH.endsWith(path.delimiter + '/usr/bin'));
    }
    const ordinary = await prompt('other', 'ordinary task');
    assert.ok(ordinary.kind === 'continue' && ordinary.event.prompt === 'ordinary task');
    assert.equal((await prompt('child-term', 'missing IDs')).kind, 'deny');
    const ready = await prompt('restored', 'Task ID: T1\nDispatch ID: D1\nVMO_RUN=R1');
    assert.ok(ready.kind === 'continue' && ready.event.prompt.includes('read-only types ' + types));
    assert.deepEqual(JSON.parse(JSON.stringify(bindings)), [
      [root, { runId: 'R1', taskId: 'T1', dispatchId: 'D1' }],
    ]);
    const save = (file: string) =>
      worker.hooks.fire('editor.save.before', { workspaceId: 'ws0', path: file, text: 'a' });
    assert.equal((await save('linked-types/new-file')).kind, 'deny');
    assert.equal((await save(path.join(apiRepo, 'foo'))).kind, 'continue');
    const edit = (tool: string, input: string | { file_path: string }) =>
      worker.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: 'ws0', tool, input });
    assert.equal((await edit('Edit', { file_path: path.join(types, 'a') })).kind, 'deny');
    assert.equal((await edit('Read', { file_path: path.join(types, 'a') })).kind, 'continue');
    assert.equal((await edit('apply_patch', '*** Add File: repos/types/new')).kind, 'deny');
    state.mounts = state.mounts.filter((m) => m.name !== 'types');
    assert.equal((await prompt('child-term', 'VMO_TASK=T2 VMO_DISPATCH=D2')).kind, 'deny');
    state.assignment = null;
    state.expected = true;
    assert.equal((await prompt('child-term', 'VMO_TASK=T2 VMO_DISPATCH=D2')).kind, 'deny');
    state.expected = false;
    const unassigned = await prompt('child-term', 'status');
    assert.ok(unassigned.kind === 'continue' && unassigned.event.prompt === 'status');
    await worker.emit('workspace.removed', { workspaceId: 'ws0', kind: 'worktree', path: root });
    assert.deepEqual(removals, [root]);
    assert.deepEqual(worker.refusals, []);
    assert.deepEqual(worker.logs, []);
  } finally {
    await worker.deactivate();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
