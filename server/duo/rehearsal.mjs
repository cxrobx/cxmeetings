import { setTimeout as wait } from 'node:timers/promises';
import { drive, receive, script } from './tab.mjs';

const warnings = {
  loading: 'Meet is still getting ready. Bring Zen to the front on the mini and retry.',
  account: 'The mini could not confirm the Google account.',
  muting: 'The mini could not verify that its mic and camera are off.',
  noOption:
    'Meet did not offer “Join here too”. Join on the Duo first using the same Google account, then retry.',
  waiting: 'Meet has not admitted the mini. Check the call on your Duo.',
  wrongRoom: 'The meeting link changed. The mini stopped.',
  securing: 'The mini could not verify mute on admission. It left the call.',
  unsafe: 'The mini could not verify its microphone and camera. It left the call.',
  tooMany: 'Too many incoming audio tracks. The mini left the call.',
  decodeError: 'The mini could not read the remote audio.',
};
export function rehearsal({
  zen,
  engine,
  room,
  account,
  container,
  duration = 120000,
  onLive,
  onLine,
  onEnd,
  onClear,
}) {
  let run,
    erase,
    last = { phase: 'idle', message: 'Ready on the mini.' };
  async function capture(current) {
    const { view, signal } = current;
    let tab;
    let message = 'The session ended.';
    try {
      tab = await zen.open(room, container);
      signal.throwIfAborted();
      let state = '',
        requested = false,
        menu = false;
      const opened = Date.now();
      let deadline = opened + 32000,
        focused = false,
        loaded = false;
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
          if (state || Date.now() - opened > 10000) throw err;
          await wait(600, undefined, { signal });
          continue;
        }
        if (step === 'menu' && r.menu) menu = true;
        if (state !== r.state) console.log('Prejoin', r.state, r.menu ? 'menu available' : '');
        state = r.state;
        // On a sleeping Mac the account can be visible long before Meet
        // exposes any device controls. Only extend the initial loading wait.
        if (state === 'loading' && !loaded) {
          deadline = opened + 90000;
          if (!r.focused && !focused && Date.now() - opened >= 3000) {
            focused = true;
            await zen.focus(tab);
          }
        } else if (!loaded && ['muting', 'ready', 'noOption'].includes(state)) {
          loaded = true;
          deadline = Date.now() + 32000;
        }
        if (state === 'requested') {
          requested = true;
          muteAt = 0;
          deadline = Date.now() + 32000;
        }
        // Meet may display the muted prejoin controls briefly before
        // replacing them with its in-call controls on a Mac with no inputs.
        if (state === 'joined') {
          safeSince ||= Date.now();
          if (Date.now() - safeSince >= 4000) break;
        } else {
          safeSince = 0;
        }
        view.message =
          state === 'loading'
            ? Date.now() - opened > 9000
              ? 'Meet is still getting ready. If the mini is locked, unlock it and bring Zen forward. Still trying…'
              : 'Waiting for Meet to load the device controls…'
            : state === 'securing' || state === 'joined'
              ? 'Mini admitted. Confirming its mic and camera are off…'
              : requested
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
      signal.throwIfAborted();
      await onLive?.();
      signal.throwIfAborted();
      view.phase = 'live';
      view.startedAt = Date.now();
      view.ends = view.startedAt + duration;
      view.message = 'Mini joined. Waiting for a remote audio track…';
      while (Date.now() < view.ends) {
        signal.throwIfAborted();
        const generation = current.generation;
        const sample = await zen.read(tab, script(receive, room, view.paused, generation));
        if (sample.state === 'paused') {
          await wait(750, undefined, { signal });
          continue;
        }
        if (sample.state !== 'listening') {
          message = warnings[sample.state] || 'The mini left the call.';
          return;
        }
        view.tracks = sample.tracks;
        if (generation !== current.generation) continue;

        if (sample.clip) {
          let result;
          try {
            const before = Date.now();
            result = await engine.process(sample.clip);
            view.latency = Date.now() - before;
            current.badClips = 0;
          } catch {
            view.dropped++;
            if (++current.badClips >= 3) {
              message = warnings.decodeError;
              return;
            }
            continue;
          }
          signal.throwIfAborted();
          if (generation !== current.generation) continue;
          const { text, level } = result;
          view.chunks++;
          view.level = Math.round(level * 100);
          if (level > 0.002) view.heard = true;
          if (text) {
            view.lines.push(text);
            view.times.push(Date.now());
            onLine?.(view);
          }
        }
        view.message = !sample.tracks
          ? 'Mini joined. No remote audio track yet.'
          : view.lines.length
            ? 'The mini is receiving speech.'
            : !view.heard && view.chunks >= 3
              ? 'Audio is silent. Check that Meet on the Duo is unmuted.'
              : 'Mini joined. Speak into your Duo.';
        // Several streams finish at once. Drain available clips before
        // returning to the slower idle poll.
        await wait(sample.clip ? 75 : 500, undefined, { signal });
      }
      message = 'The ' + duration / 60000 + '-minute session finished.';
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
          message = 'Could not confirm the mini left. Check the participant list on the Duo.';
        }
      }
      // Keep the result briefly for the phone to review after switching apps.
      view.phase = 'ended';
      view.message = message;
      view.endedAt = Date.now();
      view.paused = false;
      await onEnd?.(view);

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
    onClear?.();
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
        message: 'Opening Google Meet on the mini…',
        tracks: 0,
        chunks: 0,
        heard: false,
        level: 0,
        lines: [],
        times: [],
        dropped: 0,
        paused: false,
      };
      last = view;
      clearTimeout(erase);
      engine.reset?.();
      run = {
        view,
        signal: controller.signal,
        controller,
        generation: 0,
        badClips: 0,
        limit: setTimeout(() => controller.abort(), duration + 170000),
      };
      run.done = capture(run);
      return true;
    },
    pause(paused) {
      if (!run || run.view.phase !== 'live') return false;
      if (run.view.paused !== paused) {
        run.generation++;
        run.view.paused = paused;
        run.view.level = 0;
        run.view.message = paused ? 'Transcription paused.' : 'Listening for speech…';
      }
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
