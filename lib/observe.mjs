// Repo-local deploy observer runner reading `<repo>/multi-repo-swarm/config.{json,yaml}`.
import { execFile } from 'node:child_process';
import { inspectWorkspace, resolveObserver } from './workspace.mjs';
import { csv } from './context.mjs';

export async function runObserver({ modules, env = null, observer: observerName, cwd = process.cwd(), options = {} } = {}) {
  const list = csv(modules);
  if (!list.length) throw new Error('Supply at least one module with --module <name[,name]>');
  const ws = await inspectWorkspace(cwd);
  const observer = resolveObserver(ws, observerName);
  if (!observer) {
    return {
      observedAt: new Date().toISOString(),
      observer: observerName || null,
      modules: list.map((module) => ({
        module,
        requestedEnv: env,
        missing: ['observer-not-configured'],
      })),
      warnings: [
        observerName
          ? `Deploy observer "${observerName}" is not configured in multi-repo-swarm/config.json.`
          : 'No deploy observer configured in multi-repo-swarm/config.json.',
        ...(ws?.errors || []),
      ],
    };
  }

  const [exe, ...args] = observer.command;
  const payload = JSON.stringify({ modules: list, env, cwd, options }) + '\n';
  try {
    const childEnv = { ...process.env, ...observer.env };
    const { stdout } = await new Promise((resolve, reject) => {
      const child = execFile(
        exe,
        args,
        { cwd: observer.cwd, env: childEnv, timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
        (err, out, errOut) => {
          if (err) reject(Object.assign(err, { stderr: errOut }));
          else resolve({ stdout: out, stderr: errOut });
        }
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(payload);
    });
    const parsed = JSON.parse(stdout.trim());
    return {
      observedAt: parsed.observedAt || new Date().toISOString(),
      observer: observer.id,
      ...parsed,
      warnings: [...(parsed.warnings || []), ...(ws?.errors || [])],
    };
  } catch (error) {
    return {
      observedAt: new Date().toISOString(),
      observer: observer.id,
      modules: list.map((module) => ({
        module,
        requestedEnv: env,
        missing: ['observer-failed'],
      })),
      warnings: [
        `Observer "${observer.id}" failed: ${error.stderr?.trim() || error.message}`,
        ...(ws?.errors || []),
      ],
    };
  }
}
