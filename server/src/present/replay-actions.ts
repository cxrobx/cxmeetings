import { isRefusal, written } from '../refusal.js';

/**
 * Which of a stored meeting's actions the replay shows.
 *
 * A meeting keeps two kinds of summary. The rolling one (`params._rolling`) is
 * rewritten in place every couple of minutes while the meeting runs; session.stop
 * then writes the end-of-meeting summary from the full transcript. Both rows are
 * saved — the rolling one so it survives a reload mid-meeting — so a replay read
 * straight from the table showed the same summary twice.
 *
 * The rolling card is a draft of the end-of-meeting one, so it is hidden once
 * that summary COMPLETED. When it failed or was cancelled (the stop grace
 * window, the worker queue), the rolling card is the only full summary there
 * is, and it stays. The same goes for a final one with nothing to read in it,
 * such as the plan's limit message, and that one is hidden instead. A summary asked for mid-meeting doesn't count: it can be
 * scoped to the recent discussion, and it predates the meeting's end.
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
