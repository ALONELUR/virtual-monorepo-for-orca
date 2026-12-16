import type { MountChange, WorkspaceState } from '../src/protocol';
export function changeMount(
  dir: string,
  change: MountChange & { source?: string; branch?: string; base?: string; force?: boolean },
  expectedRoot?: string,
  internal?: boolean
): Promise<WorkspaceState>;
