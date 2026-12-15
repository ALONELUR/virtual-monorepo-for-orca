// Repo-local context sources runner reading `<repo>/multi-repo-swarm/config.{json,yaml}`.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inspectWorkspace } from './workspace.mjs';

export function listSkills(ws) {
  // The first directory providing a name wins, so a checkout can override shared skills.
  const skills = new Map();
  for (const dir of ws?.config?.sources?.skillsDirs || []) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skillFile = path.join(dir, entry.name, 'SKILL.md');
      if (!skills.has(entry.name) && fs.existsSync(skillFile)) {
        skills.set(entry.name, { name: entry.name, path: skillFile });
      }
    }
  }
  return [...skills.values()];
}

export function listMaps(ws) {
  const maps = {};
  for (const [k, v] of Object.entries(ws?.config?.sources?.maps || {})) {
    maps[k] = { path: v, exists: fs.existsSync(v) };
  }
  return maps;
}

function runDocCommand(cmdSpec, cwd, query) {
  const [exe, ...rawArgs] = cmdSpec;
  const args = rawArgs.map((a) => (query != null ? a.replaceAll('{query}', query) : a));
  return execFileSync(exe, args, { cwd, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 }).trim();
}

export function listDocs(ws) {
  const docs = ws?.config?.sources?.docs;
  if (!docs) return [];
  const outputs = [];
  if (docs.list?.length) {
    try {
      outputs.push({ kind: 'command', output: runDocCommand(docs.list, docs.cwd) });
    } catch (error) {
      outputs.push({ kind: 'error', error: error.message });
    }
  }
  for (const dir of docs.dirs || []) {
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => path.join(dir, f));
    outputs.push({ kind: 'directory', dir, files });
  }
  return outputs;
}

export function queryDocs(ws, query) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Supply a search query');
  const docs = ws?.config?.sources?.docs;
  if (!docs) return [];
  const results = [];
  if (docs.query?.length) {
    try {
      results.push({ kind: 'command', output: runDocCommand(docs.query, docs.cwd, q) });
    } catch (error) {
      results.push({ kind: 'error', error: error.message });
    }
  }
  const lower = q.toLowerCase();
  for (const dir of docs.dirs || []) {
    if (!fs.existsSync(dir)) continue;
    const matches = [];
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.md'))) {
      const full = path.join(dir, name);
      if (fs.readFileSync(full, 'utf8').toLowerCase().includes(lower)) matches.push(full);
    }
    if (matches.length) results.push({ kind: 'directory', dir, matches });
  }
  return results;
}

export async function contextOverview({ cwd = process.cwd() } = {}) {
  const ws = await inspectWorkspace(cwd);
  return {
    workspace: ws?.displayName || null,
    isSwarmWorkspace: Boolean(ws?.isSwarmWorkspace),
    swarmDir: ws?.swarmDir || null,
    config: ws?.configSummary || null,
    skills: listSkills(ws),
    maps: listMaps(ws),
    errors: ws?.errors || [],
  };
}
