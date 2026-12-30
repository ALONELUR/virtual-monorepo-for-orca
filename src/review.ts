import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { join } from 'node:path';
import { translator } from './i18n';
import type { CopyResult, PR, ReviewCopy } from './protocol';

export function clipboardOptions(
  input: string | Buffer,
  platform = process.platform,
  env = process.env
): SpawnSyncOptions {
  return {
    input,
    // pbcopy infers the stdin encoding from the locale. GUI workers can have no locale.
    env: platform === 'darwin' ? { ...env, LC_ALL: 'en_US.UTF-8' } : env,
    timeout: 3000,
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  };
}

// Components panels have no DOM clipboard. Keep all PR and user text on stdin.
function writeClipboard(text: string): boolean {
  const write = (file: string, args: string[], input: string | Buffer = text) => {
    const result = spawnSync(file, args, clipboardOptions(input));
    return !result.error && result.status === 0;
  };
  if (process.platform === 'darwin') return write('/usr/bin/pbcopy', []);
  if (process.platform === 'win32' && process.env.SystemRoot)
    return write(join(process.env.SystemRoot, 'System32', 'clip.exe'), [], Buffer.from(text, 'utf16le'));
  if (process.platform === 'linux') {
    if (process.env.WAYLAND_DISPLAY && write('/usr/bin/wl-copy', [])) return true;
    if (process.env.DISPLAY) return write('/usr/bin/xclip', ['-selection', 'clipboard']);
  }
  return false;
}

export function copyReview(pr: PR, request: ReviewCopy, write = writeClipboard): CopyResult {
  const t = translator(request.language);
  if (pr.state !== 'open' || pr.target !== request.root || pr.id !== request.id)
    throw new Error(t('This PR is no longer open in the target workspace.'));
  const text = [
    t('Review this local VMono PR') + ' #' + pr.id + ' · ' + JSON.stringify(pr.summary),
    t('Source worktree') + ' · ' + pr.source,
    t('Target worktree') + ' · ' + pr.target,
    '',
    t(
      'Review the listed commits. Report blockers and their locations. Merge only when authorized and all review conditions are met.'
    ),
    ...pr.slices.map(
      ({ name, branch, parentBranch, base, head }) =>
        '- ' + name + ' (' + [branch, parentBranch].filter(Boolean).join(' → ') + ') ' + base + '..' + head
    ),
    t('Inspect the diff in the target worktree with') + ' `vmono pr diff ' + pr.id + '`',
    t('Before merging, check the latest review instructions in') + ' `vmono pr show ' + pr.id + ' --json`',
    ...(pr.reviewInstructions ? ['', t('Review instructions'), pr.reviewInstructions] : []),
  ].join('\n');
  return write(text) ? { copied: true } : { copied: false, text };
}
