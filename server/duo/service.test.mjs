import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { api, meetingURL, sessions } from './service.mjs';
import { library } from './library.mjs';
import { SessionStore } from '../dist/session/store.js';

const params = { code: 'abc-defg-hij', minutes: 2, informed: true, save: false };
const setup = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cxmeetings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const desktop = join(root, 'desktop'),
    mobile = join(root, 'duo');
  const archive = library(desktop, mobile);
  const calls = [];
  const live = sessions({
    library: archive,
    advise: async (_m, _a, question) => ({ title: question }),
    capture: (opts) => {
      const state = { phase: 'live', lines: ['Plans are agreed.'], times: [234] };
      calls.push(opts.room);
      return {
        state,
        start() {
          opts.onLine(state);
          return true;
        },
        pause(flag) {
          state.paused = flag;
          return true;
        },
        stop() {
          state.phase = 'ended';
          opts.onEnd(state);
        },
        clear: opts.onClear,
      };
    },
  });
  return { desktop, mobile, archive, live, calls };
};

test('allow canonical Meet codes only, require confirmation per call and scope controls by session', async (t) => {
  const { live, mobile, calls } = setup(t);
  assert.equal(meetingURL(params.code), 'https://meet.google.com/abc-defg-hij');
  for (const code of [
    'https://meet.google.com.evil/abc-defg-hij',
    'https://other.example/abc-defg-hij',
    'abc-defg-hij?x=1',
    '../folder',
    null,
  ])
    assert.equal(await live.command('start', { ...params, code }), false);
  for (const extra of [
    { informed: false },
    { informed: 'true' },
    { minutes: 0 },
    { minutes: 600 },
    { save: 'true' },
  ])
    assert.equal(await live.command('start', { ...params, ...extra }), false);
  assert.deepEqual(calls, []);
  assert.equal(await live.command('start', params), true);
  assert.equal(await live.command('start', params), false);
  const { id } = live.snapshot();
  assert.equal(await live.command('stop', { id: randomUUID() }), false);
  assert.equal(await live.command('pause', { id }), true);
  assert.equal(live.snapshot().paused, true);
  assert.equal(await live.command('clear', { id }), false);
  assert.equal(await live.command('resume', { id }), true);
  assert.equal(live.snapshot().paused, false);
  assert.equal(await live.ask({ action: 'publish', id }), undefined);
  assert.equal((await live.ask({ action: 'ask', question: 'Agreed?', id })).title, 'Agreed?');
  await live.command('stop', { id });
  await live.command('clear', { id });
  assert.equal(live.snapshot().phase, 'idle');
  assert.equal(existsSync(mobile), false);
});

test('Duo sessions are separate, unsaved calls stay ephemeral, desktop redactions stay hidden', async (t) => {
  const { desktop, mobile, archive, live } = setup(t);
  const s = new SessionStore(undefined, desktop);
  s.createSession('A desktop call');
  for (const text of ['private', 'shared'])
    s.addTranscript({
      id: randomUUID(),
      source: 'meeting',
      timestamp: 123,
      text,
      label: 'Meeting',
      duration: 1,
      wordCount: 1,
    });
  s.updateState('ended');
  s.close();
  const db = new Database(join(desktop, s.id, 'session.db'));
  db.prepare("UPDATE transcript SET redacted=1 WHERE text='private'").run();
  db.close();
  assert.equal(archive.get('../escape'), undefined);
  const before = readdirSync(s.directory);
  assert.deepEqual(
    archive.get(s.id).segments.map((x) => x.text),
    ['shared'],
  );
  assert.deepEqual(readdirSync(s.directory), before);
  assert.equal(await live.command('start', { ...params, save: true, title: 'Duo' }), true);
  const { id } = live.snapshot();
  await live.command('stop', { id });
  await live.command('clear', { id });
  assert.deepEqual(readdirSync(desktop), [s.id]);
  assert.deepEqual(readdirSync(mobile), [id]);
  assert.equal(archive.list().length, 2);
  assert.equal(archive.get(id).segments[0].text, 'Plans are agreed.');
  assert.ok(archive.get(id).endedAt > 0);
});

test('native requests require both Serve headers, forbid browser origins and never proxy other endpoints', async (t) => {
  const { archive, live } = setup(t);
  const server = api({
    owner: 'test@example.invalid',
    devices: new Set(['100.64.0.1']),
    host: 'mini.test',
    account: 'meet@example.invalid',
    library: archive,
    sessions: live,
    appearance: async () => ({ mode: 'dark', tokens: { accent: '255 69 58' }, css: 'ignored' }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  server.prependListener('request', (req) => {
    req.headersDistinct.host = ['mini.test'];
    req.headers.host = 'mini.test';
  });
  const headers = {
    'X-CXMeetings': 'ios-v1',
    'tailscale-user-login': 'test@example.invalid',
    'x-forwarded-for': '100.64.0.1',
    'content-type': 'application/json',
  };
  for (const extra of [
    { origin: 'https://mini.test' },
    { 'x-forwarded-for': '100.64.0.2' },
    { 'tailscale-user-login': 'wrong' },
    { 'X-CXMeetings': 'duo' },
  ]) {
    assert.equal((await fetch(base + '/v1/status', { headers: { ...headers, ...extra } })).status, 403);
  }
  assert.equal((await fetch(base + '/present', { headers })).status, 404);
  assert.equal((await fetch(base + '/v1/appearance')).status, 403);
  assert.deepEqual(await (await fetch(base + '/v1/appearance', { headers })).json(), {
    mode: 'dark',
    tokens: { accent: '255 69 58' },
  });
  const request = (body) =>
    fetch(base + '/v1/start', { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await request({ ...params, title: 'a'.repeat(17000) })).status, 413);
  assert.equal((await request({ ...params, informed: false })).status, 409);
  assert.equal((await (await request(params)).json()).active.phase, 'live');
  assert.equal((await (await fetch(base + '/v1/status', { headers })).json()).active.segments.length, 1);
});

test('Duo replay uses desktop Markdown, hides superseded drafts and tags transcript turns', (t) => {
  const { desktop, archive } = setup(t);
  const s = new SessionStore(undefined, desktop);
  s.createSession('Replay');
  s.addTranscript({
    id: randomUUID(),
    source: 'mic',
    timestamp: 4,
    label: 'You',
    text: 'Can we ship?',
    duration: 1,
    wordCount: 3,
  });
  s.updateState('ended');
  s.close();
  const db = new Database(join(desktop, s.id, 'session.db'));
  const add =
    db.prepare(`INSERT INTO action(id,sessionId,type,title,description,state,params,result,createdAt)
    VALUES(?,?,?,'Test',?,'completed',?,?,1)`);
  add.run(randomUUID(), s.id, 'summary', 'Draft', '{"_rolling":true}', '{"summary":"old"}');
  add.run(
    randomUUID(),
    s.id,
    'summary',
    'Auto-generated end-of-meeting summary',
    '{}',
    JSON.stringify({ data: { markdown: '# Notes' } }),
  );
  add.run(
    randomUUID(),
    s.id,
    'review',
    'Review',
    '{}',
    JSON.stringify({
      summary: 'Ready',
      artifacts: [
        { type: 'markdown', content: '## Scorecard' },
        { type: 'html', content: 'ignored' },
      ],
    }),
  );
  db.close();
  const meeting = archive.get(s.id);
  assert.deepEqual(meeting.cards.map((c) => c.body).sort(), ['# Notes', '## Scorecard']);
  assert.ok(meeting.segments[0].signals.includes('question'));
});

test('the phone’s settings never touch how long meetings are kept, and nothing is rewritten during a call', async (t) => {
  const { archive } = setup(t);
  const { dashboard } = await import('./dashboard.mjs');
  const reached = [];
  let phase = 'idle';
  const started = [];
  const server = api({
    owner: 'o',
    devices: new Set(['d']),
    host: 'mini.test',
    account: 'meet@example.invalid',
    library: archive,
    sessions: { snapshot: () => ({ phase: 'idle' }) },
    dashboard: dashboard({
      desktop: { app: (req, res) => (reached.push(req.body), res.end('{}')) },
      meet: { status: () => ({ phase }) },
      host: 'mini.test',
    }),
    rewrite: { start: (...args) => !!started.push(args), of: () => ({}) },
  });
  server.prependListener('request', (req) => {
    req.headersDistinct.host = ['mini.test'];
    req.headers.host = 'mini.test';
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const post = async (path, body) =>
    (
      await fetch('http://127.0.0.1:' + server.address().port + path, {
        method: 'POST',
        headers: {
          'X-CXMeetings': 'ios-v1',
          'tailscale-user-login': 'o',
          'x-forwarded-for': 'd',
          'content-type': 'application/json',
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      })
    ).status;
  for (const bad of [{ retentionDays: 7 }, { summaryAutoWrite: true, retentionDays: 7 }, {}, null, '{', 'x'.repeat(3000)])
    assert.equal(await post('/v1/desk/settings', bad), 400);
  assert.deepEqual(reached, []);
  assert.equal(await post('/v1/desk/settings', { monitorDefaults: { coach: true } }), 200);
  assert.deepEqual(reached, [{ monitorDefaults: { coach: true } }]);
  assert.equal(await post('/v1/rewrite', { id: 'x', kind: 'summary' }), 200);
  phase = 'live';
  assert.equal(await post('/v1/rewrite', { id: 'x', kind: 'summary' }), 409);
  assert.deepEqual(started, [['x', 'summary']]);
});
