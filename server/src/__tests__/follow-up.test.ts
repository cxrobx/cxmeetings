import { describe, it, expect, vi } from 'vitest';
import { AttentionPolicy } from '../intelligence/attention.js';
import { quickRead, track, type Turn } from '../intelligence/commitments.js';
import { interaction } from '../present/follow-up.js';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { _setVaultProfileForTests } from '../workers/vaultProfile.js';
import { history, related } from '../prep/history.js';
import { WorkerRegistry } from '../workers/registry.js';

const turn = (text: string, id = 'a', source = 'meeting'): Turn => ({ id, text, timestamp: 2000, source });
const ask = 'Can you check our pricing before we decide?';
describe('attention', () => {
  it('only interrupts with recent evidence, and has a shared cooldown for closing', () => {
    const p = new AttentionPolicy();
    expect(p.classify('research', ask, [turn('Different turn')], 3000).level).toBe('ambient');
    expect(p.classify('research', ask, [turn(ask)], 97_000).level).toBe('ambient');
    expect(p.classify('research', ask, [turn(ask), turn('Never mind, got it.')], 3000).level).toBe('ambient');
    expect(p.classify('research', ask, [turn(ask)], 3000)).toMatchObject({ level: 'urgent', segmentId: 'a' });
    expect(p.classify('research', ask, [turn(ask)], 4000).level).toBe('ambient');
    expect(p.notifyCloseOut(5000)).toBe(false);
    expect(p.notifyCloseOut(70000)).toBe(true);
    expect(p.notifyCloseOut(200000)).toBe(false);
  });
  it('rechecks a streaming card before notifying, including a late withdrawal', () => {
    const p = new AttentionPolicy();
    const initial = p.classify('research', ask, [turn(ask)], 3000);
    expect(p.settle(initial, [turn(ask)], 4000).level).toBe('urgent');
    expect(p.settle(initial, [turn(ask), turn('No need, we decided.', 'b')], 4000).level).toBe('ambient');
    expect(p.settle(initial, [turn(ask)], 50000).level).toBe('ambient');
    expect(p.settle({ ...initial, level: 'ambient' }, [turn(ask)], 4000).level).toBe('ambient');
  });
  it('keeps questions about a choice visible and requires a fresh mic question for unquoted research', () => {
    const text = 'Annual licenses or flexible seats?';
    const classify = (type: string, quote: string, source: string) =>
      new AttentionPolicy().classify(type, quote, [turn(text, 'a', source)], 3000).level;
    expect(classify('analysis', text, 'meeting')).toBe('suggested');
    expect(classify('fast-research', '', 'mic')).toBe('suggested');
    expect(classify('fast-research', '', 'meeting')).toBe('ambient');
  });
  it('uses inline and deferred tiers for the same request with different timing', () => {
    const p = new AttentionPolicy();
    const text = 'Could you compare the options?';
    expect(p.classify('analysis', text, [turn(text + ' No rush.')], 3000).level).toBe('ambient');
    expect(p.classify('analysis', text, [turn(text)], 3000).level).toBe('suggested');
  });
  it('defers on timeout without running work or leaking it into another meeting', async () => {
    vi.useFakeTimers();
    try {
      const r = new WorkerRegistry();
      r.setSuggestionTtl(100);
      const a = r.suggest({
        type: 'research',
        title: 'Check the price',
        description: '',
        triggerQuote: ask,
        estimatedDurationSec: 5,
        params: {},
      })!;
      a.attention = { level: 'urgent', why: 'Needs an answer' };
      await vi.advanceTimersByTimeAsync(101);
      expect(a.attention.level).toBe('ambient');
      expect(a.state).toBe('suggested');
      expect(a.approvedAt).toBeUndefined();
      await r.onMeetingEnd();
      expect(String(a.state)).toBe('expired');
      r.forgetFinished();
      expect(r.getAction(a.id)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
describe('follow-up', () => {
  it('does not assign a remote first person, vague speculation or redacted words', () => {
    const items = track([
      turn('I will send the proposal by Friday.'),
      turn('Maybe I will send the deck.', 'b'),
      { ...turn('We decided to use annual billing.', 'c'), redacted: true },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ owner: '', due: 'by Friday', text: 'Send the proposal' });
    expect(quickRead(items, true, 2400)).toContain('Who');
  });
  it('tracks a date correction then completion with a trace of all three turns', () => {
    const items = track([
      turn('I will send the pilot proposal by Friday.', 'a', 'mic'),
      turn('I will send the pilot proposal by Monday.', 'b', 'mic'),
      turn('I just sent the pilot proposal.', 'c', 'mic'),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ owner: 'You', due: 'by Monday', resolved: true });
    expect(items[0].evidence.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(quickRead(items, true, 3000)).toBe('');
  });
  it('accepts a grounded revision and rejects invented sources and owners', () => {
    const turns = [turn('Eli will review the proposal by Tuesday.'), turn('Actually make that Wednesday.', 'b')];
    const change = {
      kind: 'commitment' as const,
      text: 'Review the proposal',
      quote: 'Actually make that Wednesday.',
      owner: 'Jordan',
      due: 'Wednesday',
      replaces: 'a.0',
      resolved: false,
    };
    const items = track(turns, [change, { ...change, quote: 'Nothing like this was said.', resolved: true }]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ due: 'Wednesday', owner: 'Eli', resolved: false });
  });
  it('rejects ambiguous client matches and arbitrary telemetry', () => {
    const now = { title: 'Weekly meeting', attendees: 'Sam', startedAt: 5000, state: 'active' };
    expect(related(now, 'Weekly meeting', 'Sam')).toBe(false);
    expect(related({ ...now, attendees: 'Sam Green' }, 'Weekly meeting', 'Sam Green')).toBe(true);
    expect(interaction({ verb: 'copy', surface: 'result', id: 'not-an-id', text: 'private' })).toEqual({
      verb: 'copy',
      surface: 'result',
    });
    expect(interaction({ verb: 'private', surface: 'result' })).toBeNull();
  });
});

it('finds a repeated topic only in earlier matched recordings and checks the roster in nested notes', async () => {
  const scratch = '/Volumes/cxb/Offload/tmp';
  const home = mkdtempSync(join(existsSync(scratch) ? scratch : tmpdir(), 'meeting-history-'));
  _setVaultProfileForTests({});
  try {
    const root = join(home, 'Documents', 'CXNotesRecordings');
    for (let i = 1; i <= 4; i++) {
      const id = '2026-10-0' + i + '_12-00-00_session';
      const rec = join(root, 'recordings', id),
        proc = join(root, 'processed', id);
      mkdirSync(rec, { recursive: true });
      mkdirSync(proc, { recursive: true });
      writeFileSync(
        join(rec, 'manifest.json'),
        JSON.stringify({
          endTime: i === 4 ? Date.now() + 90000 : 1000 * i,
          processing: { obsidianExport: '/another/device/Project ' + i + '.md' },
          meetingContext: { title: 'Weekly meeting', participants: i === 3 ? 'Sam Gray' : 'Sam Green' },
        }),
      );
      writeFileSync(
        join(proc, 'merged_transcript.txt'),
        '[00:04 - 00:10] Client: We agreed on the expansion budget.\n[02:04 - 02:20] Client: I will confirm the deadline.',
      );
    }
    const vault = join(home, 'Documents', 'CX', 'Meetings', 'Client');
    mkdirSync(vault, { recursive: true });
    for (const last of ['Green', 'Gray']) {
      writeFileSync(
        join(vault, 'Sam ' + (last === 'Green' ? '01' : '02') + '.md'),
        '## Participants\n- Alex\n- Sam ' + last + '\n\n## Summary\nWe agreed to review ' + last + ' figures.',
      );
    }
    writeFileSync(join(vault, 'Project 1.md'), 'We agreed to schedule a review.');
    writeFileSync(join(vault, 'Project 3.md'), 'We agreed to unrelated work.');
    const topic = 'Confirm expansion budget';
    const refs = await history(
      { title: 'Review', attendees: 'Sam Green', startedAt: Date.now() + 5000, state: 'live' },
      [topic],
      home,
    );
    expect(refs.filter((r) => r.source === 'CXNotes').map((r) => r.topic)).toEqual([topic, topic]);
    expect(refs.filter((r) => r.source === 'Onyx').map((r) => r.quote).sort()).toEqual([
      'We agreed to review Green figures.',
      'We agreed to schedule a review.',
    ]);
  } finally {
    _setVaultProfileForTests(null);
    rmSync(home, { recursive: true, force: true });
  }
});
