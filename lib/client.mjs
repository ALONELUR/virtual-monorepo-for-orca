import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveHome, resolveSocket } from './context.mjs';

export function request(endpoint, body, { homeDir = resolveHome() } = {}) {
  const socketPath = resolveSocket(homeDir);
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: endpoint, method: body ? 'POST' : 'GET' }, (res) => {
      let str = '';
      res
        .setEncoding('utf8')
        .on('data', (chunk) => {
          str += chunk;
        })
        .on('error', reject)
        .on('end', () => {
          try {
            const result = JSON.parse(str);
            if (res.statusCode !== 200) throw new Error(result.error || 'multi-repo-swarm error');
            resolve(result);
          } catch (e) {
            reject(e);
          }
        });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('multi-repo-swarm request timed out')));
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

const serviceEnv = new Set([
  'PATH',
  'HOME',
  'USER',
  'TMPDIR',
  'LANG',
  'SHELL',
  'SSH_AUTH_SOCK',
  'KRB5CCNAME',
  'ORCA_CLI_COMMAND',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'GOROOT',
  'GOPATH',
  'GOPROXY',
  'GONOSUMDB',
  'GOPRIVATE',
  'GONOPROXY',
  'GOSUMDB',
  'GOMODCACHE',
  'GOCACHE',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'GIT_SSL_CAINFO',
]);

const unavailable = (error) => ['ENOENT', 'ECONNREFUSED'].includes(error.code);

export async function ensureService({ homeDir = resolveHome() } = {}) {
  try {
    await request('/v1/status', undefined, { homeDir });
    return;
  } catch (error) {
    if (!unavailable(error)) throw error;
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => serviceEnv.has(key)));
  env.MULTI_REPO_SWARM_HOME = homeDir;
  const bin = fileURLToPath(new URL('../bin/multi-repo-swarm.mjs', import.meta.url));
  const child = spawn(process.execPath, [bin, 'serve'], {
    env,
    detached: true,
    cwd: '/',
    stdio: 'ignore',
  });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await delay(50);
    try {
      await request('/v1/status', undefined, { homeDir });
      return;
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
  }
  throw new Error(
    'Cannot start multi-repo-swarm daemon. Enable the Orca plugin or run `multi-repo-swarm serve` with Node 22.13+.'
  );
}
