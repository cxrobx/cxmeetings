import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { isSessionId } from '../dist/session/ids.js';
import { ReviewWorker, buildReviewParams } from '../dist/workers/review.js';
import { SummaryWorker } from '../dist/workers/summary.js';
import { isRefusal } from '../dist/refusal.js';
import { cardText, END_OF_MEETING_SUMMARY_DESCRIPTION } from '../dist/present/replay-actions.js';
import { appendReview } from '../dist/session/reviewStore.js';

const LIMIT = 15 * 60000;
const AT_ONCE = 2;
const LIMITED = 'Claude is at its limit right now. Try again later.';

// Notes or a review written again for a past meeting. Claude needs minutes and
// a phone locks in seconds, so the work belongs to the mini. The phone starts
// it once and reads how it is going from the meeting itself.
export function rewrites({
  root,
  workers = {},
  saved = () => {},
  recording = () => false,
  remember = appendReview,
  now = Date.now,
}) {
  const work = {
    summary: workers.summary ?? ((params, signal) => new SummaryWorker().execute(params, signal)),
    review: workers.review ?? ((params, signal) => new ReviewWorker().execute(params, signal)),
  };
  const jobs = new Map();
  const file = (id) => join(root, id, 'session.db');

  // The page this work would replace, as it is now: the end-of-meeting summary,
  // never the draft from during the call or a summary asked for about one topic.
  const last = (db, kind) =>
    db
      .prepare(
        `SELECT id, completedAt, result FROM action WHERE type=? AND (type='review' OR description=?)
         ORDER BY COALESCE(completedAt, createdAt) DESC LIMIT 1`,
      )
      .get(kind, END_OF_MEETING_SUMMARY_DESCRIPTION);
  const same = (a, b) => a?.id === b?.id && a?.completedAt === b?.completedAt && a?.result === b?.result;
  // Changes when a line is added, corrected or taken back.
  const heard = (db) =>
    JSON.stringify(
      db.prepare('SELECT count(*) AS n, max(timestamp) AS at, sum(redacted) AS gone, sum(length(text)) AS size FROM transcript').get(),
    );

  function read(id, kind) {
    const db = new Database(file(id), { readonly: true, fileMustExist: true, timeout: 1000 });
    try {
      return {
        session: db.prepare('SELECT title, startedAt, endedAt, attendees, agenda FROM session WHERE id=?').get(id),
        page: last(db, kind),
        heard: heard(db),
        // A line taken back on the call never reaches a model later.
        lines: db
          .prepare('SELECT source, label, text, wordCount FROM transcript WHERE redacted=0 ORDER BY timestamp, rowid')
          .all(),
      };
    } finally {
      db.close();
    }
  }

  function save(id, kind, title, result, page, words) {
    const db = new Database(file(id), { fileMustExist: true, timeout: 3000 });
    try {
      const at = now();
      db.transaction(() => {
        if (heard(db) !== words) throw Error('The transcript changed while Claude was writing. Try again.');
        // The Mac may have sent a newer page in the meantime.
        if (!same(last(db, kind), page)) throw Error('Newer ones arrived from your Mac, so those were kept.');
        if (page)
          db.prepare("UPDATE action SET result=?, state='completed', completedAt=? WHERE id=?").run(
            JSON.stringify(result),
            at,
            page.id,
          );
        else
          db.prepare(
            "INSERT INTO action (id, sessionId, type, title, description, state, result, createdAt, completedAt) VALUES (?,?,?,?,?,'completed',?,?,?)",
          ).run(
            randomUUID(),
            id,
            kind,
            { summary: 'Meeting Summary: ', review: 'Self-Review: ' }[kind] + title,
            kind === 'summary' ? END_OF_MEETING_SUMMARY_DESCRIPTION : 'Written on request',
            JSON.stringify(result),
            at,
            at,
          );
      }).immediate();
    } finally {
      db.close();
    }
  }

  async function run(id, kind, job) {
    const { session, lines, heard: words, page } = read(id, kind);
    if (!session) throw Error('No such meeting');
    if (recording(id)) throw Error('This call is still going.');
    const title = session.title || 'Untitled';
    const transcript = lines.map((l) => l.label + ' ' + l.text).join('\n');
    if (lines.reduce((n, l) => n + l.text.trim().length, 0) < 40) throw Error('Too little was said on this call.');
    const signal = AbortSignal.any([job.cancel.signal, AbortSignal.timeout(LIMIT)]);
    const result =
      kind === 'review'
        ? await work.review(
            {
              ...buildReviewParams({
                transcriptRecords: lines,
                title,
                startedAt: session.startedAt,
                sessionId: id,
                agendaSummary: session.agenda || '',
              }),
              _unrecorded: true,
            },
            signal,
          )
        : await work.summary(
            {
              transcript,
              scope: 'full',
              title,
              startedAt: session.startedAt,
              attendees: session.attendees,
              sessionId: id,
              // No vault note: the vault only takes one from a call as it ends.
            },
            signal,
          );
    // A plan limit must never replace notes.
    if (isRefusal(result?.artifacts?.[0]?.content ?? '') || isRefusal(result?.error ?? '')) throw Error(LIMITED);
    if (!result?.success || !cardText(kind, result)) throw Error('Claude didn’t finish. Try again.');
    save(id, kind, title, result, page, words);
    // Past scores shape the goals for the next call, so only a review that was kept counts.
    const { scores, goals, talkRatio } = result.data ?? {};
    if (kind === 'review' && scores)
      remember({
        date: new Date(now()).toISOString(),
        startedAt: session.startedAt,
        title,
        sessionId: id,
        scores,
        goals: goals ?? [],
        talkRatio,
      });
    saved(id, kind);
  }

  return {
    /** True when the work is running, including when an earlier tap started it. */
    start(id, kind) {
      if (!Object.hasOwn(work, kind) || !isSessionId(id) || !existsSync(file(id))) return false;
      const key = id + kind;
      if (jobs.get(key)?.running) return true;
      if ([...jobs.values()].filter((j) => j.running).length >= AT_ONCE) return false;
      const job = { running: true, cancel: new AbortController() };
      jobs.set(key, job);
      job.done = run(id, kind, job)
        .then(() => jobs.delete(key))
        .catch((e) => {
          const words = isRefusal(e?.message ?? '') ? LIMITED : e?.message;
          const known = /^(Too little|Claude |This call|The transcript |Newer )/.test(words ?? '');
          jobs.set(key, { running: false, error: known ? words : 'The mini couldn’t finish that. Try again.' });
        });
      return true;
    },
    of(id) {
      const out = {};
      for (const kind of Object.keys(work)) {
        const job = jobs.get(id + kind);
        if (job) out[kind] = { running: job.running, ...(job.error ? { error: job.error } : {}) };
      }
      return out;
    },
    async close() {
      const open = [...jobs.values()].filter((j) => j.running);
      for (const job of open) job.cancel.abort();
      await Promise.all(open.map((j) => j.done));
    },
  };
}
