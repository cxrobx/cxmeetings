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

const nativeRoutes = {
  GET: /^\/(?:projects|settings|transcript|coach\/standing-goals|context-sources|present\/(?:actions|chat|follow-up\/board)|duo\/status)$/,
  POST: /^\/(?:agenda\/extract|meeting\/prep|settings|present\/(?:chat(?:\/cancel|\/task\/(?:file|dismiss|pulse))?|follow-up\/(?:edit|draft|history|email|mail-accounts|mail-save)))$/,
};

// What the phone's Settings screen owns. How long meetings are kept is not on
// it: shortening that deletes them at once.
const owned = ['evalCadenceMs', 'suggestionTtlMs', 'monitorDefaults', 'summaryAutoWrite', 'matchVaultAppearance'];

export function dashboard({ desktop, meet, host, sync }) {
  const origin = 'https://' + host;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  function upgrade(req, socket, head) {
    // The page proves itself by Origin. The app has none and says so.
    const page = req.url === '/duo/live' && req.headers.origin === origin;
    const app =
      req.url === '/v1/live' &&
      req.headers['x-cxmeetings'] === 'ios-v1' &&
      req.headers.origin === undefined &&
      req.headers['sec-fetch-site'] === undefined;
    if (!page && !app) return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => desktop.connect(ws, meet.allow));
  }

  // Called by the gateway after it has checked the owner, device and app.
  function native(req, res) {
    const url = req.url.slice('/v1/desk'.length);
    const path = url.split('?')[0];
    if (!nativeRoutes[req.method]?.test(path)) return false;
    if (req.method === 'POST' && req.headers['content-type'] !== 'application/json') return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (path === '/duo/status') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ...meet.status(), sync: sync?.status() }));
      return true;
    }
    req.url = url;
    // Proof of local access for the mail routes, set here and never by a header.
    res.locals = { duoDashboard: true };
    if (path === '/settings' && req.method === 'POST') void change(req, res);
    else desktop.app(req, res);
    return true;
  }

  async function change(req, res) {
    const refuse = () => {
      if (!res.destroyed) res.writeHead(400).end();
    };
    try {
      let text = '';
      for await (const chunk of req) if ((text += chunk).length > 2000) return refuse();
      const body = JSON.parse(text);
      const names = body && typeof body === 'object' ? Object.keys(body) : [];
      if (!names.length || !names.every((name) => owned.includes(name))) return refuse();
      // Already read, so the desktop's own parser leaves it alone.
      req.body = body;
      req._body = true;
      desktop.app(req, res);
    } catch {
      refuse();
    }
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
    native,
    meet,
    close() {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    },
  };
}
