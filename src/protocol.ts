import type { Runtime } from '../lib/runtime.mjs';
export type Language = 'en' | 'zh';
export type Declaration = {
  name: string;
  description?: string;
  path: string;
  sourceRepo?: string;
  baseBranch?: string;
};
export type RepoEdit = {
  action: 'add' | 'edit' | 'remove';
  name: string;
  previousName?: string;
  repoPath?: string;
  url?: string;
  base?: string;
};

export type MountChange = { action: 'mount' | 'unmount'; name: string; from?: string; base?: string };
export type Installation = {
  status: 'missing' | 'installed' | 'outdated' | 'error' | 'conflict';
  path: string;
  ignored?: boolean;
  code?: string;
};
export type UserInstall = { skill: Installation; cli: Installation };
export type UserInstallKind = keyof UserInstall;
export type UserUninstall = {
  [K in UserInstallKind]: Omit<Installation, 'status'> & { status: Installation['status'] | 'removed' };
};
export type RepoEntry = {
  localMount?: boolean;
  base?: string;
  name: string;
  path: string;
  mounted: boolean;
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
  isVmonoWorkspace: boolean;
  hasVmonoDir: boolean;
  vmonoDir: string | null;
  staticSource: string;
  gitChanges: string[] | null;
  ignoredPaths: string[];
  errors: string[];
  declarations: Declaration[];
  configSummary: {
    name: string | null;
    file: string | null;
  };
  reposDir: string;
  repos: RepoEntry[];
  mountedCount: number;
};

export type PR = {
  reviewInstructions?: string;
  id: number;
  source: string;
  target: string;
  summary: string;
  state: string;
  created: number;
  origin?: Record<string, string> | null;
  previousPr?: number | null;
  rejection?: { reason: string; repo?: string; files?: string[] } | null;
  results?: { name: string; before: string; after: string }[] | null;
  slices: { name: string; branch: string; parentBranch?: string; base: string; head: string }[];
};
export type ReviewCopy = { root: string; id: number; language: Language };
export type CopyResult = { copied: true } | { copied: false; text: string };
export type Intent = {
  root: string;
  action: 'diff' | 'create' | 'preview' | 'merge' | 'close' | 'reject' | 'resume' | 'abort';
  id?: number;
  target?: string;
  repos?: string[];
  summary?: string;
  reason?: string;
};
export type Review = { message?: string; files?: { name: string; stat: string; patch: string }[] };
export type WorktreeEntry = {
  name: string;
  path: string;
  branch: string | null;
  primary: boolean;
  current: boolean;
  mountedCount: number;
};
export type View = {
  reviewInstructions?: string;
  installs?: UserInstall & { repo?: Installation; auto: boolean };
  language: Language;
  updated: number;
  workspace?: WorkspaceState | null;
  runtime?: Runtime;
  workspaces: { name: string; path: string }[];
  worktrees?: WorktreeEntry[];
  worktreeError?: string;
  prs?: PR[];
  recovery?: { pr: number; phase: string; target: string } | null;
};

declare module 'orca' {
  interface PluginRequests {
    'vmono.snapshot': { output: View };
    'vmono.pr': { input: Intent; output: Review };
    'vmono.review.copy': { input: ReviewCopy; output: CopyResult };
    'vmono.review.save': { input: { root: string; instructions: string }; output: View };
    'vmono.workspace.init': { input: { root: string }; output: View };
    'vmono.skill.install': { input: { root: string; scope: 'global' | 'repo' }; output: View };
    'vmono.installation.remove': { input: { kind: UserInstallKind }; output: View };
    'vmono.mount': { input: { root: string; change: MountChange }; output: View };
    'vmono.repo.edit': { input: { root: string; change: RepoEdit }; output: View };
  }
  interface PluginPanelEvents {
    'vmono.changed': View;
  }
}
