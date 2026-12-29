import { sessionsRoot, duoHost } from './session/root.js';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { unlinkSync, existsSync, mkdirSync, chmodSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

import { log, safeErrorMessage } from './logging.js';

function debugLog(msg: string): void {
  log('server', msg);
  console.log(msg);
}
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import dotenv from 'dotenv';

import { TranscriptionService, resolveTranscription, type StreamChunk, type TranscribeChunkMeta } from './transcription/index.js';
import type { TranscriptSegment } from './transcription/types.js';
import { TranscriptDedup } from './transcription/dedup.js';
import { TranscriptStitcher } from './transcription/stitch.js';
import { IntelligenceEngine } from './intelligence/index.js';
import { setLlmBudgetExceededHandler } from './api/budget.js';
import { setOpenAiQuotaHandler } from './api/openai-quota.js';
import { AgendaTracker, type AgendaStatus } from './intelligence/agenda.js';
import { FactCheckMonitor, type FactFlag } from './intelligence/factcheck.js';
import { CoachMonitor, type CoachAskPartial, type CoachStartOptions, type CoachSuggestion } from './intelligence/coach.js';
import { boardContext, changeBoard, currentItems } from './session/follow-up.js';
import { quickRead } from './intelligence/commitments.js';
import { AttentionPolicy } from './intelligence/attention.js';
import { MeetingPulse, askAnswerText, type MeetingPulseResult, type PulseTrigger } from './intelligence/pulse.js';
import { inCliLane } from './intelligence/cli-lane.js';
import { WorkerRegistry } from './workers/registry.js';
import { ResearchWorker } from './workers/research.js';
import { FastResearchWorker } from './workers/fast-research.js';
import { COMPARE_SYSTEM, DeepFollowUp } from './workers/deep-follow-up.js';
import { claudeSuggest } from './claude-cli.js';
import { routeSuggestedType } from './intelligence/suggested-type.js';
import { SummaryWorker } from './workers/summary.js';
import { MockupWorker } from './workers/mockup.js';
import { CodeGenWorker } from './workers/codegen.js';
import { AnalysisWorker } from './workers/analysis.js';
import { ReviewWorker, buildReviewParams } from './workers/review.js';
import { SessionStore } from './session/store.js';
import { EventLogger } from './session/events.js';
import { DebugHandler } from './debug/index.js';
import { cleanupOldSessions, cleanStalePresence } from './session/cleanup.js';
import { writePresence, removePresence, appendTranscript, setSharingEnabled, isSharingEnabled } from './session/shared.js';
import { createPresentRouter, findAction } from './present/index.js';
import { ChatService, ChatError, defaultChatAnswerer, type ChatEvent } from './chat/service.js';
import { e2eFakeChatEnabled, fakeChatAnswerer, fakeTaskFiler } from './chat/fake.js';
import { PublishJobs, type PublishStateMessage } from './publish/index.js';
import { polishToPage } from './publish/polish.js';
import { wranglerUploader } from './publish/uploader.js';
import { END_OF_MEETING_SUMMARY_DESCRIPTION } from './present/replay-actions.js';
import { createRoutes } from './routes.js';
import { scanProjects, loadProjectContext, formatProjectBrief } from './project/index.js';
import type { ProjectContext } from './project/index.js';
import { loadContextDocs, loadContextConfig, buildContextBlock } from './context/index.js';
import type { ContextItemConfig } from './context/index.js';
import type { ActionSuggestion, ActionLifecycle } from './workers/types.js';
import { isAnthropicApiAvailable } from './api/anthropic.js';
import { isOpenAiApiAvailable } from './api/openai.js';
import { paidApiDisabled } from './api/killswitch.js';
import { disposeAllWarmSessions } from './persistent-claude.js';
import { getSettings } from './settings.js';
import { attachPrepToSession, prepBriefDoc } from './prep/staged.js';
import { CallBridge, createCallRouter } from './call/bridge.js';
import { evidenceView, openLiveTabs, type EvidenceTabView } from './present/evidence.js';
import { LLM_CONFIG, MODEL_CONFIG } from './model-config.js';
import { TrackWatch, type Track, type TrackState } from './capture/track-watch.js';
import { PauseClock, pauseMarkerText, PAUSE_MARKER_LABEL, type PauseSnapshot } from './session/pause.js';

// Load environment — prefer ~/.meeting-copilot/.env so a packaged .app
// user has a stable, user-writable location for API keys that survives
// reinstalling the bundle. Falls back to the cwd .env (dev mode).
const USER_ENV_PATH = join(homedir(), '.meeting-copilot', '.env');
if (!duoHost && existsSync(USER_ENV_PATH)) {
  dotenv.config({ path: USER_ENV_PATH });
} else if (!duoHost) {
  dotenv.config();
}

// ─── Background-CLI marker ────────────────────────────────────────────────
// Every realtime AI call (triage/suggest/agenda/coach/factcheck) and every
// worker spawns the `claude` CLI in headless --print mode.
// Each spawn inherits this env var, which propagates to any hooks those CLIs
// run (e.g. a user's global Stop hook that plays a sound). User hooks should
// no-op when MEETING_COPILOT is set so a live meeting isn't a wall of dings.
process.env.MEETING_COPILOT = '1';

// ─── Shared Transcript Config ─────────────────────────────────────────────
if (process.env.SHARE_TRANSCRIPT === 'false') {
  setSharingEnabled(false);
  console.log('[Config] Transcript sharing disabled');
}

// ─── Socket Path ───────────────────────────────────────────────────────────
const COPILOT_DIR = join(homedir(), '.meeting-copilot');
const SOCKET_PATH = join(COPILOT_DIR, 'copilot.sock');

// First byte of a binary audio frame from the app (see ws.on('message')).
const AUDIO_FRAME_MIC = 0x01;
const AUDIO_FRAME_MEETING = 0x02;

// ─── WebSocket Message Types ───────────────────────────────────────────────

// Messages FROM Swift app
type InboundMessage =
  | {
      type: 'audio_chunk';
      data: string; // base64 WAV
      source: 'mic' | 'meeting';
      chunkId?: string;
      audioDurationSec?: number;
      captureStartedAt?: string;
      captureEndedAt?: string;
      sequence?: number;
      /** True when this chunk shares audio with the previous one
       *  (timer overlap or VAD max-utterance carry). Dedup runs only
       *  on continuation chunks — non-continuation chunks with shared
       *  vocabulary (e.g. "thank you" said in two separate utterances)
       *  MUST NOT be trimmed. */
      isContinuation?: boolean;
    }
  | { type: 'audio.flush' }
  | { type: 'session.start'; title?: string; projectNames?: string[]; agenda?: string; attendees?: string; contextPaths?: string[]; contextDirPaths?: string[]; rehearsal?: boolean }
  | { type: 'session.stop' }
  // Pause / Resume a live meeting (session/pause.ts). Any client may send them.
  | { type: 'session.pause' }
  | { type: 'session.resume' }
  | { type: 'action.approve'; actionId: string }
  | { type: 'action.later'; actionId: string }
  | { type: 'action.dismiss'; actionId: string }
  | { type: 'action.cancel'; actionId: string }
  | {
      type: 'action.trigger';
      actionType: string;
      prompt?: string;
      // Card-derived mockups (right-click → Mockup / Revise mock): the source
      // card's text, and — for revisions — the existing wireframe/HTML to edit.
      cardContent?: string;
      baseWireframe?: string;
      baseHtml?: string;
      requestId?: string;
    }
  | { type: 'feature.toggle'; feature: 'factcheck' | 'coach'; enabled: boolean }
  | { type: 'meeting.goals'; goals: string }
  // The calendar end time of a meeting started from an invite (ISO or ms).
  | { type: 'meeting.schedule'; endsAt: string | number }
  // The start form's prep, sent once the session is live: a staged prep's id
  // (prepared ahead, prep/staged.ts) or the Prep button's brief.
  | { type: 'meeting.prep'; prepId?: string; brief?: string; sources?: unknown }
  // The coach's question buttons and the app's hotkeys: a pulse read now.
  // No kind is the Wrap-up button (the only kind before 2026-09-22).
  | { type: 'pulse.request'; kind?: 'closeout' | 'checkin' | 'missed'; requestId?: string }
  // "Suggest": one coach card now, optionally about the prompt box's text.
  | { type: 'coach.ask'; focus?: string; requestId?: string }
  // Meeting chat from the app (the menu bar's Ask box). The dashboard asks
  // over POST /present/chat, which also works on a stored meeting.
  | { type: 'chat.send'; text?: string; origin?: 'menubar' | 'dashboard'; requestId?: string }
  | { type: 'chat.cancel' }
  // The dashboard's "Restart mic" button: relayed to the app.
  | { type: 'capture.restartMic' };

// Messages TO Swift app
type OutboundMessage =
  // Server-side track health (capture/track-watch.ts). The dashboard shows a
  // banner while the mic is not ok; the app raises NO MIC from it too.
  | { type: 'capture.health'; mic: TrackState; meeting: TrackState }
  | { type: 'capture.restartMic' }
  // Pause state of the live meeting. Its own message, not a session.state:
  // the app's state machine and decoder know a fixed set (gotcha #23).
  | ({
      type: 'session.paused';
      sessionId?: string;
      /** On resume: the transcript line left where the gap was. */
      marker?: { id: string; label: string; text: string; timestamp: number };
    } & PauseSnapshot)
  // cxventures.io/call dialed a business (call/bridge.ts): the dashboard draws
  // the transcript divider. The app ignores it (unknown types are skipped).
  | {
      type: 'call.dialing';
      sessionId: string;
      companyName: string;
      marker: { id: string; label: string; text: string; timestamp: number };
    }
  | ChatEvent
  | {
      type: 'transcript.update';
      segment: {
        id: string;
        text: string;
        source: string;
        label: string;
        timestamp: string; // ISO-8601
        audioDurationSec: number;
        transcriptionLatencyMs: number;
        captureStartedAt?: string;
        captureEndedAt?: string;
        sequence?: number;
        duration: number; // @deprecated — alias of audioDurationSec
        wordCount: number;
        replace?: boolean; // true → update the open segment in place (stitcher)
      };
    }
  | {
      type: 'action.suggested';
      action: {
        id: string;
        type: string;
        title: string;
        description: string;
        triggerQuote: string;
        estimatedDurationSec: number;
        state: string;
        createdAt: string; // ISO-8601
        attention?: ActionLifecycle['attention'];
        streaming?: boolean;
        paramsReady?: boolean;
        pendingApproval?: boolean;
      };
    }
  | {
      type: 'action.status';
      actionId: string;
      state: string;
      result?: any;
      streaming?: boolean;
      paramsReady?: boolean;
      pendingApproval?: boolean;
    }
  | {
      type: 'action.stream';
      actionId: string;
      delta: string;
    }
  | PublishStateMessage
  | {
      type: 'session.state';
      state: 'idle' | 'priming' | 'live' | 'degraded' | 'ending' | 'error' | 'archived';
      sessionId?: string;
      // Optional progress hint shown while state==='ending' (post-meeting workers).
      message?: string;
      // Authoritative session start (epoch ms) + title so a reconnecting or
      // refreshed client shows the real elapsed time instead of resetting.
      startedAt?: number;
      title?: string;
    }
  | {
      type: 'metrics';
      data: any;
    }
  | {
      type: 'agenda.status';
      status: AgendaStatus;
    }
  | {
      type: 'intelligence.status';
      phase: 'evaluating' | 'generating' | 'idle';
    }
  | {
      type: 'feature.state';
      features: { factcheck: boolean; coach: boolean };
    }
  | {
      type: 'factcheck.flag';
      flag: FactFlag;
    }
  | {
      type: 'coach.suggestion';
      suggestion: CoachSuggestion;
    }
  // A Suggest answer while it is being written; coach.suggestion replaces it.
  | { type: 'coach.partial'; headline: string; phrasing: string }
  | {
      // Every card this session, sent on connect so a reload keeps the history.
      type: 'coach.history';
      suggestions: CoachSuggestion[];
    }
  | { type: 'pulse.update'; pulse: MeetingPulseResult }
  // Every read this session, sent on connect for the coach's Earlier list.
  | { type: 'pulse.history'; pulses: MeetingPulseResult[] }
  | { type: 'pulse.running'; mode: MeetingPulseResult['mode']; trigger: string }
  | { type: 'pulse.failed'; reason: string; mode?: string; trigger?: string }
  // A timer's close-out with something to settle — the app raises a notification.
  | { type: 'pulse.closeout'; body: string }
  // A staged prep's evidence tabs, once it attaches (present/evidence.ts).
  | { type: 'evidence.tabs'; tabs: EvidenceTabView[] }
  // One of the coach's questions, asked from a button or a hotkey. `started`
  // when the server takes it, then `done` or `failed`. The dashboard drives
  // its busy buttons from this; the app turns title/body into a notification.
  | {
      type: 'ask.state';
      kind: AskKind;
      phase: 'started' | 'done' | 'failed';
      preview?: string;
      title?: string;
      body?: string;
      /** done with no answer: Suggest found nothing worth saying. */
      empty?: boolean;
    }
  | {
      // Realtime intelligence failure — surfaced so tier degradation and
      // silent monitor errors are visible in the dashboard instead of only
      // in server.log.
      type: 'intelligence.error';
      source: 'triage' | 'suggest' | 'compression' | 'agenda' | 'factcheck' | 'coach' | 'budget' | 'openai';
      message: string;
      at: number; // epoch ms
      /** Pins the badge for the rest of the session: the AI has stopped, not
       *  just failed once. Only the budget lockout sets it. */
      degraded?: boolean;
    };

// ─── App State ─────────────────────────────────────────────────────────────

let sessionStore: SessionStore | null = null;
let eventLogger: EventLogger | null = null;
let sessionActive = false;
// Paused: frames and chunks are dropped, the live stream is closed.
const pauseClock = new PauseClock();
// The stream drain a pause started; a quick Resume waits for it, or the old
// stream's close would land on the new one's state.
let pauseDrain: Promise<void> | null = null;

// Post-stop lifecycle, tracked independently of sessionActive so a client that
// (re)connects — or missed the single terminal broadcast — resolves to the
// correct view instead of falling back to live/idle and stranding on "Ending…".
//   'ending'   = stop received; post-meeting workers (summary/self-review) draining
//   'archived' = fully stopped; review view
//   null       = no ended session this run (idle or live)
// Reset to null on session.start.
let postSessionState: 'ending' | 'archived' | null = null;
let lastSessionId: string | null = null;

// Rolling summary: periodically refreshes the summary card with updated transcript
let rollingSummaryId: string | null = null;
let rollingSummaryTimer: ReturnType<typeof setInterval> | null = null;
let rollingSummaryWordCount = 0;
// True while a replay tool, not a real meeting, is driving the session.
let sessionIsRehearsal = false;

// The refresh in flight, if any. session.stop aborts it: a refresh that lands
// after stop has cleared rollingSummaryId would create a second rolling card
// next to the end-of-meeting summary, and rewrite the vault note from an older
// transcript than the final summary's.
let rollingSummaryAbort: AbortController | null = null;
const ROLLING_SUMMARY_INTERVAL_MS = 120_000; // 2 minutes
let configuredRetentionDays = getSettings().retentionDays;
let whisperAvailable: boolean | null = null;

// ─── Initialize Core Services ──────────────────────────────────────────────

const transcriptionPlan = resolveTranscription();
const transcription = new TranscriptionService(transcriptionPlan.provider);
// Live Grok stream (null when streaming is off or not allowed). When set, the
// VAD chunks the app also sends only reach `transcription` during an outage.
const streaming = transcriptionPlan.streaming;
if (streaming) transcription.streamingInfo = streaming.info;
const transcriptDedup = new TranscriptDedup();
// Second opinion on audio health, from the frames that actually arrive.
const trackWatch = new TrackWatch();
let trackWatchTimer: ReturnType<typeof setInterval> | null = null;

function startTrackWatch(): void {
  if (duoHost) return; // Meet monitors its own remote-only input.
  trackWatch.start();
  if (trackWatchTimer) clearInterval(trackWatchTimer);
  trackWatchTimer = setInterval(() => {
    const changes = trackWatch.check();
    if (changes.length === 0) return;
    for (const c of changes) {
      debugLog(`[TrackWatch] ${c.track} -> ${c.state}${c.sinceMs ? ` (${Math.round(c.sinceMs / 1000)}s)` : ''}`);
      eventLogger?.log('capture.health', { track: c.track, state: c.state, sinceMs: c.sinceMs });
    }
    broadcast({ type: 'capture.health', ...trackWatch.snapshot() });
  }, 1_000);
  if (typeof trackWatchTimer.unref === 'function') trackWatchTimer.unref();
}

function stopTrackWatch(): void {
  if (trackWatchTimer) clearInterval(trackWatchTimer);
  trackWatchTimer = null;
  const wasBad = trackWatch.active && (trackWatch.state('mic') !== 'ok' || trackWatch.state('meeting') !== 'ok');
  trackWatch.stop();
  if (wasBad) broadcast({ type: 'capture.health', mic: 'ok', meeting: 'ok' });
}
const transcriptStitcher = new TranscriptStitcher();
const intelligence = new IntelligenceEngine();
const agendaTracker = new AgendaTracker();
const registry = new WorkerRegistry();
const debug = new DebugHandler(transcription, intelligence, registry);

// Apply persisted settings to the live pipeline at boot (settings.json >
// env > defaults; POST /settings re-applies at runtime).
intelligence.setEvalCadence(getSettings().evalCadenceMs);
registry.setSuggestionTtl(getSettings().suggestionTtlMs);

// Snapshot of last broadcast agenda status — served to late-joining clients
let lastAgendaStatus: AgendaStatus | null = null;

let lastAgendaMissingCount = 0;
agendaTracker.on('status', (status: AgendaStatus) => {
  lastAgendaStatus = status;
  eventLogger?.log('agenda.status', {
    covered: status.items.filter((i) => i.state === 'covered').length,
    total: status.items.length,
    states: Object.fromEntries(status.items.map((i) => [i.id, i.state])),
    missing: status.missing,
  });
  broadcast({ type: 'agenda.status', status });
  // A fresh "might be missing" warning is a coachable moment.
  if (status.missing.length > lastAgendaMissingCount && coach.isRunning()) {
    coach.requestEval('agenda-warning');
  }
  lastAgendaMissingCount = status.missing.length;
});

agendaTracker.on('error', (msg: string) => {
  debugLog(`[Agenda] error: ${msg}`);
  broadcast({ type: 'intelligence.error', source: 'agenda', message: msg, at: Date.now() });
});

agendaTracker.on('eval', (info: Record<string, unknown>) => {
  // Diagnostic event — emitted on every schedule/skip/completion so
  // server.log captures enough to explain "why didn't it update?"
  debugLog(`[Agenda] ${JSON.stringify(info)}`);
  eventLogger?.log('agenda.eval', info);
});

// ─── Live Monitors: Fact-check + Recovery Coach ────────────────────────────
// Fact-check remains opt-in. Coach is the primary live product loop and starts
// on by default for new installs, while still respecting the persisted toggle.

const factCheck = new FactCheckMonitor();
const coach = new CoachMonitor();
const featureFlags = { factcheck: false, coach: false };
debug.setRealtimeMetricsProvider(() => ({
  agenda: agendaTracker.getMetrics(),
  coach: coach.getMetrics(),
}));
// Flags raised this session — replayed to late-joining clients (page reload).
let sessionFactFlags: FactFlag[] = [];
let lastCoachSuggestion: CoachSuggestion | null = null;
// Every card this session, so a dashboard that reconnects or reloads — during
// the meeting or after it ends — gets the whole history back, not just a live
// card that may already have expired.
let sessionCoachSuggestions: CoachSuggestion[] = [];
// The user's private goals for this meeting — coach-only context. Content is
// deliberately NOT logged to the session JSONL (only its length).
let meetingGoals = '';
// The business on the line during a calling block (call/bridge.ts). The coach
// and the chat read it through goalsWith(), so a normal meeting is unchanged.
const callBridge = new CallBridge();

// ─── Meeting pulse (intelligence/pulse.ts) ─────────────────────────────────
// A big-picture read every 5 minutes on the subscription CLI, and a close-out
// pass near the end. COPILOT_PULSE=0 turns it off.
const pulse = new MeetingPulse();
let attention = new AttentionPolicy();
let sessionPulses: MeetingPulseResult[] = [];

type AskKind = 'checkin' | 'missed' | 'wrapup' | 'suggest';
const ASK_KIND_BY_TRIGGER: Partial<Record<PulseTrigger, AskKind>> = {
  'check-in': 'checkin',
  missed: 'missed',
  manual: 'wrapup',
};
// Return the first useful local answer in the same socket turn. Never make
// someone wait for the deeper read to see a gap we already know about.
function firstLook(kind: AskKind): string {
  const now = Date.now();
  if (kind === 'checkin') {
    const stats = monitorSpeakerStats();
    if (stats && stats.micWords + stats.meetingWords >= 60) {
      return 'Your mic accounts for ' + Math.round(stats.micWords * 100 / (stats.micWords + stats.meetingWords)) + '% of the words so far.';
    }
  }
  if (kind === 'suggest' && lastCoachSuggestion && lastCoachSuggestion.expiresAt > now && !lastCoachSuggestion.asked) {
    return lastCoachSuggestion.phrasing;
  }
  const quick = quickRead(currentItems(sessionStore?.directory), kind === 'suggest' || kind === 'wrapup', now);
  if (quick) return quick;
  const recent = pulse.latest();
  if (!recent || now - recent.createdAt > 150_000) return '';
  return (kind === 'missed' ? recent.missed[0]?.text : '') || recent.escalations[0]?.text || recent.closeOut[0]?.text || '';
}
const ASK_QUESTION: Record<AskKind, string> = {
  checkin: 'How am I doing?',
  missed: 'Missed anything?',
  wrapup: 'Wrap-up check',
  suggest: 'Suggest',
};

// ─── Request correlation (the MCP, server/src/mcp.ts) ──────────────────────
// A client that puts a `requestId` on chat.send / pulse.request / coach.ask /
// action.trigger gets `request.ack` (and, for pulse and coach, one
// `request.result`) sent to its own socket only, so it can tell its answer
// from another client's. Nothing is broadcast and nothing changes for a client
// that sends no requestId (the app, the dashboard).
type ReplyFn = (message: Record<string, unknown>) => void;
interface Requester { reply: ReplyFn; requestId: string; at: number }
function requesterFor(message: { requestId?: unknown }, reply?: ReplyFn): Requester | null {
  const id = typeof message.requestId === 'string' ? message.requestId.slice(0, 100) : '';
  return id && reply ? { reply, requestId: id, at: Date.now() } : null;
}
function ackRequest(r: Requester | null, body: Record<string, unknown>): void {
  r?.reply({ type: 'request.ack', requestId: r.requestId, ...body });
}
function resultRequest(r: Requester | null, body: Record<string, unknown>): void {
  r?.reply({ type: 'request.result', requestId: r.requestId, ...body });
}
// Asked pulse reads waiting for their answer, by kind. Every waiter of a kind
// gets the next read of that kind (two asks of one kind share one read).
const pulseWaiters = new Map<AskKind, Requester[]>();
function settlePulseWaiters(kind: AskKind, body: Record<string, unknown>): void {
  const waiting = pulseWaiters.get(kind);
  if (!waiting) return;
  pulseWaiters.delete(kind);
  for (const r of waiting) resultRequest(r, { kind, ...body });
}
pulse.on('running', (d: { mode: 'pulse' | 'closeout'; trigger: string }) => {
  broadcast({ type: 'pulse.running', mode: d.mode, trigger: d.trigger });
});
pulse.on('failed', (d: { mode: string; trigger: PulseTrigger; reason: string; latencyMs: number }) => {
  debugLog(`[Pulse] ${d.mode} (${d.trigger}) failed after ${d.latencyMs}ms: ${d.reason}`);
  eventLogger?.log('pulse.failed', d);
  broadcast({ type: 'pulse.failed', reason: d.reason, mode: d.mode, trigger: d.trigger });
  const kind = ASK_KIND_BY_TRIGGER[d.trigger];
  if (kind) {
    broadcast({ type: 'ask.state', kind, phase: 'failed', title: `${ASK_QUESTION[kind]} didn't come back`, body: d.reason });
    settlePulseWaiters(kind, { ok: false, error: d.reason });
  }
});
pulse.on('skipped', (d: { reason: string }) => {
  eventLogger?.log('pulse.skipped', d);
});
pulse.on('pulse', (p: MeetingPulseResult) => {
  if (sessionStore && p.amendments?.length) {
    try {
      changeBoard(sessionStore.directory, s => { s.amendments = s.amendments.concat(p.amendments!).slice(-120); });
    } catch { debugLog('[Tracker] could not save pulse changes'); }
    delete p.amendments;
  }
  sessionPulses.push(p);
  try {
    sessionStore?.addPulse(p);
  } catch (err) {
    debugLog(`[Pulse] failed to persist: ${err instanceof Error ? err.message : String(err)}`);
  }
  eventLogger?.log('pulse', {
    id: p.id,
    mode: p.mode,
    trigger: p.trigger,
    status: p.status,
    escalations: p.escalations.length,
    closeOut: p.closeOut.length,
    latencyMs: p.latencyMs,
  });
  debugLog(`[Pulse] ${p.mode} (${p.trigger}) ${p.status} · ${p.escalations.length} escalate · ${p.closeOut.length} close-out · ${p.latencyMs}ms`);
  broadcast({ type: 'pulse.update', pulse: p });
  const kind = ASK_KIND_BY_TRIGGER[p.trigger];
  if (kind) {
    broadcast({ type: 'ask.state', kind, phase: 'done', ...askAnswerText(p) });
    settlePulseWaiters(kind, { ok: true, pulse: p, ...askAnswerText(p) });
  } else if (p.mode === 'closeout' && p.closeOut.length + p.escalations.length > 0 && attention.notifyCloseOut(Date.now())) {
    const first = [...p.closeOut, ...p.escalations].slice(0, 1).map((i) => i.text);
    broadcast({ type: 'pulse.closeout', body: first.join(' · ') });
  }
});

function agendaForPulse(): string {
  if (!lastAgendaStatus || lastAgendaStatus.items.length === 0) return '';
  const lines = lastAgendaStatus.items.map((i) => `[${i.state}] ${i.text}`);
  if (lastAgendaStatus.missing.length) lines.push(`Possibly missing: ${lastAgendaStatus.missing.join('; ')}`);
  return lines.join('\n');
}

factCheck.on('flag', (flag: FactFlag) => {
  sessionFactFlags.push(flag);
  eventLogger?.log('factcheck.flag', {
    claim: flag.claim,
    speaker: flag.speaker,
    verdict: flag.verdict,
    confidence: flag.confidence,
    webSearched: flag.webSearched,
  });
  broadcast({ type: 'factcheck.flag', flag });
});
factCheck.on('eval', (info: Record<string, unknown>) => {
  debugLog(`[FactCheck] ${JSON.stringify(info)}`);
  eventLogger?.log('factcheck.eval', info);
});
factCheck.on('error', (msg: string) => {
  debugLog(`[FactCheck] error: ${msg}`);
  broadcast({ type: 'intelligence.error', source: 'factcheck', message: msg, at: Date.now() });
});

coach.on('suggestion', (suggestion: CoachSuggestion) => {
  lastCoachSuggestion = suggestion;
  sessionCoachSuggestions.push(suggestion);
  try {
    sessionStore?.addCoachSuggestion(suggestion);
  } catch (err) {
    debugLog(`[Coach] failed to persist suggestion: ${err instanceof Error ? err.message : String(err)}`);
  }
  eventLogger?.log('coach.suggestion', {
    id: suggestion.id,
    kind: suggestion.kind,
    incidentType: suggestion.incidentType,
    priority: suggestion.priority,
    confidence: suggestion.confidence,
    headline: suggestion.headline,
    phrasing: suggestion.phrasing,
    why: suggestion.why,
    latencyMs: suggestion.latencyMs,
  });
  broadcast({ type: 'coach.suggestion', suggestion });
});
coach.on('ask.partial', (partial: CoachAskPartial) => {
  broadcast({ type: 'coach.partial', headline: partial.headline, phrasing: partial.phrasing });
});
coach.on('eval', (info: Record<string, unknown>) => {
  debugLog(`[Coach] ${JSON.stringify(info)}`);
  eventLogger?.log('coach.eval', info);
});
coach.on('error', (msg: string) => {
  debugLog(`[Coach] error: ${msg}`);
  broadcast({ type: 'intelligence.error', source: 'coach', message: msg, at: Date.now() });
});

function monitorTranscriptProvider(): string {
  if (!sessionStore) return '';
  return sessionStore
    .getTranscript()
    .map((r) => `${r.label} ${r.text}`)
    .join('\n');
}

function monitorWordCountProvider(): number {
  if (!sessionStore) return 0;
  return sessionStore.getTranscript().reduce((sum, r) => sum + (r.wordCount || 0), 0);
}

function monitorSpeakerStats(): { micWords: number; meetingWords: number } | null {
  if (!sessionStore || duoHost) return null;
  let micWords = 0;
  let meetingWords = 0;
  for (const r of sessionStore.getTranscript()) {
    if (r.source === 'mic') micWords += r.wordCount || 0;
    else meetingWords += r.wordCount || 0;
  }
  return { micWords, meetingWords };
}

/** What the coach reads: shared by the live coach and a one-off Suggest. */
function coachOptions(): CoachStartOptions {
  return {
    transcriptProvider: monitorTranscriptProvider,
    wordCountProvider: monitorWordCountProvider,
    agendaStatusProvider: () => lastAgendaStatus,
    goalsProvider: () => callBridge.goalsWith(meetingGoals),
    speakerStatsProvider: monitorSpeakerStats,
    sessionTitle: sessionStore?.getSession()?.title,
    attendees: intelligence.getMeetingContext().attendees,
  };
}

/** Start/stop a monitor to match its flag. Safe to call redundantly. */
function applyFeatureFlags(): void {
  const session = sessionStore?.getSession();
  if (featureFlags.factcheck && sessionActive && !factCheck.isRunning()) {
    factCheck.start({
      transcriptProvider: monitorTranscriptProvider,
      wordCountProvider: monitorWordCountProvider,
      sessionTitle: session?.title,
    });
    debugLog('[FactCheck] started');
  } else if ((!featureFlags.factcheck || !sessionActive) && factCheck.isRunning()) {
    factCheck.stop();
    debugLog('[FactCheck] stopped');
  }

  if (featureFlags.coach && sessionActive && !coach.isRunning()) {
    coach.start(coachOptions());
    debugLog('[Coach] started');
  } else if ((!featureFlags.coach || !sessionActive) && coach.isRunning()) {
    coach.stop();
    debugLog('[Coach] stopped');
  }
}

// Register workers
registry.register(new ResearchWorker());
registry.register(new FastResearchWorker());
registry.register(new SummaryWorker());
registry.register(new MockupWorker());
registry.register(new CodeGenWorker());
registry.register(new AnalysisWorker());
registry.register(new ReviewWorker());

// Every research request (suggested card, Research button)
// answers Fast, and Deep research runs alongside and appends what it adds
// (workers/deep-follow-up.ts). Both deep calls run on the
// subscription CLI. COPILOT_RESEARCH_DEEP_FOLLOWUP=0 turns it off.
const deepResearchWorker = new ResearchWorker();
new DeepFollowUp(registry, {
  enabled: () => process.env.COPILOT_RESEARCH_DEEP_FOLLOWUP !== '0',
  runDeep: (params, signal) => deepResearchWorker.execute(params, signal),
  compare: ({ query, fast, deep }, signal) => claudeSuggest(
    `Question: ${query}\n\nANSWER A (already shown):\n${fast}\n\nANSWER B (deeper):\n${deep}`,
    COMPARE_SYSTEM,
    signal,
    undefined,
    { model: MODEL_CONFIG.worker, cold: true },
  ),
  log: (message) => log('deep-follow-up', message),
});

// ─── Express App ───────────────────────────────────────────────────────────

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.raw({ type: 'audio/*', limit: '10mb' }));

// Vendored dashboard assets (marked/DOMPurify/highlight.js/JetBrains Mono) —
// served locally so /present works offline and stops leaking page loads to
// CDNs. `../vendor` resolves to server/vendor from BOTH src/ (tsx dev) and
// dist/ (packaged bundle) since dist mirrors src one level under server/.
const VENDOR_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor');
app.use('/vendor', express.static(VENDOR_DIR, { maxAge: '7d' }));

// Share/Present mode
// Publish-as-link (publish/): the agent polishes on the subscription CLI,
// the server uploads; the agent never holds the Cloudflare key.
const liveSessionId = () => sessionStore?.id ?? lastSessionId ?? undefined;
const publishJobs = new PublishJobs({
  find: (actionId, sessionId) => findAction(registry, actionId, sessionId ?? liveSessionId()),
  polish: (action, signal) => polishToPage(
    action,
    (prompt, system, sig) => claudeSuggest(prompt, system, sig, undefined, { model: MODEL_CONFIG.worker, cold: true }),
    signal,
  ),
  uploader: wranglerUploader,
  broadcast: (message) => broadcast(message),
  log: (message) => log('publish', message),
});
// Meeting chat (chat/service.ts): the whole meeting as context, answered on
// the metered path (gpt-6-luna + web search), the subscription CLI as fallback.
// The ship gate's browser tests swap in a scripted answerer (chat/fake.ts),
// only ever under a temporary HOME; /health says so.
const fakeChat = e2eFakeChatEnabled();
if (fakeChat) console.warn('[Chat] COPILOT_E2E_FAKE_CHAT: the meeting chat is the scripted e2e answerer');
const chat = new ChatService({
  sessionDir: (id) => join(sessionsRoot(), id),
  liveContext: (id) => (sessionStore?.id === id
    ? {
        live: sessionActive,
        agenda: agendaForPulse(),
        goals: callBridge.goalsWith(meetingGoals),
        // The prep brief is pinned in the docs; the chat reads it from prep.json.
        docs: (hint) => {
          const docs = intelligence.getContextDocs().filter((d) => !d.pinned);
          return docs.length ? buildContextBlock(docs, hint) : '';
        },
      }
    : null),
  broadcast: (event) => broadcast(event),
  answer: fakeChat ? fakeChatAnswerer() : defaultChatAnswerer((message) => log('chat', message)),
  // Under the e2e fake nothing reaches the real CXTasks.
  ...(fakeChat ? { fileTask: fakeTaskFiler() } : {}),
  // A task from a meeting with exactly one project belongs to that repo.
  repoFor: (id) => {
    if (sessionStore?.id !== id) return undefined;
    const projects = intelligence.getProjectContext();
    return projects.length === 1 ? projects[0]!.path : undefined;
  },
  log: (message) => log('chat', message),
});
app.use(createPresentRouter(registry, { getSessionId: liveSessionId, publish: publishJobs, chat }));

// cxventures.io/call → the business on the line, and its drafted log. The only
// routes that answer a cross-origin request, from an allowlist (call/bridge.ts).
app.use(createCallRouter({
  bridge: callBridge,
  session: () => ({ store: sessionStore, active: sessionActive }),
  getDocs: () => intelligence.getContextDocs(),
  setDocs: (docs) => intelligence.setContextDocs(docs),
  broadcast: (event) => broadcast(event),
  log: (message) => log('call', message),
}));

// Routes (health, preflight, settings, transcribe, projects, debug)
app.use(createRoutes({
  transcription,
  intelligence,
  registry,
  debug,
  getSession: () => ({ store: sessionStore, logger: eventLogger, active: sessionActive }),
  getWhisperAvailable: () => whisperAvailable,
  probeWhisperAvailable: async () => {
    const ok = await transcription.isProviderAvailable();
    whisperAvailable = ok;
    return ok;
  },
  getRetentionDays: () => configuredRetentionDays,
  setRetentionDays: (days) => { configuredRetentionDays = days; },
  fakeChat,
}));

// ─── HTTP Server ───────────────────────────────────────────────────────────

const server = createServer(app);

// ─── WebSocket Server ──────────────────────────────────────────────────────

const wss = new WebSocketServer({ server });
const clients = new Set<WebSocket>();

function broadcast(message: OutboundMessage): void {
  const data = JSON.stringify(message);
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  }
}

type DashboardFilter = (message: InboundMessage) => boolean;
function handleWsConnection(ws: WebSocket, label: string, accept?: DashboardFilter): void {
  clients.add(ws);
  debugLog(`[${label}] Client connected (total: ${clients.size})`);

  // Send current state (values match Swift SessionState enum). postSessionState
  // takes precedence so a reconnect during/after stop resolves to ending/archived
  // rather than falling back to live/idle and stranding the UI on "Ending…".
  const reportedState = postSessionState ?? (sessionActive ? 'live' : 'idle');
  const sessionRecord = sessionStore?.getSession();
  const stateMsg: OutboundMessage = {
    type: 'session.state',
    state: reportedState,
    sessionId: sessionStore?.id ?? lastSessionId ?? undefined,
    startedAt: sessionRecord?.startedAt,
    title: sessionRecord?.title || undefined,
    ...(reportedState === 'ending'
      ? { message: 'Wrapping up — generating summary & self-review…' }
      : {}),
  };
  ws.send(JSON.stringify(stateMsg));

  if (sessionActive && (pauseClock.paused || pauseClock.pausedMs() > 0)) {
    ws.send(JSON.stringify({ type: 'session.paused', sessionId: sessionStore?.id, ...pauseClock.snapshot() }));
  }

  // A late-joining dashboard must see a dead mic at once, not at the next change.
  if (sessionActive && trackWatch.active) {
    const health = trackWatch.snapshot();
    if (health.mic !== 'ok' || health.meeting !== 'ok') {
      ws.send(JSON.stringify({ type: 'capture.health', ...health }));
    }
  }

  // Replay the latest agenda status so late-joining clients (e.g., browser reload)
  // see the current coverage without waiting for the next 30s evaluation.
  if (sessionActive && lastAgendaStatus && lastAgendaStatus.items.length > 0) {
    ws.send(JSON.stringify({ type: 'agenda.status', status: lastAgendaStatus }));
  }

  // Replay monitor state + this session's fact flags / latest coach tip so a
  // page reload doesn't lose them.
  ws.send(JSON.stringify({ type: 'feature.state', features: { ...featureFlags } }));
  if (sessionActive) {
    for (const flag of sessionFactFlags) {
      ws.send(JSON.stringify({ type: 'factcheck.flag', flag }));
    }
    if (lastCoachSuggestion && lastCoachSuggestion.expiresAt > Date.now()) {
      ws.send(JSON.stringify({ type: 'coach.suggestion', suggestion: lastCoachSuggestion }));
    }
  }
  if (sessionCoachSuggestions.length > 0) {
    ws.send(JSON.stringify({ type: 'coach.history', suggestions: sessionCoachSuggestions }));
  }
  if (sessionPulses.length > 0) {
    ws.send(JSON.stringify({ type: 'pulse.history', pulses: sessionPulses }));
  }
  const latestPulse = sessionPulses[sessionPulses.length - 1];
  if (latestPulse) {
    ws.send(JSON.stringify({ type: 'pulse.update', pulse: latestPulse }));
  }

  ws.on('message', async (raw, binary) => {
    if (accept && (binary || raw.toString()[0] !== '{')) return;
    // Binary audio frame: [0x01 mic | 0x02 meeting] + 100 ms of 16 kHz PCM16.
    // JSON messages always start with '{', so the first byte tells them apart.
    if (Buffer.isBuffer(raw) && (raw[0] === AUDIO_FRAME_MIC || raw[0] === AUDIO_FRAME_MEETING)) {
      if (sessionActive && !pauseClock.paused) {
        const track: Track = raw[0] === AUDIO_FRAME_MIC ? 'mic' : 'meeting';
        const pcm = raw.subarray(1);
        trackWatch.frame(track, pcm);
        streaming?.pushFrame(track, pcm);
      }
      return;
    }
    try {
      const message = JSON.parse(raw.toString()) as InboundMessage;
      if (accept && !accept(message)) return;
      await handleInboundMessage(message, (reply) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
      });
    } catch (error) {
      // Use debugLog (writes to server.log) so handler failures are diagnosable
      // without needing to capture the child process's stderr pipe.
      debugLog(`[${label}] Handler error: ${safeErrorMessage(error)}`);
    }
  });

  ws.on('close', (code, reason) => {
    clients.delete(ws);
    debugLog(`[${label}] Client disconnected (code: ${code}, reason: ${reason?.toString() || 'none'}, total: ${clients.size})`);
  });

  ws.on('error', (error) => {
    debugLog(`[${label}] Client error: ${error.message}`);
    clients.delete(ws);
  });
}

wss.on('connection', (ws) => handleWsConnection(ws, 'WS'));

// ─── Chunk transcription (local path, or everything when not streaming) ──────

async function transcribeChunk(
  wavBuffer: Buffer,
  source: 'mic' | 'meeting',
  meta: TranscribeChunkMeta,
  isContinuation: boolean,
): Promise<void> {
  if (!sessionActive || !sessionStore) return;
  // Snapshot the session id BEFORE the await. Short chunks mean more
  // in-flight work; a session.stop during transcription must not cause
  // us to persist or broadcast a stale segment into a new session.
  const chunkSessionId = sessionStore.id;

  try {
    const segment = await transcription.transcribeChunk(wavBuffer, source, meta);

    if (!sessionActive || sessionStore?.id !== chunkSessionId) {
      debugLog('[Audio] Dropping in-flight chunk — session changed during transcription');
      return;
    }

    if (segment.text) {
      // Phase 4: strip chunk-boundary overlap before persistence. Since
      // Swift emits 4s chunks every 3s, each chunk's first ~1s is the
      // previous chunk's last ~1s. Dedup in-place on `segment.text` so
      // SQLite / broadcast / shared JSONL are all clean (summaries and
      // exports read from SQLite).
      // Dedup only when the emitter flagged this chunk as carrying
      // audio from the previous one. VAD pause-triggered chunks are
      // standalone utterances — repeated words across them are NOT
      // duplicates. Default to `true` for older Swift clients that
      // don't send the flag yet (fixed-timer path always overlapped).
      const dedupedText = transcriptDedup.dedup(
        segment.source,
        segment.text,
        segment.timestamp,
        isContinuation,
      );
      if (!dedupedText) {
        debugLog(`[Dedup] Dropped duplicate segment from ${segment.source}`);
        return;
      }
      if (dedupedText !== segment.text) {
        debugLog(`[Dedup] Trimmed overlap from ${segment.source}`);
        segment.text = dedupedText;
        segment.wordCount = dedupedText.split(/\s+/).filter(Boolean).length;
      }

      // Phase: sentence-stitching. Feed the deduped fragment to the
      // stitcher, which grows a per-source open segment and emits live
      // updates (broadcast only) until the sentence closes — at which
      // point the cohesive segment is persisted, fed to intelligence, and
      // appended to the shared JSONL. See transcriptStitcher.on('segment').
      transcriptStitcher.push(segment);
    }
  } catch (error) {
    console.error(
      '[Transcription] Error:',
      error instanceof Error ? error.message : String(error),
    );
  }
}

// ─── Inbound Message Handler ───────────────────────────────────────────────

async function handleInboundMessage(message: InboundMessage, reply?: ReplyFn): Promise<void> {
  if (message.type !== 'audio_chunk') {
    debugLog(`[Inbound] ${message.type}`);
  }
  switch (message.type) {
    case 'audio_chunk': {
      if (!sessionActive || !sessionStore) {
        debugLog('[Audio] Dropping chunk because no session is active');
        break;
      }
      if (pauseClock.paused) break; // nothing is transcribed while paused

      const wavBuffer = Buffer.from(message.data, 'base64');
      debugLog(`[Audio] Chunk received: ${wavBuffer.length} bytes, source: ${message.source}`);
      debug.recordAudioChunk(wavBuffer.length);

      const meta: TranscribeChunkMeta = {
        chunkId: message.chunkId,
        audioDurationSec: message.audioDurationSec,
        captureStartedAt: message.captureStartedAt,
        captureEndedAt: message.captureEndedAt,
        sequence: message.sequence,
      };
      // While the live stream covers this source, hold the chunk (replayed
      // locally only if the stream fails) instead of transcribing it twice.
      const endMs = (message.captureEndedAt && Date.parse(message.captureEndedAt)) || Date.now();
      if (streaming?.claimChunk(message.source, endMs, { wavBuffer, source: message.source, meta })) {
        break;
      }
      await transcribeChunk(wavBuffer, message.source, meta, message.isContinuation ?? true);
      break;
    }

    case 'audio.flush': {
      // Phase 3 hook — Swift side signals a session-stop flush to drain the
      // VAD emitter's buffered partial utterance. Today a no-op (timer
      // emitter doesn't buffer); wired up now so the flow is already there.
      try {
        await transcription.flushPending();
      } catch (err) {
        console.warn('[Transcription] flushPending failed:', err);
      }
      break;
    }

    case 'session.start': {
      if (sessionActive) {
        console.warn('[Session] Session already active, ignoring start');
        return;
      }

      // A new meeting supersedes any archived/ending lifecycle from the last one.
      postSessionState = null;
      lastSessionId = null;
      pauseClock.reset();

      // The last meeting's finished cards stay in its session DB, not here.
      const forgotten = registry.forgetFinished();
      if (forgotten) debugLog(`[Session] Dropped ${forgotten} finished action(s) from the previous meeting`);

      // Create new session
      sessionIsRehearsal = message.rehearsal === true;
      attention = new AttentionPolicy();
      injectedSuggestionIds.clear();
      sessionStore = new SessionStore();
      sessionStore.createSession(message.title ?? '', message.projectNames ?? [], message.agenda, message.attendees);

      eventLogger = new EventLogger(sessionStore.directory);
      eventLogger.log('session.start', { sessionId: sessionStore.id, title: message.title, agenda: message.agenda, attendees: message.attendees });

      debug.setSessionStartTime(Date.now());
      debug.recordStateTransition();
      debug.resetSessionMetrics();
      transcription.resetSessionMetrics();
      transcriptDedup.reset();
      transcriptStitcher.reset();

      // Seed whisper's initial_prompt with attendees + topics so proper
      // nouns (names, project names, keywords) transcribe accurately from
      // the first chunk. Capped at ~1500 chars in setSessionPrompt().
      const promptParts: string[] = [];
      if (message.attendees?.trim()) {
        promptParts.push(`Meeting attendees: ${message.attendees.trim()}.`);
      }
      if (message.agenda?.trim()) {
        promptParts.push(`Topics: ${message.agenda.trim().slice(0, 800)}.`);
      }
      transcription.setSessionPrompt(promptParts.join(' '));
      // Agenda + attendees become the stream's key terms, so open it after.
      streaming?.start(transcription.sessionPromptText);

      // Set meeting context on intelligence engine
      if (message.agenda || message.attendees) {
        intelligence.setMeetingContext({ agenda: message.agenda, attendees: message.attendees });
      }

      // Start agenda tracker if the user supplied agenda items
      lastAgendaStatus = null;
      if (message.agenda && message.agenda.trim()) {
        const items = agendaTracker.start({
          agenda: message.agenda,
          sessionTitle: message.title,
          transcriptProvider: () => {
            if (!sessionStore) return '';
            return sessionStore
              .getTranscript()
              .map((r) => `${r.label} ${r.text}`)
              .join('\n');
          },
          wordCountProvider: () => {
            if (!sessionStore) return 0;
            return sessionStore.getTranscript().reduce((sum, r) => sum + (r.wordCount || 0), 0);
          },
        });
        if (items.length > 0) {
          const initial: AgendaStatus = {
            items,
            missing: [],
            lastEvalAt: 0,
            fullyCovered: false,
          };
          lastAgendaStatus = initial;
          broadcast({ type: 'agenda.status', status: initial });
          eventLogger.log('agenda.start', { itemCount: items.length });
        }
      }

      // Load project context if specified
      if (message.projectNames?.length) {
        const contexts = (await Promise.all(
          message.projectNames.map((name) => loadProjectContext(name)),
        )).filter((c): c is ProjectContext => c !== null);
        intelligence.setProjectContext(contexts);
        console.log(`[Session] Project context loaded: ${contexts.map((c) => c.name).join(', ')}`);
      }

      // Load context docs (files + folders) if specified
      const contextPaths = message.contextPaths ?? message.contextDirPaths ?? [];
      if (contextPaths.length > 0) {
        const savedConfig = loadContextConfig();
        const items: ContextItemConfig[] = contextPaths.map((p) => {
          const saved = savedConfig.find((c) => c.path === p);
          if (saved) return saved;
          // Infer type from filesystem
          try {
            const isDir = statSync(p).isDirectory();
            return { path: p, type: isDir ? 'folder' : 'file' } as ContextItemConfig;
          } catch {
            return { path: p, type: 'file' } as ContextItemConfig;
          }
        });
        const docs = loadContextDocs(items);
        intelligence.setContextDocs(docs);
        console.log(`[Session] Context docs loaded: ${docs.length} files from ${contextPaths.length} sources`);
      }

      // Start intelligence engine
      intelligence.start();
      sessionActive = true;
      startTrackWatch();

      // Per-session starting state comes from persisted settings. Recovery
      // coach defaults on for new installs; fact-check remains off by default.
      const monitorDefaults = getSettings().monitorDefaults;
      featureFlags.factcheck = monitorDefaults.factcheck;
      featureFlags.coach = monitorDefaults.coach;
      sessionFactFlags = [];
      lastCoachSuggestion = null;
      sessionCoachSuggestions = [];
      meetingGoals = '';
      callBridge.reset();
      lastAgendaMissingCount = 0;
      applyFeatureFlags();
      broadcast({ type: 'feature.state', features: { ...featureFlags } });

      debugLog(`[Session] Started: ${sessionStore.id}`);

      broadcast({
        type: 'session.state',
        state: 'live',
        sessionId: sessionStore.id,
        startedAt: sessionStore.getSession()?.startedAt,
      });

      // Write shared presence for companion apps
      writePresence(sessionStore.id);

      // Start rolling summary timer
      rollingSummaryId = null;
      rollingSummaryWordCount = 0;
      if (rollingSummaryTimer) clearInterval(rollingSummaryTimer);
      rollingSummaryTimer = setInterval(async () => {
        // One at a time. Stop cancels only the refresh it knows about.
        if (!sessionActive || !sessionStore || rollingSummaryAbort) return;
        const store = sessionStore;

        const transcriptRecords = sessionStore.getTranscript();
        const currentWordCount = transcriptRecords.reduce((sum, r) => sum + (r.wordCount || 0), 0);

        // Only refresh if transcript has grown meaningfully (50+ new words)
        if (currentWordCount - rollingSummaryWordCount < 50) return;
        rollingSummaryWordCount = currentWordCount;

        const fullTranscript = transcriptRecords
          .map((r) => `${r.label} ${r.text}`)
          .join('\n');

        if (!fullTranscript.trim()) return;

        const session = sessionStore.getSession();
        const summaryWorker = registry.getWorker('summary');
        if (!summaryWorker) return;

        const abort = new AbortController();
        rollingSummaryAbort = abort;
        try {
          debugLog('[RollingSummary] Refreshing summary...');
          // Takes turns with the meeting pulse: two timer-driven CLI calls
          // must not spawn at once (intelligence/cli-lane.ts).
          const result = await inCliLane(() => summaryWorker.execute(
            {
              transcript: fullTranscript,
              scope: 'full',
              title: session?.title,
              // The note's filename is stamped from the meeting's own start
              // time, not "now" — otherwise a call that runs past midnight
              // refreshes onto a second file under tomorrow's date.
              startedAt: session?.startedAt,
              attendees: session?.attendees,
              _rolling: true,
            },
            abort.signal,
          ));

          // A late one never lands in the next meeting.
          if (result.success && !abort.signal.aborted && sessionStore === store) {
            if (rollingSummaryId) {
              // Update existing card in-place
              registry.replaceActionResult(rollingSummaryId, result);
              debugLog(`[RollingSummary] Updated action ${rollingSummaryId}`);
            } else {
              // First rolling summary — create it via suggest + auto-approve
              const action = registry.suggest({
                type: 'summary',
                title: `Meeting Summary: ${session?.title || 'Live'}`,
                description: 'Auto-updating meeting summary (refreshes every 2 min)',
                triggerQuote: fullTranscript.slice(-100),
                estimatedDurationSec: 15,
                params: { transcript: fullTranscript, scope: 'full', title: session?.title, _rolling: true },
              }, { force: true, system: true });
              if (action) {
                // Persist the row BEFORE flipping to completed — the
                // action.status emit below persists via updateAction, which
                // needs an existing row or the card vanishes on reload.
                sessionStore.addAction({
                  id: action.id,
                  type: action.type,
                  title: action.title,
                  description: action.description,
                  triggerQuote: action.triggerQuote,
                  state: action.state,
                  params: action.params,
                  createdAt: action.createdAt,
                });
                // Directly set to completed with the result (skip worker execution)
                action.state = 'completed';
                action.result = result;
                action.completedAt = Date.now();
                registry.emit('action.status', action);
                rollingSummaryId = action.id;
                debugLog(`[RollingSummary] Created initial summary: ${action.id}`);
              }
            }
          }
        } catch (err) {
          debugLog(`[RollingSummary] Error: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          if (rollingSummaryAbort === abort) rollingSummaryAbort = null;
        }
      }, ROLLING_SUMMARY_INTERVAL_MS);

      // Meeting pulse: first read at 5 minutes, close-out near the end.
      sessionPulses = [];
      if (process.env.COPILOT_PULSE !== '0') {
        const startedSession = sessionStore.getSession();
        const store = sessionStore;
        pulse.start({
          title: startedSession?.title ?? message.title ?? '',
          attendees: startedSession?.attendees ?? message.attendees ?? '',
          startedAt: startedSession?.startedAt ?? Date.now(),
          transcriptProvider: () => store.getTranscript().map((r) => `${r.label} ${r.text}`).join('\n'),
          wordCountProvider: () => store.getTranscript().reduce((sum, r) => sum + (r.wordCount || 0), 0),
          goalsProvider: () => meetingGoals,
          agendaProvider: agendaForPulse,
          trackerProvider: () => boardContext(store.directory),
          coachProvider: () => sessionCoachSuggestions.map((s) => s.headline),
          pauseProvider: () => pauseClock.snapshot(),
          talkShareProvider: () => {
            const stats = monitorSpeakerStats();
            if (!stats || stats.micWords + stats.meetingWords < 100) return '';
            const share = Math.round((stats.micWords / (stats.micWords + stats.meetingWords)) * 100);
            return `the user has spoken ${share}% of the words so far`;
          },
        });
      }

      break;
    }

    case 'session.stop': {
      if (!sessionActive || !sessionStore) {
        console.warn('[Session] No active session to stop');
        return;
      }
      // Idempotent: a second stop (double-click, app + browser both sending)
      // while workers are draining must not re-run the wrap-up sequence.
      if (postSessionState === 'ending') {
        debugLog('[Session] Stop already in progress, ignoring');
        return;
      }

      postSessionState = 'ending';
      lastSessionId = sessionStore.id;
      stopTrackWatch();
      for (const kind of [...pulseWaiters.keys()]) settlePulseWaiters(kind, { ok: false, error: 'The meeting ended' });
      // Ending while paused ends the pause: no marker, nothing came after it.
      const endedPause = pauseClock.resume();
      if (endedPause) {
        eventLogger?.log('session.resume', { pausedMs: endedPause.endedAt - endedPause.startedAt, atStop: true });
        broadcast({ type: 'session.paused', sessionId: sessionStore.id, ...pauseClock.snapshot() });
      }

      eventLogger?.log('session.stop', {
        sessionId: sessionStore.id,
        metrics: debug.getSessionSnapshot(),
      });
      debug.recordStateTransition();

      // Authoritative "ending" broadcast — settles the optimistic client flip and
      // lets every client (the app, a reconnecting browser) know the meeting is
      // wrapping up. The terminal "archived" is broadcast in the finally below so
      // it fires even if the wrap-up sequence throws.
      broadcast({
        type: 'session.state',
        state: 'ending',
        sessionId: lastSessionId,
        message: 'Wrapping up — generating summary & self-review…',
      });

      try {
        // Drain any VAD-buffered partial utterance (Phase 3 hook — no-op today).
        try {
          await transcription.flushPending();
        } catch {
          /* non-critical */
        }
        // Drain the live streams (their last words land here), then close any
        // open stitched sentences so the final transcript (read below for the
        // summary + review) holds complete, cohesive segments.
        try {
          await streaming?.stop();
        } catch (err) {
          console.warn('[Streaming] stop failed:', err);
        }
        transcriptStitcher.flushAll();
        transcription.clearSessionPrompt();

        // Stop rolling summary
        if (rollingSummaryTimer) {
          clearInterval(rollingSummaryTimer);
          rollingSummaryTimer = null;
        }
        rollingSummaryAbort?.abort();
        rollingSummaryAbort = null;
        rollingSummaryId = null;
        rollingSummaryWordCount = 0;
        // The self-review takes over from here; a pulse mid-flight is dropped.
        pulse.stop();
        coach.cancelAsk();

        // Run a final agenda evaluation so the wrap-up state is captured before stop
        try {
          await agendaTracker.evaluateNow();
        } catch {
          // Non-critical — don't block shutdown
        }
        agendaTracker.stop();

        // Stop opt-in monitors
        featureFlags.factcheck = false;
        featureFlags.coach = false;
        applyFeatureFlags();
        broadcast({ type: 'feature.state', features: { ...featureFlags } });

        // Stop intelligence
        intelligence.stop();

        // Auto-generate end-of-meeting summary
        try {
          const transcriptRecords = sessionStore.getTranscript();
          if (transcriptRecords.length > 0) {
            const fullTranscript = transcriptRecords
              .map((r) => `${r.label} ${r.text}`)
              .join('\n');
            const session = sessionStore.getSession();
            const summaryAction = registry.suggest({
              type: 'summary',
              title: `Meeting Summary: ${session?.title || 'Untitled'}`,
              description: END_OF_MEETING_SUMMARY_DESCRIPTION,
              triggerQuote: fullTranscript.slice(-200),
              estimatedDurationSec: 30,
              params: {
                transcript: fullTranscript,
                scope: 'full',
                title: session?.title,
                // Both already live on the session record; without them the
                // filename falls back to "now" and drops the counterpart.
                startedAt: session?.startedAt,
                attendees: session?.attendees,
                // A replayed recording is not a meeting: it must never reach the vault.
                vaultNote: !sessionIsRehearsal,
                sessionId: sessionStore.id,
                endedAt: Date.now(),
              },
            }, { force: true, system: true });
            if (summaryAction) {
              sessionStore.addAction({
                id: summaryAction.id,
                type: summaryAction.type,
                title: summaryAction.title,
                description: summaryAction.description,
                triggerQuote: summaryAction.triggerQuote,
                state: summaryAction.state,
                params: summaryAction.params,
                createdAt: summaryAction.createdAt,
              });
              registry.approve(summaryAction.id);
              debugLog('[Session] Auto-summary triggered');
            }
          }
        } catch (error) {
          console.error('[Session] Failed to trigger auto-summary:', error instanceof Error ? error.message : String(error));
        }

        // Auto-generate a post-meeting self-review (how the USER performed) +
        // cross-meeting trends. Runs in the same onMeetingEnd grace window as the
        // summary; if a long transcript exceeds the window it fails → Retry card.
        try {
          const transcriptRecords = sessionStore.getTranscript();
          if (transcriptRecords.length > 0) {
            const session = sessionStore.getSession();
            const reviewParams = buildReviewParams({
              transcriptRecords,
              title: session?.title,
              startedAt: session?.startedAt,
              sessionId: sessionStore.id,
              agendaSummary:
                lastAgendaStatus && lastAgendaStatus.items.length > 0
                  ? lastAgendaStatus.items.map((i) => `[${i.state}] ${i.text}`).join('\n') +
                    (lastAgendaStatus.missing.length > 0
                      ? `\nPossibly missing: ${lastAgendaStatus.missing.join('; ')}`
                      : '')
                  : '',
              goals: meetingGoals,
              factFlags: sessionFactFlags
                .filter((f) => f.speaker === 'you')
                .map((f) => ({ claim: f.claim, verdict: f.verdict, correction: f.correction })),
            });
            const reviewAction = registry.suggest({
              type: 'review',
              title: `${reviewParams.mixed ? 'Meeting Review' : 'Self-Review'}: ${session?.title || 'Untitled'}`,
              description: reviewParams.mixed ? 'Discussion, outcomes and next steps' : 'Post-meeting self-review — how you did, with cross-meeting trends',
              triggerQuote: String(reviewParams.transcript).slice(-200),
              estimatedDurationSec: 30,
              params: reviewParams,
            }, { force: true, system: true });
            if (reviewAction) {
              sessionStore.addAction({
                id: reviewAction.id,
                type: reviewAction.type,
                title: reviewAction.title,
                description: reviewAction.description,
                triggerQuote: reviewAction.triggerQuote,
                state: reviewAction.state,
                params: reviewAction.params,
                createdAt: reviewAction.createdAt,
              });
              registry.approve(reviewAction.id);
              debugLog('[Session] Auto-review triggered');
            }
          }
        } catch (error) {
          console.error('[Session] Failed to trigger auto-review:', error instanceof Error ? error.message : String(error));
        }

        // Let workers finish (includes auto-summary + auto-review if triggered)
        await registry.onMeetingEnd();
      } catch (error) {
        console.error(
          '[Session] Stop sequence error:',
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        // Always finalize — even if the wrap-up sequence above threw — so the UI
        // can never strand on "Ending…". Each step is independently guarded so a
        // late failure can't skip the terminal broadcast.
        try {
          if (!duoHost || isSharingEnabled()) removePresence();
        } catch {
          /* non-critical */
        }
        try {
          sessionStore?.updateState('ended');
        } catch {
          /* non-critical */
        }
        try {
          sessionStore?.close();
        } catch {
          /* non-critical */
        }
        sessionStore = null;
        eventLogger = null;
        sessionActive = false;
        callBridge.reset();
        postSessionState = 'archived';

        debugLog('[Session] Stopped');

        broadcast({
          type: 'session.state',
          state: 'archived',
          sessionId: lastSessionId ?? undefined,
        });
      }
      break;
    }

    case 'session.pause': {
      if (!sessionActive || !sessionStore || postSessionState === 'ending') break;
      if (!pauseClock.pause()) {
        // Already paused: say so again, so a client that missed it catches up.
        broadcast({ type: 'session.paused', sessionId: sessionStore.id, ...pauseClock.snapshot() });
        break;
      }
      const store = sessionStore;
      // Paused first (frames drop from here), announced at once, then the
      // stream drains: its last words land as usual before it closes.
      stopTrackWatch();
      store.updateState('paused');
      eventLogger?.log('session.pause', {});
      debugLog('[Session] Paused');
      broadcast({ type: 'session.paused', sessionId: store.id, ...pauseClock.snapshot() });
      const drain = (async () => {
        try {
          await streaming?.stop();
        } catch (err) {
          console.warn('[Streaming] stop on pause failed:', err);
        }
        transcriptStitcher.flushAll();
      })();
      pauseDrain = drain;
      await drain;
      if (pauseDrain === drain) pauseDrain = null;
      break;
    }

    case 'session.resume': {
      if (!sessionActive || !sessionStore) break;
      const span = pauseClock.resume();
      if (!span) break;
      const store = sessionStore;
      // Where the gap was, in the transcript every summary and chat reads.
      const marker = { id: randomUUID(), label: PAUSE_MARKER_LABEL, text: pauseMarkerText(span), timestamp: span.endedAt };
      store.addMarker(marker.id, marker.label, marker.text, marker.timestamp);
      store.updateState('active');
      // Announce first so the app sends again; frames before the stream is
      // open queue in it (streaming.ts enqueue).
      broadcast({ type: 'session.paused', sessionId: store.id, ...pauseClock.snapshot(), marker });
      if (pauseDrain) await pauseDrain;
      // A pause or stop that came in while the drain finished wins.
      if (!sessionActive || sessionStore !== store || pauseClock.paused || postSessionState === 'ending') break;
      streaming?.start(transcription.sessionPromptText);
      startTrackWatch();
      eventLogger?.log('session.resume', { pausedMs: span.endedAt - span.startedAt });
      debugLog(`[Session] Resumed after ${Math.round((span.endedAt - span.startedAt) / 1000)}s`);
      break;
    }

    case 'action.approve': {
      // Inject live transcript into worker params if not already present
      const actionToApprove = registry.getAction(message.actionId);
      if (actionToApprove && sessionStore) {
        const transcriptRecords = sessionStore.getTranscript();
        if (transcriptRecords.length > 0) {
          const transcript = transcriptRecords.map((r) => `${r.label} ${r.text}`).join('\n');
          if (actionToApprove.type === 'summary' && !actionToApprove.params.transcript) {
            actionToApprove.params.transcript = transcript;
            actionToApprove.params.title = actionToApprove.params.title ?? sessionStore.getSession()?.title;
          }
          // Give all workers meeting context if they don't have it
          if (!actionToApprove.params.meetingTranscript) {
            actionToApprove.params.meetingTranscript = transcript;
          }
        }
      }
      registry.approve(message.actionId);
      eventLogger?.log('action.approved', { actionId: message.actionId });
      break;
    }

    case 'action.later':
      if (sessionActive) registry.defer(message.actionId);
      break;

    case 'action.dismiss': {
      registry.dismiss(message.actionId);
      eventLogger?.log('action.dismissed', { actionId: message.actionId });
      break;
    }

    case 'feature.toggle': {
      if (message.feature !== 'factcheck' && message.feature !== 'coach') break;
      featureFlags[message.feature] = !!message.enabled;
      applyFeatureFlags();
      eventLogger?.log('feature.toggle', { feature: message.feature, enabled: featureFlags[message.feature] });
      broadcast({ type: 'feature.state', features: { ...featureFlags } });
      break;
    }

    case 'meeting.goals': {
      meetingGoals = (message.goals ?? '').toString().slice(0, 1_000).trim();
      // Privacy: goals can contain negotiation positions — log length only.
      eventLogger?.log('meeting.goals', { length: meetingGoals.length });
      debugLog(`[Coach] meeting goals set (${meetingGoals.length} chars)`);
      break;
    }

    case 'meeting.schedule': {
      const endsAt = typeof message.endsAt === 'number' ? message.endsAt : Date.parse(String(message.endsAt));
      if (!Number.isFinite(endsAt)) break;
      pulse.setEndsAt(endsAt);
      eventLogger?.log('meeting.schedule', { endsAt: new Date(endsAt).toISOString() });
      debugLog(`[Pulse] calendar end ${new Date(endsAt).toISOString()}`);
      break;
    }

    case 'meeting.prep': {
      if (!sessionActive || !sessionStore) break;
      const attached = attachPrepToSession(message, sessionStore.directory);
      if (message.prepId && attached?.origin !== 'staged') {
        console.warn(`[Prep] staged prep ${message.prepId} not found — ${attached ? 'using the brief the form sent' : 'no brief for this session'}`);
      }
      if (!attached) break;
      if (attached.brief) {
        // First, so the triage manifest lists it before its cap; pinned, so the
        // suggestion context block always carries it.
        intelligence.setContextDocs([prepBriefDoc(attached.brief, sessionStore.directory), ...intelligence.getContextDocs()]);
      }
      eventLogger?.log('meeting.prep', { origin: attached.origin, prepId: attached.prepId, briefChars: attached.brief.length, tabs: attached.tabs.length });
      debugLog(`[Prep] ${attached.origin} prep attached (brief ${attached.brief.length} chars, ${attached.tabs.length} tab(s))`);
      if (attached.tabs.length) {
        broadcast({ type: 'evidence.tabs', tabs: evidenceView(attached.tabs) });
        // Live pages open in the default browser now, so they are loaded and
        // logged in by the time the meeting needs them.
        if (!duoHost) void openLiveTabs(attached.tabs).then((n) => { if (n) debugLog(`[Evidence] opened ${n} live tab(s) in the browser`); });
      }
      break;
    }

    case 'pulse.request': {
      const kind: AskKind = message.kind === 'checkin' ? 'checkin' : message.kind === 'missed' ? 'missed' : 'wrapup';
      const requester = requesterFor(message, reply);
      if (!sessionActive || !pulse.isRunning()) {
        // Say so: a button left on "Reading…" forever is how this used to fail.
        const reason = !sessionActive ? 'No meeting is live' : 'The meeting pulse is off (COPILOT_PULSE=0)';
        broadcast({ type: 'ask.state', kind, phase: 'failed', title: `${ASK_QUESTION[kind]} didn't run`, body: reason });
        ackRequest(requester, { ok: false, error: reason });
        break;
      }
      if (requester) {
        // A waiter older than any read could take is dropped, so a read that
        // was skipped (superseded) can't leave one behind for good.
        const fresh = (pulseWaiters.get(kind) ?? []).filter((r) => Date.now() - r.at < 10 * 60_000);
        pulseWaiters.set(kind, [...fresh, requester]);
        ackRequest(requester, { ok: true, kind });
      }
      eventLogger?.log('pulse.request', { kind });
      const preview = firstLook(kind);
      broadcast({ type: 'ask.state', kind, phase: 'started', preview, title: preview ? 'First look · checking the meeting' : ASK_QUESTION[kind], body: preview || 'Reading the meeting…' });
      if (kind === 'checkin') pulse.requestCheckIn();
      else if (kind === 'missed') pulse.requestMissed();
      else pulse.requestCloseOut();
      break;
    }

    case 'capture.restartMic': {
      // The app owns the mic; the dashboard can only ask it.
      debugLog('[TrackWatch] Restart mic requested from the dashboard');
      broadcast({ type: 'capture.restartMic' });
      break;
    }
    case 'coach.ask': {
      const requester = requesterFor(message, reply);
      if (!sessionActive || !sessionStore) {
        broadcast({ type: 'ask.state', kind: 'suggest', phase: 'failed', title: "Suggest didn't run", body: 'No meeting is live' });
        ackRequest(requester, { ok: false, error: 'No meeting is live' });
        break;
      }
      ackRequest(requester, { ok: true, kind: 'suggest' });
      const focus = (message.focus ?? '').toString();
      eventLogger?.log('coach.ask', { focusLength: focus.length });
      const preview = focus.trim() ? '' : firstLook('suggest');
      broadcast({ type: 'ask.state', kind: 'suggest', phase: 'started', preview, title: 'First look', body: preview });
      coach.askNow(focus, coachOptions()).then((card) => {
        // The card itself arrives as coach.suggestion (coach.on('suggestion')).
        broadcast(card
          ? { type: 'ask.state', kind: 'suggest', phase: 'done', title: card.headline || 'Suggest', body: card.phrasing }
          : { type: 'ask.state', kind: 'suggest', phase: 'done', empty: true, title: 'Suggest', body: 'Nothing worth saying right now.' });
        resultRequest(requester, card
          ? { kind: 'suggest', ok: true, suggestion: card, title: card.headline || 'Suggest', body: card.phrasing }
          : { kind: 'suggest', ok: true, suggestion: null, empty: true, title: 'Suggest', body: 'Nothing worth saying right now.' });
      }).catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        resultRequest(requester, { kind: 'suggest', ok: false, error: reason === 'Aborted' ? 'The meeting ended' : reason });
        if (reason === 'Aborted') return; // the meeting ended under it
        debugLog(`[Coach] ask failed: ${reason}`);
        broadcast({ type: 'ask.state', kind: 'suggest', phase: 'failed', title: "Suggest didn't come back", body: reason });
      });
      break;
    }

    case 'chat.send': {
      // The menu bar's Ask: the live meeting's chat. The answer comes back as
      // chat.message events, which the app shows in the popover.
      const sessionId = sessionStore?.id;
      const requester = requesterFor(message, reply);
      if (!sessionActive || !sessionId) {
        debugLog('[Chat] chat.send with no live meeting');
        ackRequest(requester, { ok: false, error: 'No meeting is live' });
        break;
      }
      try {
        const turn = chat.send({ sessionId, text: message.text, origin: message.origin === 'dashboard' ? 'dashboard' : 'menubar' });
        eventLogger?.log('chat.send', { origin: message.origin ?? 'menubar', length: (message.text ?? '').length });
        turn.done.catch(() => {});
        ackRequest(requester, { ok: true, sessionId, userMessageId: turn.user.id, assistantMessageId: turn.assistant.id });
      } catch (err) {
        const reason = err instanceof ChatError ? err.message : safeErrorMessage(err);
        debugLog(`[Chat] ${reason}`);
        ackRequest(requester, { ok: false, error: reason });
      }
      break;
    }

    case 'chat.cancel': {
      if (sessionStore) chat.cancel(sessionStore.id);
      break;
    }

    case 'action.cancel': {
      registry.cancel(message.actionId);
      eventLogger?.log('action.cancelled', { actionId: message.actionId });
      break;
    }

    case 'action.trigger': {
      const requester = requesterFor(message, reply);
      if (!sessionActive || !sessionStore) {
        console.warn('[Action] No active session for manual trigger');
        ackRequest(requester, { ok: false, error: 'No meeting is live' });
        return;
      }

      // Self-review is special: it needs the FULL transcript + talk-ratio +
      // agenda + fact flags, not the recent triage window. Build it via the
      // same helper the stop-path auto-review uses, then auto-approve so it
      // runs immediately as a normal card.
      if (message.actionType === 'review') {
        const transcriptRecords = sessionStore.getTranscript();
        if (transcriptRecords.length === 0) {
          debugLog('[Action] Review trigger ignored — no transcript yet');
          ackRequest(requester, { ok: false, error: 'Nothing has been said yet' });
          return;
        }
        const session = sessionStore.getSession();
        const reviewParams = buildReviewParams({
          transcriptRecords,
          title: session?.title,
          startedAt: session?.startedAt,
          sessionId: sessionStore.id,
          agendaSummary:
            lastAgendaStatus && lastAgendaStatus.items.length > 0
              ? lastAgendaStatus.items.map((i) => `[${i.state}] ${i.text}`).join('\n') +
                (lastAgendaStatus.missing.length > 0
                  ? `\nPossibly missing: ${lastAgendaStatus.missing.join('; ')}`
                  : '')
              : '',
          goals: meetingGoals,
          factFlags: sessionFactFlags
            .filter((f) => f.speaker === 'you')
            .map((f) => ({ claim: f.claim, verdict: f.verdict, correction: f.correction })),
        });
        const reviewAction = registry.suggest({
          type: 'review',
          title: `${reviewParams.mixed ? 'Meeting Review' : 'Self-Review'}: ${session?.title || 'Untitled'}`,
          description: message.prompt || 'Self-review of the meeting so far',
          triggerQuote: String(reviewParams.transcript).slice(-200),
          estimatedDurationSec: 30,
          params: reviewParams,
        });
        if (!reviewAction) {
          debugLog('[Action] Review trigger filtered by dedup');
          ackRequest(requester, { ok: false, error: 'A matching card is already running' });
          return;
        }
        sessionStore.addAction({
          id: reviewAction.id,
          type: reviewAction.type,
          title: reviewAction.title,
          description: reviewAction.description,
          triggerQuote: reviewAction.triggerQuote,
          state: reviewAction.state,
          params: reviewAction.params,
          createdAt: reviewAction.createdAt,
        });
        broadcast({
          type: 'action.suggested',
          action: {
            id: reviewAction.id,
            type: reviewAction.type,
            title: reviewAction.title,
            description: reviewAction.description,
            triggerQuote: reviewAction.triggerQuote,
            estimatedDurationSec: reviewAction.estimatedDurationSec,
            state: reviewAction.state,
            createdAt: new Date(reviewAction.createdAt).toISOString(),
          },
        });
        registry.approve(reviewAction.id);
        eventLogger?.log('action.approved', { actionId: reviewAction.id, source: 'manual-review' });
        ackRequest(requester, { ok: true, actionId: reviewAction.id, actionType: reviewAction.type });
        break;
      }

      const window = intelligence.getTranscriptWindow();
      const actionType = message.actionType as 'research' | 'fast-research' | 'summary' | 'mockup' | 'codegen' | 'analysis';
      const description = message.prompt ?? `Manual ${actionType} on current transcript`;

      // Card-derived mockup: a right-click "Mockup"/"Revise mock" carries the
      // source card's text (cardContent) and, for a revision, the base
      // wireframe/HTML. These are deliberate user clicks, so bypass dedup.
      const mockupBase = actionType === 'mockup' ? (message.baseWireframe || message.baseHtml) : undefined;
      const isCardDerived = actionType === 'mockup' && Boolean(message.cardContent || mockupBase);

      const titleVerb = mockupBase ? 'Mockup revision' : `${actionType.charAt(0).toUpperCase() + actionType.slice(1)}`;
      const suggestion: ActionSuggestion = {
        type: actionType,
        title: message.prompt
          ? `${titleVerb}: ${message.prompt}`
          : mockupBase
            ? 'Mockup revision'
            : `Manual ${actionType.charAt(0).toUpperCase() + actionType.slice(1)}`,
        description,
        triggerQuote: window.slice(-200),
        estimatedDurationSec: 30,
        params: (() => {
          switch (actionType) {
            case 'research':
            case 'fast-research':
              return {
                query: message.prompt || 'Research topics from current discussion',
                context: window,
              };
            case 'summary':
              return {
                transcript: window,
                scope: message.prompt ? 'focused' : 'full',
                ...(message.prompt ? { focus: message.prompt } : {}),
                title: sessionStore?.getSession()?.title,
              };
            case 'analysis':
              return {
                topic: message.prompt || 'Analyze current discussion',
                context: window,
              };
            case 'mockup': {
              // Mockup worker requires `description`; the prompt is that. For a
              // card-derived mockup, fold the source card's text into context and
              // (for revisions) pass the existing wireframe/HTML through as the base.
              const mockupContext = [window, message.cardContent ? `Source card:\n${message.cardContent}` : '']
                .filter(Boolean)
                .join('\n\n');
              return {
                description:
                  message.prompt ||
                  (mockupBase
                    ? 'Refine and improve this mockup'
                    : message.cardContent
                      ? `UI mockup based on: ${message.cardContent.slice(0, 200)}`
                      : 'UI mockup from the current discussion'),
                context: mockupContext,
                ...(message.baseWireframe ? { baseWireframe: message.baseWireframe } : {}),
                ...(message.baseHtml ? { baseHtml: message.baseHtml } : {}),
              };
            }
            case 'codegen':
              // CodeGen worker requires `task`.
              return {
                task: message.prompt || 'Code from the current discussion',
                context: window,
              };
            default:
              return {
                context: window,
                ...(message.prompt ? { userPrompt: message.prompt } : {}),
              };
          }
        })(),
      };

      // Inject project context into worker params
      const projectContext = intelligence.getProjectContext();
      if (projectContext.length > 0) {
        const projectBlock = projectContext.map((c) => formatProjectBrief(c)).join('\n---\n');
        const existing = suggestion.params.context ?? '';
        suggestion.params.context = existing
          ? `${existing}\n\nProject Context:\n${projectBlock}`
          : `Project Context:\n${projectBlock}`;
        suggestion.params._projectPaths = projectContext.map((c) => c.path);
      }

      // Inject context directory docs into worker params
      const contextDocs = intelligence.getContextDocs();
      if (contextDocs.length > 0) {
        const docsBlock = buildContextBlock(contextDocs, message.prompt);
        const existing = suggestion.params.context ?? '';
        suggestion.params.context = existing
          ? `${existing}\n\nReference Documents:\n${docsBlock}`
          : `Reference Documents:\n${docsBlock}`;
      }

      const action = registry.suggest(suggestion, isCardDerived ? { force: true } : undefined);
      if (!action) {
        debugLog('[Action] Manual trigger filtered by dedup');
        ackRequest(requester, { ok: false, error: 'A matching card is already running' });
        return;
      }

      // Persist to store
      sessionStore.addAction({
        id: action.id,
        type: action.type,
        title: action.title,
        description: action.description,
        triggerQuote: action.triggerQuote,
        state: action.state,
        params: action.params,
        createdAt: action.createdAt,
      });

      eventLogger?.log('action.suggested', {
        actionId: action.id,
        type: action.type,
        title: action.title,
        source: 'manual',
      });

      // Broadcast suggestion to Swift
      broadcast({
        type: 'action.suggested',
        action: {
          id: action.id,
          type: action.type,
          title: action.title,
          description: action.description,
          triggerQuote: action.triggerQuote,
          estimatedDurationSec: action.estimatedDurationSec,
          state: action.state,
          createdAt: new Date(action.createdAt).toISOString(),
        },
      });

      // Auto-approve immediately — manual triggers bypass approval flow
      registry.approve(action.id);
      eventLogger?.log('action.approved', { actionId: action.id, source: 'manual' });
      ackRequest(requester, { ok: true, actionId: action.id, actionType: action.type });

      break;
    }
  }
}

// ─── Intelligence → WebSocket Bridge ───────────────────────────────────────

// Inject project + context-doc awareness into a worker's params (once per
// suggestion — the params object that the worker will actually execute with).
function injectWorkerContext(params: Record<string, any>, triggerQuote: string): void {
  const projectContext = intelligence.getProjectContext();
  if (projectContext.length > 0) {
    const projectBlock = projectContext.map((c) => formatProjectBrief(c)).join('\n---\n');
    const existing = params.context ?? '';
    params.context = existing ? `${existing}\n\nProject Context:\n${projectBlock}` : `Project Context:\n${projectBlock}`;
    params._projectPaths = projectContext.map((c) => c.path);
  }
  const contextDocs = intelligence.getContextDocs();
  if (contextDocs.length > 0) {
    const docsBlock = buildContextBlock(contextDocs, triggerQuote);
    const existing = params.context ?? '';
    params.context = existing ? `${existing}\n\nReference Documents:\n${docsBlock}` : `Reference Documents:\n${docsBlock}`;
  }
}

function broadcastActionCard(action: ActionLifecycle): void {
  broadcast({
    type: 'action.suggested',
    action: {
      id: action.id,
      type: action.type,
      title: action.title,
      description: action.description,
      triggerQuote: action.triggerQuote,
      estimatedDurationSec: action.estimatedDurationSec,
      state: action.state,
      attention: action.attention,
      streaming: action.streaming ?? false,
      paramsReady: action.paramsReady ?? false,
      pendingApproval: action.pendingApproval ?? false,
      createdAt: new Date(action.createdAt).toISOString(),
    },
  });
}

// Streaming suggestion: the card is created and broadcast WHILE the Sonnet JSON
// is still generating, so the user can pre-approve it. When params close (and
// if pre-approved), the worker launches immediately — no waiting for the rest.
const injectedSuggestionIds = new Set<string>();

intelligence.onPartialSuggestion(({ id, evidence, partial, final, done }) => {
  if (!sessionActive || !sessionStore) return;
  if (!done) {
    if (!partial.type || !partial.title) return; // need enough to show a card

    if (!registry.getAction(id)) {
      // First meaningful partial → create the streaming card.
      let params: Record<string, any> | undefined;
      if (partial.paramsReady && partial.params) {
        injectWorkerContext(partial.params, partial.triggerQuote ?? '');
        injectedSuggestionIds.add(id);
        params = partial.params;
      }
      const action = registry.suggestStreaming(id, {
        type: routeSuggestedType(partial.type),
        title: partial.title,
        description: partial.description,
        triggerQuote: partial.triggerQuote,
        estimatedDurationSec: partial.estimatedDurationSec,
        params,
      });
      action.attention = attention.classify(action.type, evidence, sessionStore.getTranscript(), Date.now());
      if (params) action.paramsReady = true;
      broadcastActionCard(action);
      return;
    }

    // Subsequent partial → grow the card.
    const fields: Record<string, any> = {
      title: partial.title,
      description: partial.description,
      triggerQuote: partial.triggerQuote,
      estimatedDurationSec: partial.estimatedDurationSec,
    };
    if (partial.paramsReady && partial.params && !injectedSuggestionIds.has(id)) {
      injectWorkerContext(partial.params, partial.triggerQuote ?? '');
      injectedSuggestionIds.add(id);
      fields.params = partial.params; // first & only time we set params (now injected)
      fields.paramsReady = true;
    }
    registry.updateStreaming(id, fields); // may auto-dispatch if pre-approved
    const updated = registry.getAction(id);
    if (updated) broadcastActionCard(updated);
    return;
  }

  // done
  if (!final) {
    if (registry.getAction(id)) {
      registry.finalizeStreaming(id, null); // drop the in-progress card
      broadcast({ type: 'action.status', actionId: id, state: 'cancelled' });
    }
    injectedSuggestionIds.delete(id);
    return;
  }

  // Same routing as the streaming card, or finalizeStreaming would flip the
  // card's type back to `research` when the full suggestion lands.
  final.type = routeSuggestedType(final.type) as typeof final.type;

  if (!injectedSuggestionIds.has(id)) {
    injectWorkerContext(final.params, final.triggerQuote);
    injectedSuggestionIds.add(id);
  }

  const action = registry.getAction(id)
    ? registry.finalizeStreaming(id, final)
    : registry.suggest(final); // never created a streaming card → normal path
  injectedSuggestionIds.delete(id);
  if (!action) return; // dedup filtered or dropped
  const turns = sessionStore.getTranscript();
  action.attention = action.attention
    ? attention.settle(action.attention, turns, Date.now())
    : attention.classify(action.type, evidence || final.triggerQuote, turns, Date.now());
  // Show the same evidence that earned the ranking. Never present generated
  // or unmatched text as a verbatim quote.
  const source = turns.find(t => t.id === action.attention?.segmentId && !t.redacted);
  const trigger = evidence || final.triggerQuote;
  action.triggerQuote = source ? (trigger && source.text.includes(trigger) ? trigger : source.text) : '';

  if (sessionStore) {
    sessionStore.addAction({
      id: action.id,
      type: action.type,
      title: action.title,
      description: action.description,
      triggerQuote: action.triggerQuote,
      state: action.state,
      params: action.params,
      createdAt: action.createdAt,
    });
  }
  eventLogger?.log('action.suggested', { actionId: action.id, type: action.type, attention: action.attention.level });
  broadcastActionCard(action);
});

intelligence.onContextSummary((summary) => {
  if (sessionStore) {
    sessionStore.addContextSummary(summary);
  }
  eventLogger?.log('intelligence.compression', {
    windowStart: summary.windowStart,
    windowEnd: summary.windowEnd,
  });
});

// ─── Worker Events → WebSocket Bridge ──────────────────────────────────────

/**
 * Persist an action status that arrived AFTER the session's store was closed
 * (stop `finally` nulls sessionStore, but a worker force-cancelled at the
 * END_GRACE ceiling can still resolve later). Reopens the existing session DB,
 * upserts the row, refreshes the manifest, and closes — so late results
 * survive into replay instead of being broadcast once and lost.
 */
function persistActionPostSession(sessionId: string, action: ActionLifecycle): void {
  const dbPath = join(sessionsRoot(), sessionId, 'session.db');
  // Never create a ghost session dir for a bogus id — only reopen existing DBs.
  if (!existsSync(dbPath)) return;
  try {
    const store = new SessionStore(sessionId);
    try {
      const changes = store.updateAction(action.id, {
        state: action.state,
        result: action.result,
        approvedAt: action.approvedAt,
        startedAt: action.startedAt,
        completedAt: action.completedAt,
      });
      if (changes === 0) {
        store.addAction({
          id: action.id,
          type: action.type,
          title: action.title,
          description: action.description,
          triggerQuote: action.triggerQuote,
          state: action.state,
          params: action.params,
          createdAt: action.createdAt,
        });
        store.updateAction(action.id, {
          state: action.state,
          result: action.result,
          approvedAt: action.approvedAt,
          startedAt: action.startedAt,
          completedAt: action.completedAt,
        });
      }
      store.writeManifest();
    } finally {
      store.close();
    }
    debugLog(`[Session] Persisted post-session action ${action.id} (${action.state}) into ${sessionId}`);
  } catch (err) {
    debugLog(`[Session] Post-session persist failed for ${action.id}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

registry.on('action.deferred', (action: ActionLifecycle) => {
  eventLogger?.log('action.deferred', { actionId: action.id });
  broadcastActionCard(action);
});
registry.on('action.status', (action: ActionLifecycle) => {
  if (sessionStore) {
    sessionStore.updateAction(action.id, {
      state: action.state,
      result: action.result,
      approvedAt: action.approvedAt,
      startedAt: action.startedAt,
      completedAt: action.completedAt,
    });
  } else if (lastSessionId) {
    persistActionPostSession(lastSessionId, action);
  }

  eventLogger?.log('action.status', {
    actionId: action.id,
    state: action.state,
  });

  broadcast({
    type: 'action.status',
    actionId: action.id,
    state: action.state,
    result: action.result,
    streaming: action.streaming ?? false,
    paramsReady: action.paramsReady ?? false,
    pendingApproval: action.pendingApproval ?? false,
  });
});

registry.on('action.stream', ({ actionId, delta }: { actionId: string; delta: string }) => {
  broadcast({ type: 'action.stream', actionId, delta });
});

registry.on('action.completed', (action: ActionLifecycle) => {
  eventLogger?.log('worker.complete', {
    actionId: action.id,
    type: action.type,
    success: action.result?.success,
  });
});

// ─── Transcript Stitcher → persistence + broadcast ─────────────────────────
// The stitcher grows a per-source open segment and emits it on every change.
// Every emit broadcasts a transcript.update with replace:true (so the UI
// replaces the open line in place); only CLOSED (cohesive) segments are
// persisted to SQLite, fed to intelligence, and appended to the shared JSONL.
function handleTranscriptSegment({ segment, final }: { segment: TranscriptSegment; final: boolean }): void {
  if (!sessionActive || !sessionStore) return;

  // Coach sees stable open-segment updates as well as the final cohesive
  // turn. This lets meeting-side pressure/questions start inference before
  // the stitcher's silence timeout, while mic answer review waits for final.
  // Wrap-up language ("before we go", "one last thing") starts a close-out
  // pulse. Final turns only: an open line is still being transcribed.
  if (final && pulse.isRunning()) pulse.noteSegment(segment.text);

  if (coach.isRunning()) {
    coach.noteSegment(segment.text, segment.source, {
      final,
      segmentId: segment.id,
      timestamp: segment.timestamp,
    });
  }

  if (final) {
    sessionStore.addTranscript(segment);
    intelligence.addTranscript(segment);
    // Event-driven monitor triggers fire on the cleaned, cohesive segment.
    if (factCheck.isRunning()) factCheck.noteSegment(segment.text);
    agendaTracker.noteSegment(segment.text, segment.source);
    debug.recordTranscriptWords(segment.wordCount);
    debug.recordTranscriptSegment(segment);
    eventLogger?.log('transcript.segment', {
      segmentId: segment.id,
      source: segment.source,
      wordCount: segment.wordCount,
      audioDurationSec: segment.audioDurationSec,
      transcriptionLatencyMs: segment.transcriptionLatencyMs,
      sequence: segment.sequence,
    });
    appendTranscript(segment);
  }

  // Broadcast to all clients (dates as ISO-8601 for Swift Codable).
  // `duration` kept during v2 rollout for backward compat; `replace` tells
  // the dashboard to update the existing line rather than insert a new one.
  broadcast({
    type: 'transcript.update',
    segment: {
      id: segment.id,
      text: segment.text,
      source: segment.source,
      label: segment.label,
      timestamp: new Date(segment.timestamp).toISOString(),
      audioDurationSec: segment.audioDurationSec,
      transcriptionLatencyMs: segment.transcriptionLatencyMs,
      captureStartedAt: segment.captureStartedAt,
      captureEndedAt: segment.captureEndedAt,
      sequence: segment.sequence,
      duration: segment.audioDurationSec,
      wordCount: segment.wordCount,
      replace: true,
    },
  });
}

transcriptStitcher.on('segment', handleTranscriptSegment);
// The live stream emits the same events, so it shares the broadcast/persist path.
streaming?.on('segment', handleTranscriptSegment);
// A failed stream hands back the chunks it was holding; the local backend
// transcribes whatever reaches past the text Grok already produced.
streaming?.on('replay', ({ chunks }: { chunks: StreamChunk[] }) => {
  debugLog(`[Streaming] Replaying ${chunks.length} held chunk(s) on the local backend`);
  for (const c of chunks) void transcribeChunk(c.wavBuffer, c.source, c.meta, false);
});

// ─── Intelligence Events ───────────────────────────────────────────────────

intelligence.on('intelligence.eval', (data) => {
  eventLogger?.log('intelligence.eval', data);
});

// Live "evaluating / drafting" indicator for the dashboard. Not logged —
// purely ephemeral UI state.
intelligence.on('intelligence.activity', (data: { phase: 'evaluating' | 'generating' | 'idle' }) => {
  broadcast({ type: 'intelligence.status', phase: data.phase });
});

intelligence.on('intelligence.error', (data) => {
  eventLogger?.log('intelligence.error', data);
  // Also surface to server.log so `grep '[openai-triage]' server.log` (and
  // similar tag-based workflows) pick up failures without having to open the
  // per-session JSONL.
  try {
    debugLog(`[intelligence.error] ${JSON.stringify(data)}`);
  } catch {
    debugLog(`[intelligence.error] (unserializable payload)`);
  }
  const message = typeof data?.error === 'string' ? data.error : 'Intelligence eval failed';
  broadcast({
    type: 'intelligence.error',
    source: message.startsWith('Context compression') ? 'compression' : 'triage',
    message,
    at: Date.now(),
  });
});

// Per-session LLM budget lockout. Fires ONCE per session, unlike the
// per-call `intelligence.error` above: once the budget is spent every lane
// fails identically forever, and repeating that hundreds of times told the
// user nothing (the 2026-07-31 session logged it 726 times while the meeting
// silently ran on with no suggestions). `degraded: true` pins the badge so the
// state is visible for the rest of the meeting rather than toasting once.
setLlmBudgetExceededHandler((limit) => {
  const message = `LLM budget exhausted (${limit}) — suggestions, agenda and coach are stopped for this session.`;
  debugLog(`[budget] ${message}`);
  broadcast({ type: 'intelligence.error', source: 'budget', message, at: Date.now(), degraded: true });
});

// OpenAI's own spend limit (api/openai-quota.ts). Said once per outage: the
// AI keeps working on the subscription, so this is a plain badge entry, not
// `degraded`.
setOpenAiQuotaHandler((state) => {
  const message = state === 'blocked'
    ? 'OpenAI spend limit reached. Everything is running on the Claude subscription; OpenAI is checked again every 5 minutes.'
    : 'OpenAI is answering again.';
  debugLog(`[openai-quota] ${message}`);
  eventLogger?.log('intelligence.error', { code: state === 'blocked' ? 'OPENAI_QUOTA_BLOCKED' : 'OPENAI_QUOTA_RESTORED', fallback: 'claude-cli' });
  if (state === 'blocked') broadcast({ type: 'intelligence.error', source: 'openai', message, at: Date.now() });
});

// ─── Startup ───────────────────────────────────────────────────────────────

async function start(): Promise<void> {
  // Ensure base directory exists
  if (!existsSync(COPILOT_DIR)) {
    mkdirSync(COPILOT_DIR, { recursive: true });
  }

  // Remove stale socket file
  if (existsSync(SOCKET_PATH)) {
    console.log('[Server] Removing stale socket file');
    unlinkSync(SOCKET_PATH);
  }

  // Cleanup stale shared presence from a previous crash
  cleanStalePresence();

  // Cleanup old sessions
  const cleanupResult = cleanupOldSessions(configuredRetentionDays);
  if (cleanupResult.deleted.length > 0) {
    console.log(
      `[Cleanup] Deleted ${cleanupResult.deleted.length} old session(s)`,
    );
  }
  if (cleanupResult.errors.length > 0) {
    console.warn('[Cleanup] Errors:', cleanupResult.errors);
  }

  // Check selected transcription provider availability.
  const transcriptionOk = await transcription.isProviderAvailable();
  whisperAvailable = transcriptionOk;
  const transcriptionInfo = transcription.providerInfo;
  console.log(`[Transcription] ${transcriptionInfo.mode} available: ${transcriptionOk}`);
  if (transcriptionOk) {
    if (transcriptionInfo.endpoint) {
      console.log(`[Transcription] Endpoint: ${transcriptionInfo.endpoint}`);
    }
  }

  const openaiOk = isOpenAiApiAvailable();
  const anthropicOk = isAnthropicApiAvailable();
  if (paidApiDisabled()) {
    debugLog('[LLM] COPILOT_DISABLE_PAID_API set — ALL inference forced to the CLIs. Zero OpenAI/Anthropic spend this run (Fast + highlight-to-ask fall back to CLI).');
  } else {
    const liveProviders = LLM_CONFIG.liveTransport === 'cli'
      ? 'cli'
      : [openaiOk ? 'openai' : '', anthropicOk ? 'anthropic' : ''].filter(Boolean).join('+') || 'cli-fallback';
    debugLog(`[LLM] live=${liveProviders} agenda=${MODEL_CONFIG.agenda}/${MODEL_CONFIG.agendaReconcile} coach=${MODEL_CONFIG.coach} · workers=${LLM_CONFIG.workerTransport}`);
    debugLog(`[LLM] Fast button=${openaiOk ? 'openai:configured+web_search' : 'cli:haiku+WebSearch (no OPENAI_API_KEY)'} · highlight-to-ask=${openaiOk ? 'openai' : anthropicOk ? 'anthropic' : 'cli'}`);
  }

  // Start listening on Unix domain socket
  server.listen(SOCKET_PATH, () => {
    // Set socket permissions to owner-only
    try {
      chmodSync(SOCKET_PATH, 0o600);
    } catch (error) {
      console.warn(
        '[Server] Failed to set socket permissions:',
        error instanceof Error ? error.message : String(error),
      );
    }

    console.log(`[Server] Listening on ${SOCKET_PATH}`);
  });

  // Also listen on localhost TCP for Swift app (URLSessionWebSocketTask
  // doesn't natively support Unix sockets). Bound to localhost only.
  const TCP_PORT = parseInt(process.env.COPILOT_PORT || '17890', 10);
  tcpServerRef = createServer(app);
  const tcpWss = new WebSocketServer({ server: tcpServerRef });

  const tcpServer = tcpServerRef;
  tcpWss.on('connection', (ws) => handleWsConnection(ws, 'WS/TCP'));

  tcpServer.listen(TCP_PORT, '127.0.0.1', () => {
    console.log(`[Server] Listening on http://127.0.0.1:${TCP_PORT}`);
    debugLog('[Server] Meeting Copilot server ready');
    // Fire-and-forget: pay whisper's Metal JIT cost now so the user's
    // first real chunk lands in ~500ms instead of ~3s. Safe to run even
    // before a session starts — whisper-server caches the model.
    transcription.prewarm().catch(() => {
      /* logged inside prewarm() */
    });
  });
}

// Reference to TCP server so shutdown can close it
let tcpServerRef: ReturnType<typeof createServer> | null = null;

// ─── Graceful Shutdown ─────────────────────────────────────────────────────

async function shutdown(signal: string): Promise<void> {
  console.log(`\n[Server] Received ${signal}, shutting down...`);

  // Stop intelligence + agenda
  intelligence.stop();
  agendaTracker.stop();

  // Kill any warm persistent `claude` sessions so they don't orphan on :17890.
  disposeAllWarmSessions();

  // Close WebSocket connections
  for (const client of clients) {
    client.close(1001, 'Server shutting down');
  }
  wss.close();

  // Remove shared presence
  removePresence();

  // Close session if active
  if (sessionStore) {
    sessionStore.updateState('ended');
    sessionStore.close();
    sessionStore = null;
  }

  // Close HTTP servers
  server.close();
  if (tcpServerRef) {
    tcpServerRef.close();
    tcpServerRef = null;
  }

  // Remove socket file
  if (existsSync(SOCKET_PATH)) {
    try {
      unlinkSync(SOCKET_PATH);
      console.log('[Server] Socket file removed');
    } catch {
      // Best effort
    }
  }

  console.log('[Server] Shutdown complete');
  process.exit(0);
}

// In-process entry for the mini. No local server, startup cleanup, microphone
// watchdog or public transcript injection endpoint. Only the verified Meet
// adapter can create a session or deliver a segment.
export function desktopForDuo() {
  if (!duoHost) throw new Error('Duo host mode required');
  return {
    app,
    sharing: setSharingEnabled,
    connect: (ws: WebSocket, accept: DashboardFilter) => handleWsConnection(ws, 'Duo', accept),
    send: (message: InboundMessage) => handleInboundMessage(message),
    get active() { return sessionActive; },
    get id() { return sessionStore?.id; },
    attach(files: { name: string; content: string }[]) {
      if (!sessionActive) return;
      const docs = files.slice(0, 10).flatMap(file => {
        if (typeof file?.content !== 'string' || typeof file.name !== 'string' ||
            !/^[^/\\\x00-\x1f]{1,240}\.(md|txt|json|ya?ml)$/i.test(file.name)) return [];
        const content = file.content.slice(0, 8000);
        return [{ name: file.name, relativePath: file.name, dirPath: 'Duo',
          content, firstLine: content.split('\n')[0].slice(0, 120), sizeChars: content.length }];
      });
      intelligence.setContextDocs([...intelligence.getContextDocs(), ...docs]);
    },
    segment(segment: TranscriptSegment) {
      if (!sessionActive || pauseClock.paused || postSessionState === 'ending') return false;
      handleTranscriptSegment({ segment, final: true });
      return true;
    },
    close: () => disposeAllWarmSessions(),
  };
}

if (!duoHost) {
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (error) => {
    console.error('[Server] Uncaught exception:', error);
    shutdown('uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[Server] Unhandled rejection:', reason);
    shutdown('unhandledRejection');
  });

  // ─── Start Server ──────────────────────────────────────────────────────────

  start().catch((error) => {
    console.error('[Server] Failed to start:', error);
    process.exit(1);
  });
}
