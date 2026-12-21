import type { Installation, UserInstall } from '../src/protocol';
export function userInstall(options?: { write?: boolean; writeSkill?: boolean }): UserInstall;
export function repoSkill(root: string): Promise<Installation>;
export function installSkill(dir: string, expectedRoot: string): Promise<Installation>;
