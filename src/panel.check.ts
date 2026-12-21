import { defineCheck, type CheckScenario } from 'orca/testing';
import type { View } from './protocol';

const examples = {
  fresh: { requests: { 'vmono.snapshot': () => ({ language: 'en', updated: 0, workspaces: [] }) } },
  catalog: {
    requests: {
      'vmono.snapshot': () => ({
        language: 'en',
        installs: {
          auto: true,
          skill: { status: 'installed', path: '/tmp/skill' },
          cli: { status: 'installed', path: '/tmp/.local/bin/vmono' },
          repo: { status: 'missing', path: '/tmp/repo-skill' },
        },
        updated: Date.now(),
        workspaces: [],
        workspace: {
          path: '/tmp/checkout',
          displayName: 'Checkout',
          isGitRepo: true,
          branch: 'main',
          sha: '8a8a8a8319',
          dirty: false,
          isVmonoWorkspace: true,
          hasVmonoDir: true,
          vmonoDir: '/tmp/checkout/.vmono',
          staticSource: 'repos.json',
          gitChanges: [],
          ignoredPaths: [],
          errors: [],
          declarations: Array.from({ length: 76 }, (_, i) => ({
            name:
              ['web-client', 'backend-api', 'shared-schema', 'infrastructure_resource_capacity_controller'][
                i
              ] || 'component-' + i,
            description:
              i === 3
                ? 'Manage resource allocation, capacity limits and reservations across all environments.'
                : 'Checkout component ' + i,
            path: '',
            sourceRepo: 'example/' + (['web-client', 'backend-api', 'shared-schema'][i] || 'component-' + i),
            baseBranch: 'main',
          })),
          configSummary: {
            name: 'Checkout',
            file: 'config.json',
          },
          reposDir: '/tmp/checkout/repos',
          mountedCount: 0,
          repos: [],
        },
      }),
    },
  },
  populated: {
    requests: {
      'vmono.snapshot': () => ({
        language: 'zh' as const,
        installs: {
          auto: true,
          skill: { status: 'installed', path: '/tmp/skill' },
          cli: { status: 'installed', path: '/tmp/.local/bin/vmono' },
          repo: { status: 'missing', path: '/tmp/repo-skill' },
        },
        updated: Date.now(),
        workspace: {
          path: '/tmp/workspace-rel-1',
          displayName: 'rel-1',
          isGitRepo: true,
          branch: 'run/checkout',
          sha: 'abcdef123456',
          dirty: false,
          isVmonoWorkspace: true,
          hasVmonoDir: true,
          vmonoDir: '/tmp/workspace-rel-1/.vmono',
          staticSource: 'repos.json',
          gitChanges: [' M .vmono/repos.json'],
          ignoredPaths: [],
          errors: [],
          declarations: [{ name: 'backend-api', description: '结算接口服务', path: '' }],
          configSummary: {
            name: 'Demo',
            file: 'config.json',
          },
          reposDir: '/tmp/workspace-rel-1/repos',
          mountedCount: 3,
          repos: [
            {
              name: 'backend-api',
              path: '/tmp/workspace-rel-1/repos/backend-api',
              mounted: true,
              branch: 'vmono/rel-1',
              sha: '1111aaaa2222',
              dirty: false,
            },
            {
              name: 'web-client',
              path: '/tmp/workspace-rel-1/repos/web-client',
              mounted: true,
              branch: 'vmono/rel-1',
              sha: '3333bbbb4444',
              dirty: true,
            },
            {
              name: 'shared-schema',
              path: '/tmp/workspace-rel-1/repos/shared-schema',
              mounted: true,
              branch: 'main',
              sha: '5555cccc6666',
              dirty: false,
            },
            {
              name: 'worker-svc',
              path: '/tmp/workspace-rel-1/repos/worker-svc',
              mounted: false,
              reason: 'not-mounted',
              branch: null,
              sha: null,
              dirty: null,
              devBranch: 'vmono/rel-1',
            },
          ],
        },
        workspaces: [],
        prs: [
          {
            id: 12,
            summary: '同步接口与客户端',
            state: 'open',
            created: Date.now(),
            source: '/tmp/checkout/feature',
            target: '/tmp/workspace-rel-1',
            previousPr: 10,
            origin: { dispatchId: 'ctx_demo' },
            slices: ['.', 'backend-api', 'web-client'].map((name) => ({
              name,
              branch: 'feature',
              base: '1111111',
              head: '2222222',
            })),
          },
        ],
        runtime: {
          mounts: [],
        },
      }),
    },
  },
} satisfies Record<string, CheckScenario>;

const worktrees: NonNullable<View['worktrees']> = [
  {
    name: 'Checkout',
    path: '/tmp/checkout',
    branch: 'main',
    current: false,
    primary: true,
    mountedCount: 0,
  },
  {
    name: 'Release checkout',
    path: '/tmp/workspace-rel-1',
    branch: 'run/checkout',
    current: true,
    primary: false,
    mountedCount: 3,
  },
  {
    name: 'Shared checkout schema review',
    path: '/tmp/orca/workspaces/checkout/shared-checkout-schema-review',
    branch: 'feature/reconcile-checkout-schema',
    current: false,
    primary: false,
    mountedCount: 1,
  },
];

const worktreeTab = { plugin: { 'navigation-tab': 'Worktree' } };

export default defineCheck({
  ...examples,
  worktrees: {
    persisted: worktreeTab,
    requests: { 'vmono.snapshot': () => ({ ...examples.populated.requests['vmono.snapshot'](), worktrees }) },
  },
  'worktrees-en': {
    theme: 'light',
    persisted: worktreeTab,
    requests: {
      'vmono.snapshot': () => ({ ...examples.populated.requests['vmono.snapshot'](), language: 'en', worktrees }),
    },
  },
  'worktrees-empty': {
    persisted: worktreeTab,
    requests: {
      'vmono.snapshot': () => ({ ...examples.catalog.requests['vmono.snapshot'](), worktrees: [] }),
    },
  },
});
