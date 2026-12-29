import { sessionsRoot } from '../session/root.js';
import { followUpRouter } from './follow-up.js';
import { Router, type Response } from 'express';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { WorkerRegistry } from '../workers/registry.js';
import type { ActionLifecycle, WorkerResult } from '../workers/types.js';
import { ReviewWorker, buildReviewParams } from '../workers/review.js';
import { isOpenAiApiAvailable, openaiFastResearchStream } from '../api/openai.js';
import { isAnthropicApiAvailable, anthropicTriageJson } from '../api/anthropic.js';
import { claudeSuggest } from '../claude-cli.js';
import { buildSignalRegexSources, QUESTION_STARTS } from './signals.js';
import { hideSupersededRollingSummaries } from './replay-actions.js';
import { readStoredCoach } from './replay-coach.js';
import { readStoredPulses } from './replay-pulse.js';
import { isSessionId } from '../session/ids.js';
import { applyVaultLook, getVaultLook } from './vault-look.js';
import { buildReaderPage, viewContent, type ViewableAction } from './view-page.js';
import { readPublished, type PublishJobs } from '../publish/index.js';
import { readSessionTabs } from '../prep/staged.js';
import { buildEvidencePage, evidenceView, sessionDirFor, snapshotFile, withSelectionBridge } from './evidence.js';
import { ChatError, type ChatEvent, type ChatService } from '../chat/service.js';

// ─── Highlight-to-ask prompts ───────────────────────────────────────────────
const ASK_SYSTEM: Record<string, string> = {
  factcheck:
    'You fact-check a single claim highlighted from a live meeting transcript. ' +
    'Start with the verdict in bold (**Correct**, **Likely incorrect**, **Disputed**, or **Unverifiable**), ' +
    'then 2-4 sentences: what is right or wrong and the corrected fact. ' +
    'Use web search for anything current or specific. Be conservative — this is read mid-meeting.',
  explain:
    'You explain a term, concept, or excerpt highlighted from a live meeting transcript. ' +
    '2-5 sentences, plain language, for a smart reader who is mid-meeting. ' +
    'If the excerpt is ambiguous, explain the most likely meaning in this context.',
  custom:
    'Answer the user\'s question about an excerpt highlighted from a live meeting transcript. ' +
    'Be direct and concise — under 150 words unless the question genuinely demands more.',
  summarize:
    'You condense an AI-generated result card from a live meeting copilot into its essentials. ' +
    'Return 3-6 tight bullet points (or a 2-3 sentence recap if the content is short). ' +
    'Preserve concrete facts, numbers, names, decisions, and action items; drop filler. No preamble.',
};

function buildAskUserContent(params: { selection: string; context: string; question: string }): string {
  const parts = [`Highlighted text:\n"${params.selection}"`];
  if (params.context) parts.push(`Surrounding transcript:\n${params.context}`);
  if (params.question) parts.push(`Question: ${params.question}`);
  return parts.join('\n\n');
}

/**
 * Persist a freshly generated self-review into the session's own `action` table
 * so it is saved with the meeting and re-viewable without regenerating. Upserts
 * the existing review row when present (so a re-run overwrites rather than piling
 * up duplicates). Best-effort — never throws to the request handler.
 */
function persistReview(dbPath: string, sessionId: string, title: string, result: WorkerResult): void {
  try {
    const db = new Database(dbPath);
    const resultJson = JSON.stringify(result);
    const now = Date.now();
    const existing = db
      .prepare("SELECT id FROM action WHERE type = 'review' ORDER BY createdAt DESC LIMIT 1")
      .get() as { id?: string } | undefined;
    if (existing?.id) {
      db.prepare('UPDATE action SET result = ?, state = ?, completedAt = ? WHERE id = ?').run(
        resultJson,
        'completed',
        now,
        existing.id,
      );
    } else {
      db.prepare(
        `INSERT INTO action (id, sessionId, type, title, description, triggerQuote, state, params, result, createdAt, completedAt)
         VALUES (?, ?, 'review', ?, ?, '', 'completed', '{}', ?, ?, ?)`,
      ).run(`review-${sessionId}-${now}`, sessionId, `Self-Review: ${title}`, 'On-demand self-review', resultJson, now, now);
    }
    db.close();
  } catch (err) {
    console.warn('[Present] Failed to persist review:', err instanceof Error ? err.message : String(err));
  }
}

/**
 * One action by id: the live registry first, then a session's own store (the
 * same two sources GET /present/actions reads). `sessionId` is the caller's
 * `?session=`, else the live or last session. Returns the session it came from
 * so a caller can file things next to it.
 */
export function findAction(
  registry: Pick<WorkerRegistry, 'getAction'>,
  actionId: string,
  sessionId: string | undefined,
): { action: ViewableAction; sessionId?: string } | null {
  const live = registry.getAction(actionId);
  if (live) return { action: live, sessionId };
  if (!isSessionId(sessionId)) return null;
  const dbPath = join(sessionsRoot(), sessionId, 'session.db');
  if (!existsSync(dbPath)) return null;
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.prepare('SELECT id, type, title, result, completedAt FROM action WHERE id = ?').get(actionId) as
      { id: string; type: string; title: string; result: string | null; completedAt: number | null } | undefined;
    if (!row) return null;
    return {
      action: { id: row.id, type: row.type, title: row.title, completedAt: row.completedAt, result: row.result ? JSON.parse(row.result) : null },
      sessionId,
    };
  } finally {
    db.close();
  }
}

export interface PresentRouterOptions {
  /** The live session, or the last one once it has ended. */
  getSessionId?: () => string | undefined;
  /** Publish-as-link; its routes 503 without it. */
  publish?: PublishJobs;
  /** The meeting chat; its routes 503 without it. */
  chat?: ChatService;
}

export function createPresentRouter(registry: WorkerRegistry, options: PresentRouterOptions = {}): Router {
  const router = Router();
  router.use(followUpRouter(options.chat));
  const sessionFor = (req: { query: Record<string, unknown> }): string | undefined =>
    typeof req.query.session === 'string' ? req.query.session : options.getSessionId?.();
  const sseClients = new Set<Response>();

  // ─── SSE Bridge: registry events → browser ────────────────────────────
  const onActionStatus = (action: ActionLifecycle) => {
    let eventName: string;
    if (action.state === 'suggested') {
      eventName = 'action.suggested';
    } else if (action.state === 'running') {
      eventName = 'action.running';
    } else if (action.state === 'completed' || action.state === 'failed') {
      eventName = 'action.completed';
    } else {
      return;
    }

    const payload = JSON.stringify({
      id: action.id,
      type: action.type,
      title: action.title,
      description: action.description,
      attention: action.attention,
      state: action.state,
      result: action.result ?? null,
      completedAt: action.completedAt ? new Date(action.completedAt).toISOString() : null,
    });

    for (const res of sseClients) {
      res.write(`event: ${eventName}\ndata: ${payload}\n\n`);
    }
  };

  registry.on('action.status', onActionStatus);

  // ─── GET /present — HTML dashboard ──────────────────────────────────
  // The vault palette is spliced in before the page is sent, so the dashboard
  // arrives already in the vault's colours (see present/vault-look.ts). No-store
  // because the palette can change between loads and WKWebView caches happily.
  router.get('/present', async (_req, res) => {
    const look = await getVaultLook();
    res.set('Cache-Control', 'no-store');
    res.type('html').send(applyVaultLook(PRESENT_HTML, look));
  });

  // ─── GET /present/vault-look — the live palette ──────────────────────
  // The page re-takes this on reconnect and on becoming visible again, so
  // changing the Obsidian theme mid-meeting reaches an open dashboard.
  router.get('/present/vault-look', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await getVaultLook());
  });

  // ─── GET /mock — design exploration page (dev only, static data) ─────
  // Read from disk on every request so edits show on refresh. mock.html is
  // not compiled or bundled, so under dist/ we fall back to the src copy;
  // in the packaged app neither exists and this 404s, which is fine.
  router.get('/mock', (_req, res) => {
    const candidates = [
      fileURLToPath(new URL('./mock.html', import.meta.url)),
      join(process.cwd(), 'src', 'present', 'mock.html'),
    ];
    const file = candidates.find((p) => existsSync(p));
    if (!file) {
      res.status(404).send('mock.html not found — dev-only page, run from server/ via npm run dev');
      return;
    }
    res.type('html').send(readFileSync(file, 'utf8'));
  });

  // ─── GET /present/actions — JSON snapshot (live or stored session) ───
  router.get('/present/actions', (req, res) => {
    const sessionId = req.query.session as string | undefined;

    if (sessionId !== undefined) {
      if (!isSessionId(sessionId)) {
        res.status(400).json({ error: 'session must be a session id' });
        return;
      }
      const sessionDir = join(sessionsRoot(), sessionId);
      const dbPath = join(sessionDir, 'session.db');
      if (!existsSync(dbPath)) {
        res.status(404).json({ error: 'Session not found', sessionId });
        return;
      }

      try {
        const db = new Database(dbPath, { readonly: true });
        const rows = db.prepare(
          `SELECT id, type, title, description, state, params, result, completedAt FROM action ORDER BY createdAt ASC`,
        ).all() as Array<{ id: string; type: string; title: string; description: string; state: string; params: string | null; result: string | null; completedAt: number | null }>;
        db.close();

        const actions = hideSupersededRollingSummaries(rows).map((r) => ({
          id: r.id,
          type: r.type,
          title: r.title,
          description: r.description,
          state: r.state,
          result: r.result ? JSON.parse(r.result) : null,
          completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null,
        }));

        res.json({ actions, sessionId });
      } catch (err) {
        res.status(500).json({ error: 'Failed to read session', detail: String(err) });
      }
      return;
    }

    // Default: live actions from in-memory registry
    const completed = registry.getActionsByState('completed');
    const failed = registry.getActionsByState('failed');
    const running = registry.getActionsByState('running');
    const suggested = registry.getActionsByState('suggested');

    const actions = [...completed, ...failed, ...running, ...suggested].map((a) => ({
      id: a.id,
      type: a.type,
      title: a.title,
      description: a.description,
      attention: a.attention,
      streaming: a.streaming,
      paramsReady: a.paramsReady,
      pendingApproval: a.pendingApproval,
      triggerQuote: a.triggerQuote,
      state: a.state,
      result: a.result ?? null,
      completedAt: a.completedAt ? new Date(a.completedAt).toISOString() : null,
    }));

    res.json({ actions });
  });

  // ─── GET /present/action/:id/view — one card as its own page ─────────
  // The ↗ button opens this in a browser tab (inside the app, a same-server
  // path outside /present goes to the default browser), which is what goes on
  // a screen share. A mockup is sent as-is under a sandbox CSP: an opaque
  // origin, so its scripts can't call this server. Anything else goes into a
  // reader page, which reloads itself while deep research is still coming.
  router.get('/present/action/:id/view', (req, res) => {
    const sessionId = req.query.session as string | undefined;
    if (sessionId !== undefined && !isSessionId(sessionId)) {
      res.status(400).type('text').send('session must be a session id');
      return;
    }
    let found: ReturnType<typeof findAction>;
    try {
      found = findAction(registry, req.params.id, sessionFor(req));
    } catch (err) {
      res.status(500).type('text').send(`Could not read the session: ${String(err)}`);
      return;
    }
    const content = found && viewContent(found.action);
    if (!found || !content) {
      res.status(404).type('text').send('That card is not here any more (or has nothing to show yet).');
      return;
    }
    res.set('Cache-Control', 'no-store');
    if (content.kind === 'html') {
      res.set('Content-Security-Policy', 'sandbox allow-scripts');
      res.type('html').send(content.html);
      return;
    }
    res.type('html').send(buildReaderPage({
      title: found.action.title,
      type: found.action.type,
      completedAt: found.action.completedAt,
      markdown: content.markdown,
      refresh: content.pending,
    }));
  });

  const badSession = (req: { query: Record<string, unknown> }) =>
    req.query.session !== undefined && !isSessionId(req.query.session);

  // ─── Evidence tabs: a staged prep's live pages + snapshots ───────────
  // Read from the session's own prep.json (prep/staged.ts), so a tab is only
  // ever served by its index, never by a path the request names. The ↗ on a
  // snapshot opens /view, the same way a card's ↗ opens its reader page.
  const sessionTab = (req: { query: Record<string, unknown>; params: Record<string, string> }) => {
    const sessionId = sessionFor(req);
    if (!isSessionId(sessionId)) return null;
    const index = Number(req.params.i);
    const tabs = readSessionTabs(sessionDirFor(sessionId));
    return Number.isInteger(index) && index >= 0 && index < tabs.length ? { tab: tabs[index], index, sessionId } : null;
  };

  router.get('/present/evidence', (req, res) => {
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    res.set('Cache-Control', 'no-store');
    res.json({ tabs: isSessionId(sessionId) ? evidenceView(readSessionTabs(sessionDirFor(sessionId))) : [] });
  });

  router.get('/present/evidence/:i/file', (req, res) => {
    if (badSession(req)) { res.status(400).type('text').send('session must be a session id'); return; }
    const found = sessionTab(req);
    const file = found && snapshotFile(found.tab);
    if (!file) { res.status(404).type('text').send('That snapshot is not here any more.'); return; }
    res.set('Cache-Control', 'no-store');
    // An html snapshot is someone's page: an opaque origin, like a mockup.
    if (file.kind === 'html') res.set('Content-Security-Policy', 'sandbox allow-scripts');
    // In the dashboard's frame it also reports its selection (withSelectionBridge).
    if (file.kind === 'html' && req.query.frame === '1') {
      let html: string;
      try {
        html = readFileSync(file.path, 'utf8');
      } catch {
        res.status(404).type('text').send('That snapshot could not be read.');
        return;
      }
      res.type('html').send(withSelectionBridge(html));
      return;
    }
    res.sendFile(file.path, (err) => {
      if (err && !res.headersSent) res.status(404).type('text').send('That snapshot could not be read.');
    });
  });

  router.get('/present/evidence/:i/view', (req, res) => {
    if (badSession(req)) { res.status(400).type('text').send('session must be a session id'); return; }
    const found = sessionTab(req);
    if (!found) { res.status(404).type('text').send('That evidence tab is not here any more.'); return; }
    const file = snapshotFile(found.tab);
    const query = typeof req.query.session === 'string' ? `?session=${encodeURIComponent(found.sessionId)}` : '';
    if (file?.kind === 'html') { res.redirect(302, `/present/evidence/${found.index}/file${query}`); return; }
    res.set('Cache-Control', 'no-store');
    res.type('html').send(buildEvidencePage(found.tab, file ? `/present/evidence/${found.index}/file${query}` : null, file?.kind ?? null));
  });

  // ─── Publish a card as a public link (publish/index.ts) ──────────────
  // POST starts a job and answers 202; progress arrives as WS publish.state.
  // The dashboard's second click on "Publish link" is the approval.

  router.get('/present/published', (req, res) => {
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    const records = sessionId ? readPublished(sessionId) : {};
    const live = Object.fromEntries(Object.entries(records).filter(([, r]) => !r.revokedAt));
    res.json({ records: live, busy: options.publish?.busy ?? null, jobs: options.publish?.states() ?? {} });
  });

  router.post('/present/action/:id/publish', (req, res) => {
    if (!options.publish) { res.status(503).json({ error: 'Publishing is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    let result: ReturnType<PublishJobs['start']>;
    try {
      result = options.publish.start(req.params.id, sessionFor(req));
    } catch (err) {
      res.status(500).json({ error: String(err) });
      return;
    }
    if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }
    res.status(result.status).json(result.status === 200 ? { record: result.record } : { started: true });
  });

  router.delete('/present/action/:id/publish', async (req, res) => {
    if (!options.publish) { res.status(503).json({ error: 'Publishing is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const result = await options.publish.revoke(req.params.id, sessionFor(req));
    if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }
    res.json({ revoked: true });
  });

  // ─── GET /present/transcript — transcript segments for stored session ─
  router.get('/present/transcript', (req, res) => {
    const sessionId = req.query.session as string | undefined;
    if (!isSessionId(sessionId)) {
      res.status(400).json({ error: 'session must be a session id' });
      return;
    }

    const dbPath = join(sessionsRoot(), sessionId, 'session.db');
    if (!existsSync(dbPath)) {
      res.status(404).json({ error: 'Session not found', sessionId });
      return;
    }

    try {
      const db = new Database(dbPath, { readonly: true });
      const rows = db.prepare(
        `SELECT id, text, source, label, timestamp, duration, wordCount FROM transcript ORDER BY timestamp ASC`,
      ).all() as Array<{ id: string; text: string; source: string; label: string; timestamp: number; duration: number; wordCount: number }>;

      // Get session start time for relative timestamps
      const session = db.prepare('SELECT startedAt FROM session LIMIT 1').get() as { startedAt?: number } | undefined;
      db.close();

      res.json({ segments: rows, sessionId, startedAt: session?.startedAt ?? null });
    } catch (err) {
      res.status(500).json({ error: 'Failed to read transcript', detail: String(err) });
    }
  });

  // ─── GET /present/coach — coach cards a stored session showed ───────
  router.get('/present/coach', (req, res) => {
    const sessionId = req.query.session as string | undefined;
    if (!isSessionId(sessionId)) {
      res.status(400).json({ error: 'session must be a session id' });
      return;
    }
    const sessionDir = join(sessionsRoot(), sessionId);
    if (!existsSync(sessionDir)) {
      res.status(404).json({ error: 'Session not found', sessionId });
      return;
    }
    try {
      res.json({ suggestions: readStoredCoach(sessionDir), sessionId });
    } catch (err) {
      res.status(500).json({ error: 'Failed to read coach history', detail: String(err) });
    }
  });

  // ─── GET /present/pulse — meeting pulses a stored session produced ──
  router.get('/present/pulse', (req, res) => {
    const sessionId = req.query.session as string | undefined;
    if (!isSessionId(sessionId)) {
      res.status(400).json({ error: 'session must be a session id' });
      return;
    }
    const sessionDir = join(sessionsRoot(), sessionId);
    if (!existsSync(sessionDir)) {
      res.status(404).json({ error: 'Session not found', sessionId });
      return;
    }
    try {
      res.json({ pulses: readStoredPulses(sessionDir), sessionId });
    } catch (err) {
      res.status(500).json({ error: 'Failed to read pulses', detail: String(err) });
    }
  });

  // ─── GET /present/sessions — list available sessions ────────────────
  // ?all=1 includes empty/orphan sessions (for cleanup)
  router.get('/present/sessions', (req, res) => {
    const sessionsDir = sessionsRoot();
    const includeAll = req.query.all === '1';
    try {
      const allDirs = existsSync(sessionsDir)
        ? readdirSync(sessionsDir, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)
        : [];

      const sessions = allDirs.map((id: string) => {
        const hasDb = existsSync(join(sessionsDir, id, 'session.db'));
        if (!hasDb) {
          return { id, title: '(Empty session)', startedAt: null, endedAt: null, actionCount: 0, segmentCount: 0, empty: true };
        }
        try {
          const db = new Database(join(sessionsDir, id, 'session.db'), { readonly: true });
          const row = db.prepare('SELECT title, startedAt, endedAt FROM session LIMIT 1').get() as { title?: string; startedAt?: number; endedAt?: number } | undefined;
          const actionCount = (db.prepare('SELECT count(*) as c FROM action').get() as { c: number })?.c ?? 0;
          const segmentCount = (db.prepare('SELECT count(*) as c FROM transcript').get() as { c: number })?.c ?? 0;
          db.close();
          return {
            id,
            title: row?.title || 'Untitled',
            startedAt: row?.startedAt ? new Date(row.startedAt).toISOString() : null,
            endedAt: row?.endedAt ? new Date(row.endedAt).toISOString() : null,
            actionCount,
            segmentCount,
            empty: false,
          };
        } catch {
          return { id, title: 'Untitled', startedAt: null, endedAt: null, actionCount: 0, segmentCount: 0, empty: false };
        }
      }).filter((s: any) => includeAll || s.actionCount > 0 || s.segmentCount > 0)
        .sort((a: any, b: any) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));

      res.json({ sessions });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ─── POST /present/review — self-review for a PAST (ended) meeting ────────
  // Returns the review SAVED with the meeting (in its `action` table) when one
  // exists, so reopening a past review is instant and stable. With {refresh:true}
  // it regenerates: runs the ReviewWorker on the stored transcript and persists
  // the new scorecard back to the session's own DB. A fresh run is never subject
  // to the session.stop grace window that can cancel the auto-review.
  router.post('/present/review', async (req, res) => {
    const sessionId = String((req.body?.sessionId ?? '')).trim();
    const refresh = req.body?.refresh === true;
    // sessionIds are directory names — guard against path traversal.
    if (!isSessionId(sessionId)) {
      res.status(400).json({ error: 'valid sessionId required' });
      return;
    }
    const dbPath = join(sessionsRoot(), sessionId, 'session.db');
    if (!existsSync(dbPath)) {
      res.status(404).json({ error: 'session not found' });
      return;
    }

    // One read-only open: title, any previously saved review, and (only if we
    // actually need to regenerate) the transcript.
    let records: Array<{ source: string; label: string; text: string; wordCount: number }> = [];
    let title = 'Untitled';
    let startedAt: number | undefined;
    let saved: { markdown: string; data: unknown } | null = null;
    try {
      const db = new Database(dbPath, { readonly: true });
      const srow = db.prepare('SELECT title, startedAt FROM session LIMIT 1').get() as
        | { title?: string; startedAt?: number }
        | undefined;
      title = srow?.title || 'Untitled';
      startedAt = srow?.startedAt;
      if (!refresh) {
        const rrow = db
          .prepare(
            "SELECT result FROM action WHERE type = 'review' AND result IS NOT NULL " +
              'ORDER BY completedAt DESC, createdAt DESC LIMIT 1',
          )
          .get() as { result?: string } | undefined;
        if (rrow?.result) {
          try {
            const parsed = JSON.parse(rrow.result);
            const md = parsed?.artifacts?.[0]?.content || parsed?.summary || '';
            if (md) saved = { markdown: md, data: parsed?.data ?? null };
          } catch {
            /* fall through to regenerate */
          }
        }
      }
      if (!saved) {
        records = db
          .prepare('SELECT source, label, text, wordCount FROM transcript ORDER BY timestamp ASC, rowid ASC')
          .all() as Array<{ source: string; label: string; text: string; wordCount: number }>;
      }
      db.close();
    } catch (err) {
      res.status(500).json({ error: String(err) });
      return;
    }

    if (saved) {
      res.json({ ok: true, title, markdown: saved.markdown, data: saved.data, cached: true });
      return;
    }

    if (records.length === 0) {
      res.status(400).json({ error: 'No transcript stored for this meeting — nothing to review.' });
      return;
    }

    const params = buildReviewParams({ transcriptRecords: records, title, startedAt, sessionId });
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const result = await new ReviewWorker().execute(params, controller.signal);
      if (!result.success) {
        res.status(422).json({ error: result.error || result.summary });
        return;
      }
      // Save it with the meeting so future opens are instant and don't re-spend.
      persistReview(dbPath, sessionId, title, result);
      const markdown = result.artifacts?.[0]?.content || result.summary || '';
      res.json({ ok: true, title, markdown, data: result.data ?? null, cached: false });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ─── POST /present/ask — highlight-to-ask (fact check / explain / custom) ─
  // Streams SSE-style lines over the POST response, same protocol the
  // ask-widget uses: `event: token|error|done` + `data: {...}`.
  router.post('/present/ask', async (req, res) => {
    const body = (req.body ?? {}) as { mode?: string; selection?: string; context?: string; question?: string };
    const mode = body.mode && ASK_SYSTEM[body.mode] ? body.mode : null;
    const selection = (body.selection ?? '').toString().slice(0, 1_500).trim();
    // Roomy context budget: whole-card Summarize/Custom passes the full card text
    // (capped ~6000 client-side) here, so 4000 would silently drop long cards.
    const context = (body.context ?? '').toString().slice(0, 8_000).trim();
    const question = (body.question ?? '').toString().slice(0, 1_000).trim();

    if (!mode || !selection) {
      res.status(400).json({ error: 'mode (factcheck|explain|custom) and selection are required' });
      return;
    }
    if (mode === 'custom' && !question) {
      res.status(400).json({ error: 'question is required for custom mode' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Abort the upstream LLM call when the browser disconnects mid-stream.
    // NB: must watch the RESPONSE, not the request — on a POST whose body
    // express.json() already consumed, `req` emits 'close' immediately after
    // the message is read, which would abort the call before it starts.
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const systemPrompt = ASK_SYSTEM[mode]!;
    const userContent = buildAskUserContent({ selection, context, question });

    try {
      if (isOpenAiApiAvailable()) {
        const result = await openaiFastResearchStream({
          systemPrompt,
          userContent,
          signal: controller.signal,
          onDelta: (text) => send('token', { text }),
          label: `present-ask-${mode}`,
        });
        if (result.sources.length > 0) {
          const links = result.sources.slice(0, 4)
            .map((s) => `[${s.title || s.url}](${s.url})`)
            .join(' · ');
          send('token', { text: `\n\n**Sources:** ${links}` });
        }
      } else if (isAnthropicApiAvailable()) {
        const text = await anthropicTriageJson(userContent, systemPrompt, {
          signal: controller.signal,
          maxTokens: 800,
          timeoutMs: 30_000,
          label: `present-ask-${mode}`,
        });
        send('token', { text: `${text}\n\n_(model knowledge only — no web search without OPENAI_API_KEY)_` });
      } else {
        // No paid API (no keys, or COPILOT_DISABLE_PAID_API cost-safe mode) —
        // fall back to the CLI subscription with web search so highlight-to-ask
        // still works for free, just slower (CLI spawn).
        await claudeSuggest(
          userContent,
          systemPrompt,
          controller.signal,
          ['WebSearch', 'WebFetch'],
          { onDelta: (text) => send('token', { text }) },
        );
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        send('error', { message: err instanceof Error ? err.message : String(err) });
      }
    }
    send('done', {});
    res.end();
  });

  // ─── Meeting chat (chat/service.ts) ──────────────────────────────────
  // GET the thread; POST asks and streams that one turn back (`event:
  // message|delta`), which is how a replay dashboard, with no socket, gets
  // it. The same events go out over the WebSocket for the app and any other
  // dashboard. A closed response does not stop the answer: it is saved, and
  // Stop is POST /present/chat/cancel.
  router.get('/present/chat', (req, res) => {
    if (!options.chat) { res.status(503).json({ error: 'The chat is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    res.set('Cache-Control', 'no-store');
    if (!isSessionId(sessionId)) { res.json({ sessionId: null, messages: [], busy: false }); return; }
    try {
      res.json({ sessionId, messages: options.chat.thread(sessionId), busy: options.chat.busy(sessionId) });
    } catch (err) {
      res.status(500).json({ error: `Could not read the chat: ${String(err)}` });
    }
  });

  router.post('/present/chat', (req, res) => {
    if (!options.chat) { res.status(503).json({ error: 'The chat is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    if (!isSessionId(sessionId)) {
      res.status(409).json({ error: 'No meeting yet. Start a session, or open a past one, to chat about it.' });
      return;
    }
    const body = (req.body ?? {}) as { id?: unknown; text?: unknown; attachments?: unknown };
    const write = (event: ChatEvent) => {
      if (res.writableEnded || res.destroyed) return;
      if (event.type === 'chat.delta') res.write(`event: delta\ndata: ${JSON.stringify({ id: event.id, seq: event.seq, text: event.text })}\n\n`);
      else res.write(`event: message\ndata: ${JSON.stringify(event.message)}\n\n`);
    };
    let turn: ReturnType<ChatService['send']>;
    try {
      turn = options.chat.send({ sessionId, id: body.id, text: body.text, attachments: body.attachments, origin: 'dashboard' }, (e) => {
        if (!res.headersSent) return; // the first two, sent below once the stream is open
        write(e);
      });
    } catch (err) {
      const status = err instanceof ChatError ? err.status : 500;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    write({ type: 'chat.message', sessionId, message: turn.user });
    write({ type: 'chat.message', sessionId, message: turn.assistant });
    turn.done.finally(() => {
      if (!res.writableEnded && !res.destroyed) res.end();
    });
  });

  router.post('/present/chat/cancel', (req, res) => {
    if (!options.chat) { res.status(503).json({ error: 'The chat is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    res.json({ cancelled: isSessionId(sessionId) ? options.chat.cancel(sessionId) : 0 });
  });

  // Task drafts in the chat (chat/tasks.ts). File is the user's approval: the
  // draft reaches CXTasks only from here. Each answers with the draft as it
  // ends; the message carrying it also goes out over the WebSocket.
  router.post('/present/chat/task/file', async (req, res) => {
    if (!options.chat) { res.status(503).json({ error: 'The chat is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    if (!isSessionId(sessionId)) { res.status(409).json({ error: 'No meeting to file from.' }); return; }
    const body = (req.body ?? {}) as { draftId?: unknown; title?: unknown; body?: unknown; priority?: unknown; due?: unknown };
    try {
      const draft = await options.chat.fileDraft({
        sessionId,
        draftId: body.draftId,
        fields: { title: body.title, body: body.body, priority: body.priority, due: body.due },
      });
      res.status(draft.state === 'filed' ? 200 : 502).json({ draft });
    } catch (err) {
      res.status(err instanceof ChatError ? err.status : 500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/present/chat/task/dismiss', (req, res) => {
    if (!options.chat) { res.status(503).json({ error: 'The chat is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    if (!isSessionId(sessionId)) { res.status(409).json({ error: 'No meeting here.' }); return; }
    try {
      res.json({ draft: options.chat.dismissDraft({ sessionId, draftId: (req.body ?? {}).draftId }) });
    } catch (err) {
      res.status(err instanceof ChatError ? err.status : 500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/present/chat/task/pulse', (req, res) => {
    if (!options.chat) { res.status(503).json({ error: 'The chat is not set up on this server.' }); return; }
    if (badSession(req)) { res.status(400).json({ error: 'session must be a session id' }); return; }
    const sessionId = sessionFor(req);
    if (!isSessionId(sessionId)) { res.status(409).json({ error: 'No meeting here.' }); return; }
    const body = (req.body ?? {}) as { text?: unknown; why?: unknown; ref?: unknown };
    try {
      res.json({ message: options.chat.draftFromPulse({ sessionId, text: body.text, why: body.why, ref: body.ref }) });
    } catch (err) {
      res.status(err instanceof ChatError ? err.status : 500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ─── GET /present/events — SSE stream (fallback for replay) ─────────
  router.get('/present/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    res.write(':\n\n');
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      res.write(':\n\n');
    }, 30_000);

    req.on('close', () => {
      sseClients.delete(res);
      clearInterval(heartbeat);
    });
  });

  return router;
}

// Keep browser source as browser source. The packaged app and checkout both
// have web/ next to dist/. Inline at startup for a single, version-consistent load.
const web = (name: string) => readFileSync(new URL('../../web/' + name, import.meta.url), 'utf8');
const signals = { markers: buildSignalRegexSources(), questions: QUESTION_STARTS };
export const PRESENT_HTML = web('dashboard.html')
  .replace('@@STYLE@@', () => web('dashboard.css') + web('follow-up.css'))
  .replace('@@SCRIPT@@', () => 'window.dashboardSignals = ' + JSON.stringify(signals) + ';\n'
    + web('follow-up.js') + '\n' + web('suggestions.js') + '\n' + web('dashboard.js'));
