import { assert, mockHost, mount, test } from 'orca/testing';
import * as panel from './panel';
import type { View } from './protocol';

test('shows workspace Git opt-in toggle and mounted swarmable sub-repos across all 4 tabs', async () => {
  let enabled = false;
  let git = false;
  let dynamic = false;
  const edits: unknown[] = [];
  const roots: string[] = [];
  const makeView = (): View => ({
    online: true,
    mode: 'embedded',
    updated: Date.now(),
    workspace: {
      path: '/tmp/demo-ws',
      displayName: 'demo-ws',
      isGitRepo: git,
      branch: 'main',
      sha: 'abcdef123456',
      dirty: false,
      isSwarmWorkspace: enabled,
      hasSwarmDir: enabled,
      swarmDir: enabled ? '/tmp/demo-ws/multi-repo-swarm' : null,
      staticSource: 'repos.json',
      dynamicSource: dynamic ? 'data/release.json' : null,
      gitChanges: enabled ? ['?? multi-repo-swarm/repos.json'] : [],
      ignoredPaths: [],
      errors: [],
      declarations: enabled ? [{ name: 'api-svc', path: '', access: 'write' }] : [],
      configSummary: {
        name: 'demo',
        file: 'config.json',
        reposFrom: null,
        observers: ['deploy'],
        aliases: 2,
        docs: true,
        skillsDirs: 1,
        maps: [],
      },
      level: enabled ? 'main' : null,
      reposDir: '/tmp/demo-ws/repos',
      swarmableCount: enabled ? 1 : 0,
      mountedCount: enabled ? 2 : 0,
      repos: enabled
        ? [
            {
              name: 'api-svc',
              path: '/tmp/demo-ws/repos/api-svc',
              mounted: true,
              access: 'write',
              swarmable: true,
              branch: 'feat/demo',
              sha: '1234567890',
              dirty: false,
            },
            {
              name: 'contracts',
              path: '/tmp/demo-ws/repos/contracts',
              mounted: true,
              access: 'read-only',
              swarmable: false,
              reason: 'read-only',
              branch: 'main',
              sha: 'fedcba9876',
              dirty: false,
            },
            {
              name: 'web-ui',
              path: '/tmp/demo-ws/repos/web-ui',
              mounted: false,
              access: 'write',
              swarmable: false,
              reason: 'not-mounted',
              branch: null,
              sha: null,
              dirty: null,
              devBranch: 'feat/demo',
            },
          ]
        : [],
    },
    agents: [{ agent: 'codex', state: 'working', title: 'API worker' }],
    snapshot: {
      seq: 3,
      leases: [{ resource: 'staging/lane-a', owner: 'J12345678', expires: Date.now() + 60000 }],
      jobs: [
        {
          id: 'J12345678',
          state: 'held',
          actor: 'sess-1',
          cwd: '/tmp/demo-ws',
          goal: 'Verify UTF-8 report rendering and staging checkout',
          target: 'staging/lane-a',
          warnings: ['Prior receipt unconfirmed'],
        },
      ],
      reports: [
        {
          seq: 2,
          job: 'J12345678',
          actor: 'sess-1',
          run: '',
          kind: 'result',
          summary: '\u5217\u8868\u6b63\u5e38',
          extra: '{"missing":["browser-build"]}',
          late: true,
        },
      ],
      modules: [
        {
          module: 'web-ui',
          type: 'web',
          task: 'staging-job',
          status: 'succeeded',
          commit: 'abcdef123456',
          lane: 'staging/lane-a',
          missing: '["browser-build"]',
        },
      ],
      timeline: [
        {
          seq: 3,
          at: Date.now(),
          kind: 'report',
          actor: 'sess-1',
          detail: '\u5217\u8868\u6b63\u5e38',
          possible: 'Inferred · J123456',
          late: true,
        },
      ],
    },
  });

  const host = mockHost({
    requests: {
      'swarm.snapshot': () => makeView(),
      'swarm.workspace.init': () => {
        enabled = true;
        return makeView();
      },
      'swarm.repo.edit': ({ root, change }) => {
        edits.push(change);
        roots.push(root);
        return makeView();
      },
    },
  });

  const view = await mount(panel, { host });
  assert.ok(view.find({ text: 'Regular Workspace' }));
  assert.ok(view.find({ text: /must be in a Git repository/ }));
  assert.ok(!view.find({ text: 'Enable Multi-Repo Swarm' }));
  git = true;
  await view.post('swarm.changed', makeView());

  // Opt-in the workspace as a Swarm Workspace Git
  await view.press({ text: 'Enable Multi-Repo Swarm' });
  assert.ok(view.find({ text: /Swarm Workspace · main/ }));
  assert.ok(view.find({ text: 'api-svc' }));
  assert.ok(view.find({ text: 'write' }));
  assert.ok(view.find({ text: 'read-only' }));
  assert.ok(view.find({ text: /\?\? multi-repo-swarm/ }));
  await view.press({ text: 'Add repository' });
  await view.type({ label: 'Repository name' }, 'client');
  await view.type({ label: 'Checkout path (optional)' }, '../client');
  await view.select({ label: 'Access' }, 'read-only');
  await view.press({ text: 'Save' });
  await view.press({ text: 'Edit' });
  await view.type({ label: 'Repository name' }, 'api-v2', { replace: true });
  await view.press({ text: 'Save' });
  await view.press({ text: 'Make read-only' });
  await view.press({ text: 'Remove' });
  assert.deepEqual(JSON.parse(JSON.stringify(edits)), [
    { action: 'add', name: 'client', repoPath: '../client', access: 'read-only' },
    { action: 'edit', name: 'api-v2', previousName: 'api-svc', repoPath: '', access: 'write' },
    { action: 'access', name: 'api-svc', access: 'read-only' },
    { action: 'remove', name: 'api-svc' },
  ]);
  assert.ok(roots.every((r) => r === '/tmp/demo-ws'));
  dynamic = true;
  await view.post('swarm.changed', makeView());
  assert.ok(view.find({ text: /data\/release.json/ }));
  assert.ok(!view.find({ text: 'Remove' }));
  await view.press({ text: 'Edit static fallback' });
  assert.ok(view.find({ text: 'Remove' }));
  assert.ok(view.find({ text: 'Not mounted' }));
  assert.ok(view.find({ text: /\u5217\u8868\u6b63\u5e38/ }));

  await view.press({ text: 'Swarm' });
  assert.ok(view.find({ text: /API worker/ }));
  assert.ok(view.find({ text: /Prior receipt unconfirmed/ }));

  await view.press({ text: 'Lanes' });
  assert.ok(view.find({ text: /staging\/lane-a/ }));
  assert.ok(view.find({ text: /browser-build/ }));

  await view.press({ text: 'Timeline' });
  assert.ok(view.find({ text: /late/ }));

  assert.deepEqual(view.errors, []);
  await view.unmount();
});
