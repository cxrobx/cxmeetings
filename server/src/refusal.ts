/**
 * Why a Claude Code call ended badly, from its last event, or ''. The CLI can
 * end a refused call as a "success" whose text is the error. Half an answer is
 * a failure too, except from an agent that ran out of turns.
 */
export function resultError(evt: { is_error?: unknown; result?: unknown; subtype?: unknown }): string {
  if (evt.is_error !== true) return '';
  const why = typeof evt.result === 'string' ? evt.result.trim().slice(0, 200) : '';
  return why || (evt.subtype === 'error_max_turns' ? '' : 'Claude stopped before it finished.');
}

// A stored review opens with a quoted line of ours before the model's words.
const OURS = /^(?:\s*>[^\n]*(?:\n|$))+/;

/** The model's own words in a page, without the line we put above them. */
export const written = (page: string): string => page.replace(OURS, '').trim();

/**
 * The plan's limit and an API error arrive as if they were the answer. Saved as
 * notes or a review, they would replace good ones. Only the sentences Claude
 * Code prints count: notes about an "API error budget" are notes.
 */
export function isRefusal(text: string): boolean {
  const own = written(text);
  if (/^API Error(?::| \()/.test(own)) return !/\n#/.test(own);
  return (
    own.length < 400 &&
    /^(?:You.ve (?:hit|reached) your (?:[\w.-]+ ){0,3}limit\b|You.re out of (?:extra )?usage\b|Claude (?:AI )?usage limit reached|Credit balance is too low)/i.test(own)
  );
}
