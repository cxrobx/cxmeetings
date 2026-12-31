/**
 * OpenAI's own spend limit (shared key) shows first as a 429 "insufficient_quota". One takes
 * OpenAI out server-wide so every lane goes straight to the CLI.
 * The block lapses after `retryMs` and the next call probes; a new meeting always probes
 * (`resetOpenAiQuota`).
 */

const DEFAULT_RETRY_MS = 5 * 60_000;

export type OpenAiQuotaState = 'blocked' | 'restored';

let blockedUntil = 0;
// True from the first quota error until a call succeeds or a meeting starts,
// so the handler speaks once per outage and not once per probe.
let announced = false;
let handler: ((state: OpenAiQuotaState) => void) | null = null;

function retryMs(): number {
  const n = Number(process.env.COPILOT_OPENAI_QUOTA_RETRY_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_RETRY_MS;
}

function report(state: OpenAiQuotaState): void {
  try {
    handler?.(state);
  } catch {
    // Reporting must never fail the call that noticed.
  }
}

/**
 * A spend-limit or out-of-credit refusal, as opposed to a rate limit (also a
 * 429, but one that clears in seconds). Reads the SDK's error fields and the
 * message, because the Decisions gate only has the response body as text.
 */
export function isOpenAiQuotaError(error: unknown): boolean {
  if (!error) return false;
  const e = error as { code?: unknown; type?: unknown; message?: unknown; error?: { code?: unknown; type?: unknown } };
  const text = [e.code, e.type, e.error?.code, e.error?.type, e.message, typeof error === 'string' ? error : '']
    .filter((v) => typeof v === 'string')
    .join(' ');
  return /insufficient_quota|billing_hard_limit|spend limit|exceeded your current quota/i.test(text);
}

/** Tell the latch about a failed OpenAI call. True when it was a quota error. */
export function noteOpenAiError(error: unknown, now: number = Date.now()): boolean {
  if (!isOpenAiQuotaError(error)) return false;
  blockedUntil = now + retryMs();
  if (!announced) {
    announced = true;
    report('blocked');
  }
  return true;
}

/** Tell the latch an OpenAI call answered. */
export function noteOpenAiSuccess(): void {
  blockedUntil = 0;
  if (announced) {
    announced = false;
    report('restored');
  }
}

export function openAiQuotaBlocked(now: number = Date.now()): boolean {
  return now < blockedUntil;
}

/** A new meeting probes OpenAI again and may announce again. */
export function resetOpenAiQuota(): void {
  blockedUntil = 0;
  announced = false;
}

export function setOpenAiQuotaHandler(next: ((state: OpenAiQuotaState) => void) | null): void {
  handler = next;
}
