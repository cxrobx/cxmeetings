import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
const execute = (code, page) => vm.runInNewContext('(function(){' + code + '})()', page);
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { handler } from './http.mjs';
import { rehearsal } from '../../server/duo/rehearsal.mjs';
import { drive, receive, script } from '../../server/duo/tab.mjs';
const { webkit } = createRequire(new URL('../../server/package.json', import.meta.url))('playwright');
const room = 'https://meet.google.com/abc-defg-hij',
  account = 'test@example.invalid';
function fixture(labels) {
  const clicks = [];
  const controls = labels.map((name) => ({
    innerText: name,
    getBoundingClientRect: () => ({ width: 80 }),
    getAttribute: (key) =>
      key === 'aria-label' ? name : key === 'data-is-muted' ? String(name.startsWith('Turn on')) : null,
    click: () => clicks.push(name),
  }));
  return {
    clicks,
    location: new URL(room),
    document: { body: { innerText: account }, querySelectorAll: () => controls },
  };
}
const muted = ['Turn on microphone', 'Turn on camera'];
test('never transfer, present, or join normally even if those are the only choices', () => {
  const page = fixture([...muted, 'Switch here', 'Use Companion mode', 'Join now', 'Present']);
  assert.equal(execute(script(drive, room, account, 'join'), page).state, 'noOption');
  assert.deepEqual(page.clicks, []);
});
test('only join the pinned room and account after mic and camera go off', () => {
  const page = fixture([...muted, 'Switch here', 'Join here too']);
  assert.equal(execute(script(drive, room + 'x', account, 'join'), page).state, 'wrongRoom');
  assert.equal(execute(script(drive, room, 'other@example.invalid', 'join'), page).state, 'account');
  assert.equal(execute(script(drive, room, account, 'join'), page).state, 'requested');
  assert.deepEqual(page.clicks, ['Join here too']);
  const hot = fixture(['Turn off camera', 'Turn off microphone', 'Join here too']);
  assert.equal(execute(script(drive, room, account, 'join'), hot).state, 'muting');
  assert.deepEqual(hot.clicks, []);
  assert.equal(
    execute(script(receive, room), fixture(['Leave call', 'Turn off microphone', ...muted])).state,
    'unsafe',
  );
});
test('a missing input can reset to on when Meet admits the mini', () => {
  const page = fixture(['Turn off microphone', 'Turn on camera', 'Leave call']);
  assert.equal(execute(script(drive, room, account, 'admitted'), page).state, 'securing');
  assert.deepEqual(page.clicks, ['Turn off microphone']);
  assert.equal(
    execute(script(drive, room, account, 'admissionWait'), fixture([...muted, 'Leave call'])).state,
    'joined',
  );
});
function rig() {
  const calls = [];
  const zen = {
    open: async () => 24,
    close: async (tab) => calls.push('close ' + tab),
    read: async (tab, code) => {
      if (code.includes('function receive'))
        return { state: 'listening', tracks: 1, clip: { id: 'a', data: 'mock' } };
      const page = fixture(
        calls.includes('Join here too') ? [...muted, 'Leave call'] : [...muted, 'Join here too'],
      );
      const r = execute(code, page);
      calls.push(...page.clicks);
      return r;
    },
  };
  const engine = {
    process: async () => ({ text: 'We must agree on a deadline by Friday.', level: 0.4 }),
    suggest: async () => 'Who owns delivery?',
  };
  const trial = rehearsal({ zen, engine, room, account, container: 'Test', duration: 4500 });
  return { trial, calls };
}
test('a repeated start cannot open a second tab and stop also closes prejoin', async () => {
  const { trial, calls } = rig();
  assert.equal(trial.start(), true);
  assert.equal(trial.start(), false);
  await trial.stop();
  assert.deepEqual(calls, ['close 24']);
  assert.equal(trial.state.phase, 'ended');
});
test('Duo gate, informed start, transcript, coach, stop and erase on mobile WebKit', async (t) => {
  const { trial, calls } = rig();
  const owner = 'owner@example.invalid',
    devices = new Set(['100.64.0.5']);
  const options = { owner, devices, room, trial, host: 'mini.invalid' };
  const app = handler(options);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    app.close();
    await trial.stop();
  });
  const host = '127.0.0.1:' + app.address().port;
  const base = 'http://' + host;
  // Exercise the same listener behind a fixture reverse proxy adding the Serve headers.
  app.prependListener('request', (req) => {
    req.headers.host = 'mini.invalid';
    req.headersDistinct.host = ['mini.invalid'];
    if (req.headers.origin === base) {
      req.headers.origin = 'https://mini.invalid';
      req.headersDistinct.origin = ['https://mini.invalid'];
    }
  });
  const headers = { 'tailscale-user-login': owner, 'x-forwarded-for': '100.64.0.5' };
  assert.equal((await fetch(base)).status, 403);
  assert.equal(
    (await fetch(base, { headers: { ...headers, 'x-forwarded-for': '100.64.0.6' } })).status,
    403,
  );
  assert.equal(
    (await fetch(base, { headers: { ...headers, 'tailscale-user-login': 'another' } })).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + '/start', {
        method: 'POST',
        headers: { ...headers, 'x-cxmeetings': 'duo', origin: base },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await fetch(base + '/start', {
        method: 'POST',
        headers: {
          ...headers,
          'x-cxmeetings': 'duo',
          'x-informed': 'yes',
          origin: 'https://other.invalid',
        },
      })
    ).status,
    403,
  );
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 382, height: 780 },
    extraHTTPHeaders: headers,
  });
  page.setDefaultTimeout(14000);
  await page.goto(base);
  await page.getByText('Can the mini hear you?').waitFor();
  assert.equal(await page.locator('#start').isDisabled(), true);
  assert.equal(await page.locator('#meet').getAttribute('href'), room);
  if (process.env.PROBE) await page.screenshot({ path: process.env.PROBE + '/start.png' });
  await page.locator('#consent').check();
  await page.locator('#start').click();
  await page.getByText('Speech received').waitFor();
  await page.locator('#suggest').click();
  await page.getByText('Who owns delivery?').waitFor();
  if (process.env.PROBE) await page.screenshot({ path: process.env.PROBE + '/live.png' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('#stop').click();
  await page.locator('#clear').click();
  await page.locator('#setup').waitFor();
  assert.deepEqual(calls, ['Join here too', 'close 24']);
  assert.equal(trial.state.lines, undefined);
});

test('loading without input controls is distinct from an unsafe active mic', () => {
  const page = fixture(['Join here too']);
  page.document.body.innerText += '\nGetting ready…';
  page.document.hasFocus = () => false;
  const r = execute(script(drive, room, account, 'mute'), page);
  assert.equal(r.state, 'loading');
  assert.equal(r.focused, false);
  assert.deepEqual(page.clicks, []);
  const mixed = fixture([...muted, 'Turn off microphone', 'Join here too']);
  assert.equal(execute(script(drive, room, account, 'join'), mixed).state, 'muting');
  assert.deepEqual(mixed.clicks, []);
});

test('pause stops in-flight encoders and resumed capture discards the old queue', () => {
  let stops = 0;
  const recorder = { state: 'recording', stop: () => stops++ };
  const page = fixture([...muted, 'Leave call']);
  const controls = page.document.querySelectorAll;
  page.document.querySelectorAll = (selector) => (selector === 'audio' ? [] : controls());
  page.window = {
    __cxDuoAudio: { generation: 0, recorders: new Set([recorder]), pending: [{ data: 'before pause' }] },
  };
  assert.equal(execute(script(receive, room, true, 1), page).state, 'paused');
  assert.equal(stops, 1);
  assert.equal(page.window.__cxDuoAudio, null);
  assert.equal(execute(script(receive, room, false, 2), page).clip, null);
});
