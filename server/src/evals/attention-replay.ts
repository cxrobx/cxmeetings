/** Local, content-free replay. Compares the saved final quote to the transcript
 * available when the card was created. Live routing has the triage quote too.
 * No model calls or writes to the session or its companion recordings. */
import Database from 'better-sqlite3';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AttentionPolicy } from '../intelligence/attention.js';
import { track, quickRead, type Turn } from '../intelligence/commitments.js';
import { isSessionId } from '../session/ids.js';
import { getVaultProfile } from '../workers/vaultProfile.js';

const since = process.argv[2] ? Date.parse(process.argv[2]) : 0;
if (!Number.isFinite(since)) throw new Error('Use an ISO date, e.g. npm run eval:attention -- 2026-10-01');
const sessions = join(homedir(), '.meeting-copilot', 'sessions');
const notes = join(
  getVaultProfile().recorderDir ?? join(homedir(), 'Documents', 'CXNotesRecordings'),
  'processed',
);
const counts = {
  meetings: 0,
  suggestions: 0,
  approved: 0,
  approvedInline: 0,
  urgent: 0,
  suggested: 0,
  ambient: 0,
  skipped: 0,
};
const interactions: Record<string, number> = {};
const times: number[] = [];
if (existsSync(sessions))
  for (const id of readdirSync(sessions).filter(isSessionId)) {
    const dir = join(sessions, id);
    let db: Database.Database | undefined;
    try {
      db = new Database(join(dir, 'session.db'), { readonly: true });
      if (
        !db
          .prepare(
            'SELECT 1 FROM session WHERE startedAt>=? AND endedAt-startedAt>=600000 AND (SELECT sum(wordCount) FROM transcript)>=1000',
          )
          .get(since)
      )
        continue;
      const ids = new Set<string>();
      for (const line of readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n')) {
        if (!line) continue;
        const e = JSON.parse(line);
        if (e.event === 'action.suggested' && !e.source) ids.add(e.actionId);
        if (
          e.event === 'ui.interaction' &&
          /^(ambient|suggested|urgent|result|pulse|coach|reference|follow-up)$/.test(e.surface) &&
          /^(seen|open|copy|attach|approve|dismiss|later|source|review|draft|resolve|history)$/.test(e.verb)
        ) {
          const key = e.surface + '.' + e.verb;
          interactions[key] = (interactions[key] ?? 0) + 1;
        }
      }
      counts.meetings++;
      const policy = new AttentionPolicy();
      const turns = db
        .prepare('SELECT id,source,text,timestamp FROM transcript WHERE redacted=0 ORDER BY timestamp')
        .all() as Turn[];
      const rows = db
        .prepare('SELECT id,type,triggerQuote,approvedAt,createdAt FROM action ORDER BY createdAt')
        .all() as {
        id: string;
        type: string;
        triggerQuote: string;
        approvedAt: number | null;
        createdAt: number;
      }[];
      for (const r of rows.filter((r) => ids.has(r.id))) {
        const { level } = policy.classify(
          r.type,
          r.triggerQuote,
          turns.filter((t) => t.timestamp <= r.createdAt),
          r.createdAt,
        );
        counts.suggestions++;
        counts[level]++;
        if (r.approvedAt) {
          counts.approved++;
          if (level !== 'ambient') counts.approvedInline++;
        }
      }
    } catch {
      counts.skipped++;
    } finally {
      db?.close();
    }
  }
let turnCount = 0;
if (existsSync(notes))
  for (const dir of readdirSync(notes)) {
    const file = join(notes, dir, 'merged_transcript.txt');
    if (!existsSync(file)) continue;
    const turns: Turn[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\[([\d:]+) - [\d:]+\] ([^:]+): (.*)$/.exec(line);
      if (m)
        turns.push({
          id: String(turns.length),
          timestamp: m[1].split(':').reduce((v, n) => v * 60 + Number(n), 0) * 1000,
          source: /^(?:you|mic)$/i.test(m[2]) ? 'mic' : 'meeting',
          text: m[3],
        });
    }
    if (!turns.length) continue;
    turnCount += turns.length;
    const start = performance.now();
    quickRead(track(turns), true, turns.at(-1)!.timestamp);
    times.push(performance.now() - start);
  }
times.sort((a, b) => a - b);
console.log(
  JSON.stringify(
    {
      counts,
      interactions,
      localExtraction: {
        transcripts: times.length,
        turns: turnCount,
        p95Ms: times.length ? Number(times[Math.ceil(times.length * 0.95) - 1].toFixed(1)) : null,
      },
    },
    null,
    2,
  ),
);
