import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fake OpenAI client that fails or answers on demand, and counts its calls.
const fake = vi.hoisted(() => ({ calls: 0, error: null as unknown }));
vi.mock('openai', () => ({
  default: class {
    responses = {
      create: async () => {
        fake.calls += 1;
        if (fake.error) throw fake.error;
        return { output_text: '{"ok":true}', usage: { input_tokens: 1, output_tokens: 1 } };
      },
    };
  },
}));
// The subscription CLI, so no test ever spawns `claude`.
const cli = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../claude-cli.js', () => ({
  claudeChat: async () => {
    cli.calls += 1;
    return '{"ok":true}';
  },
}));

const { isOpenAiApiAvailable, openaiStructuredJson } = await import('../api/openai.js');
const quota = await import('../api/openai-quota.js');
const { runLiveJson } = await import('../intelligence/live-json.js');
const { decisionsMomentGate } = await import('../intelligence/moment-gate.js');
const { resetLlmBudget } = await import('../api/budget.js');

// The real refusal, as the SDK raised it on 2026-12-04.
function spendLimitError(): Error {
  return Object.assign(
    new Error('429 Your project has reached its configured enforced spend limit. Update your limit at https://platform.openai.com/settings/proj_x/limits.'),
    { status: 429, code: 'insufficient_quota', type: 'insufficient_quota' },
  );
}
const SCHEMA = { name: 't', schema: { type: 'object' } };
const liveRequest = { prompt: 'p', systemPrompt: 's', schema: SCHEMA, openAiModel: 'gpt-6-luna', label: 'test', providerTimeoutMs: 1_000, totalTimeoutMs: 5_000 };

describe('OpenAI spend limit', () => {
  const states: string[] = [];
  const saved = { ...process.env };

  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'test';
    delete process.env.COPILOT_DISABLE_PAID_API;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.COPILOT_OPENAI_QUOTA_RETRY_MS;
    fake.calls = 0;
    fake.error = null;
    cli.calls = 0;
    states.length = 0;
    resetLlmBudget();
    quota.resetOpenAiQuota();
    quota.setOpenAiQuotaHandler((s) => states.push(s));
  });
  afterEach(() => {
    quota.setOpenAiQuotaHandler(null);
    quota.resetOpenAiQuota();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.env = { ...saved };
  });

  it('tells a spent limit from a rate limit', () => {
    expect(quota.isOpenAiQuotaError(spendLimitError())).toBe(true);
    expect(quota.isOpenAiQuotaError(new Error('Decisions HTTP 429: {"error":{"message":"Your project has reached its configured enforced spend limit.'))).toBe(true);
    expect(quota.isOpenAiQuotaError(Object.assign(new Error('You exceeded your current quota, please check your plan and billing details.'), { status: 429 }))).toBe(true);
    expect(quota.isOpenAiQuotaError(Object.assign(new Error('429 Rate limit reached for gpt-6-luna in organization org-x on requests per min.'), { status: 429, code: 'rate_limit_exceeded' }))).toBe(false);
    expect(quota.isOpenAiQuotaError(new Error('Request timed out.'))).toBe(false);
    expect(quota.isOpenAiQuotaError(null)).toBe(false);
  });

  it('one refusal takes OpenAI out for every lane, and the subscription answers', async () => {
    fake.error = spendLimitError();
    const first = await runLiveJson(liveRequest);
    expect(first.provider).toBe('claude-cli');
    expect(fake.calls).toBe(1);
    expect(isOpenAiApiAvailable()).toBe(false);

    // Ten more calls across the meeting: none reaches OpenAI.
    for (let i = 0; i < 10; i += 1) {
      expect((await runLiveJson(liveRequest)).provider).toBe('claude-cli');
    }
    expect(fake.calls).toBe(1);
    expect(cli.calls).toBe(11);
    expect(states).toEqual(['blocked']);
  });

  it('a rate limit or a timeout does not take OpenAI out', async () => {
    fake.error = Object.assign(new Error('429 Rate limit reached'), { status: 429, code: 'rate_limit_exceeded' });
    await runLiveJson(liveRequest);
    await runLiveJson(liveRequest);
    expect(fake.calls).toBe(2);
    expect(isOpenAiApiAvailable()).toBe(true);
    expect(states).toEqual([]);
  });

  it('probes again after the wait, says so once per outage, and comes back when OpenAI answers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T15:31:36Z'));
    fake.error = spendLimitError();
    await runLiveJson(liveRequest);
    expect(isOpenAiApiAvailable()).toBe(false);

    vi.setSystemTime(new Date('2026-12-04T15:36:35Z'));
    expect(isOpenAiApiAvailable()).toBe(false);
    vi.setSystemTime(new Date('2026-12-04T15:36:37Z'));
    expect(isOpenAiApiAvailable()).toBe(true);

    // Still refused: one probe, blocked again, no second announcement.
    await runLiveJson(liveRequest);
    expect(fake.calls).toBe(2);
    expect(isOpenAiApiAvailable()).toBe(false);
    expect(states).toEqual(['blocked']);

    // The limit was raised: the next probe answers and OpenAI is back.
    vi.setSystemTime(new Date('2026-12-04T15:41:40Z'));
    fake.error = null;
    expect((await runLiveJson(liveRequest)).provider).toBe('openai');
    expect(isOpenAiApiAvailable()).toBe(true);
    expect(states).toEqual(['blocked', 'restored']);
  });

  it('a new meeting probes straight away', async () => {
    fake.error = spendLimitError();
    await expect(openaiStructuredJson('p', 's', SCHEMA)).rejects.toThrow(/spend limit/);
    expect(isOpenAiApiAvailable()).toBe(false);
    quota.resetOpenAiQuota();
    expect(isOpenAiApiAvailable()).toBe(true);
  });

  it('the Decisions gate reports a spent limit too, then stops calling', async () => {
    process.env.COPILOT_GATE_PROVIDER = 'decisions';
    let fetches = 0;
    vi.stubGlobal('fetch', async () => {
      fetches += 1;
      return new Response('{"error":{"message":"Your project has reached its configured enforced spend limit.","type":"insufficient_quota"}}', { status: 429 });
    });
    const tail = 'Can you commit to shipping the pilot by the end of March?';
    const open = await decisionsMomentGate(tail);
    expect(open.open).toBe(true);
    expect(isOpenAiApiAvailable()).toBe(false);
    const again = await decisionsMomentGate(tail);
    expect(again).toMatchObject({ open: true, reason: 'unavailable' });
    expect(fetches).toBe(1);
    expect(states).toEqual(['blocked']);
  });
});
