/**
 * One-at-a-time lane for timer-driven `claude` CLI calls (rolling summary, pulse), since
 * concurrent spawns thrashed the server.
 * Approved workers and live lanes don't queue here.
 */
let tail: Promise<unknown> = Promise.resolve();

export function inCliLane<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  // The lane continues whether this call succeeds or fails.
  tail = run.catch(() => undefined);
  return run;
}
