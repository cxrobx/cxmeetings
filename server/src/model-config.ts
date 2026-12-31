export const MODEL_CONFIG = {
  triage: process.env.COPILOT_TRIAGE_MODEL || 'gpt-6-luna',
  agenda: process.env.COPILOT_AGENDA_MODEL || 'gpt-6-luna',
  // gpt-6-luna: Terra was 73% of a meeting's metered spend. `npm run eval:agenda` replays real
  // sessions through whatever this resolves to; set the env var to roll back.
  agendaReconcile: process.env.COPILOT_AGENDA_RECONCILE_MODEL || 'gpt-6-luna',
  // Luna, not Terra: `npm run eval:coach` showed identical quality at 10x lower cost and a far
  // tighter latency tail, where Terra missed the deadline.
  coach: process.env.COPILOT_COACH_MODEL || 'gpt-6-luna',
  // Context compression (intelligence/compression.ts): the paragraph that
  // carries the meeting past triage's 5-minute window. Subscription Haiku
  // when the API is off.
  compression: process.env.COPILOT_COMPRESSION_MODEL || 'gpt-6-luna',
  fastResearch: process.env.COPILOT_RESEARCH_MODEL || 'gpt-6-luna',
  // Meeting chat (chat/service.ts), with web search. Metered; the subscription CLI (the worker
  // model) answers when the API is off or fails.
  // gpt-6.2-sol is Chris's call after `npm run eval:chat`, and it runs on the fast tier
  // (chatServiceTier).
  chat: process.env.COPILOT_CHAT_MODEL || 'gpt-6.2-sol',
  // Service tier for the chat alone: 'fast' bills 2x but answers faster (`eval:chat --tier-b
  // fast`); 'default' turns it off.
  // Other roles follow COPILOT_OPENAI_SERVICE_TIER, which stays off because fast was no faster for
  // Luna research.
  chatServiceTier: process.env.COPILOT_CHAT_SERVICE_TIER || 'fast',
  haiku: process.env.COPILOT_HAIKU_MODEL || 'claude-haiku-5-5',
  suggestion: process.env.COPILOT_SUGGEST_MODEL || process.env.COPILOT_SUGGESTION_MODEL || 'claude-sonnet-5-6',
  worker: process.env.COPILOT_WORKER_MODEL || 'claude-sonnet-5-6',
  // Deep research (workers/research.ts) is an agent loop on the subscription CLI, so depth matters
  // more than latency or cost. Opus is Chris's call; `npm run eval:research -- --provider deep`
  // scores it.
  deepResearch: process.env.COPILOT_DEEP_RESEARCH_MODEL || 'claude-opus-5-6',
  // Pre-meeting prep agent (prep/agent.ts) — web research on the subscription CLI.
  prep: process.env.COPILOT_PREP_MODEL || 'claude-sonnet-5-6',
  // Runs on the subscription CLI.
  review: process.env.COPILOT_REVIEW_MODEL || 'claude-opus-5-6',
  // Meeting pulse (intelligence/pulse.ts): a big-picture read every 5 minutes on
  // the subscription CLI, so depth matters more than latency or cost. Chris's
  // call 2026-09-22: Opus, not Sonnet.
  pulse: process.env.COPILOT_PULSE_MODEL || 'claude-opus-5-6',
} as const;

export type CliEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

// Every `claude` CLI spawn passes --effort, or it inherits the effort in ~/.claude/settings.json
// and tuning the terminal silently retunes the app.
// Chris's calls: no Claude call below medium; xhigh for prep, the post-meeting self-review and
// live suggestions (a blind judge preferred it, mainly on grounding). Prep's web pass is still cut
// off at WEB_TIMEOUT_MS.
export const EFFORT_CONFIG = {
  suggestion: 'xhigh',
  // xhigh, the level it inherited before: the suggestion replay showed
  // grounding drops below it, and none of these calls hold up a live meeting.
  worker: 'xhigh',
  prep: 'xhigh',
  deepResearch: 'medium',
  pulse: 'medium',
  review: 'xhigh',
} as const satisfies Record<string, CliEffort>;

/**
 * The --effort args for a `claude` spawn. A caller that names no effort gets
 * `medium`. Haiku 4.5 has no effort control (Haiku 5.5 does), and
 * with no model the CLI's own default model is unknown, so neither gets one.
 */
export function cliEffortArgs(model: string | undefined, effort?: CliEffort): string[] {
  if (!model || model.includes('haiku-4')) return [];
  return ['--effort', effort ?? 'medium'];
}

export type LlmTransportMode = 'api' | 'cli' | 'auto';

function transportMode(value: string | undefined): LlmTransportMode {
  return value === 'api' || value === 'cli' ? value : 'auto';
}

export const LLM_CONFIG = {
  liveTransport: transportMode(process.env.COPILOT_LIVE_LLM_MODE),
  workerTransport: transportMode(process.env.COPILOT_WORKER_LLM_MODE),
} as const;
