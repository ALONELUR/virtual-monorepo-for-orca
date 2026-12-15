#!/usr/bin/env node
import { cli } from '../lib/cli.mjs';

try {
  await cli(process.argv.slice(2));
} catch (error) {
  if (process.argv.includes('--json')) console.error(JSON.stringify({ error: error.message }));
  else console.error('multi-repo-swarm: ' + error.message);
  process.exitCode = 1;
}
