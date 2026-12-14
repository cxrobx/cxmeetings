import { Router } from 'express';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { board, changeBoard, pin, type Edits } from '../session/follow-up.js';
import { isSessionId } from '../session/ids.js';
import { EventLogger } from '../session/events.js';
import { history } from '../prep/history.js';
import type { ChatService } from '../chat/service.js';

const events = new Set([
  'seen',
  'open',
  'copy',
  'attach',
  'approve',
  'dismiss',
  'later',
  'source',
  'review',
  'draft',
  'resolve',
  'history',
]);
const surfaces = new Set(['urgent', 'suggested', 'ambient', 'coach', 'pulse', 'result', 'follow-up', 'reference']);
export function interaction(body: Record<string, unknown>) {
  const { verb, surface, id } = body;
  if (typeof verb !== 'string' || !events.has(verb) || typeof surface !== 'string' || !surfaces.has(surface))
    return null;
  return { verb, surface, ...(isSessionId(id) ? { id } : {}) };
}

export function followUpRouter(chat?: ChatService) {
  const router = Router();
  router.all('/present/follow-up/:op', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const sessionId = req.query.session;
    if (!isSessionId(sessionId)) return void res.sendStatus(400);
    const dir = join(homedir(), '.meeting-copilot', 'sessions', sessionId);
    if (!existsSync(join(dir, 'session.db'))) return void res.sendStatus(404);
    const op = req.params.op,
      b = req.body ?? {};
    if (req.method === 'GET' && op === 'board') {
      try {
        res.json(board(dir));
      } catch {
        res.sendStatus(503);
      }
      return;
    }
    if (req.method !== 'POST' || !req.is('application/json')) return void res.sendStatus(405);
    try {
      if (op === 'event') {
        const data = interaction(b);
        if (!data) return void res.sendStatus(400);
        new EventLogger(dir).log('ui.interaction', data);
        return void res.sendStatus(204);
      }
      if (op === 'email' && typeof b.text === 'string' && b.text.length <= 16000) {
        changeBoard(dir, (s) => {
          s.email = b.text;
        });
        return void res.sendStatus(204);
      }
      const { meeting, items } = board(dir);
      if (op === 'history') {
        const refs = await history(
          meeting,
          items.filter((i) => !i.hidden && !i.resolved).map((i) => i.text),
        );
        return void res.json({ refs });
      }
      const i = items.find((i) => i.id === b.id);
      if (op === 'edit' || op === 'pin') {
        const edits: Edits = {
          kind: b.kind,
          text: b.text,
          owner: b.owner,
          due: b.due,
          resolved: b.resolved,
          hidden: b.hidden,
        };
        if (
          !['question', 'commitment', 'decision'].includes(edits.kind) ||
          typeof edits.text !== 'string' ||
          !edits.text.trim() ||
          edits.text.length > 500 ||
          typeof edits.owner !== 'string' ||
          edits.owner.length > 80 ||
          typeof edits.due !== 'string' ||
          edits.due.length > 80 ||
          typeof edits.resolved !== 'boolean' ||
          typeof edits.hidden !== 'boolean'
        )
          return void res.sendStatus(400);
        if (op === 'pin') {
          if (
            typeof b.turn !== 'string' ||
            typeof b.quote !== 'string' ||
            b.quote.length > 500 ||
            !b.quote.trim() ||
            !pin(dir, b.turn, b.quote, edits)
          )
            return void res.sendStatus(409);
        } else if (i)
          changeBoard(dir, (s) => {
            // Lock only fields the user actually changed. Editing the
            // owner must not prevent a later completion or date correction.
            const changes = Object.entries(edits).filter(
              ([name]) => !Array.isArray(b.changed) || b.changed.includes(name),
            );
            s.edits[i.id] = { ...s.edits[i.id], ...Object.fromEntries(changes) };
          });
        else return void res.sendStatus(404);
        return void res.json(board(dir));
      }
      if (op === 'draft' && i && chat && !i.hidden && !i.resolved && i.kind === 'commitment') {
        if (i.draft) return void res.json({ messageId: i.draft.messageId });
        const proof = i.evidence.at(-1)!;
        const at = Math.max(0, Math.round((proof.at - meeting.startedAt) / 1000));
        const why = [
          i.owner && 'Owner: ' + i.owner,
          i.due && 'Due: ' + i.due,
          '[' + Math.floor(at / 60) + ':' + String(at % 60).padStart(2, '0') + '] “' + proof.quote + '”',
        ]
          .filter(Boolean)
          .join('\n');
        const message = chat.draftFromPulse({
          sessionId,
          fromTracker: true,
          text: i.text,
          why,
          due: i.due.replace(/^by /i, ''),
        });
        changeBoard(dir, (s) => {
          s.drafts[i.id] = message.drafts![0]!.id;
        });
        return void res.json({ message });
      }
      res.sendStatus(400);
    } catch {
      res.status(503).json({ error: 'Could not update this meeting.' });
    }
  });
  return router;
}
