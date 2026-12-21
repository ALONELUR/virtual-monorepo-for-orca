import assert from 'node:assert/strict';
import { join } from 'node:path';

export function catalog({ dir, dst, src, cli, fail, git, save, read, head, repo }) {
  const entries = () => JSON.parse(read(src, '.vmono/repos.json'));
  assert.deepEqual(entries().map(r => r.name), ['api', 'web']);
  assert.equal(git(dst, 'check-ignore', 'repos/api'), 'repos/api');
  cli(src, 'repo', 'add', 'docs', '--base', 'main');
  fail(src, /already declared/, 'repo', 'add', 'docs');
  cli(src, 'repo', 'edit', 'docs', '--base', 'release');
  assert.equal(cli(src, 'repo', 'list').repos.find(r => r.name === 'docs').baseBranch, 'release');
  assert.equal(entries().find(r => r.name === 'docs').base, 'release');
  cli(src, 'repo', 'remove', 'docs');
  assert.deepEqual(entries().map(r => r.name), ['api', 'web']);
  assert.deepEqual(cli(src, 'setup').mounts, []);

  const main = repo(dst, 'api'), before = head(main);
  const next = save(join(dir, 'api'), 'release', 'upstream');
  assert.equal(cli(src, 'repo', 'fetch', 'api').base, next);
  assert.equal(git(main, 'rev-parse', 'origin/main'), next);
  assert.equal(head(main), before);
  assert.equal(cli(src, 'status').mountedCount, 0);

  const config = entries();
  config.find(r => r.name === 'api').autoMount = true;
  save(src, '.vmono/repos.json', JSON.stringify(config));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(cli(src, 'setup').mounts.map(r => r.name), ['api']);
    assert.equal(head(repo(src, 'api')), next);
  }
  assert.equal(cli(src, 'status').mountedCount, 1);
  cli(src, 'cleanup');
  assert.equal(cli(src, 'status').mountedCount, 0);
  assert.equal(head(main), before);
}
