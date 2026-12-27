import { vaultHistory } from '../duo/vault.js';
import { sessionsRoot, duoHost } from '../session/root.js';
import Database from 'better-sqlite3';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { readdir, readFile, lstat } from 'node:fs/promises';
import { readTaskDrafts } from '../chat/tasks.js';
import { readBoard, type Meeting } from '../session/follow-up.js';
import { isSessionId } from '../session/ids.js';
import { defaultCxmailDbPath } from '../calendar/cxmail.js';
import { getVaultProfile } from '../workers/vaultProfile.js';
import { DEFAULT_SELF_NAMES } from './gather.js';
import { overlap } from '../intelligence/commitments.js';

export type Reference = {
  source: string;
  title: string;
  detail: string;
  quote: string;
  link?: string;
  topic?: string;
};
const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@.]+/gu, ' ')
    .trim();
const generic =
  /^(?:a|an|and|the|meeting|meetings|update|weekly|review|catch|sync|monthly|check|team|call|with|zoom|project|discussion|work|planning|standup|status|intro|follow|session|agenda|notes|kickoff|client|demo|progress|recurring|internal|every|friday|monday|tuesday|wednesday|thursday|biweekly|daily|group|business|quarterly|next|steps|initial|meeting|google|teams|consultation|chat|[0-9]+)$/;
function people(raw: string) {
  const self = getVaultProfile().selfNames;
  return (raw ?? '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/[,;\n/&]|\band\b/i)
    .map(clean)
    .filter((n) => n.length >= 3 && !generic.test(n) && !self.has(n) && !DEFAULT_SELF_NAMES.includes(n));
}
const includes = (s: string, needle: string) => (' ' + clean(s) + ' ').includes(' ' + needle + ' ');
/** Never join two clients on a first name or generic meeting title alone. */
export function related(now: Meeting, title: string, roster: string): boolean {
  const names = people(now.attendees);
  const matched = names.filter((n) => includes(roster || '', n));
  if (matched.some((n) => n.includes(' ') || n.includes('@')) || new Set(matched).size >= 2) return true;
  const distinctive = clean(now.title || '')
    .split(' ')
    .filter(
      (w) =>
        w.length >= 4 &&
        !generic.test(w) &&
        !names.some((n) => includes(n, w)) &&
        !DEFAULT_SELF_NAMES.includes(w) &&
        includes(title, w),
    );
  return !!matched.length && distinctive.length > 0;
}
async function listing(root: string) {
  try {
    return (await readdir(root, { withFileTypes: true }))
      .filter((e) => !e.isSymbolicLink())
      .map((e) => e.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}
async function small(path: string, limit = 1_000_000) {
  try {
    const st = await lstat(path);
    if (st.isFile() && st.size <= limit) return await readFile(path, 'utf8');
  } catch {
    /* optional source */
  }
  return '';
}
const anchor =
  /\b(?:I['’]ll|I will|we['’]ll|agreed|decided|approved|asked|concern|blocker|pricing|budget|deadline|follow up|proposal|commitment)\b/i;
const stamp = (at: number) =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export async function history(meeting: Meeting, topics: string[], home = homedir()): Promise<Reference[]> {
  const out: Reference[] = [];
  if (!people(meeting.attendees).length) return out;
  const recorder = getVaultProfile().recorderDir ?? join(home, 'Documents', 'CXNotesRecordings');
  const recordings = join(recorder, 'recordings');
  const recorded: Reference[] = [];
  const exported = new Set<string>();
  const recent = topics.slice(-12);
  const rank = (s: string) => Math.max(0, ...recent.map((t) => overlap(s, t)));
  for (const name of (duoHost ? [] : await listing(recordings)).filter((n) => /^[\d_-]+_session$/.test(n)).slice(0, 120)) {
    if (recorded.length >= 20) break;
    try {
      const m = JSON.parse(await small(join(recordings, name, 'manifest.json'), 3_000_000));
      const c = m.meetingContext,
        end = new Date(m.endTime).getTime();
      if (!m.endTime || !(end < meeting.startedAt) || !related(meeting, c.title || '', c.participants || ''))
        continue;
      // A companion Mac may use a different vault path. Match only the file
      // name inside our own Meetings tree, never follow a manifest path.
      const note = m.processing?.obsidianExport;
      if (typeof note === 'string' && note.endsWith('.md')) exported.add(basename(note, '.md'));
      if (!(await lstat(join(recorder, 'processed', name))).isDirectory()) continue;
      const raw = await small(join(recorder, 'processed', name, 'merged_transcript.txt'));
      const lines = raw
        .split('\n')
        .filter((s) => /^\[\d+:/.test(s) && anchor.test(s) && s.length < 800)
        .map((s) => ({ s, score: rank(s) }))
        .reverse()
        .sort((a, b) => b.score - a.score);
      const hit = lines[0];
      if (hit)
        recorded.push({
          source: 'CXNotes',
          title: c.title || 'Prior conversation',
          detail: stamp(end),
          quote: hit.s.slice(0, 450),
          topic: hit.score >= 2 ? recent.find((t) => overlap(hit.s, t) === hit.score) : undefined,
        });
    } catch {
      /* incomplete or unavailable recording */
    }
  }
  // A repeated topic is only a pointer back to the words in earlier calls.
  // Never interpret a previous mention as proof an issue is still open.
  recorded.sort((a, b) => rank(b.quote) - rank(a.quote));
  out.push(...recorded.slice(0, 5));
  const sessions = sessionsRoot(home);
  const previous: (Reference & { at: number })[] = [];
  const linked = new Map<string, Reference>();
  for (const id of (await listing(sessions)).filter(isSessionId).slice(0, 100)) {
    try {
      const db = new Database(join(sessions, id, 'session.db'), { readonly: true, timeout: 50 });
      try {
        const m = db.prepare('SELECT title,attendees,startedAt,endedAt FROM session LIMIT 1').get() as Meeting & {
          endedAt: number;
        };
        if (!m.endedAt || m.endedAt >= meeting.startedAt || !related(meeting, m.title, m.attendees)) continue;
        const { items, saved } = readBoard(db);
        const drafts = readTaskDrafts(join(sessions, id, 'session.db'));
        for (const i of items.filter((i) => !i.hidden && !i.resolved && i.kind === 'commitment').slice(-3)) {
          const ref = {
            at: m.startedAt,
            source: 'CXMeetings',
            title: i.text,
            detail: stamp(m.startedAt) + ' · ' + (i.owner || 'Owner unclear') + ' · ' + (i.due || 'No date'),
            quote: i.evidence.at(-1)!.quote,
            link: '/present?session=' + id + '&segment=' + encodeURIComponent(i.evidence.at(-1)!.id),
          };
          previous.push(ref);
          const taskId = drafts.find((d) => d.id === saved.drafts[i.id])?.taskId;
          if (taskId) linked.set(taskId, ref);
        }
      } finally {
        db.close();
      }
    } catch {
      /* optional source */
    }
  }

  const names = people(meeting.attendees).filter((n) => n.includes(' ') || n.includes('@'));
  const matches = (s: string) => names.some((n) => includes(s, n)) || related(meeting, s, s);
  out.push(...(duoHost
    ? await vaultHistory(meeting)
    : await readNoteHistory(meeting, join(home, 'Documents', 'CX', 'Meetings'), exported)));
  try {
    const db = new Database(join(home, 'Library/Application Support/com.cxtasks.app/cxtasks.db'), {
      readonly: true,
      timeout: 75,
    });
    try {
      const rows = db
        .prepare(
          'SELECT id,title,status,due_at FROM tasks WHERE deleted_at IS NULL AND (archived_at IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY (id IN (SELECT value FROM json_each(?))) DESC,updated_at DESC LIMIT 500',
        )
        .all(JSON.stringify([...linked.keys()]), JSON.stringify([...linked.keys()])) as {
        id: string;
        title: string;
        status: string;
        due_at: string;
      }[];
      for (const task of rows) {
        const ref = linked.get(task.id);
        if (ref) ref.detail += ' · CXTasks ' + task.status.replace(/_/g, ' ');
      }
      for (const r of rows.filter((r) => linked.has(r.id) || matches(r.title)).slice(0, 5)) {
        out.push({
          source: 'CXTasks',
          title: r.title,
          detail: 'Current task status',
          quote: [r.status.replace(/_/g, ' '), r.due_at].filter(Boolean).join(' · '),
          link: 'cxtasks://task/' + encodeURIComponent(r.id),
        });
      }
    } finally {
      db.close();
    }
  } catch {
    /* no local task database */
  }
  if (names.length && home === homedir()) {
    try {
      const db = new Database(defaultCxmailDbPath(), { readonly: true, timeout: 75 });
      try {
        const rows = db
          .prepare(
            `SELECT from_name,from_email,date,subject,snippet FROM messages
          WHERE folder_name NOT LIKE '%Trash%' AND folder_name NOT LIKE '%Spam%' AND folder_name NOT LIKE '%Draft%'
          AND (lower(from_name) IN (SELECT value FROM json_each(?)) OR lower(from_email) IN (SELECT value FROM json_each(?)))
          ORDER BY date DESC LIMIT 4`,
          )
          .all(JSON.stringify(names), JSON.stringify(names)) as Record<string, string>[];
        for (const r of rows)
          out.push({
            source: 'CXMail',
            title: r.subject || 'Email',
            detail: [r.from_name, r.date].join(' · '),
            quote: (r.snippet || '').slice(0, 320),
          });
      } finally {
        db.close();
      }
    } catch {
      /* no local mail database */
    }
  }
  const carry = previous
    .filter((r) => !r.detail.endsWith(' · CXTasks done'))
    .sort((a, b) => rank(b.title) - rank(a.title) || b.at - a.at);
  return [...carry.slice(0, 5), ...out];
}

// Only the markdown excerpt search is shared with the restricted Duo helper.
// Mail, tasks, session databases and recorder transcripts stay outside it.
export async function readNoteHistory(
  meeting: Meeting, notes: string, exported = new Set<string>(),
): Promise<Reference[]> {
  const out: Reference[] = [];
  if (!people(meeting.attendees).length) return out;
  const names = people(meeting.attendees).filter((n) => n.includes(' ') || n.includes('@'));
  const matches = (s: string) => names.some((n) => includes(s, n)) || related(meeting, s, s);
  // CXNotes sorts notes into client folders. A filename with only a
  // first name needs corroboration in the participants section.
  const noteFiles: { path: string; file: string; at: number }[] = [];
  async function scan(folder: string, depth: number) {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const path = join(folder, e.name);
      if (depth && e.isDirectory()) await scan(path, depth - 1);
      if (!e.isFile() || !e.name.endsWith('.md')) continue;
      const file = e.name.slice(0, -3);
      if (!exported.has(file) && !matches(file) && !names.some((n) => includes(file, n.split(' ')[0]!))) continue;
      const st = await lstat(path).catch(() => null);
      if (st && st.mtimeMs < meeting.startedAt) noteFiles.push({ path, file, at: st.mtimeMs });
    }
  }
  await scan(notes, 2);
  let used = 0;
  for (const { path, file, at } of noteFiles.sort((a, b) => b.at - a.at).slice(0, 24)) {
    const body = await small(path);
    const participants =
      body
        .split(/^## Participants[ \t]*$/im)[1]
        ?.trim()
        .split(/\n#|\n\n/)[0] || '';
    if (!exported.has(file) && !matches(file) && !related(meeting, file, participants)) continue;
    const line = body.split('\n').find((l) => anchor.test(l) && !/^#/.test(l) && l.length < 380);
    if (line) {
      out.push({ source: 'Onyx', title: file, detail: 'Updated ' + stamp(at), quote: line });
      if (++used >= 3) break;
    }
  }
  return out;
}
