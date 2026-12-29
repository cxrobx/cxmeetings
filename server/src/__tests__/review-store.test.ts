import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const home = process.env.HOME;
let dir = '';

afterEach(() => {
  process.env.HOME = home;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it('compares each review with the calls held before it, whenever it was written', async () => {
  dir = process.env.HOME = mkdtempSync(join(tmpdir(), 'reviews-'));
  vi.resetModules();
  const { appendReview, priorReviews, readReviews } = await import('../session/reviewStore.js');
  const day = (n: number) => Date.UTC(2026, 11, n);
  const review = (sessionId: string, held: number | undefined, clarity: number, date = '2026-12-29') =>
    appendReview({ date, startedAt: held, title: sessionId, sessionId, scores: { clarity, decisiveness: 3, concision: 3 }, goals: [] });
  const ids = (sessionId: string, held: number) => priorReviews(sessionId, held).map((r) => r.sessionId);
  review('older app', undefined, 4, '2026-12-19T15:00:00Z');
  review('tuesday', day(22), 2);
  review('wednesday', day(23), 3);
  // Monday's failed that day and was only written now.
  expect(ids('monday', day(21))).toEqual(['older app']);
  review('monday', day(21), 1);
  expect(ids('tuesday', day(22))).toEqual(['older app', 'monday']);
  review('tuesday', day(22), 5);
  expect(readReviews().map((r) => [r.sessionId, r.scores.clarity])).toEqual([
    ['older app', 4],
    ['monday', 1],
    ['tuesday', 5],
    ['wednesday', 3],
  ]);
});
