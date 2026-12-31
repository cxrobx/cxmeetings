import { isRefusal, written } from '../refusal.js';

/**
 * A meeting saves both the rolling summary (`params._rolling`, a draft) and the end-of-meeting
 * one, so replay hides the rolling card once the final one COMPLETED with something to read.
 * If the final failed or was cancelled, the rolling card stays; a final with nothing to read (such
 * as the plan's limit message) is hidden instead.
 * A summary asked for mid-meeting doesn't count: it can be scoped to the recent discussion and
 * predates the end.
 */

/**
 * session.stop stamps this on the end-of-meeting summary, and the replay finds
 * it by it — every meeting stored before this module existed carries it too.
 */
export const END_OF_MEETING_SUMMARY_DESCRIPTION = 'Auto-generated end-of-meeting summary';

export interface StoredActionRow {
  type: string;
  state: string;
  description: string;
  params: string | null;
  result?: string | null;
}

/**
 * What a finished card has to read. Notes or a review that never came (the
 * worker gave up, or the page only holds Claude's limit message) give ''.
 */
export function cardText(type: string, result: any): string {
  const pages = (Array.isArray(result?.artifacts) ? result.artifacts : [])
    .filter((a: any) => a?.type === 'markdown' && typeof a.content === 'string')
    .map((a: any) => a.content.trim())
    .filter(Boolean)
    .join('\n\n---\n\n');
  const own = [pages, result?.data?.markdown, result?.markdown, result?.data?.answer, result?.data?.text];
  // The summary field of these two is only a notification.
  const page = type === 'summary' || type === 'review';
  const text = (page ? own : [...own, result?.summary]).find((x) => typeof x === 'string' && x.trim()) ?? '';
  return page && (result?.success === false || !written(text) || isRefusal(text)) ? '' : text;
}

/** A final summary that finished with nothing to read. */
function empty(row: StoredActionRow): boolean {
  if (row.result === undefined) return false; // the caller didn't select it
  try {
    return !cardText(row.type, JSON.parse(row.result ?? 'null'));
  } catch {
    return true;
  }
}

function isRolling(row: StoredActionRow): boolean {
  if (!row.params) return false;
  try {
    return JSON.parse(row.params)?._rolling === true;
  } catch {
    return false;
  }
}

export function hideSupersededRollingSummaries<T extends StoredActionRow>(rows: T[]): T[] {
  const final = (r: T) =>
    r.type === 'summary' && r.state === 'completed' && r.description === END_OF_MEETING_SUMMARY_DESCRIPTION;
  const rolling = (r: T) => r.type === 'summary' && isRolling(r);
  if (rows.some((r) => final(r) && !empty(r))) return rows.filter((r) => !rolling(r));
  return rows.some(rolling) ? rows.filter((r) => !(final(r) && empty(r))) : rows;
}

/**
 * The one summary that is the meeting's notes: the end-of-meeting one, else
 * the draft from the call, else the newest. A summary asked for about one topic
 * stays a card of its own.
 */
export function meetingNotes<T extends StoredActionRow>(rows: T[]): T | undefined {
  const all = rows.filter((r) => r.type === 'summary' && r.state === 'completed' && !empty(r));
  return (
    all.filter((r) => r.description === END_OF_MEETING_SUMMARY_DESCRIPTION).at(-1) ??
    all.filter(isRolling).at(-1) ??
    all.at(-1)
  );
}
