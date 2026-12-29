import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
process.umask(0o077);
process.env.COPILOT_HOST_MODE = 'duo';
process.env.COPILOT_ALLOW_CLOUD_AUDIO = 'false';
process.env.SHARE_TRANSCRIPT = 'false';
process.env.COPILOT_DISABLE_PAID_API = '1';
process.env.COPILOT_LIVE_LLM_MODE = 'cli';
process.env.COPILOT_LOG_FILE = '/dev/null';
const { api, sessions } = await import('./service.mjs');
const { advise } = await import('./advice.mjs');
const { library } = await import('./library.mjs');
const { connectZen } = await import('./zen.mjs');
const { engine } = await import('./engine.mjs');
const [container, account, phone] = process.argv.slice(2);
if (!container || !account?.includes('@') || !phone) throw Error('Missing container, account or device');
const ts = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
// The macOS Tailscale CLI expects a shell parent under launchd.
const status = JSON.parse(execFileSync('/bin/sh', ['-c', '"$1" status --json; exit $?', 'sh', ts]));
const self = status.Self;
const peer = Object.values(status.Peer).find(
  (p) => p.DNSName.split('.')[0] === phone && p.UserID === self.UserID,
);
const owner = status.User[self.UserID]?.LoginName;
if (!owner || !peer) throw Error('Check the Tailscale account and Duo');
const port = 17895;
const host = self.DNSName.replace(/\.$/, '') + ':' + port;
const devices = new Set([...self.TailscaleIPs, ...peer.TailscaleIPs]);
const base = join(homedir(), '.meeting-copilot');
const archive = library(join(base, 'sessions'), join(base, 'duo-sessions'));

// Keep the library usable while Zen is closed. Load the speech model only on
// an informed start, and free it as soon as the call ends.
let browser, speech;
const zen = {
  async open(...args) {
    try {
      browser = await connectZen();
      speech = await engine();
      return await browser.open(...args);
    } catch (e) {
      await release();
      throw e;
    }
  },
  read: (...args) => browser.read(...args),
  focus: (...args) => browser.focus(...args),
  async close(tab) {
    try {
      await browser.close(tab);
    } finally {
      await release();
    }
  },
};
async function release() {
  speech?.close();
  speech = undefined;
  await browser?.disconnect();
  browser = undefined;
}
const live = sessions({
  zen,
  engine: { process: (clip) => speech.process(clip) },
  container,
  account,
  library: archive,
  advise,
});
const { desktopForDuo } = await import('../dist/index.js');
const { meeting } = await import('./meeting.mjs');
const { dashboard } = await import('./dashboard.mjs');
const { archiveSync } = await import('./archive.mjs');
const { home } = await import('./home.mjs');
const { rewrites } = await import('./rewrite.mjs');
const sync = archiveSync(base);
await sync.pull();
const desktop = desktopForDuo();
const meet = meeting({
  desktop,
  sync,
  zen,
  engine: { process: (clip) => speech.process(clip) },
  account,
  container,
});
const workspace = dashboard({ desktop, meet, host, sync });
const page = home({ library: archive, account, donePath: join(base, 'duo-done.json') });
const recording = (id) => {
  const words = live.snapshot();
  return (id === words.id && words.phase !== 'ended') || id === meet.status().sessionId;
};
const rewrite = rewrites({ root: join(base, 'duo-sessions'), saved: page.forget, recording });
const web = api({
  owner,
  devices,
  account,
  host,
  library: archive,
  sessions: live,
  dashboard: workspace,
  home: page,
  rewrite,
  recording,
});
web.listen(port, '127.0.0.1', () => console.log('CXMeetings Duo listening'));
async function stop() {
  web.close();
  web.closeAllConnections();
  workspace.close();
  await Promise.all([live.stop(), meet.shutdown(), rewrite.close()]);
  sync.close();
  desktop.close();
  process.exit();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
