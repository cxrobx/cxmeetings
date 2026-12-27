import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { isSessionId } from '../dist/session/ids.js';
import { getVaultLook } from '../dist/present/vault-look.js';
import { detectSignals } from '../dist/present/signals.js';
import { rehearsal } from './rehearsal.mjs';
import { actions } from './advice.mjs';

export function meetingURL(value) {
  const match =
    typeof value === 'string' &&
    value.match(/^(?:https:\/\/meet\.google\.com\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})$/);
  return match ? 'https://meet.google.com/' + match[1] : null;
}

const string = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
export function sessions({ zen, engine, account, container, library, advise, capture = rehearsal }) {
  let current, thinking;
  function snapshot() {
    if (!current) return { phase: 'idle' };
    const { id, meta, segments, cards, run } = current;
    const { phase, message, startedAt, endedAt, ends, heard, paused, tracks, level, dropped } =
      run.state;
    return {
      phase,
      message,
      startedAt,
      endedAt,
      ends,
      heard,
      paused,
      tracks,
      level,
      dropped,
      id,
      ...meta,
      source: 'Duo',
      segments,
      cards,
    };
  }
  function start(params) {
    if (current || thinking) return false;
    const room = meetingURL(params.code);
    if (
      !room ||
      params.informed !== true ||
      ![2, 15, 30, 60, 90, 120].includes(params.minutes) ||
      typeof params.save !== 'boolean'
    )
      return false;
    const meta = {
      title: string(params.title, 150) || 'Google Meet',
      agenda: string(params.agenda, 3000),
      attendees: string(params.attendees, 500),
      save: params.save,
    };
    const session = { id: randomUUID(), meta, segments: [], cards: [] };
    const { id, segments } = session;
    let db;
    session.run = capture({
      zen,
      engine,
      account,
      container,
      room,
      duration: params.minutes * 60000,
      onLine(view) {
        const text = view.lines.at(-1);
        const segment = {
          id: randomUUID(),
          text,
          timestamp: view.times.at(-1),
          source: 'meeting',
          label: 'Meeting',
          duration: 4,
          signals: detectSignals(text),
          wordCount: text.split(/\s+/).length,
        };
        segments.push(segment);
        if (meta.save) {
          try {
            db ??= library.create(id, meta);
            db.addTranscript(segment);
          } catch {
            meta.saveError = true;
            throw Error('Storage unavailable');
          }
        }
      },
      onEnd(view) {
        if (db) {
          try {
            db.updateState('ended');
            db.close();
          } catch {
            meta.saveError = true;
          }
        }
        if (meta.saveError) view.message = 'Saving failed. Copy the transcript before clearing.';
      },
      onClear() {
        if (current === session) current = undefined;
      },
    });
    current = session;
    return session.run.start();
  }
  async function command(name, params) {
    if (name === 'start') return start(params);
    if (!current || current.id !== params.id) return false;
    const { run } = current;
    if (name === 'stop') {
      await run.stop();
      return true;
    }
    if (name === 'clear' && run.state.phase === 'ended') {
      run.clear();
      return true;
    }
    if (name === 'pause' || name === 'resume') return run.pause(name === 'pause');
    return false;
  }
  async function ask(params, signal) {
    if (thinking || !isSessionId(params.id) || !actions.includes(params.action)) return;
    const question = string(params.question, 1000);
    if (params.action === 'ask' && !question) return;
    const active = current?.id === params.id ? current : null;
    const meeting = active ? snapshot() : library.get(params.id);
    if (!meeting?.segments.length) return;
    thinking = true;
    try {
      const card = await advise(meeting, params.action, question, signal);
      if (active && current === active) active.cards.unshift(card);
      return card;
    } finally {
      thinking = false;
    }
  }
  return { snapshot, command, ask, stop: async () => current?.run.stop() };
}

// Native API only. Serve terminates HTTPS, supplies the user and peer address,
// and forwards to loopback. It is never a proxy to the desktop HTTP server.
export function api({ owner, devices, host, account, library, sessions, appearance = getVaultLook }) {
  return createServer(async (req, res) => {
    const end = (code, body = {}) => {
      res.writeHead(code, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(body));
    };
    const one = (key) => (req.headersDistinct[key]?.length === 1 ? req.headers[key] : undefined);
    if (
      !owner ||
      !host ||
      one('host') !== host ||
      one('tailscale-user-login') !== owner ||
      !devices.has(one('x-forwarded-for')) ||
      one('x-cxmeetings') !== 'ios-v1' ||
      req.headers.origin !== undefined ||
      req.headers['sec-fetch-site'] !== undefined
    )
      return end(403);
    const state = () => {
      const current = sessions.snapshot();
      return { account, phase: current.phase, active: current.id ? current : null };
    };
    try {
      if (req.method === 'GET') {
        if (req.url === '/v1/appearance') {
          const { mode, tokens } = await appearance();
          return end(200, { mode, tokens });
        }
        if (req.url === '/v1/status') return end(200, state());
        if (req.url === '/v1/library') return end(200, library.list());
        const id = req.url.slice('/v1/library/'.length);
        if (req.url.startsWith('/v1/library/') && isSessionId(id)) {
          const item = library.get(id);
          return item ? end(200, item) : end(404);
        }
        return end(404);
      }
      if (
        req.method !== 'POST' ||
        one('content-type') !== 'application/json' ||
        !/^\/v1\/(start|pause|resume|clear|stop|ask)$/.test(req.url)
      )
        return end(404);
      const parts = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 16384) return end(413);
        parts.push(chunk);
      }
      let params;
      try {
        params = JSON.parse(Buffer.concat(parts));
      } catch {
        return end(400);
      }
      if (!params || typeof params !== 'object' || Array.isArray(params)) return end(400);
      if (req.url === '/v1/ask') {
        const cancel = new AbortController();
        res.once('close', () => cancel.abort());
        const card = await sessions.ask(
          params,
          AbortSignal.any([cancel.signal, AbortSignal.timeout(110000)]),
        );
        return card ? end(200, card) : end(409);
      }
      return (await sessions.command(req.url.slice(4), params)) ? end(200, state()) : end(409);
    } catch {
      if (!res.destroyed) end(503);
    }
  });
}
