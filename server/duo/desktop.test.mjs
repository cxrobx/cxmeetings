import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

test('verified admission feeds the actual engine and archives the desktop session once', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cxmeet-engine-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = join(home, '.meeting-copilot');
  mkdirSync(base);
  Object.assign(process.env, {
    HOME: home,
    COPILOT_SETTINGS_DIR: base,
    COPILOT_HOST_MODE: 'duo',
    SHARE_TRANSCRIPT: 'false',
    COPILOT_DISABLE_PAID_API: '1',
    COPILOT_E2E_FAKE_CHAT: '1',
    COPILOT_CLOUD_TRANSCRIPTION: 'off',
    COPILOT_LOG_FILE: '/dev/null',
    ONYX_URL: 'http://127.0.0.1:1',
  });
  writeFileSync(
    join(base, 'settings.json'),
    JSON.stringify({
      version: 1,
      monitorDefaults: { coach: false, factcheck: false },
      matchVaultAppearance: false,
      summaryAutoWrite: false,
    }),
  );
  const { desktopForDuo } = await import('../dist/index.js');
  const { api } = await import('./service.mjs');
  const { meeting } = await import('./meeting.mjs');
  const { dashboard } = await import('./dashboard.mjs');
  const { SummaryWorker } = await import('../dist/workers/summary.js');
  const { ReviewWorker } = await import('../dist/workers/review.js');
  const { AgendaTracker } = await import('../dist/intelligence/agenda.js');
  t.mock.method(AgendaTracker.prototype, 'evaluateNow', async () => {});
  const desktop = desktopForDuo();
  // Exercise the real helper against the engine's still-open SQLite DB.
  // Only the synthetic home is visible. The short call must never file.
  const done = [];
  let filing;
  mkdirSync(join(home, 'Documents/CX/Meetings'), { recursive: true });
  mkdirSync(join(home, 'Documents/CXNotesRecordings/recordings'), { recursive: true });
  for (const type of [SummaryWorker, ReviewWorker]) {
    t.mock.method(type.prototype, 'execute', async function (params) {
      done.push({ name: this.name, params });
      if (this.name === 'summary') {
        filing = spawnSync(process.execPath, [fileURLToPath(new URL('./vault-helper.mjs', import.meta.url))], {
          env: { HOME: home, PATH: '/usr/bin:/bin' },
          input: JSON.stringify({
            op: 'file', id: params.sessionId, endedAt: params.endedAt, markdown: 'Test notes',
          }),
          encoding: 'utf8',
          timeout: 9000,
        });
      }
      return {
        success: true,
        summary: 'Fixture',
        data: {},
        artifacts: [{ type: 'markdown', content: 'Test notes' }],
      };
    });
  }
  const host = 'mini.test:17895',
    account = 'duo@example.invalid';
  let callbacks, state, ended;
  const synced = [];
  const meet = meeting({
    desktop,
    account,
    sync: { saved: (id) => synced.push(id) },
    capture: (opts) => {
      callbacks = opts;
      state = { phase: 'joining', lines: [], times: [] };
      return {
        state,
        start: () => true,
        pause: (flag) => {
          state.paused = flag;
          return true;
        },
        stop() {
          state.phase = 'ended';
          ended = opts.onEnd(state);
          return ended;
        },
      };
    },
  });
  const gateway = dashboard({ desktop, meet, host });
  const web = api({
    owner: 'owner',
    devices: new Set(['device']),
    account,
    host,
    dashboard: gateway,
    sessions: { snapshot: () => ({ phase: 'idle' }) },
  });
  web.listen(0, '127.0.0.1');
  await once(web, 'listening');
  const addr = '127.0.0.1:' + web.address().port;
  const { request } = await import('node:http');
  const peer = { host, 'tailscale-user-login': 'owner', 'x-forwarded-for': 'device' };
  const same = {
    ...peer,
    origin: 'https://' + host,
    'sec-fetch-site': 'same-origin',
    'x-cxmeetings': 'dashboard',
  };
  const native = { ...peer, 'x-cxmeetings': 'ios-v1' };
  function send(path, headers, body) {
    return new Promise((resolve, reject) => {
      const r = request(
        'http://' + addr + path,
        { method: body ? 'POST' : 'GET', headers: { ...headers, 'content-type': 'application/json' } },
        (res) => {
          let data = '';
          res.on('data', (d) => {
            data += d;
          });
          res.on('end', () => resolve({ code: res.statusCode, data }));
        },
      );
      r.on('error', reject);
      r.end(body ? JSON.stringify(body) : undefined);
    });
  }
  t.after(() => {
    gateway.close();
    desktop.close();
    web.closeAllConnections();
    web.close();
  });
  assert.equal((await send('/present', peer)).code, 403);
  assert.equal((await send('/present', { ...same, origin: 'https://example.com' })).code, 403);
  assert.equal((await send('/present', { ...same, 'x-forwarded-for': 'another' })).code, 403);
  assert.equal((await send('/debug', same)).code, 403);
  assert.equal((await send('/transcribe', same, {})).code, 403);
  assert.equal((await send('/context-sources/add', same, {})).code, 403);
  assert.equal((await send('/present/chat', { ...same, origin: 'null' }, {})).code, 403);
  assert.equal((await send('/settings', { ...same, 'x-cxmeetings': '' }, {})).code, 403);
  const settings = JSON.parse((await send('/settings', same)).data);
  assert.equal(settings.vaultReady, false);
  assert.equal(settings.settings.summaryAutoWrite, false);
  assert.equal((await send('/settings', same, { summaryAutoWrite: true })).code, 200);
  assert.equal(JSON.parse((await send('/settings', same)).data).settings.summaryAutoWrite, true);
  const page = await send('/present', { ...peer, 'x-cxmeetings': 'ios-desktop' });
  assert.match(page.data, /window.cxDuo =/);
  assert.match(page.data, /window.startSession =/);
  // The native screens reach a few of the desktop's own routes, as the app only.
  assert.equal((await send('/v1/desk/projects', native)).code, 200);
  assert.equal((await send('/v1/desk/projects', same)).code, 403);
  assert.equal((await send('/v1/desk/projects', { ...native, 'x-forwarded-for': 'another' })).code, 403);
  for (const path of ['debug', 'transcribe', 'sessions', '../debug', 'present'])
    assert.equal((await send('/v1/desk/' + path, native)).code, 404);
  // Settings and chat are native screens now. Creating files or real mail windows is not.
  assert.equal((await send('/v1/desk/settings', native)).code, 200);
  assert.equal((await send('/v1/desk/settings', same, { summaryAutoWrite: false })).code, 403);
  // Shortening how long meetings are kept deletes them. No spelling of the path gets there.
  for (const path of ['/v1/desk/settings', '/v1/desk/settings?x=1', '/v1/desk/settings/', '/v1/desk//settings'])
    assert.notEqual((await send(path, native, { retentionDays: 7 })).code, 200, path);
  assert.equal(JSON.parse((await send('/v1/desk/settings', native)).data).settings.retentionDays, 3650);
  assert.equal(JSON.parse((await send('/v1/desk/present/chat?session=' + 'none', native)).data).error !== undefined, true);
  for (const path of ['present/follow-up/mail-open', 'present/actions/publish', 'meeting/start'])
    assert.equal((await send('/v1/desk/' + path, native, {})).code, 404);
  assert.equal(JSON.parse((await send('/v1/desk/duo/status', native)).data).phase, 'idle');
  for (const headers of [
    peer,
    { ...native, origin: 'https://example.com' },
    { ...native, 'x-forwarded-for': 'another' },
  ]) {
    const refused = new WebSocket('ws://' + addr + '/v1/live', { headers });
    assert.match(String((await once(refused, 'error'))[0]), /socket hang up/);
  }
  const start = {
    code: 'abc-defg-hij',
    informed: true,
    desktop: true,
    minutes: 2,
    title: 'Planning',
    goals: 'Pick a week',
  };
  for (const extra of [
    { code: 'wrong' },
    { desktop: false },
    { informed: false },
    { contextPaths: ['/unspecified'] },
  ])
    assert.equal((await send('/v1/desktop/start', native, { ...start, ...extra })).code, 409);
  assert.equal((await send('/v1/desktop/start', same, start)).code, 403);
  assert.equal((await send('/v1/desktop/start', native, start)).code, 200);
  assert.equal((await send('/v1/desktop/start', native, start)).code, 409);
  assert.equal(desktop.active, false);
  assert.equal(meet.allow({ type: 'session.start' }), false);
  assert.equal(meet.allow({ type: 'audio_chunk' }), false);
  for (const actionType of [
    'research',
    'fast-research',
    'codegen',
    'analysis',
    'mockup',
    'summary',
    'review',
  ])
    assert.equal(meet.allow({ type: 'action.trigger', actionType }), true);
  const ws = new WebSocket('ws://' + addr + '/duo/live', { headers: same });
  const events = [];
  ws.on('message', (data) => events.push(JSON.parse(data)));
  await once(ws, 'open');
  const app = new WebSocket('ws://' + addr + '/v1/live', { headers: native });
  const heard = [];
  app.on('message', (data) => heard.push(JSON.parse(data)));
  await once(app, 'open');
  // The native socket is held to the same list: it cannot start or feed a call.
  app.send(JSON.stringify({ type: 'session.start', title: 'Not allowed' }));
  await callbacks.onLive();
  state.phase = 'live';
  const id = desktop.id;
  function say(s) {
    state.lines.push(s);
    state.times.push(Date.now());
    callbacks.onLine(state);
  }
  say('Blue bicycle.');
  assert.equal(meet.allow({ type: 'session.pause' }), true);
  await desktop.send({ type: 'session.pause' });
  say('Do not save');
  assert.equal(meet.allow({ type: 'session.resume' }), true);
  await desktop.send({ type: 'session.resume' });
  say('Next Friday.');
  const status = JSON.parse((await send('/duo/status', same)).data);
  assert.equal(status.sessionId, id);
  assert.equal((await send('/v1/desktop/stop', native, { id: 'wrong' })).code, 409);
  assert.equal((await send('/v1/desktop/stop', native, { id: status.id })).code, 200);
  await ended;
  assert.equal(desktop.active, false);
  assert.deepEqual(synced, [id]);
  assert.deepEqual(done.map((d) => d.name).sort(), ['review', 'summary']);
  assert.equal(filing.status, 0);
  assert.match(JSON.parse(filing.stdout).skipped, /too short/);
  assert.deepEqual(readdirSync(join(home, 'Documents/CX/Meetings')), []);
  assert.equal(done.find((d) => d.name === 'review').params.mixed, true);
  assert.equal(done.find((d) => d.name === 'review').params.goals, start.goals);
  const segments = JSON.parse((await send('/present/transcript?session=' + id, same)).data).segments;
  assert.deepEqual(
    segments.filter((s) => s.source !== 'system').map((s) => s.text),
    ['Blue bicycle.', 'Next Friday.'],
  );
  assert.deepEqual(
    events.filter((m) => m.type === 'session.state').map((m) => m.state),
    ['idle', 'live', 'ending', 'archived'],
  );
  assert.deepEqual(
    readdirSync(base).filter((d) => d === 'sessions'),
    [],
  );
  assert.deepEqual(
    heard.filter((m) => m.type === 'session.state').map((m) => m.state),
    ['idle', 'live', 'ending', 'archived'],
  );
  assert.ok(heard.some((m) => m.type === 'transcript.update'));
  app.close();
  const cards = JSON.parse((await send('/present/actions?session=' + id, same)).data);
  assert.equal(cards.actions.length, 2);
  const draft = await send('/present/follow-up/mail-accounts?session=' + id, same, {});
  assert.equal(draft.code, 200);
  assert.ok(JSON.parse(draft.data).accounts.length);
  await send('/present/chat?session=' + id, same, { text: 'What day?' });
  assert.match((await send('/present/chat?session=' + id, same)).data, /Fake answer/);
  ws.close();
});
