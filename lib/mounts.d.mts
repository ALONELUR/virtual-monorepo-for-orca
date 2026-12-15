import type { MountChange, WorkspaceState } from '../src/protocol';
export function changeMount(dir: string, change: MountChange, expectedRoot: string): Promise<WorkspaceState>;
