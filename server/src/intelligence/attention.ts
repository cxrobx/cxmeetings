import type { Turn } from './commitments.js';
export type Attention = { level: 'ambient' | 'suggested' | 'urgent'; why: string; segmentId?: string };

const normalize = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const explicit =
  /\b(?:can|could|would|will) you\b|\b(?:please|let['’]s) (?:look up|compare|find|check|show|build|draft|sketch)\b/;
const urgent =
  /\b(?:before (?:we (?:leave|go|decide|commit|sign|wrap)|the (?:call|meeting) ends)|right now|on this call|while we['’]re here|blocking (?:us|me)|can['’]t (?:decide|proceed|move forward) (?:until|without))\b/;
const defer =
  /\b(?:next week|after (?:the|this) (?:call|meeting)|later|no rush|offline|never mind|nevermind|already (?:done|answered|resolved)|no need)\b/;
const settled =
  /\b(?:never mind|nevermind|that answers|got (?:it|the answer)|already (?:done|answered|resolved)|no need|we decided|let['’]s move on)\b/;

/** One policy for all viewers, evaluated once per action. A model cannot
 * promote its own proposal by manufacturing urgency in the title. */
export class AttentionPolicy {
  private lastInterrupt = -Infinity;
  private lastInline = -Infinity;
  private closeOutSent = false;

  classify(type: string, trigger: string, turns: Turn[], now: number): Attention {
    const quiet = (why: string, segmentId?: string): Attention => ({ level: 'ambient', why, segmentId });
    const quote = typeof trigger === 'string' ? normalize(trigger) : '';
    const recent = turns
      .slice(-24)
      .filter((t) => !t.redacted && t.source !== 'system' && now - t.timestamp <= 90_000);
    const index = quote.length < 12 ? -1 : recent.map((t) => normalize(t.text).includes(quote)).lastIndexOf(true);
    if (index < 0) {
      // The second writer sometimes omits its quote. A fresh question from
      // the user warrants a quiet inline research offer, never a notification.
      const last = recent.at(-1);
      if (
        !quote &&
        /research/.test(type) &&
        last?.source === 'mic' &&
        now - last.timestamp <= 15_000 &&
        last.text.includes('?') &&
        !defer.test(normalize(last.text)) &&
        now - this.lastInline >= 45_000
      ) {
        this.lastInline = now;
        return {
          level: 'suggested',
          why: 'You just asked a question. Check the source before running.',
          segmentId: last.id,
        };
      }
      return quiet('No recent matching quote. Kept for reference.');
    }
    const turn = recent[index]!;
    const text = normalize(turn.text);
    const id = turn.id;
    if (defer.test(text) || recent.slice(index + 1).some((t) => settled.test(normalize(t.text)))) {
      return quiet('Deferred or possibly settled since the request.', id);
    }
    const direct = explicit.test(text);
    const decision =
      (type === 'analysis' && text.includes('?') && /\b(?:should|or|options?|tradeoffs?)\b/.test(text)) ||
      /\b(?:which|versus|vs|should we|decide between|trade-?offs?|blocked by)\b/.test(text);
    const fact = /\b(?:how (?:much|many|long)|what (?:is|are|does)|when (?:did|does)|is it true)\b/.test(text);
    if (
      urgent.test(quote) &&
      (explicit.test(quote) || /\b(?:which|should we|decide between|how much|what is)\b/.test(quote)) &&
      now - turn.timestamp <= 45_000 &&
      now - this.lastInterrupt >= 120_000
    ) {
      this.lastInterrupt = this.lastInline = now;
      return {
        level: 'urgent',
        why: 'A request or decision depends on an answer during this call.',
        segmentId: id,
      };
    }
    if (now - this.lastInline < 45_000) return quiet('Another suggestion just surfaced.', id);
    if (!direct && !decision && !(fact && /research/.test(type)))
      return quiet('An inferred opportunity, without a direct ask.', id);
    this.lastInline = now;
    return {
      level: 'suggested',
      why: direct
        ? 'Someone asked for help.'
        : decision
          ? 'The group is weighing a choice.'
          : 'A fact could answer this question.',
      segmentId: id,
    };
  }

  // A card may spend several seconds streaming. Never interrupt for a
  // request withdrawn, answered, or left behind while the writer was busy.
  settle(initial: Attention, turns: Turn[], now: number): Attention {
    if (initial.level === 'ambient') return initial;
    const pos = turns.findIndex((t) => t.id === initial.segmentId && !t.redacted);
    const maxAge = initial.level === 'urgent' ? 45_000 : 90_000;
    if (pos < 0 || now - turns[pos]!.timestamp > maxAge) {
      return { level: 'ambient', why: 'The request is no longer recent.' };
    }
    if (
      turns
        .slice(pos + 1)
        .some(
          (t) =>
            !t.redacted &&
            t.source !== 'system' &&
            (settled.test(normalize(t.text)) || defer.test(normalize(t.text))),
        )
    ) {
      return { ...initial, level: 'ambient', why: 'Deferred or possibly settled since the request.' };
    }
    return initial;
  }

  notifyCloseOut(now: number): boolean {
    if (this.closeOutSent || now - this.lastInterrupt < 60_000) return false;
    this.closeOutSent = true;
    this.lastInterrupt = now;
    return true;
  }
}
