export type Access = 'read-only' | 'write';
export type Language = 'en' | 'zh';
export type Declaration = { name: string; path: string; access: Access; sourceRepo?: string; baseBranch?: string };
export type RepoEdit = {
  action: 'add' | 'edit' | 'remove' | 'access' | 'toggle';
  name: string;
  previousName?: string;
  repoPath?: string;
  access?: Access;
};

export type MountChange = { action: 'mount' | 'unmount' | 'access'; name: string; access?: Access };
export type Installation = {
  status: 'missing' | 'installed' | 'outdated' | 'error' | 'conflict';
  path: string;
  ignored?: boolean;
  code?: string;
};
export type UserInstall = { skill: Installation; cli: Installation };
export type RepoEntry = {
  localMount?: boolean;
  name: string;
  path: string;
  mounted: boolean;
  access: 'write' | 'read-only';
  swarmable: boolean;
  reason?: string | null;
  branch: string | null;
  sha: string | null;
  dirty: boolean | null;
  sourceRepo?: string | null;
  baseBranch?: string | null;
  devBranch?: string | null;
};

export type WorkspaceState = {
  path: string;
  displayName: string;
  isGitRepo: boolean;
  branch: string | null;
  sha: string | null;
  dirty: boolean | null;
  isSwarmWorkspace: boolean;
  hasSwarmDir: boolean;
  swarmDir: string | null;
  staticSource: string;
  dynamicSource: string | null;
  gitChanges: string[] | null;
  ignoredPaths: string[];
  errors: string[];
  declarations: Declaration[];
  configSummary: {
    name: string | null;
    file: string | null;
    reposFrom: string | null;
    observers: string[];
    skillsDirs: number;
    maps: string[];
    aliases: number;
    docs: boolean;
  };
  level: 'main' | 'release' | 'task' | 'subtask' | 'workspace' | null;
  release?: string | null;
  task?: string | null;
  subtask?: string | null;
  reposDir: string;
  repos: RepoEntry[];
  swarmableCount: number;
  mountedCount: number;
};

export type Snapshot = {
  seq: number;
  jobs: {
    id: string;
    goal: string;
    extra?: string;
    actor: string;
    state: string;
    target: string;
    cwd: string;
    warnings: string[];
    retryOf?: string;
  }[];
  leases: { resource: string; owner: string; expires: number }[];
  reports: {
    seq: number;
    job?: string;
    actor: string;
    run: string;
    kind: string;
    summary: string;
    extra: string;
    late: boolean;
  }[];
  modules: {
    module: string;
    type?: string;
    deployed?: string;
    gateCommit?: string;
    run?: string;
    task: string;
    status: string;
    commit: string;
    lane: string;
    missing: string;
  }[];
  timeline: {
    seq: number;
    at: number;
    kind: string;
    job?: string;
    actor: string;
    detail: string;
    possible: string;
    late: boolean;
  }[];
};

export type View = {
  installs?: UserInstall & { repo?: Installation; auto: boolean };
  language: Language;
  online: boolean;
  mode: 'embedded' | 'client' | 'offline';
  updated: number;
  workspace?: WorkspaceState | null;
  snapshot?: Snapshot;
  agents: { agent: string; state: string; title?: string | null }[];
};

declare module 'orca' {
  interface PluginRequests {
    'swarm.snapshot': { output: View };
    'swarm.workspace.init': { input: { root: string }; output: View };
    'swarm.skill.install': { input: { root: string }; output: View };
    'swarm.mount': { input: { root: string; change: MountChange }; output: View };
    'swarm.repo.edit': { input: { root: string; change: RepoEdit }; output: View };
  }
  interface PluginPanelEvents {
    'swarm.changed': View;
  }
}
