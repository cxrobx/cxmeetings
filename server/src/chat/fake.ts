import { homedir, userInfo } from 'node:os';
import { resolve } from 'node:path';
import type { ChatAnswerer } from './service.js';
import type { TaskFiler } from '../cxtasks/client.js';

/**
 * Scripted chat answerer for server/e2e/: spends nothing and names the meeting it was handed.
 * On abort it resolves quietly with what it streamed, like the openai SDK (gotcha #29), so the
 * Stop test fails if the service stops checking the signal.
 */

/** A question containing this streams slowly enough to press Stop mid-answer. */
export const FAKE_CHAT_SLOW_MARKER = '[slow]';

/** A question containing this comes back with a task draft. */
export const FAKE_CHAT_TASK_MARKER = '[task]';

const FAST_STEP_MS = 30;
const SLOW_STEP_MS = 150;

/**
 * COPILOT_E2E_FAKE_CHAT=1 is honoured only when HOME is not the user's real
 * home. `userInfo().homedir` reads the password database, so an inherited or
 * forgotten flag can never swap the real app's chat for this one.
 */
export function e2eFakeChatEnabled(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  realHome: string = userInfo().homedir,
): boolean {
  return env.COPILOT_E2E_FAKE_CHAT === '1' && resolve(home) !== resolve(realHome);
}

export function fakeChatAnswerer(): ChatAnswerer {
  return async (req) => {
    const title = /^Title: (.*)$/m.exec(req.system)?.[1]?.trim() || '(no title)';
    const slow = req.user.includes(FAKE_CHAT_SLOW_MARKER);
    const reply = slow
      ? `Fake answer about "${title}". ` + 'This answer streams slowly so it can be stopped. '.repeat(12)
      : `Fake answer about "${title}". The meeting reached the chat.`;
    const words = reply.match(/\S+\s*/g) ?? [];
    let text = '';
    for (const word of words) {
      await sleep(slow ? SLOW_STEP_MS : FAST_STEP_MS, req.signal);
      if (req.signal.aborted) break;
      text += word;
      req.onDelta(word);
    }
    // A question asking for a task drafts one, as the real chat's draft_task call would.
    const taskDrafts = req.user.includes(FAKE_CHAT_TASK_MARKER)
      ? [{ title: 'Send Rory the Q4 deck', notes: 'Rory asked for the deck before the board meeting.', priority: 2, due: null, people: ['Rory'] }]
      : undefined;
    return { text, sources: [], via: 'e2e-fake', taskDrafts };
  };
}

/** Files nothing: each task gets the next made-up T-number. */
export function fakeTaskFiler(): TaskFiler {
  let n = 9000;
  return async () => {
    n += 1;
    return { ref: `T${n}`, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` };
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) return done();
    const onAbort = () => { clearTimeout(timer); done(); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); done(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
