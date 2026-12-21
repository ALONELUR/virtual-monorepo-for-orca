import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const id = 'virtual-monorepo';
export function home() {
  const data =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library/Application Support')
      : process.env.APPDATA || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.resolve(process.env.VMONO_HOME || path.join(data, 'orca', 'plugins-data', id));
}

let connection, directory;
export function db() {
  const dir = home();
  if (connection && dir === directory) return connection;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sql = new DatabaseSync(path.join(dir, 'vmono.db'));
  sql.exec(`
    PRAGMA busy_timeout=800;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS mounts(
      root TEXT, name TEXT, data TEXT NOT NULL, PRIMARY KEY(root,name)
    );
    CREATE TABLE IF NOT EXISTS prs(
      id INTEGER PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL,
      summary TEXT NOT NULL, origin TEXT, created INTEGER NOT NULL,
      snapshot TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('open','integrating','rejected','closed','merged')),
      previousPr INTEGER REFERENCES prs(id), rejection TEXT, results TEXT, mergedAt INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS active_pair ON prs(source,target) WHERE state IN ('open','integrating');
    CREATE INDEX IF NOT EXISTS incoming ON prs(target,id);
    CREATE TABLE IF NOT EXISTS integrations(
      target TEXT PRIMARY KEY, source TEXT NOT NULL UNIQUE, pr INTEGER NOT NULL UNIQUE REFERENCES prs(id),
      phase TEXT NOT NULL, squash INTEGER NOT NULL, plans TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS locks(key TEXT PRIMARY KEY,pid INTEGER NOT NULL);
  `);
  connection?.close();
  directory = dir;
  connection = sql;
  return sql;
}
export const get = (query, ...args) =>
  db()
    .prepare(query)
    .get(...args);
export const all = (query, ...args) =>
  db()
    .prepare(query)
    .all(...args);
export const run = (query, ...args) =>
  db()
    .prepare(query)
    .run(...args);

export function tx(fn) {
  const sql = db();
  sql.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    sql.exec('COMMIT');
    return result;
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}

export async function locked(key, fn, recovery = false) {
  tx(() => {
    const owner = get('SELECT pid FROM locks WHERE key=?', key);
    if (owner) {
      try {
        process.kill(owner.pid, 0);
        throw new Error('Busy: ' + key);
      } catch (err) {
        if (err.code !== 'ESRCH') throw err;
      }
    }
    if (!recovery && key.startsWith('mount:')) assertAvailable(key.slice(6));
    run('INSERT OR REPLACE INTO locks VALUES(?,?)', key, process.pid);
  });
  try {
    return await fn();
  } finally {
    run('DELETE FROM locks WHERE key=? AND pid=?', key, process.pid);
  }
}

export const mounts = (root) =>
  all('SELECT data FROM mounts WHERE root=? ORDER BY name', root).map((r) => {
    const mount = JSON.parse(r.data);
    delete mount.access;
    return mount;
  });
export const putMount = (root, entry) =>
  run('INSERT OR REPLACE INTO mounts VALUES(?,?,?)', root, entry.name, JSON.stringify(entry));
export const deleteMount = (root, name) => run('DELETE FROM mounts WHERE root=? AND name=?', root, name);
export function checkpoint(root) {
  const row = get('SELECT * FROM integrations WHERE source=? OR target=?', root, root);
  return row ? { ...row, plans: JSON.parse(row.plans) } : null;
}
export function assertAvailable(root) {
  const pending = checkpoint(root);
  if (pending) throw new Error('Interrupted integration #' + pending.pr + '; recover in ' + pending.target);
}
export function assertRemovable(root, names) {
  assertAvailable(root);
  const open = all(
    "SELECT id,snapshot FROM prs WHERE (source=? OR target=?) AND state IN ('open','integrating')",
    root,
    root
  );
  for (const pr of open) {
    const { slices, inputs = [] } = JSON.parse(pr.snapshot);
    if (!names || [...slices, ...inputs].some((r) => names.includes(r.name)))
      throw new Error('Active PR #' + pr.id + ' still uses this workspace.');
  }
}
export function exclusive(source, target, fn, recovery = false) {
  const keys = [source, target].sort().flatMap((root) => ['setup:' + root, 'mount:' + root]);
  const acquire = (i) => (i === keys.length ? fn() : locked(keys[i], () => acquire(i + 1), recovery));
  return acquire(0);
}
