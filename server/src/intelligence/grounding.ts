/**
 * Is a model's quote really in the transcript?
 *
 * Models tidy stutters and ASR errors ("John" → "Jordan"), so a
 * character-exact match is the wrong bar. A quote is grounded when at least
 * 80% of its words appear together, inside one stretch of transcript twice
 * its length. Shared by the live agenda tracker and `npm run eval:agenda`.
 */
const GROUNDED_COVERAGE = 0.8;

export function normalizeQuote(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function quoteWords(s: string): string[] {
  return normalizeQuote(s).split(' ').filter(Boolean);
}

/** Speaker labels sit between segments; a quote spanning two segments drops them. */
export function unlabelled(transcript: string): string {
  return transcript.replace(/\[(You|Meeting)\]/g, ' ');
}

/** `words` is `quoteWords(unlabelled(transcript))`. An empty quote is never grounded. */
export function isGrounded(quote: string, words: string[]): boolean {
  const q = quoteWords(quote);
  if (q.length === 0) return false;
  const need = new Set(q);
  const width = Math.max(q.length * 2, 12);
  for (let i = 0; i < words.length; i++) {
    if (!need.has(words[i]!)) continue;
    const window = new Set(words.slice(i, i + width));
    if (q.filter((w) => window.has(w)).length / q.length >= GROUNDED_COVERAGE) return true;
  }
  return false;
}
