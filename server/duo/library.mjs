import { existsSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import Database from 'better-sqlite3';
import { isSessionId } from '../dist/session/ids.js';
import { detectSignals } from '../dist/present/signals.js';
import { hideSupersededRollingSummaries } from '../dist/present/replay-actions.js';
import { SessionStore, pulseFromRow } from '../dist/session/store.js';

// The desktop archive is a receive-only Syncthing replica. It must never be
// opened with SessionStore, which creates files, upgrades schemas and writes
// manifests. Only a new, opted-in Duo session is writable.
export function library(desktop, mobile) {
  function read(root, id, detail) {
    if (!isSessionId(id)) return;
    let db;
    try {
      const dir = join(root, id),
        file = join(dir, 'session.db');
      if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) return;
      // Syncthing replaces whole DB files and excludes WAL and SHM. Even a
      // normal readonly connection can create sidecars in the replica.
      db =
        root === desktop
          ? new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true })
          : new Database(file, { readonly: true, fileMustExist: true, timeout: 250 });
      const item = db.prepare('SELECT id, title, startedAt, endedAt FROM session WHERE id=?').get(id);
      if (!item) return;
      item.title = item.title?.trim() || 'Untitled meeting';
      item.source = root === desktop ? 'Mac' : 'Duo';
      item.count = db.prepare('SELECT count(*) AS n FROM transcript WHERE redacted=0').get().n;
      if (!detail) return item;
      const rows = (sql) => {
        try {
          return db.prepare(sql).all();
        } catch {
          return [];
        } // Older versions lack some tables.
      };
      const meta = db.prepare('SELECT * FROM session WHERE id=?').get(id);
      item.agenda = meta.agenda || '';
      item.attendees = meta.attendees || '';
      item.segments = db
        .prepare(
          'SELECT id, text, timestamp, label, source FROM transcript WHERE redacted=0 ORDER BY timestamp, rowid',
        )
        .all();
      for (const row of item.segments) row.signals = detectSignals(row.text);
      item.cards = [];
      for (const s of rows('SELECT * FROM coach_suggestion'))
        item.cards.push({
          id: s.id,
          title: s.headline,
          body: [s.phrasing, s.why].filter(Boolean).join('\n\n'),
          type: 'Coach',
          at: s.createdAt,
        });
      for (const p of rows('SELECT * FROM pulse')) item.cards.push(pulseCard(pulseFromRow(p)));
      const actions = rows('SELECT * FROM action WHERE result IS NOT NULL');
      for (const a of hideSupersededRollingSummaries(actions)) {
        try {
          const r = JSON.parse(a.result);
          // Reviews put the actual scorecard in an artifact. The summary
          // field is only a notification. Never forward HTML or file paths.
          const markdown = Array.isArray(r?.artifacts)
            ? r.artifacts
                .filter((a) => a?.type === 'markdown' && typeof a.content === 'string')
                .map((a) => a.content.trim())
                .filter(Boolean)
                .join('\n\n---\n\n')
            : '';
          const body = [
            markdown,
            r?.data?.markdown,
            r?.markdown,
            r?.data?.answer,
            r?.data?.text,
            r?.summary,
          ].find((x) => typeof x === 'string' && x.trim());
          if (body)
            item.cards.push({
              id: a.id,
              title: a.title || 'Meeting notes',
              type: a.type,
              body,
              at: a.completedAt || a.createdAt,
            });
        } catch {}
      }
      for (const m of rows("SELECT * FROM chat_message WHERE state='done'"))
        item.cards.push({
          id: m.id,
          title: m.role === 'user' ? 'You' : 'CXMeetings',
          type: 'Chat',
          body: m.content,
          at: m.createdAt,
        });
      item.cards.sort((a, b) => b.at - a.at);
      return item;
    } catch {
      return undefined;
    } finally {
      db?.close();
    }
  }
  return {
    list() {
      return [mobile, desktop]
        .flatMap((root) =>
          existsSync(root)
            ? readdirSync(root)
                .map((id) => read(root, id, false))
                .filter((x) => x?.count)
            : [],
        )
        .filter((item, i, all) => all.findIndex(x => x.id === item.id) === i)
        .sort((a, b) => b.startedAt - a.startedAt);
    },
    get(id) {
      return read(mobile, id, true) || read(desktop, id, true);
    },
    create(id, meta) {
      if (!isSessionId(id) || existsSync(join(mobile, id))) throw Error('Invalid new meeting');
      const db = new SessionStore(id, mobile);
      db.createSession(meta.title, [], meta.agenda, meta.attendees);
      return db;
    },
  };
}
export function pulseCard(p) {
  const lines = [...p.escalations, ...p.closeOut, ...p.missed].map(
    (x) => x.text + (x.why ? ' — ' + x.why : ''),
  );
  return {
    id: p.id,
    at: p.createdAt,
    type: 'Pulse',
    title: { closeout: 'Before you wrap up', missed: 'What you missed' }[p.mode] || 'Meeting pulse',
    body: [p.read, ...lines].join('\n\n'),
  };
}
