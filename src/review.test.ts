import test from 'node:test';
import assert from 'node:assert/strict';
import { clipboardOptions, copyReview } from './review';
import type { PR, ReviewCopy } from './protocol';

const pr: PR = {
  id: 18,
  state: 'open',
  reviewInstructions: '检查 79 元\n$(echo "test")',
  source: '/tmp/shipping-79',
  target: '/tmp/shop',
  summary: '满 79 元免邮\nRelated change',
  created: 1,
  origin: { dispatchId: 'unrelated-agent' },
  slices: [
    { name: '.', branch: 'shipping-79', parentBranch: 'main', base: '123', head: '456' },
    { name: 'api', branch: 'topic/api', parentBranch: 'main', base: '789', head: 'abc' },
  ],
};
const request: ReviewCopy = {
  root: pr.target,
  id: pr.id,
  language: 'zh',
};

test('copy includes the recorded review scope and verbatim instructions, with a manual fallback', () => {
  let text = '';
  const result = copyReview(pr, request, (value) => {
    text = value;
    return true;
  });
  assert.deepEqual(result, { copied: true });
  for (const part of [
    '#18',
    '满 79 元免邮',
    pr.source,
    pr.target,
    '. (shipping-79 → main) 123..456',
    'api (topic/api → main) 789..abc',
    'vmono pr diff 18',
    'vmono pr show 18 --json',
    '审阅指令',
    pr.reviewInstructions!,
  ]) {
    assert.ok(text.includes(part), part);
  }
  assert.doesNotMatch(text, /unrelated-agent|vmono pr merge/);
  assert.deepEqual(
    copyReview(pr, request, () => false),
    { copied: false, text }
  );
  const english = copyReview({ ...pr, reviewInstructions: '' }, { ...request, language: 'en' }, () => false);
  assert.ok(!english.copied);
  assert.match(english.text, /Review this local VMono PR #18/);
  assert.doesNotMatch(english.text, /Review instructions|审阅指令/);
});

test('copy refuses stale, outgoing and mismatched requests before writing', () => {
  let writes = 0;
  for (const change of [{ state: 'merged' }, { target: pr.source }, { id: 2 }]) {
    assert.throws(() => copyReview({ ...pr, ...change }, request, () => Boolean(++writes)), /目标工作区/);
  }
  assert.equal(writes, 0);
});

test('macOS pbcopy always receives UTF-8 even under a non-UTF-8 worker locale', () => {
  const input = '检查 79.00 元 → schema';
  const options = clipboardOptions(input, 'darwin', { LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C' });
  assert.equal(options.env?.LC_ALL, 'en_US.UTF-8');
  assert.equal(options.input, input);
  assert.equal(clipboardOptions(input, 'linux', { LANG: 'C' }).env?.LANG, 'C');
});
