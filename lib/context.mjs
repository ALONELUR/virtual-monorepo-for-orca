import os from 'node:os';
import path from 'node:path';
import { applyAliases, inspectWorkspace } from './workspace.mjs';

export function resolveHome(override) {
  return path.resolve(
    override || process.env.MULTI_REPO_SWARM_HOME || path.join(os.homedir(), '.multi-repo-swarm')
  );
}

export function resolveSocket(homeDir = resolveHome()) {
  return path.join(homeDir, 'swarm.sock');
}

const credential =
  /^(?:authorization|(?:set[-_])?cookie|(?:[\w-]*[-_])?(?:token|password|secret|api[-_]?key)|(?:access|refresh|session|id|auth)Token|clientSecret|access[-_]?key(?:[-_]?id)?)$/i;
const signedParam = /^(?:sig|signature|expires|x-[a-z0-9]+-(?:signature|credential|expires|security-token))$/i;

function maskParam(pair, prefix, key) {
  try {
    key = decodeURIComponent(key);
  } catch {}
  return credential.test(key) || signedParam.test(key) ? prefix + '[redacted]' : pair;
}

function maskText(text) {
  return text
    .replace(/(https?:\/\/)[^/@\s?#]+@/gi, '$1[redacted]@')
    .replace(/([?&]([^?&=#\s"']+)=)[^&\s#"'<>]*/g, maskParam)
    .replace(/\b(bearer\s+)[^\s"',;&]+/gi, '$1[redacted]')
    .replace(/^(\s*(?:authorization|cookie|set-cookie)\s*:\s*)[^\r\n]+/gim, '$1[redacted]')
    .replace(
      /((?:^|[\s{,;]|--?)["']?([\w-]+)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'[^']*'|[^\s,;&}]+)/g,
      (pair, prefix, key) => (credential.test(key) ? prefix + '[redacted]' : pair)
    );
}

export function publicData(value) {
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value)) {
    return value.map((v, i) => {
      const flag = typeof value[i - 1] === 'string' && /^--?([\w-]+)$/.exec(value[i - 1]);
      return flag && credential.test(flag[1]) ? '[redacted]' : publicData(v);
    });
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        credential.test(k) || (/^env(?:ironment)?$/i.test(k) && !(k === 'env' && typeof v === 'string'))
          ? '[redacted]'
          : publicData(v),
      ])
    );
  }
  return value;
}

export function origin(cwd = process.cwd()) {
  return {
    cwd,
    session: process.env.ORCA_AGENT_SESSION_ID || undefined,
    thread: process.env.CODEX_THREAD_ID || undefined,
    dispatch: process.env.MULTI_REPO_SWARM_DISPATCH_ID || undefined,
  };
}

export function csv(value) {
  return [
    ...new Set(
      [value ?? []]
        .flat()
        .flatMap((v) => String(v).split(','))
        .map((v) => v.trim())
        .filter(Boolean)
    ),
  ];
}

export async function snapshot(cwd, ws) {
  const view = ws ?? (await inspectWorkspace(cwd));
  if (!view) return [];
  const { path, branch, sha, dirty } = view;
  return [
    { name: '.', path, branch, sha, dirty },
    ...view.repos.map(({ name, path, branch, sha, dirty, mounted, access }) => ({
      name,
      path,
      branch,
      sha,
      dirty,
      mounted,
      access,
    })),
  ];
}

export function resources(input, aliases = []) {
  const targets = [input?.target].flat().filter(Boolean);
  return [
    ...new Set(
      targets.map((t) => {
        if (typeof t !== 'string') throw new Error('Expected a target lane or resource name');
        return applyAliases(t, aliases);
      })
    ),
  ].sort();
}
