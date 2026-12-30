import { db, get, run } from './db.mjs';
import { show } from './pr.mjs';

// Local guidance has its own lifecycle, independent of merge and recovery records.
function ensureTable() {
  db().exec(`
    CREATE TABLE IF NOT EXISTS review_instructions(
      root TEXT PRIMARY KEY, instructions TEXT NOT NULL
    );
  `);
}

export function reviewInstructions(root) {
  ensureTable();
  return get('SELECT instructions FROM review_instructions WHERE root=?', root)?.instructions ?? '';
}

export function saveReviewInstructions(root, text) {
  if (typeof text !== 'string' || text.includes('\0')) throw new Error('Invalid review instructions.');
  ensureTable();
  if (text.trim()) run('INSERT OR REPLACE INTO review_instructions VALUES(?,?)', root, text);
  else run('DELETE FROM review_instructions WHERE root=?', root);
}

// Read the receiver's current guidance at review time. Never freeze it into a submitted PR.
export function reviewDetails(root, id) {
  const pr = show(root, id);
  const instructions = pr.target === root && reviewInstructions(root);
  return instructions ? { ...pr, reviewInstructions: instructions } : pr;
}
