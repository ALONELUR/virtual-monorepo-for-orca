import type { Access } from '../src/protocol';

export type Assignment = {
  name: string;
  parent: string;
  child: string | null;
  runId: string | null;
  taskId: string | null;
  dispatchId: string | null;
  write: string[];
  read: string[];
  state: string;
};
export type PR = {
  id: number;
  name: string;
  child: string;
  parent: string;
  dispatchId: string | null;
  state: string;
  rejection: string | null;
};
export type Mount = { name: string; path: string; access: Access; branch: string | null; base: string; src: string };
export type Runtime = { expected: boolean; assignments: Assignment[]; prs: PR[]; mounts: Mount[]; assignment: Assignment | null };
export function runtime(root: string): Promise<Runtime>;
export function bind(root: string, ids: { runId?: string; taskId: string; dispatchId: string }): Promise<void>;
export function removed(root: string): Promise<void>;
