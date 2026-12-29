import { digest, type Envelope, type Receipt } from '../cxmail/drafts.js';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { track, type Turn, type Amendment, type Item } from '../intelligence/commitments.js';
import { readTaskDrafts } from '../chat/tasks.js';

export type Meeting = { title: string; startedAt: number; attendees: string; state: string };
export type Edits = Pick<Item, 'owner' | 'text' | 'due' | 'resolved' | 'kind'> & { hidden: boolean };
export type Saved = {
  pinned?: Record<string, { turn: string; quote: string }>;
  amendments: Amendment[];
  edits: Record<string, Partial<Edits>>;
  drafts: Record<string, string>;
  email?: string;
  /** Counts every save of the email, and names the editor that made the last one. */
  emailRev?: number;
  emailBy?: string;
  emailSeq?: number;
  /** What that save held. An older Mac app edits the email without counting. */
  emailSum?: string;
  envelope?: Envelope;
  mailReceipt?: Receipt;
  mailPending?: boolean;
};

export function readBoard(db: Database.Database) {
  const meeting = db.prepare('SELECT title,startedAt,attendees,state FROM session LIMIT 1').get() as Meeting;
  const turns = db
    .prepare('SELECT id,text,source,timestamp FROM transcript WHERE redacted=0 ORDER BY timestamp,rowid')
    .all() as Turn[];
  const saved = readSaved(db);
  const detected = track(turns, saved.amendments);
  for (const [id, { turn, quote }] of Object.entries(saved.pinned ?? {})) {
    const t = turns.find((t) => t.id === turn && t.source !== 'system');
    if (!t || !t.text.replace(/\s+/g, ' ').includes(quote)) continue;
    detected.push({
      id,
      kind: 'commitment',
      text: quote,
      owner: '',
      due: '',
      resolved: false,
      evidence: [{ id: turn, quote, at: t.timestamp }],
    });
  }
  const items = detected.map((i) => ({ ...i, hidden: false, ...saved.edits[i.id] }));
  return { meeting, items, saved };
}

function readSaved(db: Database.Database): Saved {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='follow_up'").get()) {
    const row = db.prepare('SELECT data FROM follow_up WHERE id=1').get() as { data: string } | undefined;
    if (row) return JSON.parse(row.data);
  }
  return { edits: {}, amendments: [], drafts: {} };
}

const emailSum = (s: Saved) =>
  digest({ account: '', subject: '', to: '', ...s.envelope, text: s.email ?? '' });

/**
 * The email's current save. An older Mac app saves without counting, so its
 * words make the number: two such saves in a row are two different ones.
 */
export function emailRev(s: Saved): number {
  const counted = s.emailRev ?? 0;
  const sum = emailSum(s);
  if (s.emailSum ? s.emailSum === sum : s.email == null && !s.envelope) return counted;
  return counted + 1 + parseInt(sum.slice(0, 8), 16);
}

export function keepEmail(s: Saved, text: string, fields: Envelope | null, by: string, seq: number): number {
  const rev = emailRev(s) + 1;
  s.email = text;
  if (fields) s.envelope = fields;
  Object.assign(s, { emailRev: rev, emailBy: by, emailSeq: seq, emailSum: emailSum(s) });
  return rev;
}

export function mailReceipt(dir: string) {
  const db = new Database(join(dir, 'session.db'), { readonly: true, timeout: 200 });
  try {
    return readSaved(db).mailReceipt;
  } finally {
    db.close();
  }
}

/** The task draft already made for one next step or tracked item. */
export function linkedDraft(dir: string, ref: string): string | undefined {
  const db = new Database(join(dir, 'session.db'), { readonly: true, timeout: 200 });
  try {
    return readSaved(db).drafts[ref];
  } finally {
    db.close();
  }
}

export function changeBoard(dir: string, change: (saved: Saved) => void) {
  const db = new Database(join(dir, 'session.db'), { fileMustExist: true, timeout: 300 });
  try {
    db.exec('CREATE TABLE IF NOT EXISTS follow_up (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
    db.transaction(() => {
      const saved = readSaved(db);
      change(saved);
      db.prepare('INSERT OR REPLACE INTO follow_up (id,data) VALUES (1,?)').run(JSON.stringify(saved));
    }).immediate();
  } finally {
    db.close();
  }
}

export function board(dir: string) {
  const path = join(dir, 'session.db');
  const db = new Database(path, { readonly: true, timeout: 200 });
  try {
    const { items, meeting, saved } = readBoard(db);
    const drafts = readTaskDrafts(path);
    return {
      meeting,
      email: saved.email,
      emailRev: emailRev(saved),
      emailBy: emailRev(saved) === saved.emailRev ? saved.emailBy : undefined,
      envelope: saved.envelope,
      made: saved.drafts,
      mailReceipt: saved.mailReceipt,
      mailPending: saved.mailPending,
      mailChanges: !!saved.mailReceipt && !!saved.envelope &&
        digest({ ...saved.envelope, text: saved.email ?? '' }) !== saved.mailReceipt.digest,
      items: items.map((i) => {
        const d = drafts.find((d) => d.id === saved.drafts[i.id]);
        return {
          ...i,
          draft: d && d.state !== 'dismissed' ? { state: d.state, ref: d.taskRef, messageId: d.messageId } : null,
        };
      }),
    };
  } finally {
    db.close();
  }
}

/** A missing/locked database cannot stop a coach read. */
export function currentItems(dir?: string) {
  try {
    return dir ? board(dir).items.filter((i) => !i.hidden) : [];
  } catch {
    return [];
  }
}
export function boardContext(dir?: string) {
  return currentItems(dir)
    .filter((i) => !i.resolved)
    .slice(-18)
    .map((i) => [i.id, i.kind, i.text, i.owner, i.due].filter(Boolean).join(' | '))
    .join('\n')
    .slice(-3200);
}

// Only a highlight found in a finalized, unredacted turn can be pinned.
export function pin(dir: string, turn: string, quote: string, edits: Edits): boolean {
  const db = new Database(join(dir, 'session.db'), { readonly: true, timeout: 200 });
  try {
    const row = db
      .prepare("SELECT text FROM transcript WHERE id=? AND redacted=0 AND source IN ('mic','meeting')")
      .get(turn) as { text: string } | undefined;
    if (!row || !row.text.replace(/\s+/g, ' ').includes(quote)) return false;
    const id =
      'pin-' +
      createHash('sha256')
        .update(JSON.stringify([turn, quote]))
        .digest('hex')
        .slice(0, 24);
    changeBoard(dir, (s) => {
      s.pinned ??= {};
      if (!s.pinned[id] && Object.keys(s.pinned).length >= 200) throw new Error('Too many highlights');
      s.pinned[id] = { turn, quote };
      s.edits[id] = edits;
    });
    return true;
  } finally {
    db.close();
  }
}
