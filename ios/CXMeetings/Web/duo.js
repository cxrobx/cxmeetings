// The same DOM as the Mac panel, with a local controller for the native
// snapshots. No socket, desktop URLs, remote scripts or desktop action menus.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const all = (selector) => [...document.querySelectorAll(selector)];
  const root = document.documentElement;
  const body = document.body;
  const layout = $('layout');
  const feed = $('transcriptFeed');
  const main = $('mainCol');
  const search = $('transcriptSearch');
  const input = $('chatInput');
  let state = {},
    item,
    filter = 'all',
    unseen = 0,
    colors = [];
  let rendered = [],
    total = 0,
    you = 0,
    meeting = 0,
    cardKey = '';
  const send = (action, extra = {}) =>
    window.webkit.messageHandlers.duo.postMessage({ action, id: item?.id ?? '', ...extra });
  function el(tag, style, text) {
    const node = document.createElement(tag);
    node.className = style;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(style, text, click) {
    const result = el('button', style, text);
    result.onclick = click;
    return result;
  }
  function text(id, value) {
    const target = $(id);
    if (target.textContent !== String(value)) target.textContent = value;
  }
  function clock(ms) {
    const sec = Math.floor(Math.max(ms || 0, 0) / 1000);
    const hh = Math.floor(sec / 3600);
    const pad = (n) => String(n).padStart(2, '0');
    return (hh ? hh + ':' : '') + pad(Math.floor(sec / 60) % 60) + ':' + pad(sec % 60);
  }
  const time = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  function markdown(target, source) {
    // Keep rich text inert. Only markup for the document is needed here.
    target.replaceChildren(
      DOMPurify.sanitize(marked.parse(source), {
        ALLOWED_TAGS: [
          'p',
          'ul',
          'ol',
          'li',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'strong',
          'em',
          'b',
          'i',
          'br',
          'del',
          'hr',
          'table',
          'thead',
          'tbody',
          'th',
          'td',
          'tr',
          'blockquote',
          'pre',
          'code',
          's',
          'sup',
          'sub',
        ],
        ALLOWED_ATTR: [],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        RETURN_DOM_FRAGMENT: true,
      }),
    );
    target.querySelectorAll('p > strong:only-child').forEach((b) => {
      if (b.parentNode.textContent.trim() === b.textContent.trim())
        b.parentNode.classList.add('doc-subhead');
    });
  }

  // Adopt the desktop appearance returned by the mini. Only known variables
  // are assigned, as individual CSS properties, never as a stylesheet.
  function appearance() {
    const look = state.appearance;
    const applied = state.theme || look?.mode || 'dark';
    root.dataset.theme = applied;
    colors.forEach((name) => root.style.removeProperty(name));
    colors = [];
    if (!state.theme && look?.mode) {
      for (const [key, val] of Object.entries(look.tokens)) {
        if (
          (/^(bg-(primary|sidebar|input|surface|elevated)|border-(default|subtle)|text-(primary|secondary|muted|faint)|accent(-ink|-hover)?)$/.test(
            key,
          ) &&
            /^\d{1,3} \d{1,3} \d{1,3}$/.test(val)) ||
          (key === 'font-sans' && !/[();{}]/.test(val))
        ) {
          root.style.setProperty('--' + key, val);
          colors.push('--' + key);
        }
      }
    }
    text('themeBtn', applied === 'light' ? '☾' : '☼');
  }

  $('idleOverlay').append($('duoSetup').content.cloneNode(true));
  const controls = $('duoControls').content;
  $('quickActionsSlot').append(controls.querySelector('.quick-actions'));
  $('coachHead').append(controls.querySelector('.coach-head'));
  $('settingsBtn').hidden = true;
  $('capBanner').hidden = $('pauseBanner').hidden = true;
  document.querySelector('.header-left h1').textContent = 'CXMeetings';
  const back = button('', '← Back', () => send('back'));
  back.id = 'back';
  back.setAttribute('aria-label', 'Back to meetings');
  $('headerTitle').before(back);
  const outline = button('btn btn-ghost', 'Outline', () =>
    drawer($('toc').classList.contains('open') ? null : 'outline'),
  );
  outline.id = 'outline';
  $('chatBtn').after(outline);
  $('themeBtn').onclick = () => send('theme');
  layout.before($('connection'), $('notice'), $('paneButtons'));
  $('retry').onclick = () => send('refresh');
  $('pauseBtn').onclick = () => send(item.paused ? 'resume' : 'pause');
  $('startStopBtn').onclick = () => send(item.phase === 'ended' ? 'clear' : 'stop');
  $('chatBtn').setAttribute('aria-label', 'Chat about this meeting');
  $('transcriptSearch').setAttribute('aria-label', 'Search transcript');
  const copy = button('', 'Copy', () => {
    send('copy');
    copy.textContent = 'Copied';
    setTimeout(() => {
      copy.textContent = 'Copy';
    }, 1400);
  });
  copy.id = 'copyText';
  copy.setAttribute('aria-label', 'Copy transcript');
  $('segCount').before(copy);
  const filters = all('.transcript-header .filter-btn');
  filters.forEach((b, i) =>
    b.setAttribute('aria-label', ['All speakers', 'You only', 'Meeting only'][i]),
  );
  filters.forEach(
    (b, i) =>
      (b.onclick = () => {
        filter = ['all', 'mic', 'meeting'][i];
        applySearch();
      }),
  );
  search.oninput = applySearch;
  function pane(name) {
    body.dataset.pane = name;
    all('[data-pane]')
      .filter((b) => b.tagName === 'BUTTON')
      .forEach((b) => {
        b.classList.toggle('active', b.dataset.pane === name);
        b.setAttribute('aria-pressed', String(b.dataset.pane === name));
      });
  }
  all('#paneButtons button').forEach((b) => (b.onclick = () => pane(b.dataset.pane)));
  function drawer(which) {
    $('chatDrawer').hidden = which !== 'chat';
    $('chatBtn').setAttribute('aria-pressed', String(which === 'chat'));
    $('toc').classList.toggle('open', which === 'outline');
    $('shade').hidden = !which;
    if (which === 'chat') $('chatThread').scrollTop = $('chatThread').scrollHeight;
    else input.blur();
    more(false);
  }
  $('chatBtn').onclick = () => drawer($('chatDrawer').hidden ? 'chat' : null);
  $('shade').onclick = document.querySelector('.chat-x').onclick = () => drawer(null);
  document.querySelector('.chat-hint').textContent = 'Uses your Claude subscription';
  $('chatSend').dataset.ask = 'ask';
  input.maxLength = 1000;
  input.oninput = $('prompt').oninput = enableActions;
  $('prompt').onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing)
      document.querySelector('#quickActionsSlot [data-ask]').click();
  };
  function more(show) {
    $('moreActions').hidden = !show;
    replayTools.setAttribute('aria-expanded', String(show));
    $('more').setAttribute('aria-expanded', String(show));
    if (show) {
      const r = (item.phase === 'live' ? $('more') : replayTools).getBoundingClientRect();
      $('moreActions').style.right = innerWidth - r.right + 'px';
      $('moreActions').style.top = r.bottom + 4 + 'px';
    }
  }
  $('more').onclick = () => more($('moreActions').hidden);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#more,#replayTools')) more(false);
  });
  const question = (button) => (button.id === 'chatSend' ? input : $('prompt')).value.trim();
  function enableActions() {
    all('[data-ask]').forEach((b) => {
      b.disabled =
        !!state.pending || !state.online || !total || (b.dataset.ask === 'ask' && !question(b));
    });
    $('more').disabled = !total || !state.online || !!state.pending;
  }
  all('[data-ask]').forEach(
    (b) =>
      (b.onclick = () => {
        const kind = b.dataset.ask;
        const q = kind === 'ask' ? question(b) : '';
        if (q) {
          input.value = q;
          drawer('chat');
        }
        document.activeElement.blur();
        send('coach', { kind, question: q });
      }),
  );
  function stage(open) {
    $('stageView').classList.toggle('active', open);
    if (open) {
      drawer(null);
      renderStage();
      const scroller = document.querySelector('.stage-prompter');
      scroller.scrollTop = scroller.scrollHeight;
    } else $('stageFeed').replaceChildren();
  }
  const exit = document.querySelector('.stage-exit');
  exit.id = 'stageExit';
  exit.onclick = () => stage(false);
  $('stageBtn').onclick = () => stage(true);
  $('stageJump').hidden = true;
  document.querySelector('.stage-prompter').classList.add('mode-history');
  function renderStage() {
    if (!$('stageView').classList.contains('active')) return;
    text('stageAgenda', item.title);
    text('stagePill', $('statePill').textContent);
    $('stageRec').classList.toggle('off', item.phase !== 'live' || !!item.paused);
    text('stageTimer', $('sessionTimer').textContent);
    const scroller = document.querySelector('.stage-prompter');
    const follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60;
    const rows = item.segments || [];
    for (let n = $('stageFeed').childElementCount; n < rows.length; n++) {
      const row = rows[n];
      $('stageFeed').append(
        el('div', 'stage-hist', clock(row.timestamp - item.startedAt) + '  ' + row.text),
      );
    }
    if (follow) scroller.scrollTop = scroller.scrollHeight;
  }

  function history(open) {
    $('library').hidden = !open;
    $('newSession').hidden = open;
    main.scrollTop = 0;
    if (open) list();
  }
  $('history').onclick = () => {
    history(true);
    send('refresh');
  };
  $('newSessionBtn').onclick = () => history(false);
  $('findSession').oninput = list;
  function list() {
    const query = $('findSession').value.toLowerCase();
    const rows = state.library.filter((m) => m.title.toLowerCase().includes(query));
    const target = $('sessionListItems');
    target.replaceChildren();
    if (!rows.length) target.append(el('p', '', query ? 'No matches.' : 'No saved meetings.'));
    rows.forEach((m) => {
      const row = button('session-item', '', () => send('open', { id: m.id }));
      const date = new Date(m.startedAt);
      const meta =
        date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) +
        ' at ' +
        time(m.startedAt);
      const label = el('span', '');
      label.append(
        el('span', 'session-item-title', m.title),
        el('span', 'session-item-meta', meta + ' · ' + m.source),
      );
      const stats = el(
        'span',
        'session-item-stats',
        m.endedAt ? Math.max(1, Math.round((m.endedAt - m.startedAt) / 60000)) + ' min' : '',
      );
      stats.append(
        el('br', ''),
        document.createTextNode(state.loading === m.id ? 'Opening…' : m.count + ' segments'),
      );
      row.append(label, stats);
      row.disabled = !!state.loading;
      target.append(row);
    });
  }
  function setup() {
    text('account', state.account || 'your CX Ventures account');
    const empty = !$('room').value.trim();
    $('join').disabled = empty || !state.online || !!state.command;
    $('meet').disabled = empty;
    text(
      'storage',
      ($('save').checked
        ? 'Saved to Past Sessions on the mini.'
        : 'Clears five minutes after stopping.') + ' Audio is never saved.',
    );
  }
  $('meet').onclick = () => send('meet', { link: $('room').value });
  $('room').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) $('room').blur();
  };
  $('room').oninput = $('save').onchange = setup;
  $('join').onclick = () =>
    send('start', {
      link: $('room').value,
      title: $('startTitle').value,
      agenda: $('startAgenda').value,
      attendees: $('startAttendees').value,
      minutes: Number($('limit').value),
      save: $('save').checked,
    });
  function header() {
    const active = !!item?.phase;
    const live = item?.phase === 'live';
    const replay = item && !active;
    const ended = item?.phase === 'ended';
    const recording = live && !item.paused;
    $('statusDot').className = 'status-dot ' + (state.online ? 'connected' : 'disconnected');
    $('statusDot').setAttribute('aria-label', state.online ? 'Mac mini connected' : 'Mac mini offline');
    text('headerTitle', replay ? 'Session Replay' : item?.title || '');
    back.hidden = !replay;
    replayTools.hidden = !(replay || ended);
    replayTools.disabled = !total || !!state.pending || !state.online;
    const label = !item
      ? 'Idle'
      : replay
        ? 'Replay'
        : live
          ? recording
            ? 'Live'
            : 'Paused'
          : item.phase;
    text('statePill', label);
    $('statePill').className =
      'state-pill ' +
      (!item
        ? 'idle'
        : recording
          ? 'live'
          : live
            ? 'degraded'
            : replay || ended
              ? 'archived'
              : 'priming');
    $('audioIndicator').classList.toggle('visible', recording);
    $('pauseBtn').style.display = live ? '' : 'none';
    $('startStopBtn').style.display = active ? '' : 'none';
    $('startStopBtn').className = 'btn ' + (live ? 'btn-red' : ended ? 'btn-green' : 'btn-ghost');
    $('pauseBtn').disabled = $('startStopBtn').disabled = !!state.command || item?.phase === 'stopping';
    text('pauseBtn', item?.paused ? 'Resume' : 'Pause');
    text('startStopBtn', ended ? 'Done' : live ? 'Stop' : 'Cancel');
    for (const id of ['chatBtn', 'stageBtn', 'outline', 'sessionTimer']) $(id).hidden = !item;
    $('connection').hidden = !state.offline;
    $('connection').firstElementChild.textContent = state.offline || '';
    let notice = item?.message || '';
    if (live && !item.paused && item.heard) notice = '';
    if (item?.dropped) notice += ' ' + item.dropped + ' unreadable audio clips. There may be gaps.';
    if (ended && !item.saveError)
      notice += item.save && total ? ' Transcript saved on the mini.' : ' Clears in five minutes.';
    if (state.pending && state.pending !== 'ask') notice = 'Coach is working… ' + notice;
    text('notice', notice);
    $('notice').hidden = !notice;
    $('notice').classList.toggle('warn', !!(item?.paused || item?.dropped || item?.saveError || ended));
  }
  function timer() {
    if (!item?.startedAt) {
      text('sessionTimer', '');
      return;
    }
    const ms =
      (item.endedAt || (item.phase ? Date.now() : item.segments?.at(-1)?.timestamp)) - item.startedAt;
    text('sessionTimer', clock(ms));
    text('stageTimer', clock(ms));
    text('statPace', (ms > 30000 ? Math.round((60000 * total) / ms) : 0) + '/m');
    $('endingHint').style.display =
      item.phase === 'live' && item.ends && !body.classList.contains('compact') ? '' : 'none';
    text('endingHint', clock(item.ends - Date.now()) + ' left');
  }
  setInterval(() => {
    if (item?.phase === 'live') timer();
  }, 1000);
  function matches(seg) {
    return (
      (filter === 'all' || filter === seg.source) &&
      seg.text.toLowerCase().includes(search.value.toLowerCase())
    );
  }
  function applySearch() {
    filters.forEach((b, i) => {
      const selected = ['all', 'mic', 'meeting'][i] === filter;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    rendered.forEach((node, i) => {
      node.hidden = !matches(item.segments[i]);
    });
    feed.scrollTop = 0;
    countVisible();
  }
  function countVisible() {
    const count = rendered.filter((node) => !node.hidden).length;
    text('segCount', count);
    $('empty').hidden = count > 0;
    text('empty', rendered.length ? 'No matches' : 'Waiting for speech');
  }
  const empty = el('div', 'empty-state');
  empty.id = 'empty';
  feed.after(empty);
  function jump() {
    feed.scrollTop = 0;
    unseen = 0;
    $('newSegPill').style.display = 'none';
  }
  $('newSegPill').onclick = jump;
  feed.onscroll = () => {
    if (feed.scrollTop < 10 && unseen) jump();
  };
  function transcript() {
    const rows = item.segments || [];
    const newest = !!item.phase;
    const away = feed.scrollTop > 36;
    const oldHeight = feed.scrollHeight;
    const frag = document.createDocumentFragment();
    const count = rendered.length;
    for (let i = count; i < rows.length; i++) {
      const row = rows[i];
      const kind = row.source === 'mic' ? 'mic' : 'meeting';
      const node = el('div', 'seg ' + kind);
      if (row.source === 'system') {
        node.className = 'seg pause-mark';
        node.textContent = row.text;
      } else {
        const words = row.text.trim().split(/\s+/).filter(Boolean).length;
        total += words;
        if (kind === 'mic') you += words;
        else meeting += words;
        const top = el('div', 'seg-top');
        top.append(el('span', 'seg-source ' + kind, kind === 'mic' ? 'You' : 'Meeting'));
        for (const tag of row.signals || []) top.append(el('span', 'signal-tag ' + tag, tag));
        top.append(el('span', 'seg-time', clock(row.timestamp - item.startedAt)));
        node.append(top, el('div', 'seg-text', row.text));
      }
      node.hidden = !matches(row);
      rendered.push(node);
      if (newest) frag.prepend(node);
      else frag.append(node);
    }
    if (rows.length !== count) {
      if (newest) {
        rendered[count - 1]?.classList.remove('newest', 'latest');
        rendered.at(-1).classList.add('newest');
        feed.prepend(frag);
        if (away) {
          feed.scrollTop += feed.scrollHeight - oldHeight;
          unseen += rows.length - count;
          text('newSegPill', unseen + ' new ↑');
          $('newSegPill').style.display = '';
        }
      } else feed.append(frag);
    }
    rendered.at(-1)?.classList.toggle('latest', item.phase === 'live' && !item.paused);
    $('transcriptOrder').style.display = newest ? '' : 'none';
    copy.disabled = !rows.length;
    countVisible();
    text('statSegments', rows.length);
    text('statWords', total);
    text('statYou', item.source === 'Duo' && !you ? '—' : you);
    text('statMeeting', meeting);
  }
  function jumpTo(node, card) {
    drawer(null);
    pane('main');
    card.classList.add('open');
    const offset = $('quickActionsSlot').offsetHeight + $('coachDock').offsetHeight;
    main.scrollTop += node.getBoundingClientRect().top - main.getBoundingClientRect().top - offset - 12;
  }
  function result(c) {
    const kind = c.type.toLowerCase();
    const article = el('article', 'card' + (['review', 'summary'].includes(kind) ? ' card-doc' : ''));
    const head = el('div', 'card-header');
    const content = el('div', 'card-body card-scroll fit');
    const expand = button('card-expand', '⤢', () => {
      const open = article.classList.toggle('open');
      expand.textContent = open ? '−' : '⤢';
      expand.setAttribute('aria-expanded', String(open));
    });
    expand.setAttribute('aria-label', 'Expand ' + c.title);
    head.append(
      el('span', 'card-type ' + kind, c.type),
      el('span', 'card-title', c.title),
      el('span', 'card-time', time(c.at)),
      expand,
    );
    markdown(content, c.body);
    article.append(head, content);
    $('results').append(article);
    const group = el('div', 'toc-section');
    const title = button('toc-card-title', c.title, () => jumpTo(article, article));
    title.prepend(el('span', 'toc-badge ' + kind, kind.slice(0, 3)));
    group.append(title);
    content.querySelectorAll('h1,h2,h3,.doc-subhead').forEach((h) => {
      group.append(button('toc-heading', h.textContent, () => jumpTo(h, article)));
    });
    $('tocEntries').append(group);
  }
  function coach(cards) {
    const target = $('coachHistory');
    const wasOpen = target.firstChild?.open;
    target.replaceChildren();
    if (!cards.length) return;
    const history = el('details', 'coach-history');
    history.open = wasOpen ?? item.phase !== 'live';
    history.append(
      el('summary', '', (item.phase === 'live' ? 'Earlier' : 'Coach') + ' · ' + cards.length),
    );
    const list = el('ol', 'coach-history-list');
    for (const c of cards) {
      const row = el('li', 'coach-history-item');
      const value = el('div', 'coach-body');
      value.append(el('div', 'coach-phrasing', c.title), el('div', 'coach-why', c.body));
      row.append(
        el('span', 'coach-kind ' + (c.type === 'Pulse' ? 'pulse' : 'asked'), c.type),
        value,
        el('span', 'coach-history-time', time(c.at)),
      );
      list.append(row);
    }
    history.append(list);
    target.append(history);
  }
  function chat(cards) {
    const thread = $('chatThread');
    thread.replaceChildren();
    text('chatSub', item.title);
    function message(user, value) {
      const row = el('div', 'chat-msg ' + (user ? 'user' : 'assistant'));
      if (user) row.append(el('div', 'chat-text', value));
      else {
        const doc = el('div', 'card-body');
        markdown(doc, value);
        row.append(doc);
      }
      thread.append(row);
    }
    for (const c of cards.reverse()) {
      if (!['You', 'CXMeetings'].includes(c.title)) message(true, c.title);
      message(c.title === 'You', c.body);
    }
    if (state.pending === 'ask') thread.append(el('div', 'chat-thinking', 'Thinking…'));
    if (!thread.childElementCount)
      thread.append(el('div', 'chat-note', 'Ask about the transcript, agenda or next steps.'));
    thread.scrollTop = thread.scrollHeight;
  }
  function cards() {
    const byID = new Map();
    for (const c of [...state.replies, ...(item.cards || [])]) byID.set(c.id, c);
    const allCards = [...byID.values()];
    const key = JSON.stringify([item.phase, state.pending, allCards.map((c) => c.id)]);
    if (cardKey === key) return;
    const first = !cardKey;
    cardKey = key;
    const discussion = allCards.filter((c) => c.type === 'Chat');
    chat(discussion);
    const history = allCards.filter((c) => c.type === 'Coach' || c.type === 'Pulse');
    const docs = allCards.filter((c) => !['Coach', 'Pulse', 'Chat'].includes(c.type));
    const latest = history[0];
    const showLatest = latest && (item.phase === 'live' || latest === state.replies[0]);
    $('coachSlot').replaceChildren();
    if (showLatest) {
      const strip = el('div', 'coach-strip asked');
      const value = el('div', 'coach-body');
      value.append(el('div', 'coach-phrasing', latest.title), el('div', 'coach-why', latest.body));
      strip.append(el('span', 'coach-kind asked', latest.type), value);
      $('coachSlot').append(strip);
    }
    coach(showLatest ? history.slice(1) : history);
    text('statActions', docs.length);
    $('results').replaceChildren();
    $('tocEntries').replaceChildren();
    docs.forEach(result);
    if (!docs.length) {
      $('tocEntries').append(el('p', 'chat-note', 'No cards yet.'));
      if (!history.length)
        $('results').append(
          el('div', 'empty-state', item.phase === 'live' ? 'Listening for speech…' : 'No saved cards.'),
        );
    }
    if (!first && state.replies[0] && state.replies[0].type !== 'Chat') main.scrollTop = 0;
  }
  function reset() {
    stage(false);
    drawer(null);
    pane('transcript');
    input.value = $('prompt').value = search.value = '';
    filter = 'all';
    rendered = [];
    total = you = meeting = 0;
    cardKey = '';
    feed.replaceChildren();
    jump();
    applySearch();
    main.scrollTop = 0;
    $('toc').scrollTop = 0;
    $('coachHistory').replaceChildren();
    $('results').replaceChildren();
    $('chatThread').replaceChildren();
    $('coachSlot').replaceChildren();
    $('tocEntries').replaceChildren();
    $('sessionListItems').replaceChildren();
    text('agendaItems', item?.agenda || '');
    $('agendaPanel').classList.toggle('hidden', !item?.agenda);
    $('agendaProgress').hidden = true;
    if (item?.phase) {
      for (const id of ['room', 'startTitle', 'startAgenda', 'startAttendees']) $(id).value = '';
      $('save').checked = false;
      $('limit').value = '60';
      history(false);
    }
  }
  window.duoUpdate = (next) => {
    const previous = item;
    const oldState = state;
    state = next;
    item = state.item;
    if (
      !oldState.library ||
      oldState.theme !== state.theme ||
      JSON.stringify(oldState.appearance) !== JSON.stringify(state.appearance)
    )
      appearance();
    if (!oldState.library || !!oldState.spread !== !!state.spread) {
      drawer(null);
      if (state.spread) {
        replayTools.before($('themeBtn'));
        outline.before($('chatBtn'));
        outline.after($('stageBtn'));
      } else {
        document.querySelector('.header-right').before($('themeBtn'), $('chatBtn'), $('stageBtn'));
      }
    }
    body.classList.toggle('compact', !state.spread);
    body.classList.toggle('meeting', !!item);
    layout.style.setProperty('--left', (state.spread?.left || 260) + 'px');
    layout.style.setProperty('--gap', (state.spread?.gap || 0) + 'px');
    layout.classList.toggle('three-col', !!item);
    $('idleOverlay').hidden = !!item;
    $('statsBar').hidden = !item;
    $('statsBar').classList.toggle('visible', !!item);
    $('quickActionsSlot').hidden = item?.phase !== 'live';
    $('coachHead').hidden = item?.phase !== 'live';
    main.dataset.focus = 'full';
    if (previous?.id !== item?.id || !oldState.library || !!previous?.phase !== !!item?.phase) reset();
    if (item) {
      transcript();
      timer();
      $('endingHint').hidden = false;
      if (state.pending === 'ask' && oldState.pending !== 'ask') input.value = $('prompt').value = '';
      cards();
      enableActions();
    } else {
      $('endingHint').hidden = true;
      setup();
      if (!$('library').hidden) list();
    }
    header();
    if (item) renderStage();
  };
  // Keep the replay uncluttered while retaining on-demand coach actions.
  const replayTools = button('btn btn-ghost', 'Coach ▾', () => more($('moreActions').hidden));
  replayTools.id = 'replayTools';
  $('chatBtn').before(replayTools);
})();
