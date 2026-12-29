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
const { api } = await import('./service.mjs');
const { library } = await import('./library.mjs');
const { home: page } = await import('./home.mjs');
const { rewrites } = await import('./rewrite.mjs');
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
          '# Launch planning\n\n## Decisions\n\nTest the prototype on **Friday**, with two people from the support team watching.\n\n## Action Items\n\n- [ ] **You:** Send Alex the test plan before Thursday\n- [ ] **Alex:** Coordinate delivery of the bicycle\n- [ ] **You:** Book the small room for the prototype test\n\n## Open questions\n\n1. Who signs off on the final color?\n2. Does the box fit the lift?\n\n| Step | Owner | Day |\n|---|---|---|\n| Delivery | Alex | Friday |\n| Test | You | Friday |',
      },
    ],
  },
});
for (const text of [
  'Then we can test it the same afternoon.',
  'I would rather have support in the room than read their notes later.',
  'Fine. Two people, and we keep it under an hour.',
])
  record.addTranscript({
    id: randomUUID(),
    text,
    source: 'meeting',
    label: '[Mixed]',
    timestamp: Date.now() + 1000,
    duration: 4.2,
    wordCount: 9,
  });
record.addTranscript({
  id: randomUUID(),
  text: 'Good. I will send the plan before Thursday.',
  source: 'mic',
  label: '[You]',
  timestamp: Date.now() + 2000,
  duration: 4.2,
  wordCount: 8,
});
record.addTranscript({
  id: randomUUID(),
  text: 'Perfect, thank you.',
  source: 'meeting',
  label: '[Mixed]',
  timestamp: Date.now() + 3000,
  duration: 2,
  wordCount: 3,
});
const talk = [
  ['mic', 'Then the last thing is who signs off on the final color.'],
  ['meeting', 'Honestly I do not know. Dana might have an opinion.'],
  ['mic', 'Could we ask Dana today, so it does not hold up the box?'],
  ['meeting', 'I can ask, but she is out until Wednesday.'],
  ['mic', 'Wednesday is fine if the box order can wait one day.'],
  ['meeting', 'It can. The printer needs two days, not three.'],
  ['mic', 'And does the box fit the lift? Someone raised that last time.'],
  ['meeting', 'Nobody measured it. I will check on Friday when the bicycle comes.'],
];
talk.forEach(([source, text], i) =>
  record.addTranscript({
    id: randomUUID(),
    text,
    source,
    label: source === 'mic' ? '[You]' : '[Mixed]',
    timestamp: Date.now() + 60000 + i * 14000,
    duration: 4.2,
    wordCount: text.split(' ').length,
  }),
);
const reviewID = randomUUID();
record.addAction({
  id: reviewID,
  type: 'review',
  title: 'Self-Review: Launch planning',
  description: '',
  triggerQuote: '',
  state: 'completed',
  createdAt: Date.now(),
  params: {},
});
record.updateAction(reviewID, {
  state: 'completed',
  completedAt: Date.now(),
  result: {
    success: true,
    summary: 'Review ready',
    data: {
      scores: { clarity: 4, decisiveness: 3, concision: 2 },
      goals: [
        'Name the person who signs off before you move to the next topic.',
        'Say the ask first, then the reason. Two sentences are enough.',
      ],
      talkRatio: 0.44,
      trend: 'Clarity 3→4 ↑ · Decisiveness 3→3 → · Concision 3→2 ↓ (vs "Kickoff", 4 prior reviews)',
    },
    artifacts: [
      {
        type: 'markdown',
        title: 'Self-Review',
        content:
          '> **Trend vs last meeting:** Clarity 3→4 ↑ · Decisiveness 3→3 → · Concision 3→2 ↓ (vs "Kickoff", 4 prior reviews)\n\n## Self-Review: Launch planning\n\n### Strengths\n\n- You turned a vague worry into a date: "Then we can test it the same afternoon."\n- You kept the test small, with **two people** and an hour.\n\n### Areas to improve\n\n- The color question ended without an owner. Try: "Dana, can you decide by Wednesday?"\n\n### Scores\n- **Clarity:** 4/5. The plan for Friday was easy to repeat back.\n- **Decisiveness:** 3/5. You set the test, but left the color open.\n- **Concision:** 2/5 — the lift came up twice before anyone could answer.\n\n### Next-meeting goals\n1. Name the person who signs off before you move to the next topic.\n2. Say the ask first, then the reason. Two sentences are enough.',
      },
    ],
  },
});
record.updateState('ended');
record.close();
// Two days ago. The dropped-connection test files and writes on this one, so the
// others always find theirs untouched.
const printed = new SessionStore();
printed.createSession('Print run', [], '', 'Dana');
for (const [i, text] of [
  'The printer can start on Monday if we settle the paper today.',
  'Then let us take the heavier one and check the first sheet together.',
  'Good. I will book the slot this afternoon.',
].entries())
  printed.addTranscript({
    id: randomUUID(),
    text,
    source: i === 1 ? 'mic' : 'meeting',
    label: i === 1 ? '[You]' : '[Mixed]',
    timestamp: Date.now() - 2 * 86400000 + i * 20000,
    duration: 4.2,
    wordCount: 12,
  });
const printID = randomUUID();
printed.addAction({
  id: printID,
  type: 'summary',
  title: 'Meeting Summary: Print run',
  description: '',
  triggerQuote: '',
  state: 'completed',
  createdAt: Date.now(),
  params: {},
});
printed.updateAction(printID, {
  state: 'completed',
  completedAt: Date.now(),
  result: {
    success: true,
    summary: 'The heavier paper, starting Monday.',
    data: {},
    artifacts: [
      {
        type: 'markdown',
        title: 'Notes',
        content:
          '# Print run\n\n## Decisions\n\nThe heavier paper, starting Monday.\n\n## Action Items\n\n- [ ] **You:** Approve the first sheet with Dana\n- [ ] **Dana:** Book the slot at the printer',
      },
    ],
  },
});
printed.updateState('ended');
printed.close();
// Weeks ago, and Claude was at its limit when it ended.
const missed = new SessionStore();
missed.createSession('Vendor call', [], '', 'Priya');
for (const [i, text] of [
  'We can hold that price until the end of the month if you confirm the quantity.',
  'Two hundred units, and we need the first half before the fifteenth.',
  'That works. I will send the order form tomorrow.',
].entries())
  missed.addTranscript({
    id: randomUUID(),
    text,
    source: 'meeting',
    label: '[Mixed]',
    timestamp: Date.now() - 40 * 86400000 + i * 20000,
    duration: 4.2,
    wordCount: 12,
  });
const limitID = randomUUID();
missed.addAction({
  id: limitID,
  type: 'summary',
  title: 'Meeting Summary: Vendor call',
  description: '',
  triggerQuote: '',
  state: 'completed',
  createdAt: Date.now(),
  params: {},
});
missed.updateAction(limitID, {
  state: 'completed',
  completedAt: Date.now(),
  result: {
    success: true,
    summary: 'Meeting notes generated',
    data: {},
    artifacts: [{ type: 'markdown', title: 'Notes', content: "You've hit your session limit · resets 3:20pm" }],
  },
});
missed.updateState('ended');
missed.close();
{
  const { default: Database } = await import('better-sqlite3');
  for (const [{ id }, days, minutes] of [
    [missed, 40, 25],
    [printed, 2, 18],
  ]) {
    const db = new Database(join(base, 'duo-sessions', id, 'session.db'));
    const at = Date.now() - days * 86400000;
    db.prepare('UPDATE session SET startedAt=?, endedAt=?').run(at, at + minutes * 60000);
    db.close();
  }
}
const host = '127.0.0.1:17897';
const { AgendaTracker } = await import('../dist/intelligence/agenda.js');
const { ReviewWorker } = await import('../dist/workers/review.js');
const { SummaryWorker } = await import('../dist/workers/summary.js');
AgendaTracker.prototype.evaluateNow = async () => {};
for (const worker of [ReviewWorker, SummaryWorker]) {
  worker.prototype.execute = async () => ({ success: true, data: {}, summary: 'Test complete' });
}
// What the coach would say, without a model. The real engine still owns the
// session, transcript, pause and archive.
const say = (line, why) => ({
  type: 'coach.suggestion',
  suggestion: {
    id: randomUUID(),
    headline: 'Name an owner',
    phrasing: line,
    why,
    createdAt: Date.now(),
    expiresAt: Date.now() + 600000,
    asked: true,
  },
});
const agenda = (first) => ({
  type: 'agenda.status',
  status: {
    items: [
      { id: 'a1', text: 'Confirm the January scope', state: first },
      { id: 'a2', text: 'Who signs off on creative', state: 'partial' },
      { id: 'a3', text: 'Invoice timing', state: 'pending' },
    ],
    missing: [],
  },
});
const clients = new Set();
const tell = (message) => clients.forEach((ws) => ws.send(JSON.stringify(message)));
const clause = randomUUID();
function scene() {
  // Fourteen minutes in, so the clocks read like a real call.
  tell({
    type: 'session.state',
    state: 'live',
    sessionId: desktop.id,
    title: 'Launch check-in',
    startedAt: Date.now() - 846000,
  });
  tell(agenda('covered'));
  tell(
    say(
      'Can we name one person who approves creative, and give them 48 hours?',
      'Approvals stalled for a week last time. Nobody owns it yet.',
    ),
  );
  const window = randomUUID();
  const card = (id, title, extra) => ({ type: 'action.suggested', action: { id, title, ...extra } });
  tell(card(window, 'Typical creative approval windows', { type: 'research', state: 'running' }));
  tell({
    type: 'action.status',
    actionId: window,
    state: 'completed',
    result: {
      success: true,
      summary: 'Agencies this size usually write in 2 business days, with silence counted as approval.',
    },
  });
  tell(
    card(clause, 'Draft the approval clause?', {
      type: 'codegen',
      state: 'suggested',
      description: 'Suggested from what was just said',
    }),
  );
}
let deadline, ended;
const meet = {
  status: () => ({
    phase: desktop.active ? 'live' : 'idle',
    id: desktop.id,
    sessionId: desktop.active ? desktop.id : undefined,
    message: desktop.active ? 'The mini is receiving speech.' : ended,
    ends: deadline,
    account: 'duo@example.invalid',
    tracks: 1,
    heard: true,
  }),
  start(body) {
    if (desktop.active || !body.informed || !body.desktop || body.code !== 'abc-defg-hij') return false;
    deadline = Date.now() + body.minutes * 60000;
    void (async () => {
      await desktop.send({ type: 'session.start', title: body.title || 'Launch review', rehearsal: true });
      const lines = [
        [86, 'Okay, creative approvals next.'],
        [71, 'Agreed. Let’s settle it on this call.'],
        [54, 'So we lost the first flight, and that’s what I want to avoid.'],
        [35, 'Last time it went to Dana and then sat for a week.'],
        [18, 'The part I don’t have yet is who approves the creative on your side.'],
        [5, 'We can hold the January number if the scope stays where it is.'],
      ];
      lines.forEach(([ago, text]) =>
        desktop.segment({
          id: randomUUID(),
          text,
          source: 'meeting',
          label: '[Mixed]',
          timestamp: Date.now() - ago * 1000,
          duration: 4.2,
          audioDurationSec: 4.2,
          wordCount: 8,
          transcriptionLatencyMs: 0,
        }),
      );
      setTimeout(scene, 2500);
    })();
    return true;
  },
  stop(id) {
    if (!desktop.active || id !== desktop.id) return false;
    ended = 'Stopped.';
    void desktop.send({ type: 'session.stop' });
    return true;
  },
  allow(msg) {
    if (msg.type === 'action.approve' && msg.actionId === clause)
      tell({ type: 'action.status', actionId: clause, state: 'running' });
    if (msg.type === 'coach.ask')
      tell(say('What would have to be true for you to sign off today?', 'It asks for the condition.'));
    return ['session.pause', 'session.resume'].includes(msg.type);
  },
};
const connect = {
  app: desktop.app,
  connect(ws, accept) {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    desktop.connect(ws, accept);
  },
};
const soon = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
const agendaItems = ['Confirm the January scope', 'Who signs off on creative', 'Invoice timing'];
const invite = {
  eventUid: 'fixture',
  title: 'Launch check-in',
  description: '',
  meetLink: 'https://meet.google.com/abc-defg-hij',
  startsAt: soon(12),
  endsAt: soon(57),
  attendees: [
    { name: 'Sam Rivera', email: 'sam@example.invalid' },
    { name: 'Dana Cole', email: 'dana@example.invalid' },
  ],
};
const past = library(join(base, 'sessions'), join(base, 'duo-sessions'));
const quiet = process.env.CX_FIXTURE_EMPTY === '1';
const workspace = dashboard({ desktop: connect, meet, host });
// Claude's part of a rewrite, slow enough to see.
const wrote = (content) => async () => {
  await new Promise((r) => setTimeout(r, 3000));
  return { success: true, data: { mixed: true }, summary: 'Done', artifacts: [{ type: 'markdown', content }] };
};
const rewrite = rewrites({
  root: join(base, 'duo-sessions'),
  workers: {
    summary: wrote(
      '# Vendor call\n\n## Decisions\n\nTwo hundred units at the current price.\n\n## Action Items\n\n- [ ] Send the order form\n- [ ] Confirm these with the warehouse:\n  - First half before the fifteenth\n  - Loading dock hours',
    ),
    review: wrote('> Mixed audio. Personal scores and talk share are unavailable.\n\n## Outcomes\n\nThe price and quantity are settled.'),
  },
});
const recording = (id) => desktop.active && id === desktop.id;
// The real gateway, with the tailnet's proof of owner and device filled in.
const web = api({
  owner: 'owner',
  devices: new Set(['duo']),
  host,
  account: 'duo@example.invalid',
  library: past,
  sessions: { snapshot: () => ({ phase: 'idle' }) },
  dashboard: workspace,
  rewrite,
  recording,
  home: page({
    library: past,
    account: 'duo@example.invalid',
    donePath: join(base, 'duo-done.json'),
    upcoming: () => (quiet ? [] : [invite]),
    staged: () => ({
      preps: quiet
        ? []
        : [
            {
              id: 'fixtureprep1',
              createdAt: soon(-200),
              title: invite.title,
              eventUid: 'fixture',
              startsAt: invite.startsAt,
              endsAt: invite.endsAt,
              attendees: invite.attendees,
              agenda: agendaItems,
              goals: 'Leave with one named approver.',
              projects: [],
              contextPaths: [],
              brief: '## Last time\n\nCreative sat with **Dana** for a week.',
              sources: [],
              tabs: [],
            },
          ],
    }),
  }),
});
function admit(req) {
  if (req.headers.host !== host) return false;
  const proof = { 'tailscale-user-login': 'owner', 'x-forwarded-for': 'duo' };
  const distinct = { ...req.headersDistinct };
  for (const [key, value] of Object.entries(proof)) {
    req.headers[key] = value;
    distinct[key] = [value];
  }
  Object.defineProperty(req, 'headersDistinct', { value: distinct });
  if (req.headers.origin === 'http://' + host) req.headers.origin = 'https://' + host;
  if (req.headers.referer) req.headers.referer = req.headers.referer.replace('http://', 'https://');
  return true;
}
// The tests turn the network off (down), or lose only the answers (deaf), for
// every address or the ones that contain ?only.
let net = 'up';
let only = '';
const front = createServer((req, res) => {
  if (req.url.startsWith('/_net/')) {
    [net, only = ''] = req.url.slice(6).split('?');
    return res.end();
  }
  const hit = req.url.includes(only);
  if ((net === 'down' && hit) || !admit(req)) return res.destroy();
  if (net === 'deaf' && hit)
    res.writeHead = () => {
      req.socket.destroy();
      return res;
    };
  web.emit('request', req, res);
});
front.on('upgrade', (req, socket, head) =>
  admit(req) ? web.emit('upgrade', req, socket, head) : socket.destroy(),
);
front.listen(17897, '127.0.0.1', () => console.log('Fixture ready'));
