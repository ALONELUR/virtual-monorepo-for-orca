// Bounded projection for the alignment panel. All associations here are display-only.
function text(value, max = 160) {
  return String(typeof value === 'object' && value !== null ? JSON.stringify(value) : (value ?? '')).slice(0, max);
}
const actor = (o) => text(o?.dispatch || o?.session || o?.thread, 12);

export function panelView(store) {
  const { jobs: recent, leases, seq } = store.list({ limit: 16 });
  const active = store.list({ queue: true, limit: 24 }).jobs;
  const jobs = [...active, ...recent.filter((j) => !active.some((a) => a.id === j.id))].slice(0, 24);
  const events = store
    .all('SELECT * FROM events ORDER BY seq DESC LIMIT 50')
    .map((e) => ({ ...e, payload: JSON.parse(e.payload) }));
  const reports = store
    .all("SELECT * FROM events WHERE kind='report' ORDER BY seq DESC LIMIT 12")
    .map((e) => ({ ...e, payload: JSON.parse(e.payload) }));
  const modules = store.latestModules(12);

  function association(origin, at) {
    if (!origin) return '';
    const key = ['dispatch', 'session', 'thread'].find((k) => origin[k]);
    const matches = key
      ? jobs.filter((j) => j.origin?.[key] === origin[key])
      : jobs.filter(
          (j) => origin.cwd && j.origin?.cwd === origin.cwd && Math.abs(at - j.created) <= store.associationWindow
        );
    return matches.length
      ? (key ? 'Same session' : 'Inferred') +
          ' · ' +
          matches
            .slice(0, 4)
            .map((j) => j.id.slice(0, 7))
            .join(', ')
      : '';
  }

  const timeline = events.map(({ seq, kind, at, job, payload: p }) => {
    const origin = p.origin;
    const possible = job ? '' : association(origin, at);
    const git = Array.isArray(p.git)
      ? p.git
          .filter(Boolean)
          .map((r) =>
            [
              text(r.name),
              text(r.branch),
              text(r.sha, 8),
              r.dirty ? 'dirty' : r.dirty === false ? 'clean' : 'unknown',
            ]
              .filter(Boolean)
              .join(' ')
          )
          .join(' · ')
      : null;
    return {
      seq,
      kind,
      at,
      job,
      possible,
      late: Boolean(p.late),
      actor: actor(origin),
      detail: text(
        p.summary ??
          p.line ??
          p.reason ??
          p.warning ??
          p.error ??
          (kind === 'receipt' ? 'exit ' + (p.code ?? p.signal ?? 'unknown') : null) ??
          git ??
          p.goal ??
          p.kind ??
          p.resources ??
          ''
      ),
    };
  });

  return {
    seq,
    leases: leases.slice(0, 24),
    jobs: jobs.map((j) => ({
      id: j.id,
      state: j.state,
      actor: actor(j.origin),
      cwd: text(j.origin?.cwd),
      extra: text(
        {
          summary: j.input.summary,
          skill: j.input.skill,
          modules: j.input.modules,
          input: j.input.input,
          note: j.input.note,
          source: j.input.source,
          argv: j.input.argv,
        },
        290
      ),
      goal: text(j.input.goal || j.input.summary || j.input.argv || 'Holding shared lane'),
      target: text(j.input.target),
      warnings: j.warnings.map((v) => text(v)),
      retryOf: j.retryOf,
    })),
    reports: reports.map(({ seq, job, payload: p }) => ({
      seq,
      job,
      actor: actor(p.origin),
      run: text(p.run),
      kind: text(p.kind || 'note'),
      summary: text(p.summary ?? p.goal ?? p.conclusion ?? p.note ?? p.kind),
      extra: text(
        {
          input: p.input,
          missing: p.missing,
          conclusion: p.conclusion,
          evidence: p.evidence,
          warnings: p.warnings,
          plan: p.plan,
        },
        350
      ),
      late: Boolean(p.late),
    })),
    modules: modules.map((m) => ({
      module: text(m.module),
      task: text(m.task),
      status: text(m.gateStatus || m.status),
      type: text(m.type),
      run: text(m.runId || m.run),
      gateCommit: text(m.gateCommit, 12),
      deployed: Array.isArray(m.deployments)
        ? text(
            m.deployments
              .filter((d) => d?.ticketIds?.length || d?.deploymentIds?.length || d?.summary)
              .map((d) =>
                [d.name, d.lane, d.scmVersion, d.summary, d.ticketIds || d.deploymentIds, d.skipped ? 'skipped' : '']
                  .filter(Boolean)
                  .join(' · ')
              )
              .join(' / ')
          )
        : text(m.deployed),
      commit: text(m.buildCommit || m.commit, 12),
      missing: text(m.missing),
      lane: text(m.requestedEnv || m.lane),
    })),
    timeline,
  };
}
