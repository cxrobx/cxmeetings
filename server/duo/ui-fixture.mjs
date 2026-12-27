// Localhost only. Used by the simulator test runner with an empty temporary
// HOME. No browser, capture, sync, network tools or real meeting credentials.
import { createServer } from 'node:http';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';

const home = homedir();
if (realpathSync(home) === realpathSync(userInfo().homedir) || !home.includes('cxmeet-'))
  throw Error('Temporary HOME required');
const base = join(home, '.meeting-copilot');
mkdirSync(base, { recursive: true });
Object.assign(process.env, {
  COPILOT_HOST_MODE: 'duo',
  COPILOT_E2E_FAKE_CHAT: '1',
  SHARE_TRANSCRIPT: 'false',
  COPILOT_DISABLE_PAID_API: '1',
  COPILOT_PULSE: '0',
  COPILOT_CLOUD_TRANSCRIPTION: 'off',
  COPILOT_SETTINGS_DIR: base,
  COPILOT_LOG_FILE: '/dev/null',
  ONYX_URL: 'http://127.0.0.1:1',
});
writeFileSync(
  join(base, 'settings.json'),
  JSON.stringify({
    version: 1,
    monitorDefaults: { coach: false, factcheck: false },
    summaryAutoWrite: false,
    matchVaultAppearance: false,
  }),
);
const { SessionStore } = await import('../dist/session/store.js');
const { desktopForDuo } = await import('../dist/index.js');
const { dashboard } = await import('./dashboard.mjs');
const desktop = desktopForDuo();
const record = new SessionStore();
record.createSession('Launch planning', [], 'Review the prototype', 'Alex');
record.addTranscript({
  id: randomUUID(),
  text: 'The blue bicycle will arrive on Friday.',
  source: 'meeting',
  label: '[Mixed]',
  timestamp: Date.now(),
  duration: 4.2,
  wordCount: 7,
});
const cardID = randomUUID();
record.addAction({
  id: cardID,
  type: 'summary',
  title: 'Meeting Summary: Launch planning',
  description: 'Launch planning notes',
  triggerQuote: 'Friday',
  state: 'completed',
  createdAt: Date.now(),
  params: {},
});
record.updateAction(cardID, {
  state: 'completed',
  completedAt: Date.now(),
  result: {
    success: true,
    summary: 'The team agreed to test the prototype on Friday.',
    data: {},
    artifacts: [
      {
        type: 'markdown',
        title: 'Launch planning',
        content:
          '## Decisions\n\nTest the prototype on Friday.\n\n## Next steps\n\n- Alex will coordinate delivery.',
      },
    ],
  },
});
record.updateState('ended');
record.close();
const host = '127.0.0.1:17897';
const { AgendaTracker } = await import('../dist/intelligence/agenda.js');
const { ReviewWorker } = await import('../dist/workers/review.js');
const { SummaryWorker } = await import('../dist/workers/summary.js');
AgendaTracker.prototype.evaluateNow = async () => {};
for (const worker of [ReviewWorker, SummaryWorker]) {
  worker.prototype.execute = async () => ({ success: true, data: {}, summary: 'Test complete' });
}
let deadline;
const meet = {
  status: () => ({
    phase: desktop.active ? 'live' : 'idle',
    id: desktop.id,
    ends: deadline,
    account: 'duo@example.invalid',
    tracks: 1,
    heard: true,
  }),
  allow: (msg) => ['session.pause', 'session.resume'].includes(msg.type),
};
const workspace = dashboard({ desktop, meet, host });
const web = createServer(async (req, res) => {
  if (
    req.headers.host === host &&
    req.headers['x-cxmeetings'] === 'ios-v1' &&
    req.method === 'POST' &&
    !req.headers.origin &&
    req.url.startsWith('/v1/desktop/')
  ) {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    if (
      req.url === '/v1/desktop/start' &&
      data.informed &&
      data.desktop &&
      data.code === 'abc-defg-hij'
    ) {
      deadline = Date.now() + 3600000;
      await desktop.send({ type: 'session.start', title: 'Launch review', rehearsal: true });
      desktop.segment({
        id: randomUUID(),
        text: 'Blue bicycle.',
        source: 'meeting',
        label: '[Mixed]',
        timestamp: Date.now(),
        duration: 4.2,
        audioDurationSec: 4.2,
        wordCount: 2,
        transcriptionLatencyMs: 0,
      });
    } else if (req.url === '/v1/desktop/stop' && desktop.active && data.id === desktop.id) {
      await desktop.send({ type: 'session.stop' });
    } else {
      res.writeHead(409);
    }
    res.end('{}');
    return;
  }
  if (
    req.headers.host !== host ||
    (req.method !== 'GET' && req.url.split('?')[0] !== '/present/follow-up/event')
  ) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (req.headers.origin === 'http://' + host) req.headers.origin = 'https://' + host;
  workspace.request(req, res);
});
web.on('upgrade', (req, socket, head) => {
  if (req.headers.origin !== 'http://' + host) return socket.destroy();
  req.headers.origin = 'https://' + host;
  workspace.upgrade(req, socket, head);
});
web.listen(17897, '127.0.0.1', () => console.log('Fixture ready'));
