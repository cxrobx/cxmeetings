/**
 * Suggested research cards run Fast (Luna + web search), not the Sonnet research worker: equal
 * accuracy at half the median time (`npm run eval:research`), and a late card is worth nothing.
 * Deep research (Opus) still runs alongside and appends (workers/deep-follow-up.ts).
 * `COPILOT_SUGGESTED_RESEARCH=deep` puts suggested cards on Deep alone.
 */
export function routeSuggestedType<T extends string>(
  type: T,
  env: NodeJS.ProcessEnv = process.env,
): T | 'fast-research' | 'research' {
  if (type !== 'research') return type;
  return env.COPILOT_SUGGESTED_RESEARCH === 'deep' ? 'research' : 'fast-research';
}
