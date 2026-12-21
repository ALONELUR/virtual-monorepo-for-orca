import type { WorktreeEntry } from '../src/protocol';

type OrcaWorkspace = {
  id: string;
  name: string;
  path: string;
  projectId?: string | null;
  hostId: string | null;
};

export function focusedWorkspacePath(dir: string): string | null;
export function listWorktrees(
  root: string,
  focus: OrcaWorkspace,
  workspaces: OrcaWorkspace[],
  git?: (root: string, ...args: string[]) => Promise<string>
): Promise<WorktreeEntry[]>;
