/** A fast, local first pass over final turns. The periodic pulse can supply
 * additional evidence-backed amendments. Nothing here executes an action. */
export type Turn = { id: string; text: string; timestamp: number; source: string; redacted?: boolean };
export type Kind = 'commitment' | 'decision' | 'question';
export type Item = {
  id: string;
  kind: Kind;
  text: string;
  owner: string;
  due: string;
  resolved: boolean;
  evidence: { id: string; quote: string; at: number }[];
};
export type Amendment = {
  kind: Kind;
  text: string;
  quote: string;
  owner: string;
  due: string;
  replaces: string;
  resolved: boolean;
};
const date =
  /\b(?:by |before |on |this |next |later )?(?:(?:this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|tonight|(?:this |next )?(?:week|month|quarter)|end of (?:the )?(?:day|week|month)|eod|eow|\d{4}-\d\d-\d\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}(?:st|nd|rd|th)?)\b/i;
const promise =
  /\b(I|[A-Z][\p{L}'-]{1,28})\s*(?:['’]ll| will| am going to)\s+((?:send|share|prepare|draft|deliver|confirm|schedule|follow up|check|review|finish|ship|circulate|update|provide|write|book|submit|investigate|reach out|take care of|set up|coordinate|put together|own|handle|build)\b.+)/u;
const decision =
  /\b(?:we(?:'ve|’ve| have)? (?:decided|agreed|approved|settled on|chose)|(?:the |our )?decision is|we['’]ll go (?:with|ahead with)|let['’]s go with)\s+(?!to discuss\b)/i;
const question =
  /^(?:(?:so|and|but|also|then|ok(?:ay)?)[, ]+)*(?:who (?:will|can|is|owns|should)|when (?:will|can|do|is|should)|what (?:is|are|should|do|would)|how (?:much|many|soon|long|will|do)|can (?:we|you)|could you|should we|which|do we (?:need|have))\b/i;
const done =
  /\b(?:already |just |have |has |I |we )(?:sent|shared|finished|completed|delivered|submitted|scheduled|booked|shipped|confirmed|updated|resolved|approved)\b/i;
const filler =
  /^(?:the|and|for|you|our|that|this|will|with|from|can|have|what|your|who|are|would|should|could|now|was|not|when|send|sent|share|shared|review|next|by|before|monday|tuesday|wednesday|thursday|friday|today|tomorrow|just|already|it|them|they|going|need|how|about|into|there|all|some|then|also)$/;
function topics(s: string) {
  return new Set((s.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !filler.test(w)));
}
export function overlap(a: string, b: string): number {
  const left = topics(a),
    right = topics(b);
  return [...left].filter((w) => right.has(w)).length;
}

function candidate(t: Turn, quote: string, index: number): Item | null {
  if (quote.length < 12 || quote.length > 460) return null;
  const match = promise.exec(quote);
  let kind: Kind,
    text = quote,
    owner = '',
    due = '';
  if (quote.endsWith('?')) {
    if (!question.test(quote) || topics(quote).size < 2) return null;
    kind = 'question';
  } else if (decision.test(quote) && !/\b(?:if|unless|haven't|not yet)\b/i.test(quote)) {
    kind = 'decision';
  } else if (match && !/\b(?:if|unless|maybe|might|thought|said|guess|probably|whether|hope)\b/i.test(quote)) {
    kind = 'commitment';
    const subject = match[1]!;
    if (/^(?:it|you|they|we|he|she|that|this|there|what|which|everyone|someone|who)$/i.test(subject)) owner = '';
    else if (subject === 'I') owner = t.source === 'mic' ? 'You' : '';
    else owner = subject;
    text = match[2]!.replace(/[.!,]+$/, '');
    due = date.exec(text)?.[0] ?? '';
    if (due && text.endsWith(due)) text = text.slice(0, -due.length).trim();
    if (!topics(text).size || text.length < 6) return null;
    text = text[0]!.toUpperCase() + text.slice(1);
  } else return null;
  return {
    id: t.id + '.' + index,
    kind,
    text,
    owner,
    due,
    resolved: false,
    evidence: [{ id: t.id, quote, at: t.timestamp }],
  };
}

export function track(turns: Turn[], amendments: Amendment[] = []): Item[] {
  const items: Item[] = [];
  const usable = turns.filter((t) => !t.redacted && ['mic', 'meeting'].includes(t.source));
  for (const t of usable) {
    const sentences = t.text.trim().split(/(?<=[.!?])\s+/);
    sentences.forEach((quote, i) => {
      const next = candidate(t, quote, i);
      // A clear acceptance immediately followed by a promise answers the
      // preceding request even if the reply only says “it”.
      const latest = items.at(-1);
      const accepted =
        next?.kind === 'commitment' &&
        latest?.kind === 'question' &&
        !latest.resolved &&
        /^(?:yes|sure|absolutely|of course|definitely|yep)\b/i.test(t.text.trim()) &&
        t.timestamp - latest.evidence.at(-1)!.at < 45_000;
      if (!next && !done.test(quote)) return;
      const previous = accepted
        ? latest
        : items
            .slice(-30)
            .reverse()
            .find((x) => !x.resolved && overlap(x.text, quote) >= 2);
      if (
        previous &&
        previous.kind !== 'decision' &&
        done.test(quote) &&
        !next &&
        !/\b(?:not|never|if|haven't|hasn't|didn't)\b|\?/i.test(quote)
      ) {
        previous.resolved = true;
        previous.evidence.push({ id: t.id, quote, at: t.timestamp });
      }
      if (!next) return;
      if (previous && previous.kind === 'question' && next.kind !== 'question') {
        previous.resolved = true;
        previous.evidence.push(...next.evidence);
      }
      if (
        previous &&
        previous.kind === next.kind &&
        (!previous.owner || !next.owner || previous.owner === next.owner) &&
        (previous.text.toLowerCase() === next.text.toLowerCase() ||
          (next.kind === 'commitment' &&
            previous.text.split(' ')[0] === next.text.split(' ')[0] &&
            overlap(previous.text, next.text) >= Math.max(2, topics(previous.text).size * 0.8)))
      ) {
        previous.due = next.due || previous.due;
        previous.owner = next.owner || previous.owner;
        previous.evidence.push(...next.evidence);
      } else items.push(next);
    });
  }
  for (const change of amendments.slice(-120)) {
    if (
      !change ||
      !['commitment', 'decision', 'question'].includes(change.kind) ||
      typeof change.quote !== 'string' ||
      change.quote.length < 12 ||
      change.quote.length > 280 ||
      typeof change.text !== 'string' ||
      !change.text.trim() ||
      change.text.length > 180
    )
      continue;
    const matches = usable.filter((t) => t.text.includes(change.quote));
    if (matches.length !== 1) continue;
    const t = matches[0]!;
    const target = items.find((x) => x.id === change.replaces);
    if (change.replaces && !target) continue;
    const old =
      target ?? items.find((x) => x.evidence.some((e) => e.id === t.id && e.quote.includes(change.quote)));
    if (old && old.evidence.at(-1)!.at > t.timestamp) continue;
    const proof = { id: t.id, quote: change.quote, at: t.timestamp };
    const item = old ?? {
      id: t.id + '.p',
      kind: change.kind,
      text: '',
      owner: '',
      due: '',
      resolved: false,
      evidence: [],
    };
    if (!old && (items.some((x) => x.id === item.id) || change.resolved)) continue;
    if (!old) items.push(item);
    if (change.resolved === true) item.resolved = true;
    else {
      item.text = change.text;
      item.kind = change.kind;
      if (
        typeof change.owner === 'string' &&
        change.owner.length <= 50 &&
        change.owner &&
        (change.owner === 'You' ? t.source === 'mic' : change.quote.includes(change.owner))
      )
        item.owner = change.owner;
      if (
        typeof change.due === 'string' &&
        change.due.length <= 60 &&
        change.due &&
        change.quote.includes(change.due)
      )
        item.due = change.due;
    }
    if (!item.evidence.some((e) => e.id === t.id && e.quote.includes(change.quote))) item.evidence.push(proof);
  }
  return items;
}

export function quickRead(items: Item[], suggest: boolean, now: number): string {
  const open = items.filter((i) => !i.resolved).reverse();
  const gap = open.find((i) => i.kind === 'commitment' && (!i.owner || !i.due));
  const ask = open.find((i) => i.kind === 'question' && now - i.evidence.at(-1)!.at < 120_000);
  if (gap) {
    const missing = !gap.owner
      ? !gap.due
        ? 'Who owns this, and when is it due?'
        : 'Who will take this on?'
      : 'When should we have this ready?';
    return (
      (suggest ? missing + ' — ' : 'Confirm ' + (!gap.owner ? 'owner' : 'date') + ' · ') + gap.text.slice(0, 130)
    );
  }
  if (ask) return 'Check whether this was settled · ' + ask.text.slice(0, 150);
  return '';
}
