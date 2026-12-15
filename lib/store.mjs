import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { publicData, resources } from './context.mjs';

const encode = (value) => JSON.stringify(publicData(value));
const jobRow = (row) =>
  row && {
    ...row,
    input: JSON.parse(row.input),
    origin: JSON.parse(row.origin),
    warnings: JSON.parse(row.warnings),
  };

export class Store {
  privateInputs = new Map();
  constructor(file, { leaseSeconds = 600, associationWindowSeconds = 120 } = {}) {
    this.ttl = Number(leaseSeconds || 600) * 1000;
    if (!Number.isFinite(this.ttl) || this.ttl < 100) throw new Error('Invalid leaseSeconds');
    this.associationWindow = (Number(associationWindowSeconds) || 120) * 1000;
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS jobs(
        id TEXT PRIMARY KEY, requestKey TEXT UNIQUE, retryOf TEXT, input TEXT NOT NULL,
        origin TEXT NOT NULL, state TEXT NOT NULL, created INTEGER, pid INTEGER, exitCode INTEGER,
        warnings TEXT NOT NULL, volatile INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS leases(
        resource TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES jobs(id), expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events(
        seq INTEGER PRIMARY KEY, job TEXT, kind TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history ON events(job,seq);
      CREATE INDEX IF NOT EXISTS states ON jobs(state);
    `);
  }

  keysFor(input, aliases = []) {
    return resources(input, aliases);
  }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }
  get(sql, ...args) {
    return this.db.prepare(sql).get(...args);
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }

  latestModules(limit = 12) {
    const byName = new Map();
    const observations = this.db.prepare(`SELECT json_extract(payload,'$.modules') AS modules
      FROM events WHERE kind='report' AND json_type(payload,'$.modules')='array' ORDER BY seq DESC`);
    for (const row of observations.iterate()) {
      for (const item of JSON.parse(row.modules)) {
        const name = item?.module;
        if (typeof name !== 'string' || !name || byName.has(name)) continue;
        byName.set(name, item);
        if (byName.size === limit) return [...byName.values()];
      }
    }
    return [...byName.values()];
  }

  position(job) {
    if (job.state !== 'queued') return null;
    const keys = this.keysFor(job.input);
    const earlier = this.all(
      "SELECT input FROM jobs WHERE state='queued' AND rowid < (SELECT rowid FROM jobs WHERE id=?)",
      job.id
    );
    return 1 + earlier.filter((r) => this.keysFor(JSON.parse(r.input)).some((k) => keys.includes(k))).length;
  }

  job(id) {
    const row = jobRow(this.get('SELECT * FROM jobs WHERE id=?', id));
    if (!row) throw new Error('Unknown job: ' + id);
    return { ...row, position: this.position(row), leases: this.all('SELECT * FROM leases WHERE owner=?', id) };
  }

  event(job, kind, payload) {
    return this.run(
      'INSERT INTO events(job,kind,at,payload) VALUES (?,?,?,?)',
      job || null,
      kind,
      Date.now(),
      encode(payload)
    ).lastInsertRowid;
  }

  events(job, after = 0, limit = 500) {
    const filter = job ? 'job=? AND ' : '';
    return this.all(
      'SELECT * FROM events WHERE ' + filter + 'seq>? ORDER BY seq LIMIT ?',
      ...(job ? [job] : []),
      after,
      limit
    ).map((e) => ({ ...e, payload: JSON.parse(e.payload) }));
  }

  list({ queue, state, target, limit = 30 } = {}) {
    const where = queue ? "WHERE state IN ('queued','running','held','stopping')" : state ? 'WHERE state=?' : '';
    const lane = target && this.keysFor({ target })[0];
    const cap = Math.max(1, Math.min(500, parseInt(limit, 10) || 30));
    const rows = this.db
      .prepare('SELECT * FROM jobs ' + where + ' ORDER BY rowid ' + (queue ? 'ASC' : 'DESC'))
      .iterate(...(state && !queue ? [state] : []));
    const jobs = [];
    for (const row of rows) {
      const job = jobRow(row);
      if (!lane || this.keysFor(job.input).includes(lane)) jobs.push(job);
      if (jobs.length === cap) break;
    }
    return {
      jobs,
      leases: this.all('SELECT * FROM leases ORDER BY resource'),
      seq: this.get('SELECT coalesce(max(seq),0) AS n FROM events').n,
    };
  }

  submit({ input, origin, key, retryOf, replace, git }, aliases = []) {
    if (key) {
      const found = this.get('SELECT id FROM jobs WHERE requestKey=?', key);
      if (found) return { ...this.job(found.id), reused: true };
    }
    const warnings = [];
    // Resolve once so a focus change, restart or another checkout cannot re-key a queued job.
    if (input.target) {
      const targets = this.keysFor(input, aliases);
      input = { ...input, target: Array.isArray(input.target) ? targets : targets[0] };
    }
    if (retryOf) {
      const old = this.job(retryOf);
      if (origin?.cwd !== old.origin?.cwd) warnings.push('Working directory changed since previous attempt');
      if (['running', 'held', 'queued', 'stopping'].includes(old.state))
        warnings.push('Prior job is still active');
      if (
        this.get(
          "SELECT 1 FROM events WHERE job=? AND kind='intent' AND NOT EXISTS (SELECT 1 FROM events WHERE job=? AND kind='receipt')",
          retryOf,
          retryOf
        )
      ) {
        warnings.push('Previous command receipt unconfirmed');
      }
      if (!replace) {
        const base = this.privateInputs.get(retryOf) || { ...old.input };
        if (input.hold && !input.argv) input.argv = [];
        if (input.argv?.length && input.hold == null) input.hold = false;
        if (old.volatile && !this.privateInputs.has(retryOf)) {
          if (!input.argv) {
            throw new Error('Private command arguments were discarded. Supply the command again or use --hold.');
          }
          delete base.input;
          warnings.push('Discarded private arguments and input from the previous attempt');
        }
        input = { ...base, ...input };
      }
      const keys = new Set([...Object.keys(input), ...Object.keys(old.input)]);
      const changed = [...keys].filter((k) => JSON.stringify(input[k]) !== JSON.stringify(old.input[k]));
      if (changed.length) warnings.push('Changed input: ' + changed.join(', '));
    }
    if (input.skill && !input.argv?.length) input.hold = true;
    if (!this.keysFor(input).length) throw new Error('Supply a target lane (--target)');
    if (input.argv != null && (!Array.isArray(input.argv) || !input.argv.every((a) => typeof a === 'string'))) {
      throw new Error('argv must be a list of strings');
    }
    if (!input.hold && !input.argv?.[0]) throw new Error('Supply --hold, a skill, or a command after --');
    const id = 'J' + randomUUID();
    const command = { argv: input.argv, input: input.input };
    const volatile = Boolean(input.argv?.length && encode(command) !== JSON.stringify(command));
    if (volatile) warnings.push('Private parameters are kept in memory only. Resubmit after a restart.');
    this.tx(() => {
      this.run(
        "INSERT INTO jobs(id,requestKey,retryOf,input,origin,state,created,warnings,volatile) VALUES(?,?,?,?,?,'queued',?,?,?)",
        id,
        key || null,
        retryOf || null,
        encode(input),
        encode(origin || {}),
        Date.now(),
        encode(warnings),
        Number(volatile)
      );
      this.event(id, 'submitted', { origin, git, retryOf, warnings, goal: input.goal, summary: input.summary });
    });
    if (volatile) this.privateInputs.set(id, input);
    return this.job(id);
  }

  claimNext(now = Date.now()) {
    return this.tx(() => {
      const busy = new Set(this.all('SELECT resource FROM leases').map((r) => r.resource));
      for (const row of this.all("SELECT * FROM jobs WHERE state='queued' ORDER BY rowid")) {
        const j = jobRow(row);
        const keys = this.keysFor(j.input);
        if (j.volatile && !this.privateInputs.has(j.id)) {
          this.run("UPDATE jobs SET state='interrupted' WHERE id=?", j.id);
          this.event(j.id, 'interrupted', { warning: 'Private parameters were not persisted' });
          continue;
        }
        if (keys.some((k) => busy.has(k))) {
          keys.forEach((k) => busy.add(k));
          continue;
        }
        for (const k of keys) this.run('INSERT INTO leases VALUES(?,?,?)', k, j.id, now + this.ttl);
        const state = j.input.argv?.length ? 'running' : 'held';
        this.run('UPDATE jobs SET state=? WHERE id=?', state, j.id);
        this.event(j.id, 'acquired', { resources: keys });
        const job = this.job(j.id);
        if (j.volatile) {
          job.input = this.privateInputs.get(j.id);
          this.privateInputs.delete(j.id);
        }
        return job;
      }
    });
  }

  renew(id, now = Date.now()) {
    return this.tx(() => {
      const result = this.run(
        "UPDATE leases SET expires=? WHERE owner=? AND expires>? AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND state='held')",
        now + this.ttl,
        id,
        now,
        id
      );
      if (!result.changes) throw new Error('No current hold for ' + id);
      this.event(id, 'renewed', { expires: now + this.ttl });
      return this.job(id);
    });
  }

  finish(id, state, details = {}) {
    return this.tx(() => {
      const before = this.job(id);
      if (!['held', 'queued', 'running', 'stopping'].includes(before.state)) return before;
      this.privateInputs.delete(id);
      this.run('DELETE FROM leases WHERE owner=?', id);
      if (state === 'interrupted' && details.warning) {
        this.run('UPDATE jobs SET warnings=? WHERE id=?', encode([...before.warnings, details.warning]), id);
      }
      this.run('UPDATE jobs SET state=?,pid=NULL,exitCode=? WHERE id=?', state, details.code ?? null, id);
      this.event(id, state, details);
      return this.job(id);
    });
  }

  expire(now = Date.now()) {
    const stale = this.all(
      "SELECT DISTINCT owner FROM leases JOIN jobs ON jobs.id=owner WHERE state='held' AND pid IS NULL AND expires<=?",
      now
    );
    for (const { owner } of stale) this.finish(owner, 'expired');
    return stale.length > 0;
  }
}
