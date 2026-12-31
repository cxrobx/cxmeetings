export class LlmBudgetExceededError extends Error {
  readonly code: string = 'LLM_BUDGET_EXCEEDED';
  /** Which ceiling tripped, with its numbers — e.g. `dollars 10.02/10`. */
  readonly limit: string;

  constructor(message: string, limit: string) {
    super(message);
    this.limit = limit;
  }
}

/**
 * A runaway-loop pause, not a lockout: calls resume once the per-minute window drains.
 * Subclasses the budget error so callers skip the tick rather than fail over or disable the API.
 */
export class LlmRateLimitedError extends LlmBudgetExceededError {
  override readonly code = 'LLM_RATE_LIMITED';
}

function envLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// The one lifetime stop is dollars. Request and token caps each bound first and ended meetings
// early ("a non-dollar ceiling binds before the dollar one");
// both remain opt-in and default to off.
const maxDollars = envLimit('COPILOT_MAX_LLM_DOLLARS_PER_SESSION', 10);
const maxRequests = envLimit('COPILOT_MAX_LLM_REQUESTS_PER_SESSION', Infinity);
const maxTokens = envLimit('COPILOT_MAX_LLM_TOKENS_PER_SESSION', Infinity);

// Runaway detection is a RATE: one-minute windows ~7x and ~13x above measured peaks (36
// requests/min, 153k tokens/min),
// so they never touch a meeting, while the dollar ceiling does the stopping.
const maxRequestsPerMinute = envLimit('COPILOT_MAX_LLM_REQUESTS_PER_MINUTE', 240);
const maxTokensPerMinute = envLimit('COPILOT_MAX_LLM_TOKENS_PER_MINUTE', 2_000_000);
const WINDOW_MS = 60_000;

let requests = 0;
let tokens = 0;
let estimatedDollars = 0;
let recentRequests: number[] = [];
let recentTokens: Array<{ at: number; tokens: number }> = [];

// Fires exactly once per session, so the caller should say something durable instead of repeating
// transient toasts.
// A rate pause never fires it.
let onExceeded: ((limit: string) => void) | null = null;
let reportedExceeded = false;

export function setLlmBudgetExceededHandler(handler: (limit: string) => void): void {
  onExceeded = handler;
}

export function resetLlmBudget(): void {
  requests = 0;
  tokens = 0;
  estimatedDollars = 0;
  recentRequests = [];
  recentTokens = [];
  reportedExceeded = false;
}

function pruneWindow(now: number): void {
  const cutoff = now - WINDOW_MS;
  while (recentRequests.length > 0 && recentRequests[0]! <= cutoff) recentRequests.shift();
  while (recentTokens.length > 0 && recentTokens[0]!.at <= cutoff) recentTokens.shift();
}

function tokensLastMinute(): number {
  return recentTokens.reduce((sum, e) => sum + e.tokens, 0);
}

/**
 * Which lifetime ceiling is exhausted, as `name current/max` text so the number reaches the log
 * and dashboard.
 */
function exceededLimit(): string | null {
  if (estimatedDollars >= maxDollars) {
    return `dollars ${estimatedDollars.toFixed(2)}/${maxDollars}`;
  }
  if (requests >= maxRequests) return `requests ${requests}/${maxRequests}`;
  if (tokens >= maxTokens) return `tokens ${tokens}/${maxTokens}`;
  return null;
}

function exceededRate(): string | null {
  if (recentRequests.length >= maxRequestsPerMinute) {
    return `requests ${recentRequests.length}/${maxRequestsPerMinute} per minute`;
  }
  const t = tokensLastMinute();
  if (t >= maxTokensPerMinute) return `tokens ${t}/${maxTokensPerMinute} per minute`;
  return null;
}

export function beginLlmRequest(): void {
  const limit = exceededLimit();
  if (limit) {
    if (!reportedExceeded) {
      reportedExceeded = true;
      // Never let reporting break the guard itself — the throw below is the
      // contract every call site depends on.
      try {
        onExceeded?.(limit);
      } catch {
        /* ignore */
      }
    }
    throw new LlmBudgetExceededError(`Per-session LLM budget reached (${limit})`, limit);
  }
  const now = Date.now();
  pruneWindow(now);
  const rate = exceededRate();
  if (rate) {
    throw new LlmRateLimitedError(`LLM rate limit — possible runaway loop, pausing (${rate})`, rate);
  }
  requests += 1;
  recentRequests.push(now);
}

export function recordLlmUsage(params: {
  inputTokens: number;
  outputTokens: number;
  inputDollarsPerMillion: number;
  outputDollarsPerMillion: number;
  /** Per-call fees that are not tokens, e.g. OpenAI's per-search charge. */
  extraDollars?: number;
}): void {
  const used = params.inputTokens + params.outputTokens;
  tokens += used;
  recentTokens.push({ at: Date.now(), tokens: used });
  estimatedDollars +=
    (params.inputTokens * params.inputDollarsPerMillion
      + params.outputTokens * params.outputDollarsPerMillion) / 1_000_000
    + (params.extraDollars ?? 0);
}

export function getLlmBudgetSnapshot() {
  pruneWindow(Date.now());
  // JSON has no Infinity; an unset lifetime cap reads as null in /debug.
  const cap = (n: number) => (Number.isFinite(n) ? n : null);
  return {
    requests,
    tokens,
    estimatedDollars,
    maxDollars,
    maxRequests: cap(maxRequests),
    maxTokens: cap(maxTokens),
    requestsLastMinute: recentRequests.length,
    tokensLastMinute: tokensLastMinute(),
    maxRequestsPerMinute,
    maxTokensPerMinute,
  };
}
