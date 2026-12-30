import type { Installation, UserInstall, UserInstallKind, UserUninstall } from '../src/protocol';
export function userInstall(options?: { write?: boolean; writeSkill?: boolean }): UserInstall;
export function userUninstall(options: { kind: UserInstallKind | 'both' }): UserUninstall;
export function repoSkill(root: string): Promise<Installation>;
export function installSkill(dir: string, expectedRoot: string): Promise<Installation>;
