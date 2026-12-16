import type { Runtime } from '../lib/runtime.mjs';
export type Access = 'read-only' | 'write';
export type Language = 'en' | 'zh';
export type Declaration = {
  name: string;
  path: string;
  access: Access;
  sourceRepo?: string;
  baseBranch?: string;
};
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
export type UserInstall = { skill: Installation; cli: Installation; alias: Installation };
export type RepoEntry = {
  localMount?: boolean;
  name: string;
  path: string;
  mounted: boolean;
  access: 'write' | 'read-only';
  writable: boolean;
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
  isVmoWorkspace: boolean;
  hasVmoDir: boolean;
  vmoDir: string | null;
  staticSource: string;
  gitChanges: string[] | null;
  ignoredPaths: string[];
  errors: string[];
  declarations: Declaration[];
  configSummary: {
    name: string | null;
    file: string | null;
    skillsDirs: number;
    maps: string[];
    docs: boolean;
  };
  reposDir: string;
  repos: RepoEntry[];
  writableCount: number;
  mountedCount: number;
};

export type View = {
  installs?: UserInstall & { repo?: Installation; auto: boolean };
  language: Language;
  updated: number;
  workspace?: WorkspaceState | null;
  runtime?: Runtime;
  workspaces: { name: string; path: string }[];
  agents: { agent: string; state: string; title?: string | null }[];
};

declare module 'orca' {
  interface PluginRequests {
    'vmo.snapshot': { output: View };
    'vmo.workspace.init': { input: { root: string }; output: View };
    'vmo.skill.install': { input: { root: string }; output: View };
    'vmo.mount': { input: { root: string; change: MountChange }; output: View };
    'vmo.repo.edit': { input: { root: string; change: RepoEdit }; output: View };
  }
  interface PluginPanelEvents {
    'vmo.changed': View;
  }
}
