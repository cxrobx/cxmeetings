import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const page = readFileSync(new URL('index.html', import.meta.url));

// As in PocketRAW, require BOTH the Serve identity and a specific device.
// Never forward HTTP to the desktop dashboard or accept a meeting URL here.
export function handler({ owner, devices, host, room, trial }) {
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const end = (code = 204, body = '') => {
      res.writeHead(code);
      res.end(body);
    };
    const one = (key) => (req.headersDistinct[key]?.length === 1 ? req.headers[key] : undefined);
    if (
      !owner ||
      !host ||
      one('host') !== host ||
      one('tailscale-user-login') !== owner ||
      !devices.has(one('x-forwarded-for'))
    )
      return end(403);
    if (req.method === 'GET' && req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return end(200, page);
    }
    if (one('x-cxmeetings') !== 'duo') return end(403);
    if (req.method === 'GET' && req.url === '/state') {
      res.setHeader('Content-Type', 'application/json');
      return end(200, JSON.stringify({ room, ...trial.state }));
    }
    if (req.method !== 'POST' || one('origin') !== 'https://' + host) return end(403);
    if (req.url === '/start' && one('x-informed') === 'yes') return end(trial.start() ? 202 : 409);
    if (req.url === '/stop') {
      await trial.stop();
      return end();
    }
    if (req.url === '/clear') {
      trial.clear();
      return end();
    }
    if (req.url === '/suggest') return end((await trial.suggest()) ? 200 : 409);
    return end(404);
  });
}
