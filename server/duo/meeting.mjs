import { randomUUID } from 'node:crypto';
import { getStagedPrep } from '../dist/prep/staged.js';
import { directFileAllowed } from '../dist/session/root.js';
import { loadContextConfig } from '../dist/context/index.js';
import { rehearsal } from './rehearsal.mjs';
import { meetingURL } from './service.mjs';

const text = (s, max) => (typeof s === 'string' ? s.trim().slice(0, max) : '');
const list = (values) =>
  Array.isArray(values)
    ? values.filter((v) => typeof v === 'string' && v.length <= 2048).slice(0, 100)
    : [];

// The browser can ask for ordinary dashboard actions. Only the capture loop
// below starts, feeds and ends the desktop session, even if the Duo sleeps.
export function meeting({ desktop, sync, account, zen, engine, container, capture = rehearsal }) {
  let current, last;
  function status() {
    if (!current) return { account, phase: 'idle', message: last };
    const { phase, message, ends, paused, tracks, heard, level, dropped } = current.run.state;
    return {
      account,
      id: current.id,
      sessionId: desktop.id,
      phase: phase === 'ended' ? 'ending' : phase,
      message,
      ends,
      paused,
      tracks,
      heard,
      level,
      dropped,
    };
  }

  function start(body) {
    const room = meetingURL(body.code);
    if (
      current ||
      desktop.active ||
      !room ||
      body.informed !== true ||
      body.desktop !== true ||
      ![2, 15, 30, 60, 90, 120].includes(body.minutes)
    )
      return false;
    const prep = body.prep;
    const prepId = text(prep?.prepId, 12);
    const allowed = new Set([
      ...loadContextConfig().map((c) => c.path),
      ...(getStagedPrep(prepId)?.contextPaths ?? []),
    ]);
    const paths = list(body.contextPaths);
    if (paths.some((p) => !allowed.has(p) || !directFileAllowed(p))) return false;
    const session = { id: randomUUID() };
    session.run = capture({
      zen,
      engine,
      room,
      account,
      container,
      duration: body.minutes * 60000,
      async onLive() {
        desktop.sharing(body.shareLocal === true);
        await desktop.send({
          type: 'session.start',
          title: text(body.title, 300) || 'Google Meet',
          agenda: text(body.agenda, 16000),
          attendees: text(body.attendees, 4000),
          projectNames: list(body.projectNames),
          contextPaths: paths,
        });
        if (!desktop.active) throw Error('Desktop session failed to start');
        if (Array.isArray(body.documents)) desktop.attach(body.documents);
        const goals = text(body.goals, 8000);
        if (goals) await desktop.send({ type: 'meeting.goals', goals });
        if (body.endsAt) await desktop.send({ type: 'meeting.schedule', endsAt: body.endsAt });
        if (prepId || prep?.brief)
          await desktop.send({
            type: 'meeting.prep',
            prepId,
            brief: text(prep?.brief, 80000),
            sources: prep?.sources,
          });
      },
      onLine(view) {
        if (current !== session || view.phase !== 'live' || view.paused) return;
        const value = view.lines.at(-1);
        if (
          !desktop.segment({
            id: randomUUID(),
            text: value,
            source: 'meeting',
            label: '[Mixed]',
            timestamp: view.times.at(-1),
            sequence: view.lines.length,
            audioDurationSec: 4.2,
            duration: 4.2,
            transcriptionLatencyMs: view.latency ?? 0,
            wordCount: value.split(/\s+/).length,
          })
        )
          throw Error('Desktop session ended');
      },
      async onEnd(view) {
        if (current !== session) return;
        last = view.message;
        // The tab is already closed. Wait for the desktop workers to archive
        // before releasing the lane to another start.
        try {
          if (desktop.active) {
            const id = desktop.id;
            await desktop.send({ type: 'session.stop' });
            try {
              sync?.saved(id);
            } catch {
              last = 'Saved on the mini. Could not queue Mac sync.';
            }
          }
        } finally {
          desktop.sharing(false);
          current = undefined;
        }
      },
    });
    current = session;
    if (session.run.start()) return true;
    current = undefined;
    return false;
  }

  function stop(id) {
    if (!current || id !== current.id) return false;
    void current.run.stop();
    return true;
  }

  function allow(msg) {
    switch (msg?.type) {
      case 'session.pause':
      case 'session.resume':
        return current?.run.pause(msg.type === 'session.pause') === true;
      case 'feature.toggle':
        return ['coach', 'factcheck'].includes(msg.feature) && typeof msg.enabled === 'boolean';
      case 'action.trigger':
        return [
          'research',
          'fast-research',
          'analysis',
          'mockup',
          'codegen',
          'summary',
          'review',
        ].includes(msg.actionType);
      case 'action.approve':
      case 'action.dismiss':
      case 'action.later':
      case 'action.cancel':
        return typeof msg.actionId === 'string';
      case 'pulse.request':
      case 'coach.ask':
        return true;
      default:
        return false;
    }
  }
  return { start, stop, allow, status, shutdown: async () => current?.run.stop() };
}
