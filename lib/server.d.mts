import type { Snapshot } from '../src/protocol';

export function createDaemon(opts?: {
  homeDir?: string;
  leaseSeconds?: number;
  associationWindowSeconds?: number;
  processHeartbeatSeconds?: number;
  getAliases?: () => { pattern: string; template: string; flags?: string }[];
  onChange?: () => void;
}): Promise<{
  homeDir: string;
  socketPath: string;
  snapshot: () => Snapshot;
  close: () => void;
}>;
