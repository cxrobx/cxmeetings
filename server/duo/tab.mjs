// These functions run only in the new Meet tab. No getUserMedia, screen or
// system capture. MediaRecorder receives the same remote track Meet plays.
export function drive(room, account, step) {
  if (location.origin + location.pathname !== room) return { state: 'wrongRoom' };
  const visible = (e) => e.getBoundingClientRect().width > 0;
  const controls = Array.from(document.querySelectorAll('button,[role=button],[role=menuitem]')).filter(
    visible,
  );
  const label = (e) => (e.getAttribute('aria-label') || '').trim();
  const has = (name) => controls.find((e) => label(e) === name);
  const body = document.body.innerText;
  const inCall = !!controls.find((e) => /^(Leave (call|meeting)|Hang up)/i.test(label(e)));
  const off = (kind) => {
    if (has('Turn off ' + kind)) return false;
    const muted = has('Turn on ' + kind);
    if (muted && muted.getAttribute('data-is-muted') !== 'false') return true;
    return (
      controls.some((e) =>
        label(e)
          .toLowerCase()
          .startsWith(kind + ' problem'),
      ) &&
      (inCall || body.includes(kind === 'camera' ? 'Camera not found' : 'Mic not found'))
    );
  };
  const later = controls.find((e) => e.innerText.trim() === 'Not now');
  if (later && has('Allow notifications')) later.click();
  const mic = off('microphone'),
    cam = off('camera');
  if (inCall) {
    if (mic && cam) return { state: 'joined' };
    // With no hardware Meet can reset the toolbar on admission.
    // Only click an explicit off action. Never treat missing UI as muted.
    if (step === 'admitted') {
      has('Turn off microphone')?.click();
      has('Turn off camera')?.click();
    }
    return { state: 'securing' };
  }
  if (step === 'admitted' || step === 'admissionWait') return { state: 'waiting' };
  if (!body.split(/\s+/).includes(account)) return { state: 'account' };
  if (
    body.includes('Getting ready') &&
    !mic &&
    !cam &&
    !has('Turn off microphone') &&
    !has('Turn off camera')
  ) {
    return { state: 'loading', focused: document.hasFocus() };
  }
  if (!mic || !cam) {
    if (step === 'mute') {
      if (!mic) has('Turn off microphone')?.click();
      if (!cam) has('Turn off camera')?.click();
    }
    return { state: 'muting' };
  }
  const join = controls.find(
    (e) =>
      !/switch here/i.test(label(e) + ' ' + e.innerText) &&
      (/^Join here too(?: without microphone & camera)?$/i.test(label(e)) ||
        e.innerText.split('\n').some((s) => s.trim() === 'Join here too')),
  );
  if (join && !join.disabled) {
    if (step === 'join') join.click();
    return { state: step === 'join' ? 'requested' : 'ready' };
  }
  const menu = controls.find(
    (e) =>
      /^(Other ways to join|Other joining options|More joining options)/i.test(label(e)) ||
      /^(Other ways to join|Other joining options|More joining options)/i.test(e.innerText.trim()),
  );
  if (menu && step === 'menu' && menu.getAttribute('aria-expanded') !== 'true') menu.click();
  return { state: 'noOption', menu: !!menu };
}

export function receive(room, paused, generation) {
  if (location.origin + location.pathname !== room) return { state: 'wrongRoom' };
  const active = Array.from(document.querySelectorAll('button,[role=button]'))
    .filter((e) => e.getBoundingClientRect().width > 0)
    .map((e) => e.getAttribute('aria-label') || '');
  if (!active.some((s) => /^Leave (call|meeting)|^Hang up/i.test(s))) return { state: 'left' };
  const safe = (kind) =>
    active.some((s) => s === 'Turn on ' + kind || s.toLowerCase().startsWith(kind + ' problem'));
  if (
    !safe('microphone') ||
    !safe('camera') ||
    active.some((s) => /^Turn off (microphone|camera)$/.test(s))
  ) {
    return { state: 'unsafe' };
  }
  // Discard both queued and still-encoding clips across a pause. Old callbacks
  // reference their original box and cannot deliver audio after resume.
  if (window.__cxDuoAudio && (paused || window.__cxDuoAudio.generation !== generation)) {
    window.__cxDuoAudio.recorders.forEach((rec) => {
      rec.ondataavailable = null;
      if (rec.state !== 'inactive') rec.stop();
    });
    window.__cxDuoAudio = null;
  }
  if (paused) return { state: 'paused' };
  if (!window.__cxDuoAudio)
    window.__cxDuoAudio = { generation, pending: [], starts: {}, recorders: new Set(), failed: false };
  const box = window.__cxDuoAudio;
  if (box.failed) return { state: 'decodeError' };
  const tracks = new Map();
  Array.from(document.querySelectorAll('audio')).forEach((el) => {
    if (!(el.srcObject instanceof MediaStream)) return;
    el.srcObject.getAudioTracks().forEach((track) => {
      if (track.readyState === 'live' && !track.getSettings().deviceId) tracks.set(track.id, track);
    });
  });
  if (tracks.size > 6) return { state: 'tooMany' };
  tracks.forEach((track, id) => {
    if (Date.now() - (box.starts[id] || 0) < 3200) return;
    const rec = new MediaRecorder(new MediaStream([track]), {
      mimeType: 'audio/ogg;codecs=opus',
      audioBitsPerSecond: 32000,
    });
    box.starts[id] = Date.now();
    rec.onerror = () => {
      box.failed = true;
    };
    rec.ondataavailable = (event) => {
      if (!event.data.size) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (box.pending.length >= 8) {
          box.failed = true;
          return;
        }
        // Send bytes as numbers. Long random base64 strings can be changed
        // by the extension's text redaction and are no longer valid Opus.
        box.pending.push({ id, data: Array.from(new Uint8Array(reader.result)) });
      };
      reader.readAsArrayBuffer(event.data);
    };
    rec.start();
    box.recorders.add(rec);
    const timer = window.setTimeout(rec.stop.bind(rec), 4200);
    rec.onstop = () => {
      window.clearTimeout(timer);
      box.recorders.delete(rec);
    };
  });
  return { state: 'listening', tracks: tracks.size, clip: box.pending.shift() || null };
}

export function script(fn, ...args) {
  return 'return (' + fn.toString() + ')(' + args.map((x) => JSON.stringify(x)).join(',') + ');';
}
