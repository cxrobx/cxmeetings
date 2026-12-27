import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connectZen } from '../../server/duo/zen.mjs';
import { handler } from './http.mjs';
import { rehearsal } from '../../server/duo/rehearsal.mjs';
process.env.COPILOT_DISABLE_PAID_API = '1';
process.env.COPILOT_LIVE_LLM_MODE = 'cli';
process.env.COPILOT_LOG_FILE = '/dev/null';
const { engine } = await import('../../server/duo/engine.mjs');

const [file, container, account, phone] = process.argv.slice(2);
const room = readFileSync(file, 'utf8').trim();
if (
  !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(room) ||
  !container ||
  !account?.includes('@') ||
  !phone
)
  throw Error('Expected a test Meet link file, container, account and Duo DNS label');
const ts = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const status = JSON.parse(execFileSync(ts, ['status', '--json']));
const self = status.Self;
const duo = Object.values(status.Peer).find(
  (p) => p.DNSName.split('.')[0] === phone && p.UserID === self.UserID,
);
const owner = status.User[self.UserID]?.LoginName;
if (!owner || !duo) throw Error('No matching Duo or owner');
const devices = new Set([...duo.TailscaleIPs, ...self.TailscaleIPs]);
const port = 17894;
const host = self.DNSName.replace(/\.$/, '') + ':' + port;
const zen = await connectZen();
const speech = await engine().catch(async (e) => {
  await zen.disconnect();
  throw e;
});
const trial = rehearsal({ zen, engine: speech, room, account, container });
const web = handler({ owner, devices, host, room, trial });
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  web.close();
  web.closeAllConnections();
  await trial.stop();
  speech.close();
  await zen.disconnect();
  process.exit();
}
web.on('error', () => {
  console.error('Listener unavailable');
  stop();
});
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
web.listen(port, '127.0.0.1', () => console.log('Ready for private test on ' + host));
