import { run, tx, exclusive, checkpoint } from './db.mjs';
import { snapshot, show } from './pr.mjs';
import { prepare, apply, rollback, dispose } from './integrate.mjs';
import { runGit } from './local.mjs';

function finish(pr, state, plans = [], rejection = null) {
  const results = plans
    .filter((p) => p.phase !== 'read-only')
    .map(({ name, parent, before, after }) => ({ name, parent, before, after }));
  tx(() => {
    if (
      !run(
        "UPDATE prs SET state=?,results=?,mergedAt=?,rejection=? WHERE id=? AND state='integrating'",
        state,
        state === 'merged' ? JSON.stringify(results) : null,
        state === 'merged' ? Date.now() : null,
        rejection && JSON.stringify(rejection),
        pr.id
      ).changes
    )
      throw new Error('Integration ownership lost.');
    run('DELETE FROM integrations WHERE pr=?', pr.id);
  });
  return show(pr.target, pr.id);
}

async function publish(pr, squash, dry, interrupted) {
  const { source, target, id } = pr;
  let plans = [];
  const save = (phase, rows) => {
    if (
      !dry &&
      !run('UPDATE integrations SET phase=?,plans=? WHERE pr=?', phase, JSON.stringify(rows), id).changes
    )
      throw new Error('Missing integration checkpoint.');
  };
  const check = () => snapshot(source, target, pr);
  const { verificationInputs, verifyCommand } = await check();
  const checkInputs = async () => {
    const current = await check();
    if (JSON.stringify(current.verificationInputs) !== JSON.stringify(verificationInputs))
      throw new Error('Verification inputs changed during integration.');
  };
  if (!dry && !interrupted)
    tx(() => {
      if (!run("UPDATE prs SET state='integrating' WHERE id=? AND state='open'", id).changes)
        throw new Error('PR is no longer open.');
      run(
        "INSERT INTO integrations(target,source,pr,phase,squash,plans) VALUES(?,?,?,'preparing',?,'[]')",
        target,
        source,
        id,
        Number(squash)
      );
    });
  if (interrupted?.phase === 'applying') {
    // Only a fully verified candidate set can reach this durable boundary.
    plans = interrupted.plans;
    const reads = plans.filter((p) => p.phase === 'read-only');
    if (
      verifyCommand &&
      (reads.length !== verificationInputs.length ||
        reads.some(
          (p, i) =>
            p.name !== verificationInputs[i].name ||
            p.sha !== verificationInputs[i].sha ||
            p.parent !== verificationInputs[i].path
        ))
    )
      throw new Error('Verification inputs changed since interruption. Check before aborting.');
    const writes = plans.filter((p) => p.phase !== 'read-only');
    if (
      writes.length !== pr.slices.length ||
      writes.some(
        (p, i) =>
          !p.after || !p.before || Object.entries(pr.slices[i]).some(([key, value]) => p[key] !== value)
      )
    )
      throw new Error('Incomplete recovery plan. Check the recorded participants before aborting.');
    for (const p of writes) {
      const head = await runGit(p.parent, 'rev-parse', 'HEAD');
      if (head !== p.before && (head !== p.after || p.phase === 'prepared'))
        throw new Error('Parent HEAD changed: ' + p.name);
    }
  }
  try {
    if (!plans.length) {
      if (interrupted) await dispose(interrupted.plans);
      plans = await prepare(pr.slices, {
        squash,
        dryRun: dry,
        message: 'Virtual Monorepo #' + id + ' ' + pr.summary,
        readInputs: verificationInputs,
        verifyCommand,
        checkpoint: (rows) => save('preparing', rows),
      });
      await checkInputs();
      if (dry)
        return {
          id,
          state: 'preview',
          changes: plans
            .filter((p) => p.phase !== 'read-only')
            .map(({ name, before, after }) => ({ name, before, after })),
        };
      save('applying', plans);
    }
    await apply(plans, (rows) => save('applying', rows));
    await checkInputs();
    for (const p of plans.filter((p) => p.phase !== 'read-only')) {
      if ((await runGit(p.parent, 'rev-parse', 'HEAD')) !== p.after)
        throw new Error('Parent advanced unexpectedly: ' + p.name);
    }
  } catch (err) {
    if (!dry) {
      // prepare may have checkpointed candidates before returning its plans.
      if (!plans.length) plans = checkpoint(target)?.plans ?? [];
      save('rolling-back', plans);
      await rollback(plans);
      await dispose(plans);
      const rejected = err.files || err.verificationFailed;
      const details = { reason: err.message, repo: err.repo, files: err.files || [], origin: pr.origin };
      finish(pr, rejected ? 'rejected' : 'open', [], rejected ? details : null);
      err.details = details;
    }
    throw err;
  } finally {
    if (dry) await dispose(plans);
  }
  // Keep the applied plans recoverable until every temporary worktree is gone.
  // A cleanup failure can be retried without undoing a verified integration.
  await dispose(plans);
  return finish(pr, 'merged', plans);
}

export async function merge(root, id, { dryRun = false, squash = true } = {}) {
  const { source, target } = show(root, id);
  if (target !== root) throw new Error('Merge from the target workspace.');
  return exclusive(source, target, async () => {
    const pr = show(root, id);
    if (pr.state === 'merged') return pr;
    if (pr.state !== 'open') throw new Error('Expected an open PR.');
    return publish(pr, squash, dryRun);
  });
}

export async function recover(root, action, expected) {
  const entry = checkpoint(root);
  if (action === 'status') return { checkpoint: entry };
  if (!entry || entry.target !== root || (expected && entry.pr !== expected))
    throw new Error('No interrupted integration at this target.');
  return exclusive(
    entry.source,
    root,
    async () => {
      const row = checkpoint(root);
      if (!row || row.pr !== entry.pr) throw new Error('Recovery state changed.');
      const pr = show(root, row.pr);
      if (action === 'resume') {
        if (row.phase === 'rolling-back') throw new Error('Rollback already started. Use recovery abort.');
        return publish(pr, Boolean(row.squash), false, row);
      }
      if (action !== 'abort') throw new Error('Use status, resume or abort.');
      run("UPDATE integrations SET phase='rolling-back' WHERE pr=?", row.pr);
      await rollback(row.plans);
      await dispose(row.plans);
      finish(pr, 'open');
      return { aborted: row.pr };
    },
    true
  );
}
