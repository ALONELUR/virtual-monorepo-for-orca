import test from 'node:test';
import assert from 'node:assert/strict';
import { mockHost, mountWorker } from 'orca/testing';
import * as plugin from './worker';
import { fixture } from '../test/fixture.mjs';

test('the real plugin binds a terminal dispatch to a CLI PR using the same database', async (t) => {
  const { env, command, parent, worker, repo, save } = fixture(t);
  const root = worker('handoff', false);
  const before = process.env.VMO_HOME;
  process.env.VMO_HOME = env.VMO_HOME;
  t.after(() => {
    if (before === undefined) delete process.env.VMO_HOME;
    else process.env.VMO_HOME = before;
  });
  const host = mockHost({ settings: { autoInstallSkill: false } });
  host.respond('workspace.list', {
    workspaces: [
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
  host.respond('agents.list', { agents: [] });
  const active = await mountWorker(plugin, { host });
  try {
    const decision = await active.hooks.fire('agent.prompt.before', {
      agent: 'claude',
      inputKind: 'orchestration',
      terminalId: 'test-term',
      prompt: 'Task ID: task-handoff\nDispatch ID: dispatch-handoff\nRun ID: run-handoff',
    });
    assert.equal(decision.kind, 'continue');
    assert.match(decision.event.prompt, /read-only docs/);
    save(repo(root, 'api'), 'data', 'version');
    const pr = command(root, 'pr', 'submit');
    assert.equal(pr.dispatchId, 'dispatch-handoff');
    const view = await active.request('vmo.snapshot');
    assert.equal(view.runtime?.prs[0].id, pr.id);
    assert.equal(view.runtime?.assignment?.runId, 'run-handoff');
    assert.equal(command(parent, 'integrate', 'handoff', '--cleanup').state, 'merged');
  } finally {
    await active.deactivate();
  }
});
