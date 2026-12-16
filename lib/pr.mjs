import path from 'node:path';
import { get, run, tx, locked, mounts } from './db.mjs';
import { assignment, cleanup, prs } from './runtime.mjs';
import { apply, prepare, rollback, dispose } from './integrate.mjs';
import { inspectWorkspace } from './workspace.mjs';
import { runGit } from './local.mjs';

async function snapshot(child) {
  const a = assignment(child);
  if (a?.state !== 'ready' || !a.dispatchId) throw new Error('Run setup and bind the Orca dispatch first.');
  const ws = await inspectWorkspace(child);
  if (
    !ws?.isVmoWorkspace ||
    ws.errors.length ||
    ws.dirty !== false ||
    !ws.sha ||
    !ws.branch ||
    ws.branch === 'detached'
  )
    throw new Error('Expected a clean configured child worktree on a branch.');
  const slices = [
    {
      name: '.',
      parent: a.parent,
      parentBranch: a.branch,
      child,
      base: a.base,
      head: ws.sha,
      branch: ws.branch,
    },
  ];
  const records = mounts(child);
  if (records.length !== a.inputs.length) throw new Error('Mount set changed.');
  for (const input of a.inputs) {
    const m = records.find((m) => m.name === input.name);
    const r = ws.repos.find((r) => r.name === input.name);
    if (
      !r?.mounted ||
      !r.sha ||
      r.dirty !== false ||
      r.access !== input.access ||
      m?.base !== input.sha ||
      m.src !== input.path ||
      (m.branch || 'detached') !== r.branch ||
      (r.access === 'read-only' && r.sha !== input.sha)
    )
      throw new Error('Dirty, missing or changed mount: ' + input.name);
    if (input.access === 'write') {
      await runGit(r.path, 'merge-base', '--is-ancestor', input.sha, r.sha);
      slices.push({
        name: r.name,
        child: r.path,
        branch: r.branch,
        head: r.sha,
        parent: input.path,
        parentBranch: input.branch,
        base: input.sha,
      });
    }
  }
  return { a, slices };
}

export async function submit(child, summary = '') {
  return locked('setup:' + child, async () => {
    const { a, slices } = await snapshot(child);
    if (!a.write.length) throw new Error('Read-only assignments cannot submit a PR.');
    return tx(() => {
      const open = get("SELECT * FROM prs WHERE assignment=? AND state IN ('queued','integrating')", a.id);
      const payload = JSON.stringify(slices);
      if (open) {
        if (open.slices !== payload)
          throw new Error('PR already submitted with other commits. Ask the coordinator to reject it first.');
      } else {
        run(
          "INSERT INTO prs(assignment,parent,dispatchId,summary,slices,created,state) VALUES(?,?,?,?,?,?,'queued')",
          a.id,
          a.parent,
          a.dispatchId,
          summary,
          payload,
          Date.now()
        );
      }
      return prs(child).findLast((p) => p.assignment === a.id);
    });
  });
}

const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
function rejection(pr, reason, repo, files = []) {
  const body =
    'VMO PR #' + pr.id + ' (' + pr.name + '): ' + reason + '. Repair the child and run vmo pr submit again.';
  return {
    pr: pr.id,
    dispatchId: pr.dispatchId,
    taskId: pr.taskId,
    repo,
    files,
    reason,
    send:
      'orca orchestration send --to dispatch:' +
      pr.dispatchId +
      ' --subject ' +
      quote('VMO PR #' + pr.id) +
      ' --body ' +
      quote(body),
  };
}

export function status(parent) {
  const pending = get('SELECT * FROM integrations WHERE parent=?', parent);
  return {
    checkpoint: pending ? { pr: pending.pr, plans: JSON.parse(pending.plans) } : null,
    queue: prs(parent).filter((p) => p.parent === parent && ['queued', 'integrating'].includes(p.state)),
  };
}

function finish(pr, state, reason = null) {
  tx(() => {
    if (
      !run("UPDATE prs SET state=?,rejection=? WHERE id=? AND state='integrating'", state, reason, pr.id)
        .changes
    )
      throw new Error('PR claim lost.');
    if (state === 'merged') run("UPDATE assignments SET state='merged' WHERE id=?", pr.assignment);
    run('DELETE FROM integrations WHERE parent=? AND pr=?', pr.parent, pr.id);
  });
}

export async function integrate(parent, selector, options = {}) {
  return locked('integrate:' + parent, () =>
    locked('mount:' + parent, async () => {
      const { checkpoint, queue } = status(parent);
      const pr = queue[0];
      if (options.abort) {
        if (!checkpoint || checkpoint.pr !== pr?.id) throw new Error('No interrupted integration.');
        await rollback(checkpoint.plans);
        await dispose(checkpoint.plans);
        finish(pr, 'queued');
        return { aborted: pr.id };
      }
      if (checkpoint)
        throw new Error(
          'Interrupted integration. Check vmo integrate --status and use --abort before retrying.'
        );
      if (!pr) throw new Error('No queued PR.');
      if (selector !== pr.name && path.resolve(parent, selector) !== pr.child)
        throw new Error('Next PR is #' + pr.id + ' ' + pr.name + '. Integrate or reject it first.');
      if (options.reason) {
        const details = rejection(pr, options.reason);
        if (
          !run(
            "UPDATE prs SET state='rejected',rejection=? WHERE id=? AND state='queued'",
            JSON.stringify(details),
            pr.id
          ).changes
        )
          throw new Error('PR claim lost.');
        return details;
      }
      const dry = options['dry-run'];
      if (!dry)
        tx(() => {
          if (!run("UPDATE prs SET state='integrating' WHERE id=? AND state='queued'", pr.id).changes)
            throw new Error('PR claim lost.');
          run("INSERT INTO integrations VALUES(?,?,'[]')", parent, pr.id);
        });
      const save = (plans) => {
        if (!dry)
          run('UPDATE integrations SET plans=? WHERE parent=? AND pr=?', JSON.stringify(plans), parent, pr.id);
      };
      let plans = [];
      try {
        const ws = await inspectWorkspace(parent);
        if (!ws?.isVmoWorkspace || ws.errors.length || ws.dirty !== false)
          throw new Error('Check parent workspace configuration and uncommitted changes.');
        const check = async () => {
          const { a, slices } = await snapshot(pr.child).catch((error) => {
            error.childChanged = true;
            throw error;
          });
          if (a.id !== pr.assignment || JSON.stringify(slices) !== JSON.stringify(pr.slices))
            throw Object.assign(new Error('Child changed after PR submission.'), { childChanged: true });
          for (const s of slices.slice(1)) {
            if (
              !ws.repos.some(
                (m) =>
                  m.name === s.name &&
                  m.mounted &&
                  m.access === 'write' &&
                  m.path === s.parent &&
                  m.branch === s.parentBranch
              ) ||
              ws.config.catalog.get(s.name)?.access !== 'write'
            )
              throw new Error('Parent mount changed: ' + s.name);
          }
          return a.inputs.filter((i) => i.access === 'read-only');
        };
        const readInputs = await check();
        plans = await prepare(pr.slices, {
          squash: !options['no-squash'],
          dryRun: dry,
          message: 'VMO #' + pr.id + ' ' + (pr.summary || pr.name),
          checkpoint: save,
          readInputs,
          verifyCommand: options['skip-checks'] ? null : ws.config.verifyCommand,
        });
        await check();
        if (!dry) {
          await apply(plans, save);
          finish(pr, 'merged');
        }
      } catch (error) {
        if (!dry) {
          await rollback(plans);
          if (!error.files && !error.childChanged && !error.verificationFailed) {
            finish(pr, 'queued');
            throw error;
          }
          error.details = rejection(pr, error.message, error.repo, error.files);
          finish(pr, 'rejected', JSON.stringify(error.details));
        }
        throw error;
      } finally {
        await dispose(plans);
      }
      const result = {
        pr: pr.id,
        state: dry ? 'preview' : 'merged',
        changes: plans
          .filter((p) => p.phase !== 'read-only')
          .map(({ name, before, after }) => ({ name, before, after })),
      };
      if (!dry && options.cleanup) {
        try {
          await cleanup(pr.child);
        } catch (error) {
          result.cleanupWarning = error.message;
        }
      }
      return result;
    })
  );
}
