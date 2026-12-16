import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const id = 'virtual-monorepo-orchestration';
export function home() {
  const data =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library/Application Support')
      : process.env.APPDATA || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.resolve(process.env.VMO_HOME || path.join(data, 'orca', 'plugins-data', id));
}

let connection, directory;
export function db() {
  const dir = home();
  if (connection && dir === directory) return connection;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sql = new DatabaseSync(path.join(dir, 'vmo.db'));
  sql.exec(`
    PRAGMA busy_timeout=800;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS mounts(
      root TEXT, name TEXT, data TEXT NOT NULL, PRIMARY KEY(root,name)
    );
    CREATE TABLE IF NOT EXISTS assignments(
      id INTEGER PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL, parent TEXT NOT NULL,
      child TEXT, spec TEXT NOT NULL, runId TEXT, taskId TEXT, dispatchId TEXT,
      state TEXT NOT NULL CHECK(state IN ('pending','setting-up','ready','merged','removed'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS active_name ON assignments(project,name) WHERE state!='removed';
    CREATE UNIQUE INDEX IF NOT EXISTS child_path ON assignments(child) WHERE state!='removed';
    CREATE UNIQUE INDEX IF NOT EXISTS dispatch ON assignments(dispatchId) WHERE dispatchId IS NOT NULL;
    CREATE TABLE IF NOT EXISTS prs(
      id INTEGER PRIMARY KEY, assignment INTEGER NOT NULL REFERENCES assignments(id), parent TEXT NOT NULL,
      dispatchId TEXT NOT NULL, summary TEXT NOT NULL, slices TEXT NOT NULL, rejection TEXT, created INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('queued','integrating','rejected','merged'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS open_pr ON prs(assignment) WHERE state IN ('queued','integrating');
    CREATE UNIQUE INDEX IF NOT EXISTS integrating ON prs(parent) WHERE state='integrating';
    CREATE TABLE IF NOT EXISTS integrations(
      parent TEXT PRIMARY KEY, pr INTEGER NOT NULL REFERENCES prs(id), plans TEXT NOT NULL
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

export async function locked(key, fn) {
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
    run('INSERT OR REPLACE INTO locks VALUES(?,?)', key, process.pid);
  });
  try {
    return await fn();
  } finally {
    run('DELETE FROM locks WHERE key=? AND pid=?', key, process.pid);
  }
}

export const mounts = (root) =>
  all('SELECT data FROM mounts WHERE root=? ORDER BY name', root).map((r) => JSON.parse(r.data));
export const putMount = (root, entry) =>
  run('INSERT OR REPLACE INTO mounts VALUES(?,?,?)', root, entry.name, JSON.stringify(entry));
export const deleteMount = (root, name) => run('DELETE FROM mounts WHERE root=? AND name=?', root, name);
export const managed = (root) => !!get("SELECT 1 FROM assignments WHERE child=? AND state!='removed'", root);

export function assignedInput(root, name) {
  return !!get(
    `SELECT 1 FROM assignments a, json_each(a.spec,'$.inputs') i
    WHERE a.parent=? AND a.state IN ('pending','setting-up','ready')
    AND json_extract(i.value,'$.name')=? LIMIT 1`,
    root,
    name
  );
}
