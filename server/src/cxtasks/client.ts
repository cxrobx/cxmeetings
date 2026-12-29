import { localTool } from '../local-tool.js';
import { existsSync } from 'node:fs';

/**
 * Files a CXTasks task by running CXTasks' own MCP server for one call.
 *
 * `cxtasks-mcp` opens the CXTasks database directly, so this works with the
 * app closed and needs no token (its HTTP server listens on the Tailscale
 * address only, behind a bearer token). Going through `file_task` keeps
 * CXTasks' own checks: unknown fields are refused, and `why` is required.
 *
 * Only the user's click files (invariant 3): callers pass a draft the user
 * confirmed. Never a seed `prompt` or a background-run field: a task's prompt
 * can reach the background runner, which has a shell.
 */

export const CXTASKS_MCP_BIN = '/Applications/CXTasks.app/Contents/MacOS/cxtasks-mcp';
const TIMEOUT_MS = 20_000;

export interface CxTaskInput {
  title: string;
  body?: string;
  /** 0 (most urgent) to 3. */
  priority?: number;
  /** ISO-8601 UTC with a trailing Z. */
  dueAt?: string;
  tags?: string[];
  /** An existing absolute directory; CXTasks refuses the call otherwise. */
  repoPath?: string;
}

export interface FiledTask {
  /** The T-number, e.g. "T232". */
  ref: string;
  id: string;
}

export type TaskFiler = (task: CxTaskInput) => Promise<FiledTask>;

/** The arguments file_task gets: only fields it knows, `why` always "chris-asked". */
export function fileTaskArgs(task: CxTaskInput): Record<string, unknown> {
  const args: Record<string, unknown> = { title: task.title, why: 'chris-asked' };
  if (task.body) args.body = task.body;
  if (typeof task.priority === 'number') args.priority = task.priority;
  if (task.dueAt) args.due_at = task.dueAt;
  if (task.tags?.length) args.tags = task.tags;
  if (task.repoPath && existsSync(task.repoPath)) args.repo_path = task.repoPath;
  return args;
}

/** "T232" and the UUID out of file_task's printout ("ref: T232", "id: …"). */
export function parseFiled(text: string): FiledTask | null {
  const ref = /^\s*ref:\s+(T\d+)\s*$/m.exec(text)?.[1];
  const id = /^\s*id:\s+([0-9a-f-]{36})\s*$/m.exec(text)?.[1];
  return ref && id ? { ref, id } : null;
}

/**
 * A due date the user picked (YYYY-MM-DD) as 17:00 local that day, in UTC.
 * Null for anything that is not a real date.
 */
export function dueDateToIso(date: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 17, 0, 0, 0);
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d.toISOString();
}

const installed = () => process.env.COPILOT_CXTASKS_MCP_BIN || CXTASKS_MCP_BIN;

/** The task whose notes carry this marker, if CXTasks has one. */
export type TaskFinder = (marker: string) => Promise<FiledTask | null>;

/** The first hit of search_tasks' printout: "- [T232] Title — [todo]", then "  id: …". */
export function parseFound(text: string): FiledTask | null {
  const m = /^- \[(T\d+)\] .*\n\s+id: ([0-9a-f-]{36})\s*$/m.exec(text);
  return m ? { ref: m[1]!, id: m[2]! } : null;
}

export function cxtasksFinder(bin: string = installed()): TaskFinder {
  return async (marker) => parseFound(await localTool(bin, 'search_tasks', { query: marker, limit: 1 }, 10_000));
}

export function cxtasksFiler(bin: string = installed()): TaskFiler {
  return (task) => fileViaMcp(bin, fileTaskArgs(task));
}

export async function fileViaMcp(bin: string, args: Record<string, unknown>, timeoutMs = TIMEOUT_MS): Promise<FiledTask> {
  const filed = parseFiled(await localTool(bin, 'file_task', args, timeoutMs));
  if (!filed) throw new Error('CXTasks filed nothing it could name.');
  return filed;
}
