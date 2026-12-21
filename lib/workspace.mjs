import { remoteKey, validateUrl, sourceLocation, checkSource } from './sources.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, requireRoot, stat as fileStat, atomicWrite } from './local.mjs';
import { assertRemovable, locked, mounts } from './db.mjs';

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

function parseConfigBlock(raw) {
  const cfg = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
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
    verifyCommand: typeof cfg.verifyCommand === 'string' ? cfg.verifyCommand : null,
    conventions: typeof cfg.conventions === 'string' ? cfg.conventions : null,
  };
}

export async function inspectWorkspace(targetDir, { displayName, repoNames, includeContext = false } = {}) {
  if (!targetDir || !fs.existsSync(targetDir)) return null;
  const absDir = path.resolve(targetDir);
  const gitRoot = await git(absDir, 'rev-parse', '--show-toplevel');
  const root = gitRoot || absDir;
  const isGitRepo = Boolean(gitRoot);
  const [branchRaw, headSha, statusRaw] = isGitRepo
    ? await Promise.all([
        git(root, 'branch', '--show-current'),
        git(root, 'rev-parse', '--verify', 'HEAD'),
        git(root, 'status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none'),
      ])
    : [null, null, null];
  const branch = branchRaw === '' ? 'detached' : branchRaw;
  const dirty = statusRaw === null ? null : Boolean(statusRaw);

  const vmonoDir = path.join(root, '.vmono');
  const stat = fs.lstatSync(vmonoDir, { throwIfNoEntry: false });
  const hasVmonoDir = Boolean(stat?.isDirectory());
  const enabled = isGitRepo && hasVmonoDir;

  const errors = [];
  if (stat && !hasVmonoDir) errors.push('.vmono must be a local directory, not a link or file.');
  const cfgRead = enabled ? readJson(vmonoDir, 'config') : { file: null, data: null };
  if (cfgRead.error) errors.push(`${path.basename(cfgRead.file)}: ${cfgRead.error}`);
  const reposRead = enabled ? readJson(vmonoDir, 'repos') : { file: null, data: null };
  if (reposRead.error) errors.push(`${path.basename(reposRead.file)}: ${reposRead.error}`);

  const config = parseConfigBlock(cfgRead.data);
  const reposDir = resolveRef(root, config.reposDir);
  const staticList = repoList(reposRead);
  if (!staticList && !reposRead.error)
    errors.push('Expected an array of repositories or an object with a repos array.');
  const declarations = (staticList || [])
    .map(repoEntry)
    .filter((r) => r?.name && typeof r.name === 'string')
    .map((r) => ({
      name: r.name,
      ...(typeof r.description === 'string' && r.description.trim() && { description: r.description.trim() }),
      autoMount: r.autoMount === true,
      path: typeof r.path === 'string' ? r.path : '',
      ...(typeof (r.repo ?? r.sourceRepo) === 'string' && { sourceRepo: r.repo ?? r.sourceRepo }),
      ...(typeof (r.base ?? r.baseBranch) === 'string' && { baseBranch: r.base ?? r.baseBranch }),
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
          '.vmono/'
        ),
        git(root, 'check-ignore', '--', '.vmono/', '.vmono/config.json', '.vmono/repos.json'),
      ])
    : [null, null];
  const ignoredPaths = ignored ? ignored.split('\n') : [];
  if (ignoredPaths.length)
    errors.push(
      'Ignored by Git: ' + ignoredPaths.join(', ') + '. Review your ignore rules to share these files.'
    );

  // A PR only requires its selected checkouts. Other target HEADs can supply verification context.
  const required = (name) => !repoNames || repoNames.has(name);
  const withContext = includeContext && config.verifyCommand;
  for (const item of (staticList || []).map(repoEntry)) {
    if (!item || typeof item.name !== 'string' || !item.name.trim()) continue;
    if (required(item.name) && config.catalog.has(item.name))
      errors.push('Duplicate repository: ' + item.name);
    config.catalog.set(item.name, {
      name: item.name,
      path:
        typeof item.path === 'string' && item.path
          ? resolveRef(root, item.path)
          : path.join(reposDir, item.name),
      autoMount: item.autoMount === true,
      sourceRepo: item.repo || item.sourceRepo || null,
      sourcePath: item.sourcePath || null,
      baseBranch: item.base || item.baseBranch || null,
      devBranch: item.branch || item.devBranch || null,
    });
  }

  const mountedByName = new Map((enabled ? mounts(root) : []).map((m) => [m.name, m]));
  const names = [...new Set([...config.catalog.keys(), ...mountedByName.keys()])].filter(
    (name) => required(name) || (withContext && mountedByName.has(name))
  );
  const repos = await Promise.all(
    names
      .sort((a, b) => a.localeCompare(b))
      .map(async (name) => {
        const entry = config.catalog.get(name);
        const mount = mountedByName.get(name);
        const spec = {
          name,
          path: mount?.path ?? entry.path,
          autoMount: entry?.autoMount === true,
          sourceRepo: entry?.sourceRepo ?? null,
          baseBranch: entry?.baseBranch ?? null,
          devBranch: mount ? mount.branch : entry.devBranch,
        };
        let mounted = false;
        if (
          mount &&
          (mount.persistent
            ? mount.src === mount.path && fileStat(path.join(mount.path, '.git'))?.isDirectory()
            : fileStat(path.join(mount.path, '.git'))?.isFile())
        ) {
          const [checkout, common, sourceCommon] = await Promise.all([
            git(mount.path, 'rev-parse', '--show-toplevel'),
            git(mount.path, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
            git(mount.src, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
          ]);
          mounted =
            checkout === mount.path &&
            common !== null &&
            common === sourceCommon &&
            (!mount.common || mount.common === common);
          if (mounted && remoteKey(entry?.sourceRepo)) {
            try {
              const { src } = await sourceLocation({ path: root, config }, entry);
              await checkSource(src, entry.sourceRepo);
              mounted = common === path.join(src, '.git');
            } catch (err) {
              if (required(name)) errors.push(err.message);
              mounted = false;
            }
          }
        }
        if (required(name) && mount && (!entry || !mounted)) errors.push('Missing or invalid mount: ' + name);
        if (!mounted) {
          return {
            ...spec,
            mounted: false,
            reason: 'not-mounted',
            branch: null,
            sha: null,
            dirty: null,
          };
        }
        if (!required(name)) {
          // Only the committed revision enters the temporary test environment.
          const sha = await git(spec.path, 'rev-parse', '--verify', 'HEAD');
          return { ...spec, mounted: true, sha, dirty: null, branch: null };
        }
        const [rBranch, rSha, rStatus] = await Promise.all([
          git(spec.path, 'branch', '--show-current'),
          git(spec.path, 'rev-parse', '--verify', 'HEAD'),
          git(spec.path, 'status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none'),
        ]);
        const drift = !mount.branch || rBranch !== mount.branch;
        if (drift) errors.push('Mount branch changed or detached: ' + name);
        return {
          ...spec,
          mounted: true,
          localMount: true,
          base: mount.base,
          reason: drift ? 'drift' : null,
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
    isVmonoWorkspace: enabled,
    hasVmonoDir,
    vmonoDir: enabled ? vmonoDir : null,
    gitChanges: changes === null ? null : changes ? changes.split('\n') : [],
    ignoredPaths,
    staticSource: 'repos.json',
    declarations,
    reposDir,
    repos,
    mountedCount: repos.filter((r) => r.mounted).length,
    configSummary: {
      name: config.name,
      file: cfgRead.file ? path.basename(cfgRead.file) : null,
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
  if (change.action === 'add' && names.includes(name))
    throw new Error('Repository already declared: ' + name);
  if (change.action !== 'add' && index === -1) throw new Error('Not in the static list: ' + original);
  if (index >= 0 && names.lastIndexOf(original) !== index)
    throw new Error('Resolve duplicate entries for ' + original + ' before editing.');
  if (change.action === 'remove') {
    list.splice(index, 1);
    return;
  }
  if (!['add', 'edit'].includes(change.action))
    throw new Error('Unknown repository action');
  if (name !== original && names.includes(name)) throw new Error('Repository already declared: ' + name);
  const item = { ...repoEntry(list[index]), name };
  delete item.access;
  if (change.repoPath !== undefined) {
    const target = change.repoPath.trim();
    if (target) item.path = target;
    else delete item.path;
  }
  if (change.url !== undefined) {
    if (!remoteKey(change.url)) throw new Error('Use a Git URL.');
    validateUrl(change.url);
    item.repo = change.url;
    delete item.sourcePath;
  }
  if (change.base !== undefined) {
    if (change.base) item.base = change.base;
    else delete item.base;
  }
  if (change.devBranch) item.branch = change.devBranch;
  if (typeof change.autoMount === 'boolean') item.autoMount = change.autoMount;
  if (index === -1) list.push(item);
  else list[index] = item;
}

function configure(root, reposDir, setup) {
  const ignore = path.join(root, '.gitignore');
  const yaml = path.join(root, 'orca.yaml');
  for (const file of [ignore, yaml]) {
    if (fileStat(file) && !fileStat(file).isFile()) throw new Error('Not a regular file: ' + file);
  }
  if (setup) {
    const content = 'scripts:\n  setup: "vmono setup"\n';
    if (!fileStat(yaml)) fs.writeFileSync(yaml, content, { flag: 'wx' });
    else {
      const current = fs.readFileSync(yaml, 'utf8');
      if (!/^[ \t]*setup:[ \t]*(['"]?)vmono setup\1[ \t]*\r?$/m.test(current))
        throw new Error('Existing orca.yaml preserved. Add vmono setup to scripts.setup.');
    }
  }
  const old = fileStat(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (reposDir === 'repos' && !/^\/?repos\/?$/m.test(old))
    atomicWrite(ignore, old + (old && !old.endsWith('\n') ? '\n' : '') + '/repos/\n');
}

export async function editWorkspace(targetDir, change, expectedRoot) {
  const root = await requireRoot(targetDir, expectedRoot);
  const dir = path.join(root, '.vmono');
  if (change.action === 'init') {
    try {
      fs.mkdirSync(dir);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || fs.existsSync(path.join(dir, '.git')))
    throw new Error(
      'Enable a local .vmono/ directory in the parent Git repository first. Links and nested repositories are not writable.'
    );

  await locked('mount:' + root, async () => {
    assertRemovable(root);
    const cfg = readJson(dir, 'config');
    const current = readJson(dir, 'repos');
    if (cfg.error || current.error)
      throw new Error('Cannot safely edit the configuration: ' + (cfg.error || current.error));
    const list = repoList(current);
    if (!list) throw new Error('Invalid repository list. Existing configuration was left intact.');
    let writeList = false;
    if (change.action === 'init') {
      configure(root, cfg.data?.reposDir || 'repos', change.setup);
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

export const initWorkspace = (dir, options = {}) =>
  editWorkspace(dir, { action: 'init', name: options.name });
export const registerRepo = (dir, options) => editWorkspace(dir, { ...options, action: 'add' });
export const removeRepo = (dir, name) => editWorkspace(dir, { action: 'remove', name });
