// Pure repo-local convention: a Git repository is a Multi-Repo Swarm workspace
// if and only if `<git-root>/multi-repo-swarm/` exists.
// Zero global registration, zero hidden opt-in state.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, requireRoot, atomicWrite } from './local.mjs';
import { parseConfig } from './config.mjs';

function expandHome(p) {
  if (typeof p !== 'string') return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function resolveRef(baseDir, target) {
  if (typeof target !== 'string' || !target) return target;
  const expanded = expandHome(target);
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
}

function readStructured(dir, stems) {
  for (const stem of stems) {
    for (const ext of ['.json', '.yaml', '.yml']) {
      const file = path.join(dir, stem + ext);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile()) return { file, data: null, error: 'Expected a regular file, not a link or directory' };
        try {
          const raw = fs.readFileSync(file, 'utf8');
          const data = ext === '.json' ? JSON.parse(raw) : parseConfig(raw);
          return { file, data };
        } catch (error) {
          return { file, data: null, error: error.message };
        }
      }
    }
  }
  return { file: null, data: null };
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function parseBranchLevel(branch) {
  if (!branch) return { level: null, release: null, task: null, subtask: null };
  const parts = branch.split('/');
  if (parts[0] === 'release' && parts.length === 2) {
    return { level: 'release', release: parts[1], task: null, subtask: null };
  }
  if (parts[0] === 'task' && parts.length === 3) {
    return { level: 'task', release: parts[1], task: parts[2], subtask: null };
  }
  if (parts[0] === 'subtask' && parts.length === 4) {
    return { level: 'subtask', release: parts[1], task: parts[2], subtask: parts[3] };
  }
  if (branch === 'main' || branch === 'master') {
    return { level: 'main', release: null, task: null, subtask: null };
  }
  return { level: 'workspace', release: null, task: null, subtask: null };
}

function parseConfigBlock(swarmDir, raw) {
  const cfg = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const sourcesRaw = cfg.sources && typeof cfg.sources === 'object' ? cfg.sources : {};
  const sources = {
    skillsDirs: (Array.isArray(sourcesRaw.skillsDirs) ? sourcesRaw.skillsDirs : []).map((d) =>
      resolveRef(swarmDir, d)
    ),
    docs:
      sourcesRaw.docs && typeof sourcesRaw.docs === 'object'
        ? {
            cwd: sourcesRaw.docs.cwd ? resolveRef(swarmDir, sourcesRaw.docs.cwd) : swarmDir,
            list: Array.isArray(sourcesRaw.docs.list) ? sourcesRaw.docs.list.map(String) : null,
            query: Array.isArray(sourcesRaw.docs.query) ? sourcesRaw.docs.query.map(String) : null,
            dirs: (Array.isArray(sourcesRaw.docs.dirs) ? sourcesRaw.docs.dirs : []).map((d) =>
              resolveRef(swarmDir, d)
            ),
          }
        : null,
    maps:
      sourcesRaw.maps && typeof sourcesRaw.maps === 'object'
        ? Object.fromEntries(Object.entries(sourcesRaw.maps).map(([k, v]) => [k, resolveRef(swarmDir, v)]))
        : {},
  };

  const observers = Object.create(null);
  if (cfg.observers && typeof cfg.observers === 'object') {
    for (const [id, spec] of Object.entries(cfg.observers)) {
      if (!spec || typeof spec !== 'object' || !Array.isArray(spec.command) || !spec.command.length) continue;
      observers[id] = {
        id,
        description: String(spec.description || ''),
        command: spec.command.map((arg) =>
          typeof arg === 'string' && (arg.startsWith('./') || arg.startsWith('../'))
            ? resolveRef(swarmDir, arg)
            : String(arg)
        ),
        cwd: spec.cwd ? resolveRef(swarmDir, spec.cwd) : swarmDir,
        env: spec.env && typeof spec.env === 'object' ? spec.env : {},
      };
    }
  }

  const aliases = Array.isArray(cfg.aliases)
    ? cfg.aliases
        .filter((r) => r && typeof r.pattern === 'string' && typeof r.template === 'string')
        .map((r) => ({
          pattern: r.pattern,
          template: r.template,
          flags: typeof r.flags === 'string' ? r.flags : 'i',
        }))
    : [];

  return {
    name: typeof cfg.name === 'string' ? cfg.name : null,
    reposDir: typeof cfg.reposDir === 'string' && cfg.reposDir ? cfg.reposDir : 'repos',
    sourceRoots: Array.isArray(cfg.sourceRoots) ? cfg.sourceRoots.filter((x) => typeof x === 'string' && x) : [],
    sourceMapFiles: Array.isArray(cfg.sourceMapFiles)
      ? cfg.sourceMapFiles.filter((x) => typeof x === 'string' && x)
      : [],
    catalog: new Map(),
    reposFrom: typeof cfg.reposFrom === 'string' && cfg.reposFrom ? cfg.reposFrom : null,
    repos: Array.isArray(cfg.repos) ? cfg.repos : null,
    sources,
    observers,
    aliases,
    conventions: typeof cfg.conventions === 'string' ? cfg.conventions : null,
  };
}

export function applyAliases(rawTarget, aliases = []) {
  const trimmed = String(rawTarget || '').trim();
  if (!trimmed) throw new Error('Expected a target lane or resource name');
  const value = trimmed.toLowerCase();
  for (const rule of aliases) {
    try {
      const re = new RegExp(rule.pattern, rule.flags || 'i');
      if (re.test(value)) return value.replace(re, rule.template).trim().toLowerCase() || value;
    } catch {}
  }
  return value;
}

export function resolveObserver(ws, name) {
  const all = ws?.config?.observers || {};
  if (name) return Object.hasOwn(all, name) ? all[name] : null;
  return all.default || Object.values(all)[0] || null;
}

export async function inspectWorkspace(targetDir, { displayName } = {}) {
  if (!targetDir || !fs.existsSync(targetDir)) return null;
  const absDir = path.resolve(targetDir);
  const gitRoot = await git(absDir, 'rev-parse', '--show-toplevel');
  const root = gitRoot || absDir;
  const isGitRepo = Boolean(gitRoot);
  const [branchRaw, headSha, statusRaw] = isGitRepo
    ? await Promise.all([
        git(root, 'branch', '--show-current'),
        git(root, 'rev-parse', '--verify', 'HEAD'),
        git(root, 'status', '--porcelain=v1'),
      ])
    : [null, null, null];
  const branch = branchRaw === '' ? 'detached' : branchRaw;
  const dirty = statusRaw === null ? null : Boolean(statusRaw);
  const parsed = parseBranchLevel(branch);

  const swarmDir = path.join(root, 'multi-repo-swarm');
  const stat = fs.lstatSync(swarmDir, { throwIfNoEntry: false });
  const hasSwarmDir = Boolean(stat?.isDirectory());
  const enabled = isGitRepo && hasSwarmDir;

  const errors = [];
  if (stat && !hasSwarmDir) errors.push('multi-repo-swarm must be a local directory, not a link or file.');
  const cfgRead = enabled ? readStructured(swarmDir, ['config']) : { file: null, data: null };
  if (cfgRead.error) errors.push(`${path.basename(cfgRead.file)}: ${cfgRead.error}`);
  const reposRead = enabled ? readStructured(swarmDir, ['repos']) : { file: null, data: null };
  if (reposRead.error) errors.push(`${path.basename(reposRead.file)}: ${reposRead.error}`);

  const config = parseConfigBlock(swarmDir, cfgRead.data);
  const reposDir = resolveRef(root, config.reposDir);
  const byName = new Map();
  const staticList = repoList(reposRead, config);
  if (!staticList && !reposRead.error)
    errors.push('Expected an array of repositories or an object with a repos array.');
  const declarations = (staticList || [])
    .map(repoEntry)
    .filter((r) => r?.name && typeof r.name === 'string')
    .map((r) => ({
      name: r.name,
      path: typeof r.path === 'string' ? r.path : '',
      ...(typeof (r.repo ?? r.sourceRepo) === 'string' && { sourceRepo: r.repo ?? r.sourceRepo }),
      ...(typeof (r.base ?? r.baseBranch) === 'string' && { baseBranch: r.base ?? r.baseBranch }),
      access: r.access === 'read-only' ? 'read-only' : 'write',
    }));
  const staticSource = reposRead.file
    ? path.basename(reposRead.file)
    : config.repos
      ? 'config.repos'
      : 'repos.json';
  let dynamicSource = null;
  const [changes, ignored] = isGitRepo
    ? await Promise.all([
        git(
          root,
          '-c',
          'core.quotePath=false',
          'status',
          '--porcelain=v1',
          '--untracked-files=all',
          '--',
          'multi-repo-swarm/'
        ),
        git(
          root,
          'check-ignore',
          '--',
          'multi-repo-swarm/',
          'multi-repo-swarm/config.json',
          'multi-repo-swarm/repos.json',
          ...[cfgRead.file, reposRead.file]
            .filter((f) => f && !f.endsWith('.json'))
            .map((f) => path.relative(root, f))
        ),
      ])
    : [null, null];
  const ignoredPaths = ignored ? ignored.split('\n') : [];
  if (ignoredPaths.length)
    errors.push('Ignored by Git: ' + ignoredPaths.join(', ') + '. Review your ignore rules to share these files.');

  function addRepoList(list) {
    if (!Array.isArray(list)) return;
    for (const r of list) {
      const item = typeof r === 'string' ? { name: r } : r;
      if (!item || typeof item.name !== 'string' || !item.name.trim()) continue;
      const fallback = config.catalog.get(item.name);
      const spec = {
        name: item.name,
        path:
          typeof item.path === 'string' && item.path
            ? resolveRef(root, item.path)
            : path.join(reposDir, item.name),
        access:
          item.access === 'read-only'
            ? 'read-only'
            : item.access === 'write'
              ? 'write'
              : fallback?.access || 'write',
        sourceRepo: item.repo || item.sourceRepo || fallback?.sourceRepo || null,
        baseBranch: item.base || item.baseBranch || fallback?.baseBranch || null,
        devBranch: item.branch || item.devBranch || fallback?.devBranch || null,
      };
      config.catalog.set(item.name, { ...spec, sourcePath: item.sourcePath || fallback?.sourcePath });
      byName.set(item.name, spec);
    }
  }

  if (enabled) {
    // 1. Static repos list from multi-repo-swarm/repos.{json,yaml} or config.repos
    addRepoList(staticList);

    // 2. Dynamic reposFrom template (e.g. "releases/{release}/release.json") overrides static defaults
    if (config.reposFrom) {
      const expanded = config.reposFrom
        .replaceAll('{release}', parsed.release || '')
        .replaceAll('{task}', parsed.task || '')
        .replaceAll('{branch}', branch || '');
      const resolved = !['release', 'task', 'branch'].some(
        (k) => config.reposFrom.includes('{' + k + '}') && !(k === 'branch' ? branch : parsed[k])
      );
      if (resolved) {
        const dynPath = resolveRef(root, expanded);
        if (fs.existsSync(dynPath) && fs.statSync(dynPath).isFile()) {
          try {
            const dyn = parseConfig(fs.readFileSync(dynPath, 'utf8'));
            const records = Array.isArray(dyn) ? dyn : dyn?.repos;
            if (!Array.isArray(records)) throw new Error('Invalid repository list');
            dynamicSource = expanded;
            byName.clear();
            addRepoList(records);
          } catch {
            errors.push('Cannot read ' + expanded + '. Using the static list.');
          }
        } else errors.push('Missing ' + expanded + '. Using the static list.');
      }
    }

    // 3. Local mount access overrides (e.g. .local.json written by worktree tooling)
    const localState = readJsonFile(path.join(root, '.local.json'));
    if (localState?.repos && typeof localState.repos === 'object') {
      for (const [name, rec] of Object.entries(localState.repos)) {
        if (!rec || typeof rec !== 'object') continue;
        const existing = byName.get(name) || { name, ...config.catalog.get(name), access: 'read-only' };
        const { sourcePath, ...entry } = existing;
        byName.set(name, {
          ...entry,
          path: path.join(reposDir, name),
          access: ['read-only', 'write'].includes(rec.access) ? rec.access : existing.access,
          devBranch: rec.branch || existing.devBranch || null,
        });
      }
    }

    // 4. Any live Git repo mounted directly under repos/
    if (fs.existsSync(reposDir) && fs.statSync(reposDir).isDirectory()) {
      for (const dirent of fs.readdirSync(reposDir, { withFileTypes: true })) {
        if (dirent.name.startsWith('.')) continue;
        const mountPath = path.join(reposDir, dirent.name);
        if (!fs.existsSync(path.join(mountPath, '.git'))) continue;
        if (!byName.has(dirent.name)) {
          byName.set(dirent.name, {
            name: dirent.name,
            path: mountPath,
            access: 'read-only',
            sourceRepo: null,
            baseBranch: null,
            devBranch: null,
          });
        }
      }
    }
  }

  const repos = await Promise.all(
    [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(async (spec) => {
        const mounted =
          fs.existsSync(path.join(spec.path, '.git')) &&
          (await git(spec.path, 'rev-parse', '--is-inside-work-tree')) === 'true';
        if (!mounted) {
          return {
            ...spec,
            mounted: false,
            swarmable: false,
            reason: 'not-mounted',
            branch: null,
            sha: null,
            dirty: null,
          };
        }
        const [rBranch, rSha, rStatus] = await Promise.all([
          git(spec.path, 'branch', '--show-current'),
          git(spec.path, 'rev-parse', '--verify', 'HEAD'),
          git(spec.path, 'status', '--porcelain=v1'),
        ]);
        const access = spec.access === 'read-only' ? 'read-only' : 'write';
        const swarmable = access === 'write';
        return {
          ...spec,
          mounted: true,
          localMount: spec.path === path.join(reposDir, spec.name),
          access,
          swarmable,
          reason: swarmable ? null : 'read-only',
          branch: rBranch === '' ? 'detached' : rBranch,
          sha: rSha,
          dirty: rStatus === null ? null : Boolean(rStatus),
        };
      })
  );

  if (enabled && parsed.level !== 'main') {
    const rel = path.relative(root, reposDir);
    const paths = ['.local.json'];
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) paths.push(rel + '/');
    const visible = (
      await Promise.all(paths.map(async (p) => ((await git(root, 'check-ignore', '--', p)) ? null : p)))
    ).filter(Boolean);
    if (visible.length) errors.push('Local paths visible to Git: ' + visible.join(', '));
  }

  return {
    path: root,
    displayName: displayName || config.name || path.basename(root),
    isGitRepo,
    branch,
    sha: headSha,
    dirty,
    isSwarmWorkspace: enabled,
    hasSwarmDir,
    swarmDir: enabled ? swarmDir : null,
    level: enabled ? parsed.level || 'workspace' : null,
    gitChanges: changes === null ? null : changes ? changes.split('\n') : [],
    ignoredPaths,
    staticSource,
    dynamicSource,
    declarations,
    release: parsed.release,
    task: parsed.task,
    subtask: parsed.subtask,
    reposDir,
    repos,
    swarmableCount: repos.filter((r) => r.swarmable).length,
    mountedCount: repos.filter((r) => r.mounted).length,
    configSummary: {
      name: config.name,
      reposFrom: config.reposFrom,
      file: cfgRead.file ? path.basename(cfgRead.file) : null,
      docs: Boolean(config.sources.docs),
      observers: Object.keys(config.observers),
      aliases: config.aliases.length,
      skillsDirs: config.sources.skillsDirs.length,
      maps: Object.keys(config.sources.maps),
    },
    config,
    errors,
  };
}

function repoEntry(item) {
  return typeof item === 'string' ? { name: item } : item;
}

function repoList(read, config) {
  if (!read.file) return config.repos || [];
  if (Array.isArray(read.data)) return read.data;
  return Array.isArray(read.data?.repos) ? read.data.repos : null;
}

// Only the summary and editable fields cross the panel/CLI boundary.
// In particular, observers may have private environment values.
export function workspaceState(inspection) {
  if (!inspection) return null;
  const { config, ...state } = inspection;
  return state;
}

function writeJson(file, value) {
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
}

function modifyList(list, change) {
  const name = change.name?.trim();
  if (!name || /[\\/\0\r\n]/.test(name) || name === '.' || name === '..')
    throw new Error('Use a nonempty repository name without path separators.');
  const names = list.map((r) => repoEntry(r)?.name);
  const original = (change.action === 'edit' && change.previousName) || name;
  const index = names.indexOf(original);
  if (change.action === 'add' && names.includes(name)) throw new Error('Repository already declared: ' + name);
  if (change.action !== 'add' && index === -1) throw new Error('Not in the static list: ' + original);
  if (index >= 0 && names.lastIndexOf(original) !== index)
    throw new Error('Resolve duplicate entries for ' + original + ' before editing.');
  if (change.action === 'access' && !change.access) throw new Error('Supply access: write or read-only');
  if (change.action === 'remove') {
    list.splice(index, 1);
    return;
  }
  if (!['add', 'edit', 'access', 'toggle'].includes(change.action)) throw new Error('Unknown repository action');
  if (name !== original && names.includes(name)) throw new Error('Repository already declared: ' + name);
  const item = { ...repoEntry(list[index]), name };
  const access =
    change.action === 'toggle'
      ? item.access === 'read-only'
        ? 'write'
        : 'read-only'
      : (change.access ?? item.access ?? 'write');
  if (!['read-only', 'write'].includes(access)) throw new Error('Access must be write or read-only');
  item.access = access;
  if (change.repoPath !== undefined) {
    const target = change.repoPath.trim();
    if (target) item.path = target;
    else delete item.path;
  }
  if (change.devBranch) item.branch = change.devBranch;
  if (index === -1) list.push(item);
  else list[index] = item;
}

export async function editWorkspace(targetDir, change, expectedRoot) {
  const root = await requireRoot(targetDir, expectedRoot);
  const dir = path.join(root, 'multi-repo-swarm');
  if (change.action === 'init') {
    try {
      fs.mkdirSync(dir);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || fs.existsSync(path.join(dir, '.git')))
    throw new Error(
      'Enable a local multi-repo-swarm/ directory in the parent Git repository first. Links and nested repositories are not writable.'
    );

  // Serialize CLI and panel read/modify/write cycles without touching Git's index.
  const lock = path.join(dir, '.edit.lock');
  const fd = fs.openSync(lock, 'wx');
  try {
    const cfg = readStructured(dir, ['config']);
    const current = readStructured(dir, ['repos']);
    if (cfg.error || current.error)
      throw new Error('Cannot safely edit the configuration: ' + (cfg.error || current.error));
    const config = parseConfigBlock(dir, cfg.data);
    const list = repoList(current, config);
    if (!list) throw new Error('Invalid repository list. Existing configuration was left intact.');
    let writeList = false;
    if (change.action === 'init') {
      if (!cfg.file)
        writeJson(path.join(dir, 'config.json'), { name: change.name?.trim() || path.basename(root) });
      writeList = !current.file && !config.repos;
    } else {
      modifyList(list, change);
      writeList = true;
    }
    if (writeList) {
      const output = current.file && !Array.isArray(current.data) ? { ...current.data, repos: list } : list;
      writeJson(path.join(dir, 'repos.json'), output);
    }
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
  return workspaceState(await inspectWorkspace(root));
}

export const initWorkspace = (dir, options = {}) => editWorkspace(dir, { action: 'init', name: options.name });
export const registerRepo = (dir, options) => editWorkspace(dir, { ...options, action: 'add' });
export const removeRepo = (dir, name) => editWorkspace(dir, { action: 'remove', name });
export const toggleRepoAccess = (dir, name, access) =>
  editWorkspace(dir, { action: access ? 'access' : 'toggle', name, access });
