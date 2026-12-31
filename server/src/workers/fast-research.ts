import { claudeSuggest } from '../claude-cli.js';
import {
  isOpenAiApiAvailable,
  openaiFastResearchStream,
  type FastResearchSource,
} from '../api/openai.js';
import type { Worker, WorkerCapabilities, WorkerResult } from './types.js';
import { LLM_CONFIG, MODEL_CONFIG } from '../model-config.js';
import { checkAttributions, citationFooter, extractUrlSources } from './citations.js';

// Exported so `npm run eval:research` scores models against the exact shipped prompt.
// The second paragraph exists because Luna invented findings for a nonexistent study
// (`nonexistent-gartner-study`), and on a live call that gets repeated to a client.
// The third asks for inline links: the CLI path has no structured citations, so links are its only
// sources.
export const FAST_RESEARCH_SYSTEM = `You provide fast, factual answers during a live meeting. Be concise: 2-4 sentences, lead with the answer, add a one-line source or caveat only if essential. Markdown is fine but keep it tight. Prefer recent and authoritative sources.

Never credit a figure or finding to a named source (a study, report, firm, law or document) unless you actually found that source. If the question names one you cannot find, say so first, in the first sentence. Only then may you offer the closest thing you did find, and name where it really comes from.

Cite where each fact comes from as an inline markdown link to the page, e.g. ([ftc.gov](https://...)). Search when you are not certain, and whenever the answer could have changed recently.`;

/**
 * Low-latency factual answer mid-meeting: GPT-5.6 Luna via the OpenAI Responses API with
 * web_search, falling back to the Claude Haiku CLI without OPENAI_API_KEY.
 */
export class FastResearchWorker implements Worker {
  public readonly name = 'fast-research';
  public readonly capabilities: WorkerCapabilities = {
    network: 'web-search',
    filesystem: { read: [], write: [] },
    subprocess: false,
    // Generous safety cap (~15 min): jobs run until done or the user cancels.
    maxDurationMs: 900_000,
    maxMemoryMB: 100,
  };

  async execute(
    params: Record<string, any>,
    signal: AbortSignal,
  ): Promise<WorkerResult> {
    const query = params.query as string | undefined;
    const context = params.context as string | undefined;

    if (!query) {
      return {
        success: false,
        data: null,
        summary: 'No query provided for fast research',
        error: 'Missing required param: query',
      };
    }

    if (signal.aborted) {
      return {
        success: false,
        data: null,
        summary: 'Fast research cancelled before start',
        error: 'Aborted',
      };
    }

    const systemPrompt = FAST_RESEARCH_SYSTEM;

    const userContent = context
      ? `Question: ${query}\n\nMeeting context:\n${context}`
      : `Question: ${query}`;

    const onDelta = params._onDelta as ((text: string) => void) | undefined;

    try {
      let text: string;
      let sources: FastResearchSource[] = [];

      // `COPILOT_LIVE_LLM_MODE=cli` is the documented subscription-only switch;
      // this worker used to ignore it and bill OpenAI whenever a key was set.
      if (LLM_CONFIG.liveTransport !== 'cli' && isOpenAiApiAvailable()) {
        try {
          const result = await openaiFastResearchStream({
            systemPrompt,
            userContent,
            signal,
            onDelta,
          });
          text = result.text;
          sources = result.sources;
        } catch (apiErr) {
          // Preserve aborts — don't silently fall back after the user
          // cancelled. For any other failure (bad key, rate limit, network,
          // 5xx), fall through to the Claude CLI path so the action card
          // still renders something useful.
          if (signal.aborted) throw apiErr;
          const msg = apiErr instanceof Error ? apiErr.message : String(apiErr);
          if (msg === 'Aborted') throw apiErr;
          text = await claudeSuggest(
            userContent,
            systemPrompt,
            signal,
            ['WebSearch', 'WebFetch'],
            { onDelta, model: MODEL_CONFIG.haiku },
          );
          text = `_(OpenAI unavailable — fell back to Claude: ${msg})_\n\n${text}`;
        }
      } else {
        text = await claudeSuggest(
          userContent,
          systemPrompt,
          signal,
          ['WebSearch', 'WebFetch'],
          { onDelta, model: MODEL_CONFIG.haiku },
        );
      }

      if (signal.aborted) {
        return {
          success: false,
          data: null,
          summary: 'Fast research cancelled during execution',
          error: 'Aborted',
        };
      }

      // One output shape for every path; CLI sources come from links in its text. The attribution
      // check runs on the answer the user sees, whichever model wrote it (see citations.ts).
      const answer = text;
      if (sources.length === 0) sources = extractUrlSources(answer);
      const unverifiedAttributions = checkAttributions(answer, sources);
      text = `${answer}${citationFooter(sources, unverifiedAttributions)}`;

      return {
        success: true,
        data: { query, answer, findings: text, sources, unverifiedAttributions },
        summary: `Fast research completed for: ${query}`,
        artifacts: [
          {
            type: 'markdown',
            content: text,
            title: `Fast: ${query}`,
          },
        ],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        data: null,
        summary: `Fast research failed: ${message}`,
        error: message,
      };
    }
  }
}
