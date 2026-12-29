import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { claudeChat, claudeSuggest } from '../claude-cli.js';
import { IntelligenceEngine } from '../intelligence/index.js';

const path = process.env.PATH;
let dir = '';

afterEach(() => {
  process.env.PATH = path;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in `claude` that streams half a page, then ends the way `result` says. */
function claude(result: object, text = '## Half') {
  dir = mkdtempSync(join(tmpdir(), 'claude-'));
  const half = { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } };
  const lines = [...(text ? [half] : []), { type: 'result', ...result }].map((l) => JSON.stringify(l)).join('\n');
  writeFileSync(join(dir, 'claude'), `#!/bin/sh\ncat <<'END'\n${lines}\nEND\n`);
  chmodSync(join(dir, 'claude'), 0o755);
  process.env.PATH = `${dir}:${path}`;
}
const read = () => claudeSuggest('a meeting', 'notes', undefined, undefined, { cold: true });

it('never passes half an answer off as a whole one', async () => {
  claude({ subtype: 'error_during_execution', is_error: true });
  await expect(read()).rejects.toThrow('Claude stopped before it finished.');
});

it('fails with the words Claude ended on', async () => {
  claude({ subtype: 'success', is_error: true, result: "You've hit your session limit" });
  await expect(read()).rejects.toThrow("You've hit your session limit");
});

it('keeps what an agent found before it ran out of turns', async () => {
  claude({ subtype: 'error_max_turns', is_error: true, result: '' });
  expect(await read()).toBe('## Half');
});

it('holds a warm session to the same rule', async () => {
  claude({ subtype: 'error_during_execution', is_error: true, result: '' });
  await expect(claudeSuggest('a topic', 'analysis')).rejects.toThrow('Claude stopped before it finished.');
});

it('never hands a limit message to a caller that wanted JSON', async () => {
  claude({ subtype: 'success', is_error: true, result: "You've hit your session limit" }, '');
  await expect(claudeChat('a window', { systemPrompt: 'triage', allowedTools: ['Read'] })).rejects.toThrow('session limit');
});

it('takes a half-written suggestion back when Claude stops', async () => {
  claude({ subtype: 'error_during_execution', is_error: true, result: '' }, '{"type":"research","title":"Look up the venue"');
  const engine = new IntelligenceEngine();
  const seen: Array<{ title?: string; done: boolean; final: unknown }> = [];
  engine.onPartialSuggestion(({ partial, done, final }) => seen.push({ title: partial.title, done, final }));
  const suggest = (engine as unknown as { runSonnetSuggestion(...a: unknown[]): Promise<unknown> }).runSonnetSuggestion.bind(engine);
  const triage = { actionable: true, reason: 'asked', triggerQuote: 'which venue' };
  await expect(suggest('a window', triage, new AbortController().signal)).rejects.toThrow('Claude stopped');
  expect(seen[0]).toMatchObject({ title: 'Look up the venue', done: false });
  expect(seen.at(-1)).toMatchObject({ done: true, final: null });
});
