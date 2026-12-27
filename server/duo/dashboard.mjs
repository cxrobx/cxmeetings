import { WebSocketServer } from 'ws';
import { readFileSync } from 'node:fs';
import { PRESENT_HTML } from '../dist/present/index.js';
import { applyVaultLook, getVaultLook } from '../dist/present/vault-look.js';

const asset = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const html = PRESENT_HTML.replace(
  '</head>',
  () => '<style>' + asset('phone.css') + '</style><script>' + asset('phone.js') + '</script></head>',
);
const routes = {
  GET: /^\/(?:present\/(?:actions|vault-look|sessions|transcript|coach|pulse|chat|events|published|evidence|follow-up\/board|action\/[a-zA-Z0-9_-]+\/view|evidence\/\d+\/(?:file|view))|vendor\/(?:js|css|fonts)\/[\w.-]+\.(?:js|css|woff2)|transcript|settings|projects(?:\/suggest)?|calendar\/upcoming|prep\/staged|coach\/standing-goals|context-sources|duo\/status)$/,
  POST: /^\/(?:present\/(?:review|ask|chat(?:\/cancel|\/task\/(?:file|dismiss|pulse))?|action\/[a-zA-Z0-9_-]+\/publish|follow-up\/[a-z-]+)|settings|agenda\/extract|meeting\/prep|sessions\/delete)$/,
  DELETE: /^\/(?:present\/action\/[a-zA-Z0-9_-]+\/publish|sessions\/[a-zA-Z0-9_-]+)$/,
};

export function dashboard({ desktop, meet, host, sync }) {
  const origin = 'https://' + host;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  function upgrade(req, socket, head) {
    if (req.url !== '/duo/live' || req.headers.origin !== origin) return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => desktop.connect(ws, meet.allow));
  }

  async function request(req, res) {
    const path = req.url.split('?')[0];
    const h = req.headers;
    const deny = () => {
      res.writeHead(403);
      res.end();
    };
    // The top-level navigation is made by the app. Navigation from replay
    // and subresources must belong to that same HTTPS document. Mutations
    // also require the exact Origin and dashboard fetch header.
    if (
      (h.origin && h.origin !== origin) ||
      (h['sec-fetch-site'] && !['none', 'same-origin'].includes(h['sec-fetch-site']))
    )
      return deny();
    const same = h['sec-fetch-site'] === 'same-origin' || h.referer?.startsWith(origin + '/present');
    const launch =
      req.method === 'GET' &&
      (path === '/present' ||
        /^\/present\/(?:action\/[a-zA-Z0-9_-]+|evidence\/\d+)\/view$/.test(path)) &&
      h['x-cxmeetings'] === 'ios-desktop';
    if (!same && !launch) return deny();
    if (req.method !== 'GET' && (h.origin !== origin || h['x-cxmeetings'] !== 'dashboard'))
      return deny();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.method === 'GET' && path === '/present') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' wss://" +
          host +
          "; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
      );
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(applyVaultLook(html, await getVaultLook()));
    }
    if (path === '/present/follow-up/mail-open') return deny();
    if (!routes[req.method]?.test(path)) return deny();
    if (path === '/duo/status') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ...meet.status(), sync: sync?.status() }));
    }
    if (path === '/present/sessions') await sync?.pull();
    // Local mail routes use this server-owned flag instead of accepting
    // forwarded client headers as proof of local access.
    res.locals = { duoDashboard: true };
    desktop.app(req, res);
  }
  return {
    upgrade,
    request,
    meet,
    close() {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    },
  };
}
