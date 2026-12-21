export type Mount = {
  name: string;
  path: string;
  branch: string | null;
  base: string;
  src: string;
};
export type Runtime = {
  mounts: Mount[];
};
export function runtime(root: string): Promise<Runtime>;
export function removed(root: string): Promise<void>;
