/**
 * gpt-6-luna under a strict json_schema can keep writing after closing a valid object (stray `"}`,
 * `</|end|>`, a second copy), so slicing from the first `{` to the LAST `}` made JSON.parse throw
 * and lost good answers silently.
 * Walk string- and escape-aware to where depth returns to zero; the first-to-last slice stays as
 * the fallback.
 * The first object may not even be JSON, with a corrected one after it, so every complete
 * top-level object is tried in order and the caller's `accept` picks the first one shaped like its
 * answer.
 */
function balancedObjectFrom(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Each complete top-level object as [text, parsed]. One that fails to parse is skipped whole,
 * never scanned inside, so a fragment of a broken answer is not mistaken for an answer. A span
 * that never closes ends the scan.
 */
function* topLevelObjects(text: string): Generator<[string, Record<string, unknown>]> {
  let pos = text.indexOf('{');
  while (pos >= 0) {
    const span = balancedObjectFrom(text, pos);
    if (span === null) return;
    const parsed = tryParse(span);
    if (isObject(parsed)) yield [span, parsed];
    pos = text.indexOf('{', pos + span.length);
  }
}

function lastResortSlice(text: string): string | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : null;
}

/**
 * The JSON text to parse: the first complete object that parses, else the
 * first-`{`-to-last-`}` slice, else the input unchanged (so a caller that
 * JSON.parses the result still throws on garbage, exactly as before).
 */
export function extractJsonText(text: string): string {
  for (const [span] of topLevelObjects(text)) return span;
  return lastResortSlice(text) ?? text;
}

/**
 * The first object that parses and that `accept` agrees is shaped like the
 * caller's answer, or null. Without `accept`, any object.
 */
export function parseFirstJsonObject<T = unknown>(
  text: string,
  accept?: (value: Record<string, unknown>) => boolean,
): T | null {
  if (!text) return null;
  for (const [, parsed] of topLevelObjects(text)) {
    if (!accept || accept(parsed)) return parsed as T;
  }
  const slice = lastResortSlice(text);
  const parsed = slice === null ? undefined : tryParse(slice);
  return isObject(parsed) && (!accept || accept(parsed)) ? (parsed as T) : null;
}
