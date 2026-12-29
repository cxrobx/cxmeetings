// Only the mobile host includes this adapter. The dashboard owns the entire
// session UI, including cards, approval, replay, chat and follow-up.
(() => {
  const el = (id) => document.getElementById(id);
  // The app shows this page inside its own navigation, sometimes for one pane.
  // Kept for the page's own links, which drop the fragment.
  const [, inApp, pane] = location.hash.match(/^#(app)(?:-(chat|settings))?$/) || [];
  if (inApp) sessionStorage.setItem('cxApp', '1');
  if (sessionStorage.getItem('cxApp')) document.documentElement.classList.add('in-app');
  // Opened on one meeting, the app's own back button returns from it.
  if (inApp && location.search.includes('session='))
    document.documentElement.classList.add('one-meeting');
  if (pane) document.documentElement.classList.add('only-' + pane);
  const native = (body) => window.webkit.messageHandlers.desktop.postMessage(body);
  const fetchHere = window.fetch.bind(window);
  window.fetch = (path, init = {}) => {
    if (new URL(path, location.href).origin !== location.origin)
      return Promise.reject(Error('Remote URL'));
    return fetchHere(path, { ...init, headers: { ...init.headers, 'X-CXMeetings': 'dashboard' } });
  };
  let state,
    dismissed,
    code = '',
    limit = 60,
    starting = false,
    timer,
    reading = false;
  function parse(value) {
    return (
      value
        ?.trim()
        .toLowerCase()
        .match(/^(?:https:\/\/meet\.google\.com\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[?#].*)?$/)?.[1] || ''
    );
  }
  function error(message) {
    window.__copilotShowNativeError(message);
  }
  function alertLabel(enabled) {
    if (el('duoAlerts'))
      el('duoAlerts').textContent = enabled ? '5-minute reminder on' : 'Enable 5-minute reminder';
  }
  function room() {
    const value = parse(el('duoRoom')?.value || code);
    if (!value) {
      el('duoRoom')?.focus();
      error('Enter a Google Meet link or code first.');
    }
    return value;
  }
  function draw() {
    if (el('duoAccount'))
      el('duoAccount').textContent = state?.account
        ? 'Join on the Duo as ' + state.account + ' first.'
        : 'Checking the mini…';
    const banner = el('duoCapture');
    if (!banner || !state) return;
    const joining = state.phase === 'joining';
    const live = state.phase === 'live';
    const message = state.message;
    banner.hidden =
      !joining &&
      !live &&
      state.phase !== 'stopping' &&
      (!message ||
        message === dismissed ||
        message === 'Stopped.' ||
        location.search.includes('session='));
    el('duoMessage').textContent =
      live && !state.paused
        ? 'Mini muted · ' +
          (state.tracks || 0) +
          (state.tracks === 1 ? ' track · ' : ' tracks · ') +
          (state.heard && state.tracks ? 'Mixed voices' : message) +
          ' · ' +
          Math.max(0, Math.ceil((state.ends - Date.now()) / 60000)) +
          ' min left'
        : message || '';
    const otherView =
      location.search.includes('session=') || !el('layout').classList.contains('three-col');
    el('duoCancel').hidden = !(joining || (live && otherView));
    el('duoCancel').textContent = joining ? 'Cancel join' : 'Stop on mini';
    if (el('duoRoom') && state.phase !== 'idle') el('duoRoom').disabled = true;
    else if (el('duoRoom')) el('duoRoom').disabled = false;
    el('duoDismiss').hidden = state.phase !== 'idle';
    if (el('duoSimple')) el('duoSimple').disabled = state.phase !== 'idle';
    if (el('duoSync')) el('duoSync').textContent = state.sync || '';
  }
  async function refresh() {
    if (reading || document.hidden) return;
    reading = true;
    clearTimeout(timer);
    try {
      const r = await fetch('/duo/status', { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw Error();
      state = await r.json();
      if (state.phase === 'live') {
        code = '';
        dismissed = undefined;
      }
      draw();
      if (window.webkit?.messageHandlers?.desktop) {
        const { phase, id, ends, paused } = state;
        native({ action: 'status', phase, id: id || '', ends: ends || 0, paused: !!paused }).then(
          alertLabel,
        );
      }
    } catch {
      if (el('duoCapture')) {
        el('duoCapture').hidden = false;
        el('duoMessage').textContent = 'Mini unreachable. Recording may continue. Check Meet.';
      }
    } finally {
      reading = false;
      timer = setTimeout(refresh, state?.phase === 'idle' ? 7000 : 1500);
    }
  }
  async function stop() {
    if (!state?.id) await refresh();
    if (!state?.id) return error('Check the mini connection and try Stop again.');
    try {
      await native({ action: 'stop', id: state.id });
      await refresh();
    } catch {
      error('Stop was not confirmed. Check the participant list in Meet.');
    }
  }

  window.cxDuo = {
    socket: (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/duo/live',
    openDraft: (id) => native({ action: 'draft', id }),
    setup() {
      const form = document.querySelector('.idle-form');
      form.insertAdjacentHTML(
        'afterbegin',
        '<div id="duoSetup"><label for="duoRoom">Google Meet</label>' +
          '<div class="duo-row"><input id="duoRoom" aria-label="Meet link or code" placeholder="Meet link or code" autocapitalize="none" autocorrect="off" spellcheck="false">' +
          '<button class="btn btn-ghost" id="duoOpen">Open Meet</button></div>' +
          '<div class="duo-row"><span id="duoAccount"></span><select id="duoLimit" aria-label="Time limit">' +
          [2, 15, 30, 60, 90, 120]
            .map((n) => '<option value="' + n + '">' + n + ' min</option>')
            .join('') +
          '</select></div></div>',
      );
      el('duoRoom').value = code;
      el('duoRoom').oninput = (e) => {
        code = e.target.value;
      };
      el('duoLimit').value = limit;
      el('duoLimit').onchange = (e) => {
        limit = Number(e.target.value);
      };
      el('duoOpen').onclick = () => {
        const value = room();
        if (value) native({ action: 'open', code: value });
      };
      form
        .querySelector('.ctx-section')
        .insertAdjacentHTML(
          'beforeend',
          '<div class="duo-row"><button class="btn btn-ghost" id="duoAttach">Choose files on Duo</button><button class="btn btn-ghost" id="duoRemove" hidden>Clear</button></div>' +
            '<input id="duoFiles" type="file" multiple accept=".txt,.md,.json,.yaml,.yml" hidden><small id="duoNames"></small>',
        );
      el('duoAttach').onclick = () => el('duoFiles').click();
      el('duoFiles').onchange = () => {
        const files = [...el('duoFiles').files];
        el('duoNames').textContent = files.map((f) => f.name).join(' · ');
        el('duoRemove').hidden = !files.length;
      };
      el('duoRemove').onclick = () => {
        el('duoFiles').value = '';
        el('duoFiles').onchange();
      };
      const past = document.querySelector('.sessions-link');
      past.setAttribute('role', 'button');
      form.closest('.idle-card').querySelector('p').replaceChildren(past);
      form.insertAdjacentHTML(
        'beforeend',
        '<label class="consent-row"><input type="checkbox" id="duoShare">Share live text with companion apps on the mini</label>',
      );
      form.insertAdjacentHTML(
        'afterend',
        '<div class="duo-info">The mini joins muted. Claude uses meeting text and selected context for coaching and notes. Prep can use related vault notes. See Settings for automatic filing. Audio stays local and is never saved.</div>',
      );
      el('startActions').insertAdjacentHTML(
        'afterend',
        '<button class="btn btn-ghost" id="duoSimple">Transcript only</button> <button class="btn btn-ghost" id="duoAlerts">Enable 5-minute reminder</button><div id="duoSync"></div>',
      );
      el('duoAlerts').onclick = async () => alertLabel(await native({ action: 'alerts' }));
      el('duoSimple').onclick = () => native({ action: 'simple' });
      draw();
    },
    invite(value) {
      code = parse(value);
      if (el('duoRoom')) el('duoRoom').value = code;
    },
    async start(fields) {
      const value = room();
      if (!value || starting || !fields.consent || state?.phase !== 'idle') return;
      starting = true;
      try {
        const files = Array.from(el('duoFiles')?.files || []);
        if (
          files.length > 10 ||
          files.some((f) => f.size > 1000000 || !/\.(md|txt|json|ya?ml)$/i.test(f.name))
        ) {
          return error('Choose up to 10 text, Markdown, JSON or YAML files under 1 MB each.');
        }
        const documents = await Promise.all(
          files.map(async (f) => ({
            name: f.name,
            content: (await f.text()).slice(0, 8000),
          })),
        );
        const ok = await native({
          action: 'start',
          ...fields,
          shareLocal: el('duoShare')?.checked === true,
          documents,
          code: value,
          minutes: limit,
        });
        if (ok) {
          dismissed = undefined;
          await refresh();
        }
      } catch {
        error('Could not confirm start. Check the mini before retrying.');
      } finally {
        starting = false;
      }
    },
    stop,
  };
  document.addEventListener('DOMContentLoaded', () => {
    // Touch screens have no secondary click for the desktop card menu.
    document.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.card, .seg')) e.preventDefault();
    });
    const header = document.querySelector('.header');
    header.insertAdjacentHTML(
      'afterend',
      '<div id="duoCapture" role="status" hidden><span id="duoMessage"></span>' +
        '<button id="duoCancel" class="btn btn-ghost" hidden>Cancel join</button><button id="duoDismiss" class="btn btn-ghost" hidden>Dismiss</button></div>' +
        '<nav id="duoTabs" aria-label="Meeting views"><button data-panel="transcript">Transcript</button><button data-panel="cards">Coach &amp; cards</button><button data-panel="outline">Outline</button></nav>',
    );
    el('duoCancel').onclick = stop;
    el('duoDismiss').onclick = () => {
      el('duoCapture').hidden = true;
      dismissed = state.message;
    };
    const select = (chosen) => {
      document.body.dataset.panel = chosen;
      for (const b of el('duoTabs').children) b.setAttribute('aria-pressed', b.dataset.panel === chosen);
    };
    select(location.search.includes('session=') ? 'transcript' : 'cards');
    el('duoTabs').onclick = (e) => {
      if (e.target.dataset.panel) select(e.target.dataset.panel);
    };
    const observer = new MutationObserver(() => {
      if (!el('layout').classList.contains('three-col')) select('cards');
    });
    observer.observe(el('layout'), { attributes: true, attributeFilter: ['class'] });
    document.addEventListener('visibilitychange', refresh);
    if (pane === 'chat') el('chatBtn').click();
    if (pane === 'settings') {
      window.openSettings();
      // Saving or closing goes back to the native screen that opened it.
      new MutationObserver((_, watch) => {
        if (el('settingsModal')) return;
        watch.disconnect();
        native({ action: 'close' });
      }).observe(document.body, { childList: true });
    }
    refresh();
  });
})();
