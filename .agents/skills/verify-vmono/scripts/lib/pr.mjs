import assert from 'node:assert/strict';

export function pr({ src, dst, home, cli, fail, git, head, save, write, read, repo }) {
  const api = repo(src, 'api'), web = repo(src, 'web');
  const targetApi = repo(dst, 'api'), targetWeb = repo(dst, 'web');
  // Record success outside the candidate. Its temporary worktrees disappear after preview.
  const verifyCommand = [
    'test "$(cat repos/api/change)" = ready',
    'test "$(cat repos/web/seed)" = web',
    'test ! -e source-only',
    'echo "$VMONO_VERIFY_REPOS" >> "$VMONO_HOME/verified"',
  ].join(' && ');
  save(dst, '.vmono/config.json', JSON.stringify({ verifyCommand }));
  cli(src, 'mount', 'api', 'web', '--from', dst);
  const create = (...args) => cli(src, 'pr', 'create', '--target', dst, ...args);
  const review = (...args) => cli(dst, 'pr', ...args);
  const names = rows => rows.map(r => r.name);

  save(src, 'source-only', 'draft');
  const first = create('--repo', '.');
  assert.deepEqual(names(first.slices), ['.']);
  assert.equal(review('reject', String(first.id), '--reason', 'revise').state, 'rejected');
  assert.equal(create('--repo', '.').state, 'rejected');
  save(src, 'source-only', 'revised');
  const revised = create('--repo', '.');
  assert.equal(revised.previousPr, first.id);
  assert.equal(cli(src, 'pr', 'close', String(revised.id)).state, 'closed');

  save(api, 'change', 'draft');
  save(api, 'change', 'ready');
  write(web, 'seed', 'unfinished');
  write(targetWeb, 'seed', 'local');
  fail(src, /Select at least/, 'pr', 'create', '--target', dst);
  fail(src, /distinct/, 'pr', 'create', '--target', dst, '--repo', 'api', '--repo', 'api');
  fail(src, /web/, 'pr', 'create', '--target', dst, '--repo', 'web');
  const submitted = create('--repo', 'api');
  const id = String(submitted.id);
  assert.equal(create('--repo', 'api').id, submitted.id);
  assert.deepEqual(names(submitted.slices), ['api']);
  assert.equal(submitted.slices[0].head, head(api));
  fail(src, /Active PR/, 'unmount', 'api');
  assert.deepEqual(review('list').filter(r => r.state === 'open').map(r => r.id), [submitted.id]);
  const diff = review('diff', id);
  assert.deepEqual(names(diff.files), ['api']);
  assert.match(diff.files[0].patch, /\+ready/);

  const refs = () => [dst, targetApi, targetWeb].map(cwd =>
    git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)'));
  const heads = () => [dst, targetApi, targetWeb, src, api, web].map(head);
  const before = heads(), beforeRefs = refs();
  const checks = () => read(home, 'verified').trim().split('\n').map(line => Object.keys(JSON.parse(line)).sort());
  const preview = review('merge', id, '--dry-run');
  assert.equal(preview.state, 'preview');
  assert.deepEqual(names(preview.changes), ['api']);
  assert.deepEqual(checks(), [['.', 'api', 'web']]);
  assert.deepEqual(refs(), beforeRefs);
  assert.deepEqual(heads(), before);
  assert.equal(review('show', id).state, 'open');
  assert.equal(cli(dst, 'recovery', 'status').checkpoint, null);

  const merged = review('merge', id);
  assert.equal(merged.state, 'merged');
  assert.deepEqual(names(merged.results), ['api']);
  assert.deepEqual(checks(), [['.', 'api', 'web'], ['.', 'api', 'web']]);
  const [result] = merged.results;
  assert.equal(result.before, before[1]);
  assert.deepEqual(heads(), before.with(1, result.after));
  assert.equal(git(targetApi, 'rev-list', '--count', result.before + '..HEAD'), '1');
  assert.equal(read(targetApi, 'change'), 'ready');
  assert.equal(read(targetWeb, 'seed'), 'local');
  assert.equal(read(web, 'seed'), 'unfinished');
  assert.equal(cli(src, 'pr', 'show', id).state, 'merged');
  fail(src, /Preserving/, 'cleanup');
  write(web, 'seed', 'web');
  cli(src, 'cleanup');
  assert.equal(cli(src, 'status').mountedCount, 0);
}
