import { setTimeout as wait } from 'node:timers/promises';
import { drive, receive, script } from './tab.mjs';

const warnings = {
  account: 'The mini could not confirm the Google account.',
  muting: 'The mini could not verify that its mic and camera are off.',
  noOption:
    'Meet did not offer “Join here too”. Join on the Duo first using the same Google account, then retry.',
  waiting: 'Meet has not admitted the mini. Check the call on your Duo.',
  wrongRoom: 'The test room changed. The mini stopped.',
  securing: 'The mini could not verify mute on admission. It left the call.',
  unsafe: 'The mini could not verify its microphone and camera. It left the call.',
  tooMany: 'Too many audio tracks for this private test.',
  decodeError: 'The mini could not read the remote audio.',
};
export function rehearsal({ zen, engine, room, account, container, duration = 120000 }) {
  let run,
    erase,
    last = { phase: 'idle', message: 'Ready on the mini.' };
  async function capture(current) {
    const { view, signal } = current;
    let tab;
    let message = 'The test ended.';
    try {
      tab = await zen.open(room, container);
      signal.throwIfAborted();
      let state = '',
        requested = false,
        menu = false;
      const deadline = Date.now() + 32000;
      let muteAt = 0,
        safeSince = 0;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        const step = requested
          ? Date.now() > muteAt
            ? 'admitted'
            : 'admissionWait'
          : state === 'ready'
            ? 'join'
            : state === 'noOption' && !menu
              ? 'menu'
              : Date.now() > muteAt
                ? 'mute'
                : 'check';
        if (step === 'mute' || step === 'admitted') muteAt = Date.now() + 2500;

        // A new tab can still be about:blank, or replace its first document
        // while the extension is attaching. Never retry a join click.
        let r;
        try {
          r = await zen.read(tab, script(drive, room, account, step));
        } catch (err) {
          if (state || deadline - Date.now() < 22000) throw err;
          await wait(600, undefined, { signal });
          continue;
        }
        if (step === 'menu' && r.menu) menu = true;
        if (state !== r.state) console.log('Prejoin', r.state, r.menu ? 'menu available' : '');
        state = r.state;
        if (state === 'requested') {
          requested = true;
          muteAt = 0;
        }
        // Meet may display the muted prejoin controls briefly before
        // replacing them with its in-call controls on a Mac with no inputs.
        if (state === 'joined') {
          safeSince ||= Date.now();
          if (Date.now() - safeSince >= 4000) break;
        } else {
          safeSince = 0;
        }
        view.message = requested
          ? 'Waiting for Meet to admit the mini…'
          : state === 'noOption'
            ? 'Looking for “Join here too”…'
            : 'Checking the account, mic and camera…';
        await wait(650, undefined, { signal });
      }
      if (state !== 'joined' || !requested || !safeSince || Date.now() - safeSince < 4000) {
        message = warnings[state] || 'The mini did not join. Try again from inside the call.';
        return;
      }
      view.phase = 'live';
      view.ends = Date.now() + duration;
      view.message = 'Mini joined. Waiting for a remote audio track…';
      while (Date.now() < view.ends) {
        signal.throwIfAborted();
        const sample = await zen.read(tab, script(receive, room));
        if (sample.state !== 'listening') {
          message = warnings[sample.state] || 'The mini left the call.';
          return;
        }
        view.tracks = sample.tracks;

        if (sample.clip) {
          const { text, level } = await engine.process(sample.clip);
          signal.throwIfAborted();
          view.chunks++;
          view.level = Math.round(level * 100);
          if (level > 0.002) view.heard = true;
          if (text) view.lines.push(text);
        }
        view.message = !sample.tracks
          ? 'Mini joined. No remote audio track yet.'
          : view.lines.length
            ? 'The mini is receiving speech.'
            : !view.heard && view.chunks >= 3
              ? 'Audio is silent. Check that Meet on the Duo is unmuted.'
              : 'Mini joined. Speak into your Duo.';
        await wait(550, undefined, { signal });
      }
      message = 'The two-minute test finished.';
    } catch (e) {
      if (!signal.aborted) console.log('Failed during', view.phase, e.name);
      message = signal.aborted ? 'Stopped.' : 'The browser or audio connection failed. Try again.';
    } finally {
      console.log('End', view.phase, view.tracks, view.chunks, view.heard, view.lines.length);
      clearTimeout(current.limit);
      if (tab) {
        try {
          await zen.close(tab);
        } catch {
          message = 'Could not confirm the mini left. End the test meeting on the Duo.';
        }
      }
      // Keep the result briefly for the phone to review after switching apps.
      view.phase = 'ended';
      view.message = message;

      erase = setTimeout(clearResult, 300000);
      erase.unref();
      run = undefined;
    }
  }
  function clearResult() {
    if (run) return;
    clearTimeout(erase);
    engine.reset?.();
    last = { phase: 'idle', message: 'Test cleared.' };
  }
  return {
    get state() {
      return last;
    },
    start() {
      if (run) return false;
      const controller = new AbortController();
      const view = {
        phase: 'joining',
        message: 'Opening the private Meet on the mini…',
        tracks: 0,
        chunks: 0,
        heard: false,
        level: 0,
        lines: [],
      };
      last = view;
      clearTimeout(erase);
      engine.reset?.();
      run = {
        view,
        signal: controller.signal,
        controller,
        limit: setTimeout(() => controller.abort(), duration + 40000),
      };
      run.done = capture(run);
      return true;
    },
    async stop() {
      if (!run) return;
      run.view.phase = 'stopping';
      run.controller.abort();
      await run.done;
    },
    async suggest() {
      const view = last;
      const text = view.lines?.join(' ') || '';
      if (view.thinking || text.length < 20) return false;
      view.thinking = true;
      try {
        view.suggestion = await engine.suggest(text);
      } catch {
        view.suggestion = 'No coach response. Try again.';
      } finally {
        view.thinking = false;
      }
      return true;
    },
    clear: clearResult,
  };
}
