import { describe, it, expect } from 'vitest';
import {
  END_OF_MEETING_SUMMARY_DESCRIPTION,
  cardText,
  hideSupersededRollingSummaries,
  meetingNotes,
} from '../present/replay-actions.js';

const rolling = (id: string) => ({
  id,
  type: 'summary',
  state: 'completed',
  description: 'Auto-updating meeting summary (refreshes every 2 min)',
  params: JSON.stringify({ scope: 'full', _rolling: true }),
});
const final = (id: string, state = 'completed') => ({
  id,
  type: 'summary',
  state,
  description: END_OF_MEETING_SUMMARY_DESCRIPTION,
  params: JSON.stringify({ scope: 'full' }),
});
const research = (id: string) => ({
  id,
  type: 'research',
  state: 'completed',
  description: 'Look something up',
  params: JSON.stringify({ query: 'x' }),
});
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

describe('hideSupersededRollingSummaries', () => {
  it('hides the rolling summary once the end-of-meeting summary completed', () => {
    expect(ids(hideSupersededRollingSummaries([research('r'), rolling('live'), final('end'), research('r2')])))
      .toEqual(['r', 'end', 'r2']);
  });

  it('hides a rolling card a late refresh created after the final one', () => {
    // Sessions from July hold a second rolling row stamped after the final summary.
    expect(ids(hideSupersededRollingSummaries([rolling('live'), final('end'), rolling('late')])))
      .toEqual(['end']);
  });

  it('keeps the rolling summary when the final one failed or never ran', () => {
    expect(ids(hideSupersededRollingSummaries([rolling('live'), final('end', 'failed')])))
      .toEqual(['live', 'end']);
    expect(ids(hideSupersededRollingSummaries([rolling('live')]))).toEqual(['live']);
  });

  it('keeps the rolling summary when the final one only holds a limit message or gave up', () => {
    const limit = { success: true, artifacts: [{ type: 'markdown', content: "You've hit your session limit · resets 3:20pm" }] };
    const notice = { success: true, summary: 'Meeting notes generated', artifacts: [{ type: 'markdown', content: ' ' }] };
    for (const result of [limit, notice, null, { success: false }])
      expect(ids(hideSupersededRollingSummaries([rolling('live'), { ...final('end'), result: JSON.stringify(result) }]))).toEqual(['live']);
    expect(ids(hideSupersededRollingSummaries([{ ...final('end'), result: JSON.stringify(limit) }]))).toEqual(['end']);
    const good = { success: true, artifacts: [{ type: 'markdown', content: '# Notes' }] };
    expect(ids(hideSupersededRollingSummaries([rolling('live'), { ...final('end'), result: JSON.stringify(good) }]))).toEqual(['end']);
  });

  it('reads a card the same way everywhere, and finds the notes among its summaries', () => {
    const page = (content: string) => JSON.stringify({ success: true, summary: 'Ready', artifacts: [{ type: 'markdown', content }] });
    expect(cardText('research', { summary: 'Two days.' })).toBe('Two days.');
    expect(cardText('review', { summary: 'Self-review ready' })).toBe('');
    expect(cardText('review', JSON.parse(page('> _First tracked meeting._\n\n')))).toBe('');
    const asked = { ...final('asked'), description: 'Only the budget', result: page('# Budget') };
    const live = { ...rolling('live'), result: page('# Draft') };
    const end = { ...final('end'), result: page('# Notes') };
    expect(meetingNotes([live, end, asked])?.id).toBe('end');
    expect(meetingNotes([live, asked])?.id).toBe('live');
    expect(meetingNotes([asked])?.id).toBe('asked');
  });

  it('a summary asked for mid-meeting does not supersede the rolling one', () => {
    const asked = { ...final('asked'), description: 'Generate a concise recap of the playbook' };
    expect(ids(hideSupersededRollingSummaries([rolling('live'), asked]))).toEqual(['live', 'asked']);
  });

  it('survives missing or malformed params', () => {
    const odd = [{ ...rolling('a'), params: null }, { ...rolling('b'), params: '{not json' }, final('end')];
    expect(ids(hideSupersededRollingSummaries(odd))).toEqual(['a', 'b', 'end']);
  });
});
