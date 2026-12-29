import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { getUpcomingMeetings } from '../dist/calendar/cxmail.js';
import { listStagedPreps } from '../dist/prep/staged.js';

const DAY = 86400000;
const RECENT = 30 * DAY;
const PER_MEETING = 4;
// Never half of an emoji: a lone surrogate is not valid text for the phone.
const clip = (text, max) => text.trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

// The notes' own "Action Items" list. The live tracker's items are raw speech.
export function steps(markdown, names) {
  const section = markdown.match(/^##+ *Action Items *\n([\s\S]*?)(?=^##? |$(?![\s\S]))/im)?.[1];
  if (!section) return [];
  const mine = new Set(['you', 'both', ...names.map((n) => n.toLowerCase())]);
  const found = [];
  for (const line of section.split('\n')) {
    // "Send Marsha these:" and then the list of what to send.
    const part = line.match(/^\s+[-*] +(?:\[[ xX]\] +)?(.+)$/);
    if (part && found.length) {
      found.at(-1).parts.push(clip(part[1].replace(/\*\*|`/g, ''), 200));
      continue;
    }
    const m = line.match(/^[-*] +\[([ xX])\] +(?:\*\*([^*]{1,80}?):?\*\*:? *)?(.+)$/);
    if (!m) continue;
    const owner = (m[2] ?? '').replace(/:$/, '').trim();
    const owners = owner.toLowerCase().split(/\s*(?:\/|,|&|\band\b)\s*/);
    found.push({
      text: clip(m[3].replace(/\*\*|`/g, ''), 300),
      owner,
      mine: owners.some((o) => mine.has(o.trim())),
      ticked: m[1] !== ' ',
      parts: [],
    });
  }
  return found;
}
const key = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 24);
// Two people can owe the same words. Then the owner is part of the id, so a
// tick stays with its person when the notes come back in another order.
function named(meeting, markdown, names) {
  const all = steps(markdown, names);
  const seen = new Map();
  return all.map((s) => {
    if (all.filter((o) => o.text === s.text).length === 1) return { ...s, id: key(meeting, s.text) };
    const who = s.text + '\n' + s.owner;
    const n = (seen.get(who) ?? 0) + 1;
    seen.set(who, n);
    return { ...s, id: key(meeting, s.text, s.owner, n) };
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

  // His own tick, either way, beats what the notes say.
  const finished = (s) => (Object.hasOwn(done, s.id) ? !!done[s.id] : s.ticked);

  function open() {
    const cutoff = now() - RECENT;
    return library
      .list()
      .filter((m) => m.startedAt > cutoff && m.count > 5)
      .slice(0, 8)
      .flatMap((m) => {
        // The summary lands minutes after the call and can be re-run, so a
        // day-old meeting is read again and an older one is read once.
        let mine = cache.get(m.id);
        if (!mine) {
          const notes = library.get(m.id)?.cards.find((c) => c.type === 'summary');
          mine = named(m.id, notes?.body ?? '', names).filter((s) => s.mine);
          if (now() - (m.endedAt ?? now()) > DAY) cache.set(m.id, mine);
        }
        return mine.filter((s) => !finished(s)).map(({ id, text }) => ({
          id,
          text,
          meeting: m.id,
          title: m.title,
          at: m.startedAt,
        }));
      })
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
    // Its notes were written again.
    forget: (id) => cache.delete(id),
    // Everyone's next steps from one meeting, for its own screen.
    steps: (meeting) =>
      named(meeting.id, meeting.cards.find((c) => c.type === 'summary')?.body ?? '', names).map(
        ({ ticked, ...s }) => ({ ...s, done: finished({ id: s.id, ticked }) }),
      ),
    // Marked on the mini, so the tick survives a reinstall. The notes and the
    // vault copy stay as written.
    mark(id, value) {
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || typeof value !== 'boolean') return false;
      const next = { ...done, [id]: value ? now() : 0 };
      writeFileSync(donePath + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(donePath + '.tmp', donePath);
      done = next;
      return true;
    },
  };
}
