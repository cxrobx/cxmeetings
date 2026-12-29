import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { getUpcomingMeetings } from '../dist/calendar/cxmail.js';
import { listStagedPreps } from '../dist/prep/staged.js';

const DAY = 86400000;
const RECENT = 30 * DAY;
const PER_MEETING = 4;

// Only the notes' own "Action Items" list, and only what the notes assign to
// the owner. The live tracker's items are raw speech and mostly other people's.
export function promises(markdown, names) {
  const section = markdown.match(/^##+ *Action Items *\n([\s\S]*?)(?=^##? |$(?![\s\S]))/im)?.[1];
  if (!section) return [];
  const mine = new Set(['you', ...names.map((n) => n.toLowerCase())]);
  return section.split('\n').flatMap((line) => {
    const m = line.match(/^[-*] +\[ \] +\*\*([^*]{1,80}?):?\*\*:? *(.+)$/);
    if (!m) return [];
    const owners = m[1].replace(/:$/, '').toLowerCase().split(/\s*(?:\/|,|&|\band\b)\s*/);
    if (!owners.some((o) => mine.has(o.trim()))) return [];
    return [m[2].replace(/\*\*|`/g, '').trim().slice(0, 300)];
  });
}

export function home({ library, account, donePath, now = Date.now, upcoming = getUpcomingMeetings, staged = listStagedPreps }) {
  const names = [account.split('@')[0].split(/[._-]/)[0]];
  const cache = new Map();
  let done = {};
  try {
    if (existsSync(donePath)) done = JSON.parse(readFileSync(donePath, 'utf8'));
  } catch {
    done = {};
  }

  function open() {
    const cutoff = now() - RECENT;
    return library
      .list()
      .filter((m) => m.startedAt > cutoff && m.count > 5)
      .slice(0, 8)
      .flatMap((m) => {
        // The summary lands minutes after the call and can be re-run, so a
        // day-old meeting is read again and an older one is read once.
        let texts = cache.get(m.id);
        if (!texts) {
          const notes = library.get(m.id)?.cards.find((c) => c.type === 'summary');
          texts = notes ? promises(notes.body, names) : [];
          if (now() - (m.endedAt ?? now()) > DAY) cache.set(m.id, texts);
        }
        return texts.map((text) => ({
          id: createHash('sha256').update(m.id + '\n' + text).digest('hex').slice(0, 24),
          text,
          meeting: m.id,
          title: m.title,
          at: m.startedAt,
        }));
      })
      .filter((p) => !done[p.id])
      .filter((p, i, all) => all.filter((q, j) => j < i && q.meeting === p.meeting).length < PER_MEETING);
  }

  const safe = (read) => {
    try {
      return read();
    } catch {
      return [];
    }
  };
  return {
    read: () => ({
      upcoming: safe(() => upcoming({ windowMs: 36 * 3600000, limit: 8 })),
      preps: safe(() => staged().preps),
      promises: safe(open),
    }),
    // Marked on the mini, so the tick survives a reinstall. The notes and the
    // vault copy stay as written.
    mark(id, finished) {
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || typeof finished !== 'boolean') return false;
      const next = { ...done };
      if (finished) next[id] = now();
      else delete next[id];
      writeFileSync(donePath + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(donePath + '.tmp', donePath);
      done = next;
      return true;
    },
  };
}
