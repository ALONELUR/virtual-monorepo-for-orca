#!/usr/bin/env node
import { cli } from '../lib/cli.mjs';

try {
  await cli(process.argv.slice(2));
} catch (error) {
  if (process.argv.includes('--json'))
    console.error(JSON.stringify({ error: error.message, ...error.details }));
  else console.error('vmono: ' + error.message, error.details || '');
  process.exitCode = 1;
}
