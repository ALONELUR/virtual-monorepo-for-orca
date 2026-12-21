import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Observe writes only after they return. Never throw a "crash" through publish's catch:
// that would execute rollback instead of preserving the durable prefix.
export async function loadCopy(root, scratch, mutant) {
  const lib = path.join(scratch, 'lib');
  fs.cpSync(path.join(root, 'lib'), lib, { recursive: true });
  if (mutant) {
    const file = path.join(lib, 'integrate.mjs');
    const text = fs.readFileSync(file, 'utf8');
    const mark = "p.phase = 'applying';\n    checkpoint(plans);";
    assert.equal(text.split(mark).length, 2, 'Review the applying mutation site');
    fs.writeFileSync(file, text.replace(mark, "p.phase = 'applying';"));
  }
  const load = name => import(pathToFileURL(path.join(lib, name)));
  // The two facades forward to the original modules. Private lock writes do not
  // change the projected PR, journal or HEADs. A restart assumes a dead lock owner.
  for (const name of ['db', 'local']) {
    fs.renameSync(path.join(lib, name + '.mjs'), path.join(lib, name + '-real.mjs'));
  }
  fs.writeFileSync(path.join(lib, 'db.mjs'), `
    import * as real from './db-real.mjs';
    export * from './db-real.mjs';
    export const observer = {};
    let inside = false;
    export function tx(fn) {
      inside = true;
      let value;
      try { value = real.tx(fn); } finally { inside = false; }
      observer.capture?.('COMMIT');
      return value;
    }
    export function run(sql, ...args) {
      const value = real.run(sql, ...args);
      if (!inside) observer.capture?.(sql.split(' ').slice(0, 2).join(' '));
      return value;
    }
  `);
  fs.writeFileSync(path.join(lib, 'local.mjs'), `
    import * as real from './local-real.mjs';
    import { observer } from './db.mjs';
    export * from './local-real.mjs';
    export async function runGit(cwd, ...args) {
      const value = await real.runGit(cwd, ...args);
      if (args.includes('--ff-only')) observer.capture?.('merge --ff-only', cwd);
      if (args.includes('--keep')) observer.capture?.('reset --keep', cwd);
      return value;
    }
  `);
  return { ...await load('db.mjs'), ...await load('transaction.mjs'), dispose: (await load('integrate.mjs')).dispose };
}

const key = state => JSON.stringify(state, (field, value) => field === 'stage' ? '<stage>' : value);
const names = ['.', 'api'];

export async function explore(api, f, mask, stats) {
  const { parent, repo, git, worker, save, command } = f;
  const child = worker('feature');
  const pair = root => [root, repo(root, 'api')];
  const targets = pair(parent);
  const heads = dirs => dirs.map(dir => git(dir, 'rev-parse', 'HEAD'));
  const before = heads(targets);
  pair(child).forEach((dir, i) => {
    if (mask[i] === '1') save(dir, 'delivered', names[i] + ' change');
  });
  const source = heads(pair(child));
  const pr = command(child, 'pr', 'create', '--target', parent, '--repo', '.', '--repo', 'api');
  const { db, get, run, checkpoint, observer, merge, recover } = api;
  const queue = [], seen = new Map();
  const summary = s => ({
    pr: s.pr.state, phase: s.journal?.phase ?? null,
    plans: s.journal?.plans.map(p => p.phase) ?? [],
    candidates: s.journal?.plans.filter(p => p.after).map(p => p.name) ?? [],
    heads: s.heads.map((h, i) => h === before[i] ? 'before' : h === expected?.[i] ? 'after' : h),
  });
  let expected;
  function read() {
    const row = get('SELECT state, results FROM prs WHERE id=?', pr.id);
    return { pr: row, journal: checkpoint(parent), heads: heads(targets) };
  }
  function restore(s) {
    // Only the disposable Git fixture is ever rewound. Recreate the candidate
    // registrations which normal completion removed, using their original paths.
    for (const [i, dir] of targets.entries()) {
      assert.ok(dir.startsWith(f.dir + path.sep));
      git(dir, 'reset', '--keep', s.heads[i]);
    }
    run('DELETE FROM integrations');
    run('UPDATE prs SET state=?,results=?,mergedAt=NULL,rejection=NULL WHERE id=?',
      s.pr.state, s.pr.results, pr.id);
    if (s.journal) {
      const { target, source, pr: id, phase, squash, plans } = s.journal;
      for (const p of plans) {
        const dir = path.dirname(p.stage);
        assert.ok(path.dirname(dir) === process.env.TMPDIR && targets.includes(p.parent));
        fs.mkdirSync(dir);
        if (p.after) git(p.parent, 'worktree', 'add', '--detach', p.stage, p.after);
      }
      run('INSERT INTO integrations(target,source,pr,phase,squash,plans) VALUES(?,?,?,?,?,?)',
        target, source, id, phase, squash, JSON.stringify(plans));
    }
    assert.equal(key(read()), key(s), 'Snapshot restoration failed');
  }
  function add(s, trace) {
    const k = key(s);
    if (!seen.has(k)) {
      seen.set(k, seen.size);
      queue.push({ s, trace });
      stats.states.push({ ...summary(s), snapshot: JSON.parse(k) });
      assert.ok(queue.length <= 128, 'State space changed, no fixed point within safety limit');
    }
    return seen.get(k);
  }
  function check(s, path) {
    const fail = message => { throw Object.assign(new Error(message), { counterexample: path }); };
    if (s.pr.state === 'integrating') {
      if (s.journal?.pr !== pr.id) fail('Integrating PR lost its recovery checkpoint');
      return;
    }
    if (s.journal) fail('Terminal or open PR still owns a checkpoint');
    if (s.pr.state === 'open') {
      if (key(s.heads) !== key(before)) fail('Open PR left a target advanced');
      if (s.pr.results !== null) fail('Open PR has published results');
    } else if (s.pr.state === 'merged') {
      if (key(s.heads) !== key(expected)) fail('Merged PR did not publish both candidates');
      const results = names.map((name, i) => ({ name, parent: targets[i], before: before[i], after: expected[i] }));
      if (key(JSON.parse(s.pr.results)) !== key(results)) fail('PR results disagree with the target Git refs');
    } else fail('Unexpected PR state: ' + s.pr.state);
  }

  // Independent candidate oracle: a fast-forward of one new commit per changed
  // repository, squashed with the production message and a fixed author/date.
  expected = targets.map((dir, i) => mask[i] === '0' ? before[i] :
    git(dir, 'commit-tree', git(dir, 'rev-parse', source[i] + '^{tree}'),
      '-p', before[i], '-m', 'Virtual Monorepo #' + pr.id + ' ' + pr.summary));
  stats.before = before;
  stats.expected = expected;
  add(read(), []);
  for (const [from, { s, trace }] of queue.entries()) {
    const actions = s.journal ? ['abort', 'resume'] : s.pr.state === 'open' ? ['merge'] : [];
    for (const action of actions) {
      const refuse = action === 'resume' && s.journal.phase === 'rolling-back';
      // Refused resume leaves physical stages in place. Run it last for this
      // state and dispose these restored fixtures before exploring the next one.
      restore(s);
      const events = [];
      observer.capture = (event, cwd) => events.push({
        event: cwd ? event + ' ' + names[targets.indexOf(cwd)] : event, state: read(),
      });
      let error;
      try {
        if (action === 'merge') await merge(parent, pr.id);
        else await recover(parent, action, pr.id);
      } catch (e) { error = e; }
      finally { observer.capture = undefined; }
      const final = read();
      const edge = { from, action, cuts: [] };
      stats.edges.push(edge);
      const steps = [...trace, { action, from }];
      for (const { event, state } of events) {
        steps.push({ event, ...summary(state) });
        check(state, steps);
        edge.cuts.push({ event, to: add(state, [...steps]) });
      }
      check(final, steps);
      assert.deepEqual(heads(pair(child)), source);
      assert.equal(db().prepare('SELECT count(*) n FROM locks').get().n, 0);
      if (refuse) {
        assert.match(error?.message ?? '', /Rollback already started/);
        assert.equal(key(final), key(s));
        await api.dispose(s.journal.plans);
      } else {
        if (error) throw error;
        if (final.pr.state !== (action === 'abort' ? 'open' : 'merged'))
          throw Object.assign(new Error('Uninterrupted ' + action + ' did not converge'), { counterexample: steps });
      }
      edge.end = add(final, steps);
    }
  }
  assert.ok(stats.states.some(s => s.pr === 'merged'));
  assert.ok(stats.states.some(s => s.phase === 'rolling-back'));
  assert.ok(stats.edges.some(e => e.action === 'resume'));
  assert.ok(stats.edges.some(e => e.action === 'abort'));
  for (const op of ['merge --ff-only', 'reset --keep']) {
    for (const [i, name] of names.entries()) {
      if (mask[i] === '1')
        assert.ok(stats.edges.some(e => e.cuts.some(c => c.event === op + ' ' + name)),
          'Missing observation point: ' + op + ' ' + name);
    }
  }
  stats.fixedPoint = true;
}
