import type { RepoEdit, WorkspaceState } from '../src/protocol';

export type WorkspaceInspection = WorkspaceState & {
  config: {
    verifyCommand: string | null;
  };
};

export function inspectWorkspace(
  targetDir: string,
  opts?: { displayName?: string; repoNames?: ReadonlySet<string>; includeContext?: boolean }
): Promise<WorkspaceInspection | null>;
export function workspaceState(ws: WorkspaceInspection | null): WorkspaceState | null;
export function editWorkspace(
  targetDir: string,
  change: RepoEdit | { action: 'init'; name?: string },
  expectedRoot: string
): Promise<WorkspaceState>;
