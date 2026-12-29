import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rewrites } from './rewrite.mjs';
import { library } from './library.mjs';
import { isRefusal } from '../dist/refusal.js';
import { buildReviewParams } from '../dist/workers/review.js';
import { END_OF_MEETING_SUMMARY_DESCRIPTION } from '../dist/present/replay-actions.js';
import { SessionStore } from '../dist/session/store.js';

const page = (content) => ({ success: true, data: {}, summary: 'Done', artifacts: [{ type: 'markdown', content }] });
const limit = 'You’ve hit your session limit · resets 3:20pm (America/New_York)';

const FINAL = END_OF_MEETING_SUMMARY_DESCRIPTION;
function setup(t, notes, open) {
  const root = mkdtempSync(join(tmpdir(), 'cxmeet-rewrite-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mobile = join(root, 'duo');
  const db = new SessionStore(undefined, mobile);
  db.createSession('Planning', [], '', 'Sam');
  const say = (text, redacted) => {
    const id = randomUUID();
    db.addTranscript({ id, text, source: 'meeting', label: '[Mixed]', timestamp: Date.now(), duration: 4, wordCount: 9 });
    return id;
  };
  say('We will hold the January number if the scope stays where it is today.');
  const secret = say('Off the record, the budget is gone.');
  if (notes) {
    const id = randomUUID();
    db.addAction({ id, type: 'summary', title: 'Notes', description: FINAL, triggerQuote: '', state: 'completed', createdAt: 5, params: {} });
    db.updateAction(id, { state: 'completed', completedAt: 5, result: page(notes) });
  }
  if (!open) db.updateState('ended');
  db.close();
  return { root, mobile, id: db.id, secret, archive: library(join(root, 'desktop'), mobile) };
}
const settled = async (jobs, id, kind) => {
  for (let i = 0; jobs.of(id)[kind]?.running && i < 200; i++) await new Promise((r) => setTimeout(r, 5));
};
const notesOf = (archive, id) => archive.get(id).cards.filter((c) => c.type === 'summary').map((c) => c.body);

test('missing notes are written once, without redacted lines, and outlive the phone', async (t) => {
  const { mobile, id, secret, archive } = setup(t, limit);
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(join(mobile, id, 'session.db'));
  db.prepare('UPDATE transcript SET redacted=1 WHERE id=?').run(secret);
  db.close();
  // A plan limit saved as notes reads as no notes.
  assert.deepEqual(notesOf(archive, id), []);
  let calls = 0;
  let finish;
  const saved = [];
  const jobs = rewrites({
    root: mobile,
    saved: (...args) => saved.push(args),
    workers: {
      summary: async ({ transcript, vaultNote }) => {
        calls++;
        assert.match(transcript, /January number/);
        assert.doesNotMatch(transcript, /budget/);
        assert.equal(vaultNote, undefined);
        await new Promise((r) => (finish = r));
        return page('# Planning\n\n## Decisions\n\nHold January.');
      },
    },
  });
  assert.equal(jobs.start(id, 'summary'), true);
  assert.equal(jobs.start(id, 'summary'), true);
  assert.deepEqual(jobs.of(id), { summary: { running: true } });
  finish();
  await settled(jobs, id, 'summary');
  assert.equal(calls, 1);
  assert.deepEqual(jobs.of(id), {});
  assert.deepEqual(saved, [[id, 'summary']]);
  assert.match(notesOf(archive, id)[0], /Hold January/);
  assert.equal(notesOf(archive, id).length, 1);
});

test('a failed rewrite keeps the good page and says why', async (t) => {
  const { mobile, id, archive } = setup(t, '# Good notes');
  const answers = [
    async () => page(limit),
    async () => ({ success: false, summary: 'no' }),
    async () => {
      throw Error('/Users/secret/path exploded');
    },
  ];
  const jobs = rewrites({ root: mobile, workers: { summary: (...a) => answers.shift()(...a) } });
  for (const words of [/limit/, /didn’t finish/, /mini couldn’t/]) {
    assert.equal(jobs.start(id, 'summary'), true);
    await settled(jobs, id, 'summary');
    const { running, error } = jobs.of(id).summary;
    assert.equal(running, false);
    assert.match(error, words);
    assert.doesNotMatch(error, /secret/);
    assert.deepEqual(notesOf(archive, id), ['# Good notes']);
  }
});

test('only a stored meeting can be rewritten, a few at a time, and shutdown stops the work', async (t) => {
  const { root, mobile, id } = setup(t);
  const jobs = rewrites({
    root: mobile,
    workers: {
      review: (_p, signal) =>
        new Promise((_r, fail) => signal.addEventListener('abort', () => fail(Error('Aborted')), { once: true })),
      summary: (_p, signal) =>
        new Promise((_r, fail) => signal.addEventListener('abort', () => fail(Error('Aborted')), { once: true })),
    },
  });
  const before = readdirSync(mobile);
  for (const [who, kind] of [
    ['../desktop', 'review'],
    [randomUUID(), 'review'],
    [id, 'research'],
    [id, 'constructor'],
    [undefined, 'review'],
  ])
    assert.equal(jobs.start(who, kind), false);
  assert.deepEqual(readdirSync(mobile), before);
  assert.equal(existsSync(join(root, 'desktop')), false);
  assert.equal(jobs.start(id, 'review'), true);
  assert.equal(jobs.start(id, 'summary'), true);
  await jobs.close();
  assert.equal(jobs.of(id).review.running, false);
});

test('a limit message is recognised and real notes are not', () => {
  for (const text of [
    limit,
    "You've hit your session limit",
    'You’ve reached your Opus 5.6 limit · resets Jan 2',
    'API Error: 529',
    'API Error: 400 {"error":"' + 'x'.repeat(900) + '"}',
    'Claude usage limit reached',
    'Credit balance is too low',
  ])
    assert.equal(isRefusal(text), true, text);
  assert.equal(isRefusal('> Mixed audio. Personal scores are unavailable.\n\n' + limit), true);
  assert.equal(isRefusal('> _First tracked meeting._\n\n' + limit), true);
  for (const text of ['', '# API error budget\n\nTwo a month.', '# Credit balance reconciliation', 'API errors doubled.', '# Notes\n\nYou’ve hit your target.', 'You’ve hit your target.', 'You’ve hit your ' + 'x'.repeat(500)])
    assert.equal(isRefusal(text), false);
});

test('notes the Mac sent while Claude was writing are kept', async (t) => {
  const { mobile, id, archive } = setup(t, '# Good notes');
  const { default: Database } = await import('better-sqlite3');
  const jobs = rewrites({
    root: mobile,
    workers: {
      summary: async () => {
        const db = new Database(join(mobile, id, 'session.db'));
        db.prepare("UPDATE action SET result=?, completedAt=9 WHERE type='summary'").run(JSON.stringify(page('# From the Mac')));
        db.close();
        return page('# Older');
      },
    },
  });
  jobs.start(id, 'summary');
  await settled(jobs, id, 'summary');
  assert.match(jobs.of(id).summary.error, /kept/);
  assert.deepEqual(notesOf(archive, id), ['# From the Mac']);
});

test('a call the mini is still on is left alone, and one that was cut off is not', async (t) => {
  const { mobile, id, archive } = setup(t, null, true);
  let on = id;
  const jobs = rewrites({ root: mobile, recording: (x) => x === on, workers: { summary: async () => page('# Notes') } });
  jobs.start(id, 'summary');
  await settled(jobs, id, 'summary');
  assert.match(jobs.of(id).summary.error, /still going/);
  assert.deepEqual(notesOf(archive, id), []);
  on = null;
  jobs.start(id, 'summary');
  await settled(jobs, id, 'summary');
  assert.deepEqual(notesOf(archive, id), ['# Notes']);
});

test('a page from a transcript that changed meanwhile is not kept, nor are its scores', async (t) => {
  const { mobile, id, secret, archive } = setup(t);
  const { default: Database } = await import('better-sqlite3');
  const scored = { ...page('## Read'), data: { scores: { clarity: 4 }, goals: ['Ask first'], talkRatio: 0.4 } };
  const remembered = [];
  let taken = false;
  const jobs = rewrites({
    root: mobile,
    remember: (record) => remembered.push(record),
    workers: {
      review: async (params) => {
        assert.equal(params._unrecorded, true);
        if (!taken) {
          const db = new Database(join(mobile, id, 'session.db'));
          db.prepare('UPDATE transcript SET redacted=1 WHERE id=?').run(secret);
          db.close();
          taken = true;
        }
        return scored;
      },
    },
  });
  jobs.start(id, 'review');
  await settled(jobs, id, 'review');
  assert.match(jobs.of(id).review.error, /transcript changed/);
  assert.deepEqual(remembered, []);
  assert.equal(archive.get(id).cards.length, 0);
  jobs.start(id, 'review');
  await settled(jobs, id, 'review');
  assert.equal(archive.get(id).cards[0].body, '## Read');
  assert.deepEqual(remembered.map((r) => [r.sessionId, r.title, r.scores, r.goals, typeof r.startedAt]), [
    [id, 'Planning', { clarity: 4 }, ['Ask first'], 'number'],
  ]);
});

test('a summary asked for about one topic is neither the notes nor replaced by them', async (t) => {
  const { mobile, id, archive } = setup(t, '# Good notes');
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(join(mobile, id, 'session.db'));
  db.prepare(
    "INSERT INTO action (id, sessionId, type, title, description, state, params, result, createdAt, completedAt) VALUES (?,?,'summary','Budget','Only the budget','completed','{}',?,90,99)",
  ).run(randomUUID(), id, JSON.stringify(page('# Just the budget')));
  db.close();
  assert.deepEqual(notesOf(archive, id), ['# Good notes']);
  const jobs = rewrites({ root: mobile, workers: { summary: async () => page('# Better notes') } });
  jobs.start(id, 'summary');
  await settled(jobs, id, 'summary');
  assert.deepEqual(notesOf(archive, id), ['# Better notes']);
  assert.deepEqual(archive.get(id).cards.filter((c) => c.type === 'recap').map((c) => c.body), ['# Just the budget']);
});

test('a final page that only holds the limit message leaves the notes from the call', async (t) => {
  const { mobile, id, archive } = setup(t);
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(join(mobile, id, 'session.db'));
  const add = db.prepare(
    "INSERT INTO action (id, sessionId, type, title, description, state, params, result, createdAt, completedAt) VALUES (?,?,'summary','Notes',?,'completed',?,?,?,?)",
  );
  add.run(randomUUID(), id, 'Auto-updating', '{"_rolling":true}', JSON.stringify(page('# During the call')), 1, 9);
  add.run(randomUUID(), id, END_OF_MEETING_SUMMARY_DESCRIPTION, '{}', JSON.stringify(page(limit)), 2, 3);
  db.close();
  assert.deepEqual(notesOf(archive, id), ['# During the call']);
  const jobs = rewrites({ root: mobile, workers: { summary: async () => page('# Final') } });
  jobs.start(id, 'summary');
  await settled(jobs, id, 'summary');
  assert.deepEqual(notesOf(archive, id), ['# Final']);
});

test('nobody is scored when their own voice is not marked', async () => {
  const line = (source, label) => ({ source, label, text: 'We will hold the January number if the scope stays.', wordCount: 9 });
  assert.equal(buildReviewParams({ transcriptRecords: [line('meeting', 'Meeting')] }).mixed, true);
  assert.equal(buildReviewParams({ transcriptRecords: [line('mic', '[You]'), line('meeting', '[Mixed]')] }).mixed, true);
  assert.equal(buildReviewParams({ transcriptRecords: [line('mic', '[You]'), line('meeting', '[Meeting]')] }).mixed, undefined);
});
