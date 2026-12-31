/**
 * Server-side second opinion on audio health, since the app's watchdog can miss a mic that stops
 * mid-meeting.
 * `stalled`: no frames for `stallMs` while the other track arrives. `silent`: mic frames all exact
 * zero for `zeroMs` (a working mic never is; not applied to the meeting track, which reads zero
 * when quiet).
 * Pure apart from the clock: `frame()` records, `check()` returns only changed tracks.
 */

export type Track = 'mic' | 'meeting';
export type TrackState = 'ok' | 'stalled' | 'silent';

export interface TrackWatchOptions {
  now?: () => number;
  stallMs?: number;
  zeroMs?: number;
}

interface TrackRecord {
  firstFrameAt: number | null;
  lastFrameAt: number | null;
  lastSignalAt: number | null;
  state: TrackState;
}

const fresh = (): TrackRecord => ({ firstFrameAt: null, lastFrameAt: null, lastSignalAt: null, state: 'ok' });

/** True when any PCM16 sample is non-zero. Stops at the first one. */
export function hasSignal(pcm: Buffer): boolean {
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    if (pcm.readInt16LE(i) !== 0) return true;
  }
  return false;
}

export class TrackWatch {
  private readonly now: () => number;
  private readonly stallMs: number;
  private readonly zeroMs: number;
  private startedAt: number | null = null;
  private tracks: Record<Track, TrackRecord> = { mic: fresh(), meeting: fresh() };

  constructor(opts: TrackWatchOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.stallMs = opts.stallMs ?? 10_000;
    this.zeroMs = opts.zeroMs ?? 15_000;
  }

  start(): void {
    this.startedAt = this.now();
    this.tracks = { mic: fresh(), meeting: fresh() };
  }

  stop(): void {
    this.startedAt = null;
  }

  get active(): boolean {
    return this.startedAt !== null;
  }

  frame(track: Track, pcm: Buffer): void {
    if (this.startedAt === null) return;
    const t = this.now();
    const rec = this.tracks[track];
    rec.firstFrameAt ??= t;
    rec.lastFrameAt = t;
    if (rec.lastSignalAt === null) rec.lastSignalAt = t; // zero-grace starts at the first frame
    if (hasSignal(pcm)) rec.lastSignalAt = t;
  }

  state(track: Track): TrackState {
    return this.tracks[track].state;
  }

  snapshot(): Record<Track, TrackState> {
    return { mic: this.tracks.mic.state, meeting: this.tracks.meeting.state };
  }

  /** Re-judge both tracks; returns the ones whose state changed. */
  check(): Array<{ track: Track; state: TrackState; sinceMs: number }> {
    if (this.startedAt === null) return [];
    const t = this.now();
    const changes: Array<{ track: Track; state: TrackState; sinceMs: number }> = [];
    for (const track of ['mic', 'meeting'] as const) {
      const rec = this.tracks[track];
      const other = this.tracks[track === 'mic' ? 'meeting' : 'mic'];
      const otherAlive = other.lastFrameAt !== null && t - other.lastFrameAt < this.stallMs;
      // Frames stop being evidence once the app itself goes quiet: only a
      // track falling silent while its partner keeps streaming is a verdict.
      const since = rec.lastFrameAt ?? this.startedAt;
      let next: TrackState = 'ok';
      let sinceMs = 0;
      if (otherAlive && t - since >= this.stallMs) {
        next = 'stalled';
        sinceMs = t - since;
      } else if (track === 'mic' && rec.lastFrameAt !== null && t - rec.lastFrameAt < this.stallMs
        && rec.lastSignalAt !== null && t - rec.lastSignalAt >= this.zeroMs) {
        next = 'silent';
        sinceMs = t - rec.lastSignalAt;
      }
      if (next !== rec.state) {
        rec.state = next;
        changes.push({ track, state: next, sinceMs });
      }
    }
    return changes;
  }
}
