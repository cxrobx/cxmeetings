// The loopback identity can only run this entry point. No caller-supplied
// paths, commands, SQL, environment overrides or general-purpose file APIs.
import { constants } from 'node:fs';
import { access, realpath, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { readVaultNotes, DEFAULT_SELF_NAMES } from '../dist/prep/gather.js';
import { readNoteHistory } from '../dist/prep/history.js';
import { isSessionId } from '../dist/session/ids.js';
import { getSettings } from '../dist/settings.js';
import { fileMeetingNote } from '../dist/workers/vault-note.js';

const home = homedir();
const meetings = join(home, 'Documents', 'CX', 'Meetings');
const recorder = join(home, 'Documents', 'CXNotesRecordings');
const text = (s, max) => typeof s === 'string' && s.length <= max;
const exact = (o, keys) =>
  o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

async function canonical(path) {
  if (await realpath(path) !== path) throw Error();
  return path;
}

// The summary runs before the session DB closes. Recover the original
// transcript, title, participants and timestamps from that specific action.
// Only the generated markdown needs to cross the local pipe.
async function file({ id, endedAt, markdown }) {
  if (!isSessionId(id) || !Number.isSafeInteger(endedAt) || !text(markdown, 400000) || !markdown.trim())
    throw Error();
  if (!getSettings().summaryAutoWrite) return { skipped: 'automatic filing is off' };
  const path = await canonical(join(home, '.meeting-copilot', 'duo-sessions', id, 'session.db'));
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 300 });
  let note;
  try {
    db.pragma('trusted_schema = OFF');
    const session = db.prepare('SELECT title, attendees, startedAt FROM session WHERE id=? AND endedAt IS NULL').get(id);
    if (!session || endedAt < session.startedAt || db.prepare('SELECT 1 FROM transcript WHERE redacted != 0 LIMIT 1').get())
      throw Error();
    const rows = db.prepare("SELECT params FROM action WHERE sessionId=? AND type='summary' AND state='running'").all(id);
    const action = rows.map((row) => JSON.parse(row.params)).find((p) =>
      p.vaultNote === true && p.scope === 'full' && p.sessionId === id &&
      p.startedAt === session.startedAt && p.endedAt === endedAt && typeof p.transcript === 'string');
    if (!action) throw Error();
    note = { ...session, sessionId: id, endedAt, transcript: action.transcript, markdown };
  } finally {
    db.close();
  }
  // A recorder manifest is used only to prevent a duplicate note.
  await canonical(join(recorder, 'recordings'));
  return fileMeetingNote(note, meetings, recorder);
}

async function run(req) {
  await canonical(meetings);
  if (req.op === 'check' && exact(req, ['op'])) {
    await access(meetings, constants.R_OK | constants.W_OK | constants.X_OK);
    await readdir(meetings);
    await readdir(await canonical(join(recorder, 'recordings')));
    return true;
  }
  if (req.op === 'prep' && exact(req, ['op', 'people']) && Array.isArray(req.people) &&
      req.people.length <= 100 && req.people.every((p) =>
        exact(p, ['name', 'email', 'domain']) && text(p.name, 512) &&
        (p.email === null || text(p.email, 320)) && (p.domain === null || text(p.domain, 256)))) {
    return readVaultNotes(meetings, req.people, new Set(DEFAULT_SELF_NAMES));
  }
  if (req.op === 'history' && exact(req, ['op', 'meeting'])) {
    const m = req.meeting;
    if (exact(m, ['title', 'attendees', 'startedAt']) && text(m.title, 1024) &&
        text(m.attendees, 8000) && Number.isSafeInteger(m.startedAt))
      return readNoteHistory(m, meetings);
  }
  if (req.op === 'file' && exact(req, ['op', 'id', 'endedAt', 'markdown'])) return file(req);
  throw Error();
}

process.umask(0o077);
const deadline = setTimeout(() => process.exit(1), 7500);
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 512 * 1024) throw Error();
    chunks.push(chunk);
  }
  const result = await run(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  process.stdout.write(JSON.stringify(result));
} catch {
  // Neither session content nor filesystem errors belong in the SSH log.
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
}
