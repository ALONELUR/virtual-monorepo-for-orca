import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, requireRoot, stat as fileStat, atomicWrite } from './local.mjs';
import { locked, mounts } from './db.mjs';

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

function readJson(dir, name) {
  const file = path.join(dir, name + '.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { file: null, data: null };
  if (!stat.isFile()) return { file, error: 'Expected a regular file' };
  try {
    return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (error) {
    return { file, error: error.message };
  }
}

function parseConfigBlock(vmoDir, raw) {
  const cfg = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const sourcesRaw = cfg.sources && typeof cfg.sources === 'object' ? cfg.sources : {};
  const sources = {
    skillsDirs: (Array.isArray(sourcesRaw.skillsDirs) ? sourcesRaw.skillsDirs : []).map((d) =>
      resolveRef(vmoDir, d)
    ),
    docs:
      sourcesRaw.docs && typeof sourcesRaw.docs === 'object'
        ? {
            cwd: sourcesRaw.docs.cwd ? resolveRef(vmoDir, sourcesRaw.docs.cwd) : vmoDir,
            list: Array.isArray(sourcesRaw.docs.list) ? sourcesRaw.docs.list.map(String) : null,
            query: Array.isArray(sourcesRaw.docs.query) ? sourcesRaw.docs.query.map(String) : null,
            dirs: (Array.isArray(sourcesRaw.docs.dirs) ? sourcesRaw.docs.dirs : []).map((d) =>
              resolveRef(vmoDir, d)
            ),
          }
        : null,
    maps:
      sourcesRaw.maps && typeof sourcesRaw.maps === 'object'
        ? Object.fromEntries(Object.entries(sourcesRaw.maps).map(([k, v]) => [k, resolveRef(vmoDir, v)]))
        : {},
  };

  return {
    name: typeof cfg.name === 'string' ? cfg.name : null,
    reposDir: typeof cfg.reposDir === 'string' && cfg.reposDir ? cfg.reposDir : 'repos',
    sourceRoots: Array.isArray(cfg.sourceRoots)
      ? cfg.sourceRoots.filter((x) => typeof x === 'string' && x)
      : [],
    sourceMapFiles: Array.isArray(cfg.sourceMapFiles)
      ? cfg.sourceMapFiles.filter((x) => typeof x === 'string' && x)
      : [],
    catalog: new Map(),
    sources,
    verifyCommand: typeof cfg.verifyCommand === 'string' ? cfg.verifyCommand : null,
    conventions: typeof cfg.conventions === 'string' ? cfg.conventions : null,
  };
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

  const vmoDir = path.join(root, 'virtual-monorepo');
  const stat = fs.lstatSync(vmoDir, { throwIfNoEntry: false });
  const hasVmoDir = Boolean(stat?.isDirectory());
  const enabled = isGitRepo && hasVmoDir;

  const errors = [];
  if (stat && !hasVmoDir) errors.push('virtual-monorepo must be a local directory, not a link or file.');
  const cfgRead = enabled ? readJson(vmoDir, 'config') : { file: null, data: null };
  if (cfgRead.error) errors.push(`${path.basename(cfgRead.file)}: ${cfgRead.error}`);
  const reposRead = enabled ? readJson(vmoDir, 'repos') : { file: null, data: null };
  if (reposRead.error) errors.push(`${path.basename(reposRead.file)}: ${reposRead.error}`);

  const config = parseConfigBlock(vmoDir, cfgRead.data);
  const reposDir = resolveRef(root, config.reposDir);
  const staticList = repoList(reposRead);
  if (!staticList && !reposRead.error)
    errors.push('Expected an array of repositories or an object with a repos array.');
  const declarations = (staticList || [])
    .map(repoEntry)
    .filter((r) => r?.name && typeof r.name === 'string')
    .map((r) => ({
      name: r.name,
      autoMount: r.autoMount === true,
      path: typeof r.path === 'string' ? r.path : '',
      ...(typeof (r.repo ?? r.sourceRepo) === 'string' && { sourceRepo: r.repo ?? r.sourceRepo }),
      ...(typeof (r.base ?? r.baseBranch) === 'string' && { baseBranch: r.base ?? r.baseBranch }),
      access: r.access === 'read-only' ? 'read-only' : 'write',
    }));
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
          'virtual-monorepo/'
        ),
        git(
          root,
          'check-ignore',
          '--',
          'virtual-monorepo/',
          'virtual-monorepo/config.json',
          'virtual-monorepo/repos.json'
        ),
      ])
    : [null, null];
  const ignoredPaths = ignored ? ignored.split('\n') : [];
  if (ignoredPaths.length)
    errors.push(
      'Ignored by Git: ' + ignoredPaths.join(', ') + '. Review your ignore rules to share these files.'
    );

  for (const item of (staticList || []).map(repoEntry)) {
    if (!item || typeof item.name !== 'string' || !item.name.trim()) continue;
    config.catalog.set(item.name, {
      name: item.name,
      path:
        typeof item.path === 'string' && item.path
          ? resolveRef(root, item.path)
          : path.join(reposDir, item.name),
      autoMount: item.autoMount === true,
      access: item.access === 'read-only' ? 'read-only' : 'write',
      sourceRepo: item.repo || item.sourceRepo || null,
      sourcePath: item.sourcePath || null,
      baseBranch: item.base || item.baseBranch || null,
      devBranch: item.branch || item.devBranch || null,
    });
  }

  const mountedByName = new Map((enabled ? mounts(root) : []).map((m) => [m.name, m]));
  const names = [...new Set([...config.catalog.keys(), ...mountedByName.keys()])];
  const repos = await Promise.all(
    names
      .sort((a, b) => a.localeCompare(b))
      .map(async (name) => {
        const entry = config.catalog.get(name);
        const mount = mountedByName.get(name);
        const spec = {
          name,
          path: mount?.path ?? entry.path,
          access: mount?.access ?? entry.access,
          autoMount: entry?.autoMount === true,
          sourceRepo: entry?.sourceRepo ?? null,
          baseBranch: entry?.baseBranch ?? null,
          devBranch: mount ? mount.branch : entry.devBranch,
        };
        let mounted = false;
        if (mount && fs.lstatSync(path.join(mount.path, '.git'), { throwIfNoEntry: false })?.isFile()) {
          const [checkout, common, sourceCommon] = await Promise.all([
            git(mount.path, 'rev-parse', '--show-toplevel'),
            git(mount.path, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
            git(mount.src, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
          ]);
          mounted = checkout === mount.path && common !== null && common === sourceCommon;
        }
        if (!mounted) {
          return {
            ...spec,
            mounted: false,
            writable: false,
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
        const writable = access === 'write';
        return {
          ...spec,
          mounted: true,
          localMount: true,
          access,
          writable,
          reason: writable ? null : 'read-only',
          branch: rBranch === '' ? 'detached' : rBranch,
          sha: rSha,
          dirty: rStatus === null ? null : Boolean(rStatus),
        };
      })
  );

  if (enabled && !['main', 'master'].includes(branch)) {
    const rel = path.relative(root, reposDir);
    if (
      rel &&
      !rel.startsWith('..') &&
      !path.isAbsolute(rel) &&
      !(await git(root, 'check-ignore', '--', rel + '/'))
    )
      errors.push('Local paths visible to Git: ' + rel + '/');
  }

  return {
    path: root,
    displayName: displayName || config.name || path.basename(root),
    isGitRepo,
    branch,
    sha: headSha,
    dirty,
    isVmoWorkspace: enabled,
    hasVmoDir,
    vmoDir: enabled ? vmoDir : null,
    gitChanges: changes === null ? null : changes ? changes.split('\n') : [],
    ignoredPaths,
    staticSource: 'repos.json',
    declarations,
    reposDir,
    repos,
    writableCount: repos.filter((r) => r.writable).length,
    mountedCount: repos.filter((r) => r.mounted).length,
    configSummary: {
      name: config.name,
      file: cfgRead.file ? path.basename(cfgRead.file) : null,
      docs: Boolean(config.sources.docs),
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

function repoList(read) {
  if (!read.file) return [];
  if (Array.isArray(read.data)) return read.data;
  return Array.isArray(read.data?.repos) ? read.data.repos : null;
}

// Only the summary and editable fields cross the panel/CLI boundary.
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
  if (!['add', 'edit', 'access', 'toggle'].includes(change.action))
    throw new Error('Unknown repository action');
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
  if (typeof change.autoMount === 'boolean') item.autoMount = change.autoMount;
  if (index === -1) list.push(item);
  else list[index] = item;
}

function configure(root, reposDir) {
  const ignore = path.join(root, '.gitignore');
  const yaml = path.join(root, 'orca.yaml');
  for (const file of [ignore, yaml]) {
    if (fileStat(file) && !fileStat(file).isFile()) throw new Error('Not a regular file: ' + file);
  }
  {
    const content = 'scripts:\n  setup: "vmo setup"\n';
    if (!fileStat(yaml)) fs.writeFileSync(yaml, content, { flag: 'wx' });
    else if (!/^\s*setup:\s*['"]?vmo setup['"]?\s*$/m.test(fs.readFileSync(yaml, 'utf8')))
      throw new Error('Existing orca.yaml preserved. Add vmo setup to scripts.setup.');
  }
  const old = fileStat(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (reposDir === 'repos' && !/^\/?repos\/?$/m.test(old))
    atomicWrite(ignore, old + (old && !old.endsWith('\n') ? '\n' : '') + '/repos/\n');
}

export async function editWorkspace(targetDir, change, expectedRoot) {
  const root = await requireRoot(targetDir, expectedRoot);
  const dir = path.join(root, 'virtual-monorepo');
  if (change.action === 'init') {
    try {
      fs.mkdirSync(dir);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || fs.existsSync(path.join(dir, '.git')))
    throw new Error(
      'Enable a local virtual-monorepo/ directory in the parent Git repository first. Links and nested repositories are not writable.'
    );

  await locked('mount:' + root, async () => {
    const cfg = readJson(dir, 'config');
    const current = readJson(dir, 'repos');
    if (cfg.error || current.error)
      throw new Error('Cannot safely edit the configuration: ' + (cfg.error || current.error));
    const list = repoList(current);
    if (!list) throw new Error('Invalid repository list. Existing configuration was left intact.');
    let writeList = false;
    if (change.action === 'init') {
      if (change.setup) configure(root, cfg.data?.reposDir || 'repos');
      if (!cfg.file)
        writeJson(path.join(dir, 'config.json'), { name: change.name?.trim() || path.basename(root) });
      writeList = !current.file;
    } else {
      modifyList(list, change);
      writeList = true;
    }
    if (writeList) {
      const output = current.file && !Array.isArray(current.data) ? { ...current.data, repos: list } : list;
      writeJson(path.join(dir, 'repos.json'), output);
    }
  });
  return workspaceState(await inspectWorkspace(root));
}

export const initWorkspace = (dir, options = {}) => editWorkspace(dir, { action: 'init', name: options.name });
export const registerRepo = (dir, options) => editWorkspace(dir, { ...options, action: 'add' });
export const removeRepo = (dir, name) => editWorkspace(dir, { action: 'remove', name });
export const toggleRepoAccess = (dir, name, access) =>
  editWorkspace(dir, { action: access ? 'access' : 'toggle', name, access });
