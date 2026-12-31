/**
 * Local project matching, deliberately no LLM: project names are literal strings that titles
 * usually contain, so token overlap works and the title, with client and attendee names, never
 * leaves the machine (see `~/Documents/CX/Resources/AI & Tooling/Jev.md`).
 * Genuinely ambiguous titles belong to the human.
 */
import type { ProjectInfo } from './index.js';

/**
 * Meeting vocabulary. These words say nothing about WHICH project a meeting is
 * about, and matching on them is actively wrong: "Globex Portal Meeting" scored
 * `meeting-copilot` at 0.5 before this list existed.
 */
const STOPWORDS = new Set([
  'meeting', 'meet', 'sync', 'syncup', 'call', 'chat', 'talk', 'catch', 'catchup',
  'standup', 'huddle', 'review', 'check', 'checkin', 'touchbase', 'touch', 'base',
  'weekly', 'daily', 'monthly', 'quarterly', 'biweekly',
  'with', 'and', 'the', 'for', 'about', 'on', 'in', 'at', 'to', 'of', 'a', 'an',
  'demo', 'intro', 'kickoff', 'kick', 'off', 'followup', 'follow', 'up', 'next',
  'session', 'discussion', 'convo', 'conversation', 'update', 'notes', 'agenda',
]);

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function squash(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export interface ProjectMatch {
  name: string;
  path: string;
  category: ProjectInfo['category'];
  /** 0..1. 1 means the project's own name appears in the text. */
  score: number;
}

/**
 * `minScore` 0.5: in real data correct matches score 1.0 and the ambiguous one 0.33. A wrong
 * pre-fill costs more than none, so the middle is left to the human.
 */
export function suggestProjects(
  text: string,
  projects: ProjectInfo[],
  options: { minScore?: number; limit?: number } = {},
): ProjectMatch[] {
  const minScore = options.minScore ?? 0.5;
  const limit = options.limit ?? 3;
  const raw = (text ?? '').trim();
  if (!raw) return [];

  const textTokens = new Set(tokens(raw).filter((t) => !STOPWORDS.has(t)));
  const textSquashed = squash(raw);
  if (textTokens.size === 0 && !textSquashed) return [];

  const matches: ProjectMatch[] = [];
  for (const project of projects) {
    const nameTokens = tokens(project.name).filter((t) => !STOPWORDS.has(t));
    if (nameTokens.length === 0) continue;

    // "AI Media" -> aimedia: the project name, separators removed, appearing in
    // the title with its separators removed too.
    const nameSquashed = squash(project.name);
    let score = 0;
    if (nameSquashed.length >= 3 && textSquashed.includes(nameSquashed)) {
      score = 1;
    } else {
      const hits = nameTokens.filter((t) => textTokens.has(t)).length;
      score = hits / nameTokens.length;
    }

    if (score >= minScore) {
      matches.push({ name: project.name, path: project.path, category: project.category, score });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/**
 * Filter for the autocomplete input itself — substring on the name, so typing
 * "meet" narrows to meeting-copilot. Empty query returns everything, which is
 * what keeps "browse the whole list" available.
 */
export function filterProjects(query: string, projects: ProjectInfo[]): ProjectInfo[] {
  const q = squash(query);
  if (!q) return projects;
  return projects.filter((p) => squash(p.name).includes(q));
}
