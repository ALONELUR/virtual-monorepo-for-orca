import type { MountChange, WorkspaceState } from '../src/protocol';
export function changeMount(
  dir: string,
  change: MountChange & { source?: string; from?: string; branch?: string; base?: string; force?: boolean },
  expectedRoot?: string
): Promise<WorkspaceState>;
