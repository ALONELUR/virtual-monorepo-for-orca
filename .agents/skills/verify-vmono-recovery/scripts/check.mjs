#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixture } from '../../../../test/fixture.mjs';
import { loadCopy, explore } from './explore.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const mode = process.argv[2] ?? 'check';
if (process.argv.length > 3 || !['check', 'matrix', 'mutant'].includes(mode)) {
  console.error('Usage: check.mjs [check|matrix|mutant]');
  process.exit(2);
}
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const sync = JSON.parse(fs.readFileSync(new URL('../sync.json', import.meta.url)));
const scoped = Object.keys(sync.files);
const fingerprints = () => Object.fromEntries(scoped.map(file => [file,
  createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
const evidence = path.join(root, '.orca/verify-vmono-recovery');
fs.mkdirSync(evidence, { recursive: true });
const out = fs.mkdtempSync(path.join(evidence, mode + '-'));
const report = { mode, revision: git('rev-parse', 'HEAD'), node: process.version,
  git: git('--version'), sqlite: process.versions.sqlite, files: fingerprints(), cases: [] };
report.syncBase = sync.base;
report.review = scoped.filter(file => report.files[file] !== sync.files[file]);
if (report.review.length) console.error('Recheck code coverage:', report.review);
console.log('Evidence', out);
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vmono-proof-')));
report.scratch = scratch;
const date = '2026-01-01T00:00:00Z';
for (const key of Object.keys(process.env)) if (key !== 'PATH') delete process.env[key];
Object.assign(process.env, {
  HOME: scratch, TMPDIR: scratch, VMONO_HOME: scratch, GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
});
try {
  for (const mask of mode === 'matrix' ? ['11', '10', '01'] : ['11']) {
    const stats = { mask, states: [], edges: [] };
    report.cases.push(stats);
    let cleanup;
    const f = fixture({ after: fn => { cleanup = fn; } });
    Object.assign(process.env, f.env);
    const api = await loadCopy(root, f.dir, mode === 'mutant');
    try {
      await explore(api, f, mask, stats);
      console.log(mask, 'states', stats.states.length, 'actions', stats.edges.length,
        'cuts', stats.edges.reduce((n, e) => n + e.cuts.length, 0));
    } finally {
      api.db().close();
      cleanup();
    }
  }
  if (mode === 'mutant') throw new Error('Mutation survived');
  report.status = report.review.length ? 'REVIEW' : 'PASS';
  if (report.review.length) process.exitCode = 2;
} catch (e) {
  report.status = e.counterexample ? 'COUNTEREXAMPLE' : 'ERROR';
  report.error = e.stack;
  report.counterexample = e.counterexample;
  console.error(e.stack, e.counterexample ?? '');
  process.exitCode = e.counterexample ? 1 : 2;
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
  report.cleaned = !fs.existsSync(scratch);
  if (!report.cleaned || JSON.stringify(report.files) !== JSON.stringify(fingerprints())) {
    report.status = 'ERROR';
    process.exitCode = 2;
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report.status, 'cleaned', report.cleaned);
}
