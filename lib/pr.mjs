import { createHash } from 'node:crypto';
import path from 'node:path';
import { all, get, run, tx, exclusive, mounts } from './db.mjs';
import { requireRoot, runGit, git, assertGitIdle } from './local.mjs';
import { inspectWorkspace } from './workspace.mjs';

const common = (dir) => runGit(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
const ancestor = async (dir, a, b) => (await git(dir, 'merge-base', '--is-ancestor', a, b)) === '';
const json = JSON.stringify;
function decode(row) {
  if (!row) return null;
  const { snapshot, origin, results, rejection, fingerprint, ...rest } = row;
  return {
    ...rest,
    ...JSON.parse(snapshot),
    origin: JSON.parse(origin),
    results: JSON.parse(results),
    rejection: JSON.parse(rejection),
  };
}
export function list(root) {
  return all('SELECT * FROM prs WHERE source=? OR target=? ORDER BY id DESC', root, root).map(decode);
}
export function show(root, id) {
  if (!/^[1-9]\d*$/.test(String(id))) throw new Error('Expected a PR number.');
  const pr = decode(get('SELECT * FROM prs WHERE id=? AND (source=? OR target=?)', id, root, root));
  if (!pr) throw new Error('Unknown PR for this workspace: ' + id);
  return pr;
}

function selection(repos) {
  if (!Array.isArray(repos) || !repos.length)
    throw new Error('Select at least one repository with --repo NAME. Use --repo . for the root.');
  for (const name of repos) {
    if (
      typeof name !== 'string' ||
      !name ||
      name.trim() !== name ||
      /[\\/\0\r\n]/.test(name) ||
      name === '..' ||
      name.toLowerCase() === '.git'
    )
      throw new Error('Select repositories by name or use . for the root.');
  }
  if (new Set(repos).size !== repos.length) throw new Error('Specify distinct repository names.');
  // Stable ordering makes retries independent of the order of --repo flags.
  const ordered = repos.filter((name) => name !== '.').sort();
  if (repos.includes('.')) ordered.unshift('.');
  return new Set(ordered);
}

// Git identity, catalog entry and actual checkout must agree for every selected repository.
async function inspect(root, names, side, includeContext = false) {
  const ws = await inspectWorkspace(root, { repoNames: names, includeContext });
  if (
    !ws?.isVmonoWorkspace ||
    ws.path !== root ||
    ws.errors.length ||
    !ws.sha ||
    (names.has('.') && (ws.dirty !== false || !ws.branch || ws.branch === 'detached'))
  )
    throw new Error(
      'Expected a clean configured workspace on a branch: ' + root + ' ' + (ws?.errors.join(', ') || '')
    );
  if (names.has('.')) await assertGitIdle(root);
  const rootEntry = { name: '.', path: root, branch: ws.branch, head: ws.sha, common: await common(root) };
  const entries = new Map();
  const verificationInputs = [];
  const records = new Map(mounts(root).map((m) => [m.name, m]));
  const repos = new Map(ws.repos.map((r) => [r.name, r]));
  for (const name of names) {
    if (name === '.') {
      entries.set(name, rootEntry);
      continue;
    }
    const m = records.get(name);
    const r = repos.get(name);
    if (!m || !r?.mounted || !ws.config.catalog.has(name) || m.path !== path.join(ws.reposDir, name))
      throw new Error('Missing or incompatible ' + side + ': ' + name);
    if (r.dirty !== false || !r.sha || !m.branch || r.branch !== m.branch)
      throw new Error('Dirty, missing or changed mount: ' + name);
    await assertGitIdle(m.path);
    entries.set(name, {
      name,
      path: m.path,
      branch: r.branch,
      head: r.sha,
      common: await common(m.path),
    });
  }
  if (
    includeContext &&
    !names.has('.') &&
    (await runGit(root, 'status', '--porcelain', '--untracked-files=all', '--', '.vmono/config.json'))
  )
    throw new Error('Commit or restore the target verification configuration first.');
  if (includeContext && ws.config.verifyCommand) {
    if (!names.has('.')) {
      verificationInputs.push({ name: '.', path: root, sha: ws.sha, common: rootEntry.common });
    }
    for (const r of ws.repos) {
      if (
        names.has(r.name) ||
        !r.mounted ||
        !r.sha ||
        !ws.config.catalog.has(r.name) ||
        r.path !== path.join(ws.reposDir, r.name)
      )
        continue;
      verificationInputs.push({
        name: r.name,
        path: r.path,
        sha: r.sha,
        common: await common(r.path),
        relative: path.relative(root, r.path),
      });
    }
  }
  return { rootEntry, entries, verificationInputs, verifyCommand: ws.config.verifyCommand };
}

export async function snapshot(source, target, prior, repos) {
  if (prior?.inputs?.length)
    throw new Error('Legacy PR has detached inputs. Review its snapshot and recreate it on branches.');
  const names = selection(prior ? prior.slices.map((s) => s.name) : repos);
  const [src, dst] = await Promise.all([
    inspect(source, names, 'source'),
    inspect(target, names, 'target', Boolean(prior)),
  ]);
  if (src.rootEntry.common !== dst.rootEntry.common)
    throw new Error('Source and target must be worktrees of the same Git repository.');
  const slices = [];
  const seen = new Set();
  for (const s of src.entries.values()) {
    const d = dst.entries.get(s.name);
    if (d.common !== s.common || s.branch === d.branch || seen.has(d.path))
      throw new Error('Missing or incompatible target: ' + s.name);
    seen.add(d.path);
    const old = prior?.slices.find((x) => x.name === s.name);
    const bases = old
      ? [old.base]
      : (await runGit(s.path, 'merge-base', '--all', s.head, d.head)).split('\n');
    const base = bases[0];
    if (
      !base ||
      bases.length !== 1 ||
      !(await ancestor(d.path, base, d.head)) ||
      !(await ancestor(s.path, base, s.head))
    )
      throw new Error('Cannot establish a shared base: ' + s.name);
    slices.push({
      name: s.name,
      common: s.common,
      child: s.path,
      branch: s.branch,
      head: s.head,
      parent: d.path,
      parentBranch: d.branch,
      base,
    });
  }
  if (prior && json(slices) !== json(prior.slices))
    throw new Error('Source snapshot or destination mapping changed after PR creation.');
  return { slices, verificationInputs: dst.verificationInputs, verifyCommand: dst.verifyCommand };
}

/** @param {{repos?: string[], summary?: string, origin?: Record<string, string> | null}} options */
export async function create(from, to, options = {}) {
  const { repos, summary = '', origin = null } = options;
  const [source, target] = await Promise.all([requireRoot(from), requireRoot(to)]);
  if (source === target) throw new Error('Source and target must differ.');
  if (typeof summary !== 'string' || summary.includes('\0') || summary.length > 2000)
    throw new Error('Invalid PR summary.');
  if (
    origin &&
    (typeof origin !== 'object' ||
      Array.isArray(origin) ||
      Object.values(origin).some((v) => typeof v !== 'string' || !v.length || v.length > 256))
  )
    throw new Error('Invalid origin metadata.');
  return exclusive(source, target, async () => {
    const { slices } = await snapshot(source, target, null, repos);
    // Target branches can advance. The same submitted heads still identify the same PR.
    // Preserve fingerprints of existing branch-only snapshots with an empty final slot.
    const key = createHash('sha256')
      .update(json([source, target, slices.map(({ base, ...s }) => s), []]))
      .digest('hex');
    const replay = decode(get('SELECT * FROM prs WHERE fingerprint=?', key));
    if (replay) return replay;
    if (slices.every((s) => s.base === s.head)) throw new Error('No committed changes to submit.');
    const last = get(
      'SELECT id,state FROM prs WHERE source=? AND target=? ORDER BY id DESC LIMIT 1',
      source,
      target
    );
    if (last && ['open', 'integrating'].includes(last.state))
      throw new Error('Resolve the existing PR #' + last.id + ' before resubmission.');
    const id = run(
      "INSERT INTO prs(source,target,summary,origin,created,snapshot,fingerprint,state,previousPr) VALUES(?,?,?,?,?,?,?,'open',?)",
      source,
      target,
      summary.trim() || path.basename(source),
      json(origin),
      Date.now(),
      json({ slices }),
      key,
      last?.state === 'rejected' ? last.id : null
    ).lastInsertRowid;
    return show(target, id);
  });
}
export function transition(root, id, action, reason) {
  const pr = show(root, id);
  if (!['reject', 'close'].includes(action)) throw new Error('Invalid PR action.');
  if (action === 'reject' && (pr.target !== root || !reason?.trim()))
    throw new Error('Reject from the target with a reason.');
  const state = action === 'reject' ? 'rejected' : 'closed';
  return exclusive(pr.source, pr.target, () =>
    tx(() => {
      if (
        !run(
          "UPDATE prs SET state=?,rejection=? WHERE id=? AND state='open'",
          state,
          reason ? json({ reason }) : null,
          id
        ).changes
      )
        throw new Error('Only an open PR can be changed.');
      return show(root, id);
    })
  );
}
export async function diff(root, id) {
  const pr = show(root, id);
  // Read the submitted commits, never the moving source branch or working files.
  const files = await Promise.all(
    pr.slices.map(async (s) => {
      // The primary Git directory normally outlives both mounted checkouts.
      if ((await common(s.common)) !== s.common) throw new Error('Repository identity changed: ' + s.name);
      const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
      const patch = await runGit(s.common, ...args, s.base, s.head, '--');
      const stat = await runGit(s.common, ...args, '--stat', s.base, s.head, '--');
      return { name: s.name, base: s.base, head: s.head, patch, stat };
    })
  );
  return { id: pr.id, files };
}
