
(function() {
  // ─── DOM Refs ───────────────────────────────────────────────
  var statusDot = document.getElementById('statusDot');
  var headerTitle = document.getElementById('headerTitle');
  var statePill = document.getElementById('statePill');
  var endingHintEl = document.getElementById('endingHint');
  var sessionTimerEl = document.getElementById('sessionTimer');
  var startStopBtn = document.getElementById('startStopBtn');
  var newMeetingBtn = document.getElementById('newMeetingBtn');
  var statsBar = document.getElementById('statsBar');
  var layout = document.getElementById('layout');
  var transcriptFeed = document.getElementById('transcriptFeed');
  var segCountEl = document.getElementById('segCount');
  var mainCol = document.getElementById('mainCol');
  var idleOverlay = document.getElementById('idleOverlay');
  var quickActionsSlot = document.getElementById('quickActionsSlot');
  // The coach card sticks under Quick Actions, whose height changes with the
  // session state and the window width — track it rather than guess.
  function syncQuickActionsHeight() {
    if (!mainCol || !quickActionsSlot) return;
    mainCol.style.setProperty('--qa-height', quickActionsSlot.offsetHeight + 'px');
  }
  if (window.ResizeObserver && quickActionsSlot) {
    new ResizeObserver(syncQuickActionsHeight).observe(quickActionsSlot);
  }
  var resultsEl = document.getElementById('results');
  function jumpToTurn(id) {
    var entry = segById.get(id);
    if (!entry) return;
    if (!entry.el.isConnected) renderAllSegments();
    document.getElementById('transcriptSearch').value = '';
    window.setFilter('all', document.querySelector('.filter-btn'));
    entry.el.scrollIntoView({ block: 'center' });
    entry.el.classList.add('fu-target');
    setTimeout(function() { entry.el.classList.remove('fu-target'); }, 2800);
  }
  var followUp = window.createFollowUp({
    jump: jumpToTurn, toast: showToast, attach: chatAttach,
    draft: function(data) {
      chatOpen(false);
      if (data.message) chatReceive(data.message);
      if (data.messageId) {
        var row = document.querySelector('.chat-msg[data-chat-id="' + CSS.escape(data.messageId) + '"]');
        if (row) row.scrollIntoView({ block: 'center' });
      }
    }
  });
  var suggestions = window.createSuggestionView({
    jump: jumpToTurn, send: wsSend, toast: showToast, log: followUp.log, logCard: logCard, results: resultsEl,
  });
  function logCard(verb, card) {
    if (card) followUp.log(verb, card.dataset.attention || 'result', card.id.slice(7));
  }
  document.addEventListener('copy', function() {
    var node = window.getSelection()?.anchorNode?.parentElement;
    if (node?.closest('.coach-strip')) followUp.log('copy', 'coach');
    else if (node?.closest('#pulseSlot')) followUp.log('copy', 'pulse');
    else if (node) logCard('copy', node.closest('.card'));
  });
  var tocEntries = document.getElementById('tocEntries');
  var agendaPanel = document.getElementById('agendaPanel');
  var agendaItemsEl = document.getElementById('agendaItems');
  var agendaWarningsEl = document.getElementById('agendaWarnings');
  var agendaProgressEl = document.getElementById('agendaProgress');
  var intelStatusEl = document.getElementById('intelStatus');
  var intelStatusTextEl = document.getElementById('intelStatusText');
  var toastStackEl = document.getElementById('toastStack');
  var transcriptOrderEl = document.getElementById('transcriptOrder');
  var coachSlot = document.getElementById('coachSlot');
  var coachHistoryEl = document.getElementById('coachHistory');
  var coachHistory = [];          // every card this session, oldest first
  var coachHistoryOpen = false;   // the user's toggle survives re-renders
  var coachHistoryHeight = 0;     // px the user dragged the list to; 0 = its natural height
  try { coachHistoryHeight = parseInt(localStorage.getItem('mc-coach-history-h'), 10) || 0; } catch (e) { /* non-fatal */ }

  // Opt-in monitor state — authoritative copy lives on the server and is
  // synced via feature.state broadcasts.
  var featureState = { factcheck: false, coach: false };
  var factFlagCards = new Map();
  var coachExpireTimer = null;
  var pendingGoals = '';
  // The calendar end of a meeting started from an invite chip; sent after the
  // session is live, the same way the goals are.
  var pendingEndsAt = null;
  // The start form's prep brief, sent after the session is live the same way:
  // { prepId, brief } for a staged prep, { brief, sources } for the Prep button's.
  var pendingPrep = null;

  // ─── Coach: pulse, questions, answer card ─────────────────
  // Progressive disclosure. The coach head is one line: the latest pulse
  // (dot + one-line read) and the three questions. The answer card under it
  // appears only when someone asked, a read escalates, or it is a close-out.
  // Everything else is one click away in Earlier.
  var pulseSlot = document.getElementById('pulseSlot');
  var coachHeadEl = document.getElementById('coachHead');
  var latestPulse = null;
  var pulseHistory = [];          // every read this session, oldest first
  // The card under the head: { pulse, kind }. 'asked': someone asked, and a
  // timer read never replaces it. 'view': opened from the head, follows the
  // latest read. 'auto': an escalation or a close-out the timer produced.
  var pulseAnswer = null;
  var dismissedPulseIds = {};
  var autoPulseRunning = false;   // a timer read is in flight
  var PULSE_STATUS = { on_track: 'On track', drifting: 'Drifting', stuck: 'Stuck' };
  var ASKED_TRIGGERS = { 'check-in': 1, missed: 1, manual: 1 };
  // Busy since (ms) per question, 0 when idle. The server's ask.state drives
  // it, so a hotkey press from another app shows here too.
  var askBusy = { checkin: 0, missed: 0, suggest: 0, wrapup: 0 };
  var COACH_ASK_TIMEOUT_MS = 120000;
  var COACH_ASK_LABELS = { checkin: 'How am I doing?', missed: 'Missed anything?', suggest: 'Suggest', wrapup: 'Wrap-up check' };
  var COACH_ASK_TITLES = {
    checkin: 'How you are coming across, and whether you are getting what you came for. About 30s.',
    missed: 'What went by unhandled: unanswered questions, dropped points, loose commitments. About 30s.',
    suggest: 'The one thing to say or ask next. Uses the Quick Actions box as its focus. Usually a few seconds.',
  };
  var COACH_ASK_KEYS = { checkin: '1', missed: '2', suggest: '3' };
  var coachMenuOpen = false;

  function attrText(s) { return escapeHtml(String(s || '')).replace(/"/g, '&quot;'); }

  // taskable: each item gets a Task button that drafts it into the chat.
  function pulseList(title, items, cls, taskable) {
    if (!items || !items.length) return '';
    return '<div class="pulse-section ' + cls + '">' +
      '<div class="pulse-section-title">' + escapeHtml(title) + '</div>' +
      '<ul class="pulse-list">' + items.map(function(i) {
        return '<li>' + escapeHtml(i.text || '') +
          (taskable && i.text ? '<button class="pulse-task" type="button" data-chat-act="task-pulse" data-task-text="' + attrText(i.text) +
            '" data-task-why="' + attrText(i.why || '') + '" title="Draft this as a CXTasks task in the chat">+ Task</button>' : '') +
          (i.why ? '<span class="pulse-why">' + escapeHtml(i.why) + '</span>' : '') + '</li>';
      }).join('') + '</ul></div>';
  }

  function pulseLabel(p) {
    if (p.trigger === 'check-in') return 'How am I doing?';
    if (p.mode === 'missed') return 'Missed anything?';
    if (p.mode === 'closeout') return 'Close out';
    return 'Pulse';
  }

  function renderPulse() {
    if (!pulseSlot) return;
    var p = pulseAnswer && pulseAnswer.pulse;
    if (!p) { pulseSlot.innerHTML = ''; pulseSlot.removeAttribute('data-keep'); return; }
    var closeout = p.mode === 'closeout';
    var missed = p.mode === 'missed';
    // Quiet hides the pulse card, except the end-of-call list, a Missed
    // anything? read, and any read you asked for.
    if (closeout || missed || pulseAnswer.kind === 'asked') pulseSlot.setAttribute('data-keep', '');
    else pulseSlot.removeAttribute('data-keep');
    var meta = p.minutesIn + ' min in' +
      (p.minutesLeft !== null && p.minutesLeft !== undefined ? ' \u00b7 ' + Math.max(0, p.minutesLeft) + ' left' : '') +
      ' \u00b7 ' + formatTime(new Date(p.createdAt).toISOString());
    pulseSlot.innerHTML = '<div class="pulse-card' + (closeout ? ' closeout' : '') + (missed ? ' missed' : '') + '">' +
      '<div class="pulse-head">' +
        '<span class="pulse-label">' + escapeHtml(pulseLabel(p)) + '</span>' +
        '<span class="pulse-status ' + escapeHtml(p.status) + '">' + escapeHtml(PULSE_STATUS[p.status] || p.status) + '</span>' +
        '<span class="pulse-meta">' + escapeHtml(meta) + '</span>' +
        '<button class="pulse-chat" type="button" data-chat-act="pulse" title="Ask about this read in the chat">Add to chat</button>' +
        '<button class="coach-close" data-coach="dismiss-pulse" title="Dismiss">&times;</button>' +
      '</div>' +
      '<div class="pulse-read">' + escapeHtml(p.read) + '</div>' +
      (closeout ? '' : pulseList('Escalate now', p.escalations, 'escalate')) +
      (missed
        ? ((p.missed || []).length
            ? pulseList('You may have missed', p.missed, 'missed-list')
            : '<div class="pulse-empty">Nothing slipped by so far.</div>')
        : '') +
      pulseList(closeout ? 'Before the call ends' : 'Close out before the end', closeout ? (p.closeOut.length ? p.closeOut : p.escalations).slice(0,1) : p.closeOut, 'closeout-list', true) +
    '</div>';
  }

  function addPulseHistory(p) {
    for (var i = 0; i < pulseHistory.length; i++) {
      if (pulseHistory[i].id === p.id) return;
    }
    pulseHistory.push(p);
  }

  function setPulseHistory(list) {
    pulseHistory = (list || []).slice().sort(function(a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    renderCoachHistory();
  }

  // A read arrived (live, or replayed on reconnect).
  function onPulse(p) {
    if (!p) return;
    latestPulse = p;
    addPulseHistory(p);
    if (!ASKED_TRIGGERS[p.trigger]) autoPulseRunning = false;
    if (dismissedPulseIds[p.id]) {
      // Dismissed before a reconnect replayed it.
    } else if (ASKED_TRIGGERS[p.trigger]) {
      pulseAnswer = { pulse: p, kind: 'asked' };
    } else if (pulseAnswer && pulseAnswer.kind === 'asked') {
      // Keep what they asked for; the head's dot already shows this read.
    } else if (pulseAnswer && pulseAnswer.kind === 'view') {
      pulseAnswer = { pulse: p, kind: 'view' };
    } else if ((p.escalations || []).length || p.mode === 'closeout') {
      pulseAnswer = { pulse: p, kind: 'auto' };
    } else {
      pulseAnswer = null;
    }
    renderPulse();
    renderCoachHead();
    renderCoachHistory();
  }

  // Replay, or a meeting that just ended: show the last read as it was.
  function setPulse(p) {
    latestPulse = p || null;
    pulseAnswer = p ? { pulse: p, kind: 'view' } : null;
    renderPulse();
  }

  function resetAskBusy() {
    for (var k in askBusy) askBusy[k] = 0;
  }

  window.clearPulse = function() {
    latestPulse = null;
    pulseAnswer = null;
    pulseHistory = [];
    dismissedPulseIds = {};
    autoPulseRunning = false;
    coachMenuOpen = false;
    resetAskBusy();
    renderPulse();
    renderCoachHead();
  };

  function dismissPulse() {
    if (pulseAnswer) { dismissedPulseIds[pulseAnswer.pulse.id] = 1; followUp.log('dismiss', 'pulse', pulseAnswer.pulse.id); }
    pulseAnswer = null;
    renderPulse();
  }

  // The head's dot and read: open the latest read in full, or close it.
  function togglePulseView() {
    if (!latestPulse) return;
    if (pulseAnswer && pulseAnswer.pulse.id === latestPulse.id) { dismissPulse(); return; }
    followUp.log('open', 'pulse', latestPulse.id);
    delete dismissedPulseIds[latestPulse.id];
    pulseAnswer = { pulse: latestPulse, kind: 'view' };
    renderPulse();
  }

  function setAskBusy(kind, busy) {
    if (!(kind in askBusy)) return;
    var since = busy ? Date.now() : 0;
    askBusy[kind] = since;
    if (busy) {
      // Never strand a button on "Reading" if the answer is lost.
      setTimeout(function() {
        if (askBusy[kind] === since) { askBusy[kind] = 0; renderCoachHead(); }
      }, COACH_ASK_TIMEOUT_MS);
    }
    renderCoachHead();
  }

  // One of the coach's questions: a head button, the menu, or Ctrl+Opt+1-3.
  window.coachAsk = function(kind) {
    if (!(kind in askBusy) || askBusy[kind]) return;
    if (!((sessionState === 'live' || sessionState === 'degraded') && !isReplay)) return;
    var msg;
    var promptEl = null;
    if (kind === 'suggest') {
      promptEl = document.getElementById('quickPrompt');
      var focus = promptEl ? promptEl.value.trim() : '';
      msg = { type: 'coach.ask', focus: focus || undefined };
    } else {
      msg = { type: 'pulse.request', kind: kind === 'wrapup' ? 'closeout' : kind };
    }
    if (!wsSend(msg)) {
      showToast('Not connected \u2014 ' + COACH_ASK_LABELS[kind] + ' was not sent.', { error: true });
      return;
    }
    if (promptEl) promptEl.value = '';
    coachMenuOpen = false;
    setAskBusy(kind, true);
  };

  function coachMenuItem(action, label, hint) {
    return '<button role="menuitem" data-coach="' + action + '">' + escapeHtml(label) +
      '<span class="coach-menu-hint">' + escapeHtml(hint) + '</span></button>';
  }

  function coachMenuToggle(feature, label, on) {
    return '<button role="menuitemcheckbox" aria-checked="' + (on ? 'true' : 'false') + '" data-coach="toggle-' + feature + '">' +
      escapeHtml(label) + '<span class="coach-menu-state' + (on ? ' on' : '') + '">' + (on ? 'On' : 'Off') + '</span></button>';
  }

  function renderCoachHead() {
    if (!coachHeadEl) return;
    if (!((sessionState === 'live' || sessionState === 'degraded') && !isReplay)) {
      coachHeadEl.innerHTML = '';
      return;
    }
    var p = latestPulse;
    var pulsePart;
    if (p) {
      var open = !!(pulseAnswer && pulseAnswer.pulse.id === p.id);
      pulsePart = '<button class="coach-head-pulse" data-coach="pulse" aria-expanded="' + (open ? 'true' : 'false') + '"' +
        ' title="' + attrText(p.read) + '">' +
        '<span class="pulse-dot ' + escapeHtml(p.status) + '"></span>' +
        '<span class="coach-head-status">' + escapeHtml(PULSE_STATUS[p.status] || p.status) + '</span>' +
        '<span class="coach-head-read">' + escapeHtml(p.read) + '</span>' +
      '</button>';
    } else {
      pulsePart = '<span class="coach-head-pulse"><span class="coach-head-read">' +
        (autoPulseRunning ? 'Reading the meeting&hellip;' : 'First read about five minutes in') + '</span></span>';
    }
    var note = '';
    if (askBusy.wrapup) note = '<span class="coach-head-note">Wrap-up check&hellip;</span>';
    else if (autoPulseRunning && p) note = '<span class="coach-head-note">reading&hellip;</span>';
    var asks = ['checkin', 'missed', 'suggest'].map(function(kind) {
      var busy = !!askBusy[kind];
      return '<button class="coach-ask' + (busy ? ' busy' : '') + '" data-ask="' + kind + '"' +
        (busy ? ' aria-busy="true"' : '') +
        ' title="' + attrText(COACH_ASK_TITLES[kind]) + ' &#8963;&#8997;' + COACH_ASK_KEYS[kind] + '">' +
        (busy ? (kind === 'suggest' ? 'Thinking&hellip;' : 'Reading&hellip;') : escapeHtml(COACH_ASK_LABELS[kind])) +
      '</button>';
    }).join('');
    coachHeadEl.innerHTML = '<div class="coach-head">' +
      '<span class="coach-head-title">Coach</span>' +
      pulsePart + note +
      discDialHtml() +
      '<span class="coach-asks">' + asks + '</span>' +
      '<button class="coach-more" data-coach="menu" aria-haspopup="menu" aria-expanded="' + (coachMenuOpen ? 'true' : 'false') + '"' +
        ' title="Wrap-up check, self-review, coach and fact-check">&#8943;</button>' +
      '<div class="coach-menu" role="menu"' + (coachMenuOpen ? '' : ' hidden') + '>' +
        coachMenuItem('wrapup', 'Wrap-up check', askBusy.wrapup ? 'running' : 'what to settle before the end') +
        coachMenuItem('review', 'Full self-review', 'scorecard so far') +
        '<div class="coach-menu-sep"></div>' +
        coachMenuToggle('coach', 'Coach cards', featureState.coach) +
        coachMenuToggle('factcheck', 'Fact-check', featureState.factcheck) +
        '<div class="coach-menu-note">&#8963;&#8997;1 How am I doing? &middot; &#8963;&#8997;2 Missed anything? &middot; &#8963;&#8997;3 Suggest. They work from any app while the meeting is live. &#8963;&#8997;0 cycles Quiet, Glance and Full.</div>' +
      '</div>' +
    '</div>';
    // The "Listening" status rides in the head as its dot (its text is the
    // tooltip). The element is moved, not copied, so the warn badge keeps its
    // handler; replacing innerHTML above detached it.
    var headRow = coachHeadEl.querySelector('.coach-head');
    if (headRow && intelStatusEl) headRow.insertBefore(intelStatusEl, headRow.children[1] || null);
  }

  // One listener for everything in the coach area: the markup is rebuilt on
  // every change, so per-element handlers would not survive.
  document.addEventListener('click', function(e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-ask],[data-coach]') : null;
    if (!target) {
      if (coachMenuOpen && !(e.target && e.target.closest && e.target.closest('.coach-menu'))) {
        coachMenuOpen = false;
        renderCoachHead();
      }
      return;
    }
    var ask = target.getAttribute('data-ask');
    if (ask) { window.coachAsk(ask); return; }
    switch (target.getAttribute('data-coach')) {
      case 'menu': coachMenuOpen = !coachMenuOpen; renderCoachHead(); break;
      case 'pulse': togglePulseView(); renderCoachHead(); break;
      case 'dismiss-pulse': dismissPulse(); renderCoachHead(); break;
      case 'dismiss-live': followUp.log('dismiss', 'coach'); dismissCoachCard('live'); break;
      case 'dismiss-asked': followUp.log('dismiss', 'coach'); dismissCoachCard('asked'); break;
      case 'wrapup': window.coachAsk('wrapup'); break;
      case 'review': coachMenuOpen = false; window.triggerAction('review'); renderCoachHead(); break;
      case 'toggle-coach': window.toggleFeature('coach'); break;
      case 'toggle-factcheck': window.toggleFeature('factcheck'); break;
    }
  });

  // Ctrl+Opt+1/2/3. Inside the app the native global hotkey claims these
  // first, from any app; this covers a plain browser. e.code, because Option
  // turns e.key into a symbol.
  document.addEventListener('keydown', function(e) {
    if (!e.ctrlKey || !e.altKey || e.metaKey) return;
    var kind = { Digit1: 'checkin', Digit2: 'missed', Digit3: 'suggest' }[e.code];
    if (!kind) return;
    e.preventDefault();
    window.coachAsk(kind);
  });

  // ─── State ──────────────────────────────────────────────────
  var params = new URLSearchParams(window.location.search);
  var replaySessionId = params.get('session');
  var isReplay = !!replaySessionId;

  var ws = null;
  var sessionState = 'idle';
  var sessionId = null;
  var sessionTitle = '';
  var sessionStartTime = null;
  // Progress text + safety watchdog for the 'ending' state. The server runs
  // post-meeting workers (summary + self-review) before broadcasting 'archived';
  // if that terminal event never arrives (server error, dropped socket), the
  // watchdog flips the UI to 'archived' so it can never strand on "Ending…".
  var endingMessage = '';
  var endingWatchdog = null;
  // > the server's 240s worker grace window (END_GRACE_MS) so this only fires on
  // a true hang (server froze before the terminal broadcast), not a slow-but-
  // legitimate Opus wrap-up that's about to settle on its own.
  var ENDING_WATCHDOG_MS = 300000; // 5 min
  var timerInterval = null;
  var totalWords = 0;
  var micWords = 0;
  var meetingWords = 0;
  var segments = [];
  // seg id -> { el, wordCount, source } for the stitcher's in-place growth.
  var segById = new Map();
  var currentFilter = 'all';
  var autoScroll = true;
  var actionCards = new Map();
  var announcedSuggestions = new Set(); // screen-reader announcements, once per card
  // actionId -> generated HTML mockup string, for Open-in-tab / Download.
  var mockupHtml = new Map();
  var headingIdCounter = 0;
  var availableProjects = [];
  var availableContextSources = [];

  // Pre-fetch projects and context sources for the start form
  fetch('/projects').then(function(r) { return r.json(); }).then(function(d) {
    availableProjects = d.projects || [];
  }).catch(function() {});
  fetch('/context-sources').then(function(r) { return r.json(); }).then(function(d) {
    availableContextSources = d.items || [];
  }).catch(function() {});

  // ─── Agenda Editor (session setup) ─────────────────────────
  // State machine for the agenda input area on the idle screen.
  // kind: 'raw'         — textarea visible, Extract available, Start active
  //       'extracting'  — textarea read-only, spinner, Start DISABLED
  //       'extracted'   — editable list replaces textarea, Start active
  //       'empty'       — textarea + notice "no items found", Start active (uses raw)
  //       'error'       — textarea + red notice, Start active (uses raw)
  var agendaState = { kind: 'raw' };
  var agendaRawSnapshot = ''; // preserves the original paste across revert
  var agendaAbortController = null;
  var agendaExtractGen = 0;

  function setAgendaState(next) {
    agendaState = next;
    if (next.kind !== 'extracting') stopPrepTimer();
    renderAgendaEditor();
    refreshStartButton();
  }

  // Meeting prep (POST /meeting/prep): the calendar meeting the form was
  // filled from (its attendees carry email addresses), the last result, and
  // a 1s ticker for the elapsed counter while the agent works.
  var appliedMeeting = null;
  var prepResult = null;
  var prepTimer = null;

  function startPrepTimer(startedAt) {
    stopPrepTimer();
    prepTimer = setInterval(function() {
      var el = document.getElementById('prepElapsed');
      if (el) el.textContent = Math.round((Date.now() - startedAt) / 1000) + 's';
    }, 1000);
  }

  function stopPrepTimer() {
    if (prepTimer) { clearInterval(prepTimer); prepTimer = null; }
  }

  function escapeAttr(s) { return escapeHtml(String(s)).replace(/"/g, '&quot;'); }

  function renderPrepBrief() {
    var host = document.getElementById('prepBrief');
    if (!host) return;
    if (!prepResult || !prepResult.brief) { host.innerHTML = ''; return; }
    var st = prepResult.stats || {};
    var plural = function(n, w) { return (n || 0) + ' ' + w + (n === 1 ? '' : 's'); };
    var meta = prepResult.mode === 'staged'
      ? 'prepared ahead by Claude' + ((prepResult.sources || []).length ? ' \u00b7 ' + plural(prepResult.sources.length, 'source') : '')
      : (prepResult.mode === 'web' ? 'researched' : 'from your records only — web research didn’t finish') +
      ' · ' + plural(st.emails, 'email') + (st.pastMeetings ? ' · ' + plural(st.pastMeetings, 'past meeting') : '') +
      (st.vaultNotes ? ' · ' + plural(st.vaultNotes, 'note') : '');
    var sources = (prepResult.sources || []).filter(function(x) {
      return x && typeof x.url === 'string' && /^https?:\/\//.test(x.url);
    }).map(function(x) {
      return '<a href="' + escapeAttr(x.url) + '" target="_blank" rel="noopener">' + escapeHtml(x.title || x.url) + '</a>';
    }).join(' &middot; ');
    host.innerHTML = '<details class="prep-brief" open>' +
      '<summary>Prep brief<span class="prep-brief-meta">' + escapeHtml(meta) + '</span></summary>' +
      '<div class="prep-brief-body">' + renderMarkdown(prepResult.brief) + '</div>' +
      (sources ? '<div class="prep-brief-sources">Sources: ' + sources + '</div>' : '') +
    '</details>';
  }

  // The server streams NDJSON — one JSON event per line.
  function readNdjson(body, onEvent) {
    var reader = body.getReader();
    var decoder = new TextDecoder();
    var buf = '';
    function emit(line) {
      line = line.trim();
      if (!line) return;
      var evt;
      try { evt = JSON.parse(line); } catch (e) { return; }
      onEvent(evt);
    }
    function pump() {
      return reader.read().then(function(chunk) {
        if (chunk.done) { emit(buf); return; }
        buf += decoder.decode(chunk.value, { stream: true });
        var lines = buf.split('\n');
        buf = lines.pop();
        lines.forEach(emit);
        return pump();
      });
    }
    return pump();
  }

  function refreshStartButton() {
    var btn = document.getElementById('startBtn');
    if (!btn) return;
    var wsConnected = ws && ws.readyState === WebSocket.OPEN;
    var consent = document.getElementById('consentCheck');
    var consentOk = !consent || consent.checked;
    btn.disabled = !wsConnected || agendaState.kind === 'extracting' || !consentOk;
    btn.title = consentOk ? '' : 'Confirm the consent checkbox to start';
  }
  window.refreshStartButton = refreshStartButton;

  function currentTextareaValue() {
    var ta = document.getElementById('startAgenda');
    return ta ? ta.value : '';
  }

  function snapshotEditorItems() {
    var inputs = document.querySelectorAll('.agenda-editor-input');
    var out = [];
    for (var i = 0; i < inputs.length; i++) {
      var v = inputs[i].value.replace(/\s+/g, ' ').trim(); // one agenda line per item
      if (v) out.push(v);
    }
    return out;
  }

  // Agenda items are textareas that grow to fit, so a long question wraps
  // instead of being cut off. scrollHeight is 0 while the form is hidden —
  // leave rows="1" in charge then rather than collapsing the box.
  window.autosizeAgendaItem = function(el) {
    el.style.height = 'auto';
    if (!el.scrollHeight) { el.style.height = ''; return; }
    el.style.height = (el.scrollHeight + el.offsetHeight - el.clientHeight) + 'px';
  };

  function autosizeAgendaItems() {
    var inputs = document.querySelectorAll('.agenda-editor-input');
    for (var i = 0; i < inputs.length; i++) window.autosizeAgendaItem(inputs[i]);
  }
  window.addEventListener('resize', autosizeAgendaItems);

  // Enter would split one item into two lines — and collectAgendaString
  // joins items with newlines, so it would silently become two items.
  window.agendaItemKeydown = function(e) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      e.target.blur();
    }
  };

  function renderAgendaEditor() {
    var host = document.getElementById('agendaEditor');
    if (!host) return;

    if (agendaState.kind === 'extracted') {
      var items = agendaState.items || [];
      var listHtml = '<div class="agenda-editor-list" id="agendaItemList">';
      for (var i = 0; i < items.length; i++) {
        listHtml += '<div class="agenda-editor-row">' +
          '<textarea class="agenda-editor-input" rows="1" oninput="autosizeAgendaItem(this)" onkeydown="agendaItemKeydown(event)">' + escapeHtml(items[i]) + '</textarea>' +
          '<button type="button" class="agenda-editor-remove" onclick="removeAgendaItem(' + i + ')" title="Remove">×</button>' +
        '</div>';
      }
      listHtml += '</div>';
      host.innerHTML = listHtml +
        '<div class="agenda-edit-actions">' +
          '<button type="button" class="btn btn-ghost" onclick="addAgendaItem()">+ Add item</button>' +
          '<button type="button" class="btn btn-ghost" onclick="revertToRawAgenda()">Start over with raw text</button>' +
          '<span class="agenda-editor-count">' + items.length + ' item' + (items.length === 1 ? '' : 's') + '</span>' +
        '</div>';
      autosizeAgendaItems();
      return;
    }

    // raw / extracting / empty / error — all show the textarea.
    var readonly = agendaState.kind === 'extracting' ? ' readonly' : '';
    var value = agendaRawSnapshot || '';
    var textarea = '<textarea id="startAgenda" rows="5" placeholder="Your notes or agenda items (optional)&#10;&#10;…then Prep this meeting, or type one item per line" oninput="onAgendaTextareaInput()"' + readonly + '>' + escapeHtml(value) + '</textarea>';
    var helper = '<div class="agenda-helper">Prep reads your email with the attendees, researches them and their companies, and drafts a tracked agenda — anything you type here comes first.</div>';

    var buttonLabel, disabled = '', cancel = '', progress = '';
    if (agendaState.kind === 'extracting') {
      buttonLabel = '<span class="agenda-edit-spinner"></span>' + (agendaState.prep ? 'Prepping…' : 'Building agenda…');
      disabled = ' disabled';
      if (agendaState.prep) {
        cancel = '<button type="button" class="btn btn-ghost" onclick="revertToRawAgenda()">Cancel</button>' +
          '<span class="prep-elapsed" id="prepElapsed">' + Math.round((Date.now() - agendaState.startedAt) / 1000) + 's</span>';
        var lines = (agendaState.lines || []).slice(-5);
        progress = '<div class="prep-progress">' + lines.map(function(l) {
          return '<div class="prep-line">' + escapeHtml(l) + '</div>';
        }).join('') + '</div>';
      }
    } else {
      buttonLabel = 'Prep this meeting';
    }

    var status = '';
    if (agendaState.kind === 'empty') {
      status = '<span class="agenda-edit-status empty">' + escapeHtml(agendaState.message || 'No items found — edit and try again, or start with the raw text.') + '</span>';
    } else if (agendaState.kind === 'error') {
      status = '<span class="agenda-edit-status error">' + escapeHtml(agendaState.message || 'Could not build an agenda — edit the notes and try again.') + '</span>';
    }

    host.innerHTML = textarea + helper +
      '<div class="agenda-edit-actions">' +
        '<button type="button" class="btn btn-ghost" id="extractAgendaBtn" onclick="prepMeeting()"' + disabled + '>' + buttonLabel + '</button>' +
        cancel + status +
      '</div>' + progress;
  }

  window.onAgendaTextareaInput = function() {
    agendaRawSnapshot = currentTextareaValue();
    // Only flip to 'raw' when we're exiting a terminal state. When already
    // 'raw' we just update the button's disabled flag without a full re-render
    // so focus and caret are preserved.
    if (agendaState.kind === 'raw') return;
    if (agendaState.kind === 'empty' || agendaState.kind === 'error') {
      setAgendaState({ kind: 'raw' });
    }
  };

  window.extractAgendaFromNotes = function() {
    var raw = currentTextareaValue().trim();
    if (!raw) return;
    agendaRawSnapshot = raw;

    // Abort any prior in-flight extract, bump the generation token
    if (agendaAbortController) {
      try { agendaAbortController.abort(); } catch (e) {}
    }
    agendaAbortController = new AbortController();
    var gen = ++agendaExtractGen;

    setAgendaState({ kind: 'extracting' });

    fetch('/agenda/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: raw }),
      signal: agendaAbortController.signal,
    }).then(function(r) {
      return r.json().then(function(d) { return { ok: r.ok, data: d }; });
    }).then(function(res) {
      if (gen !== agendaExtractGen) return; // stale result — ignore
      if (!res.ok || res.data.error) {
        setAgendaState({ kind: 'error', message: res.data.error || 'Could not build an agenda' });
        return;
      }
      var items = (res.data.items || []).filter(function(s) { return typeof s === 'string' && s.trim(); });
      if (items.length === 0) {
        setAgendaState({ kind: 'empty', message: 'No items found — edit and try again, or start with the raw text.' });
        return;
      }
      setAgendaState({ kind: 'extracted', items: items });
    }).catch(function(err) {
      if (gen !== agendaExtractGen) return; // aborted or superseded
      if (err && err.name === 'AbortError') return;
      setAgendaState({ kind: 'error', message: 'Network error — is the server running?' });
    });
  };

  // One click: the server gathers the user's email / past sessions / vault
  // notes about these attendees, then an agent researches them on the web and
  // drafts a brief + agenda. With nothing but notes to go on, this is just the
  // notes extraction above.
  window.prepMeeting = function() {
    var notes = currentTextareaValue();
    var title = ((document.getElementById('startTitle') || {}).value || '').trim();
    var attendees = ((document.getElementById('startAttendees') || {}).value || '').trim();
    if (!title && !attendees && !appliedMeeting) {
      if (notes.trim()) { window.extractAgendaFromNotes(); return; }
      agendaRawSnapshot = notes;
      setAgendaState({ kind: 'error', message: 'Add a title or attendees — or pick a meeting above — so there is something to prep from.' });
      return;
    }
    agendaRawSnapshot = notes;

    if (agendaAbortController) {
      try { agendaAbortController.abort(); } catch (e) {}
    }
    agendaAbortController = new AbortController();
    var gen = ++agendaExtractGen;
    var startedAt = Date.now();
    var lines = ['Starting…'];
    var result = null, failure = null;

    prepResult = null;
    renderPrepBrief();
    setAgendaState({ kind: 'extracting', prep: true, lines: lines, startedAt: startedAt });
    startPrepTimer(startedAt);

    fetch('/meeting/prep', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: title, attendees: attendees, notes: notes.trim(), meeting: appliedMeeting }),
      signal: agendaAbortController.signal,
    }).then(function(r) {
      if (!r.ok || !r.body) {
        return r.json().catch(function() { return {}; }).then(function(d) {
          failure = d.error || ('Prep failed (' + r.status + ')');
        });
      }
      return readNdjson(r.body, function(evt) {
        if (gen !== agendaExtractGen) return;
        if (evt.type === 'progress' && evt.message) {
          lines = lines.concat([evt.message]);
          setAgendaState({ kind: 'extracting', prep: true, lines: lines, startedAt: startedAt });
        } else if (evt.type === 'result') {
          result = evt;
        } else if (evt.type === 'error') {
          failure = evt.message || 'Prep failed';
        }
      });
    }).then(function() {
      if (gen !== agendaExtractGen) return; // cancelled or superseded
      if (failure || !result) {
        setAgendaState({ kind: 'error', message: failure ? 'Prep failed — ' + failure : 'Prep ended without a result — try again.' });
        return;
      }
      prepResult = result;
      renderPrepBrief();
      var items = (result.agenda || []).filter(function(x) { return typeof x === 'string' && x.trim(); });
      if (items.length === 0) {
        setAgendaState({ kind: 'empty', message: 'No agenda items came back — the brief below still has the research.' });
        return;
      }
      setAgendaState({ kind: 'extracted', items: items });
    }).catch(function(err) {
      if (gen !== agendaExtractGen) return;
      if (err && err.name === 'AbortError') return;
      setAgendaState({ kind: 'error', message: 'Network error — is the server running?' });
    });
  };

  window.addAgendaItem = function() {
    if (agendaState.kind !== 'extracted') return;
    var current = snapshotEditorItems();
    current.push('');
    setAgendaState({ kind: 'extracted', items: current });
    // Focus the newly added input
    setTimeout(function() {
      var inputs = document.querySelectorAll('.agenda-editor-input');
      if (inputs.length > 0) inputs[inputs.length - 1].focus();
    }, 0);
  };

  window.removeAgendaItem = function(idx) {
    if (agendaState.kind !== 'extracted') return;
    var current = snapshotEditorItems();
    current.splice(idx, 1);
    setAgendaState({ kind: 'extracted', items: current });
  };

  window.revertToRawAgenda = function() {
    if (agendaAbortController) {
      try { agendaAbortController.abort(); } catch (e) {}
    }
    agendaExtractGen++;
    setAgendaState({ kind: 'raw' });
  };

  function collectAgendaString() {
    if (agendaState.kind === 'extracted') {
      return snapshotEditorItems().join('\n');
    }
    return currentTextareaValue();
  }

  // ─── Context Source Management ─────────────────────────────
  var ctxAddingType = null; // 'file' or 'folder' when input is visible
  var ctxError = ''; // error message to display
  // Ticked paths, so a form rebuild (WS reconnect, settings save) keeps them.
  // A staged prep ticks its own; reset when a session starts.
  var ctxChecked = {};
  document.addEventListener('change', function(e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains('ctx-cb')) ctxChecked[t.value] = t.checked;
  });

  window.refreshContextSources = function() {
    return fetch('/context-sources').then(function(r) { return r.json(); }).then(function(d) {
      availableContextSources = d.items || [];
      if (sessionState === 'idle' && !isReplay) renderContextList();
    }).catch(function() {});
  };

  function addContextPath(path, type) {
    fetch('/context-sources/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path, type: type })
    }).then(function(r) {
      return r.json().then(function(d) { return { ok: r.ok, data: d }; });
    }).then(function(res) {
      if (!res.ok || res.data.error) {
        ctxError = res.data.error || 'Failed to add — check that the path exists';
        renderContextList();
        return;
      }
      if (res.data.items) availableContextSources = res.data.items;
      ctxAddingType = null;
      ctxError = '';
      renderContextList();
    }).catch(function() {
      ctxError = 'Network error — is the server running?';
      renderContextList();
    });
  }

  window.showAddContext = function(type) {
    // When running inside the Meeting Copilot app, use the native Finder
    // picker instead of the manual path input.
    if (hasNativeBridge() && window.__copilotNativeBridge.pickPath) {
      ctxError = '';
      window.__copilotNativeBridge.pickPath({
        kind: type,
        title: type === 'folder' ? 'Choose a context folder' : 'Choose a context file'
      }).then(function(path) {
        if (!path) return; // user cancelled
        addContextPath(path, type);
      });
      return;
    }

    ctxAddingType = type;
    ctxError = '';
    renderContextList();
    var input = document.getElementById('ctxPathInput');
    if (input) {
      input.focus();
      // Drag-and-drop: extract file path from dragged Finder items
      input.addEventListener('dragover', function(e) { e.preventDefault(); input.classList.add('drag-over'); });
      input.addEventListener('dragleave', function() { input.classList.remove('drag-over'); });
      input.addEventListener('drop', function(e) {
        e.preventDefault();
        input.classList.remove('drag-over');
        // Try to get file path from drag data
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length > 0) {
          // In WKWebView/Electron, file.path gives the full path; in browsers, file.name is all we get
          var path = files[0].path || files[0].name;
          if (path) input.value = path;
        } else {
          var text = e.dataTransfer && e.dataTransfer.getData('text/plain');
          if (text) input.value = text.trim();
        }
      });
    }
  };

  window.cancelAddContext = function() {
    ctxAddingType = null;
    ctxError = '';
    renderContextList();
  };

  window.submitContextSource = function() {
    var input = document.getElementById('ctxPathInput');
    if (!input) return;
    var path = input.value.trim();
    // Client-side validation
    if (!path) { ctxError = 'Please enter a path'; renderContextList(); return; }
    if (!path.startsWith('/') && !path.startsWith('~')) { ctxError = 'Path must be absolute (start with / or ~)'; renderContextList(); return; }
    ctxError = '';
    fetch('/context-sources/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path, type: ctxAddingType || 'folder' })
    }).then(function(r) {
      return r.json().then(function(d) { return { ok: r.ok, data: d }; });
    }).then(function(res) {
      if (!res.ok || res.data.error) {
        ctxError = res.data.error || 'Failed to add — check that the path exists';
        renderContextList();
        return;
      }
      if (res.data.items) availableContextSources = res.data.items;
      ctxAddingType = null;
      ctxError = '';
      renderContextList();
    }).catch(function() {
      ctxError = 'Network error — is the server running?';
      renderContextList();
    });
  };

  window.removeContextSource = function(path) {
    fetch('/context-sources', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    }).then(function(r) { return r.json(); }).then(function(d) {
      if (d.items) availableContextSources = d.items;
      renderContextList();
    }).catch(function() {});
  };

  function renderContextList() {
    var container = document.getElementById('ctxContainer');
    if (!container) return;

    var html = '';
    // A prep's paths that aren't in the saved list: ticked rows for this form
    // only, never added to the list.
    var saved = {};
    availableContextSources.forEach(function(s) { saved[s.path] = true; });
    var prepOnly = appliedPrep ? appliedPrep.contextPaths.filter(function(p) { return !saved[p]; }) : [];
    if (availableContextSources.length > 0 || prepOnly.length > 0) {
      html += '<div class="ctx-list">';
      prepOnly.forEach(function(p) {
        var isFile = /\.[a-z0-9]+$/i.test(p);
        html += '<div class="ctx-item">' +
          '<input type="checkbox" class="ctx-cb" value="' + escapeAttr(p) + '"' + (ctxChecked[p] ? ' checked' : '') + '>' +
          '<span class="ctx-icon">' + (isFile ? '📄' : '📁') + '</span>' +
          '<span class="ctx-name">' + escapeHtml(p.split('/').pop()) + '</span>' +
          '<span class="ctx-path" title="' + escapeAttr(p) + '">' + escapeHtml(p.replace(/^\/Users\/[^\/]+/, '~')) + '</span>' +
          '<span class="ctx-from-prep">from prep</span>' +
        '</div>';
      });
      availableContextSources.forEach(function(s) {
        var icon = s.type === 'folder' ? '📁' : '📄';
        var name = s.label || s.path.split('/').pop();
        var shortPath = s.path.replace(/^\/Users\/[^\/]+/, '~');
        html += '<div class="ctx-item">' +
          '<input type="checkbox" class="ctx-cb" value="' + escapeHtml(s.path) + '"' + (ctxChecked[s.path] ? ' checked' : '') + '>' +
          '<span class="ctx-icon">' + icon + '</span>' +
          '<span class="ctx-name">' + escapeHtml(name) + '</span>' +
          '<span class="ctx-path" title="' + escapeHtml(s.path) + '">' + escapeHtml(shortPath) + '</span>' +
          '<button class="ctx-remove" onclick="removeContextSource(\'' + escapeHtml(s.path).replace(/'/g, "\\'") + '\')" title="Remove">×</button>' +
        '</div>';
      });
      html += '</div>';
    } else if (!ctxAddingType) {
      html += '<div class="ctx-empty">No context sources added yet</div>';
    }

    if (ctxAddingType) {
      html += '<div class="ctx-input-row">' +
        '<input id="ctxPathInput" placeholder="' + (ctxAddingType === 'folder' ? '/path/to/folder — or drag from Finder' : '/path/to/file.md — or drag from Finder') + '" onkeydown="if(event.key===\'Enter\')submitContextSource();if(event.key===\'Escape\')cancelAddContext()">' +
        '<button class="ctx-submit" onclick="submitContextSource()">Add</button>' +
        '<button class="ctx-cancel" onclick="cancelAddContext()">Cancel</button>' +
      '</div>';
      if (ctxError) html += '<div class="ctx-error">' + escapeHtml(ctxError) + '</div>';
    } else {
      html += '<div class="ctx-add-row">' +
        '<button class="ctx-add-btn" onclick="showAddContext(\'folder\')">+ Add Folder</button>' +
        '<button class="ctx-add-btn" onclick="showAddContext(\'file\')">+ Add File</button>' +
      '</div>';
    }

    container.innerHTML = html;
  }

  // ─── Signal Detection ──────────────────────────────────────
  // Regex sources come from src/present/signals.ts (word-boundary anchored —
  // 'risk' must not tag 'brisk', 'action' must not tag 'transaction').
  var signalRegexSources = window.dashboardSignals.markers;
  var signalRegexes = {
    action: new RegExp(signalRegexSources.action, 'i'),
    decision: new RegExp(signalRegexSources.decision, 'i'),
    risk: new RegExp(signalRegexSources.risk, 'i'),
  };
  var questionStarts = window.dashboardSignals.questions;

  function detectSignals(text) {
    var signals = [];
    if (signalRegexes.action.test(text)) signals.push('action');
    if (signalRegexes.decision.test(text)) signals.push('decision');
    if (signalRegexes.risk.test(text)) signals.push('risk');
    if (text.includes('?')) {
      var lower = text.toLowerCase();
      for (var i = 0; i < questionStarts.length; i++) { if (lower.startsWith(questionStarts[i]) || lower.includes(' ' + questionStarts[i] + ' ')) { signals.push('question'); break; } }
    }
    return signals;
  }

  // ─── Agenda Tracker ────────────────────────────────────────
  function renderAgendaStatus(status) {
    stageLastAgenda = status;
    if (stageActive) stageRenderAgenda();
    if (!status || !status.items || status.items.length === 0) {
      agendaPanel.className = 'agenda-panel hidden';
      return;
    }

    agendaPanel.className = 'agenda-panel';

    var covered = 0;
    var partial = 0;
    var html = '';
    for (var i = 0; i < status.items.length; i++) {
      var item = status.items[i];
      var state = item.state || 'pending';
      if (state === 'covered') covered++;
      else if (state === 'partial') partial++;

      html += '<div class="agenda-item state-' + state + '" title="' + escapeHtml(state) + '">' +
        '<span class="agenda-dot"></span>' +
        '<span class="agenda-text">' + escapeHtml(item.text) + '</span>' +
      '</div>';
      if (item.evidence && state !== 'pending') {
        html += '<div class="agenda-evidence">“' + escapeHtml(item.evidence) + '”</div>';
      }
    }
    agendaItemsEl.innerHTML = html;

    var total = status.items.length;
    var progressText = covered + ' / ' + total + ' covered';
    if (partial > 0) progressText += ' · ' + partial + ' partial';
    if (status.lastEvalAt) {
      var secs = Math.max(1, Math.round((Date.now() - status.lastEvalAt) / 1000));
      progressText += ' · checked ' + (secs < 60 ? secs + 's' : Math.round(secs / 60) + 'm') + ' ago';
    }
    agendaProgressEl.textContent = progressText;
    agendaProgressEl.className = 'agenda-progress' + (covered === total ? ' all-covered' : '');

    if (status.missing && status.missing.length > 0) {
      var warnHtml = '<div class="agenda-warnings">' +
        '<div class="agenda-warnings-title">Might be missing</div>';
      for (var j = 0; j < status.missing.length; j++) {
        warnHtml += '<div class="agenda-warning-item">' + escapeHtml(status.missing[j]) + '</div>';
      }
      warnHtml += '</div>';
      agendaWarningsEl.innerHTML = warnHtml;
    } else {
      agendaWarningsEl.innerHTML = '';
    }
  }

  function clearAgenda() {
    agendaPanel.className = 'agenda-panel hidden';
    agendaItemsEl.innerHTML = '';
    agendaWarningsEl.innerHTML = '';
    agendaProgressEl.textContent = '0 / 0';
    agendaProgressEl.className = 'agenda-progress';
  }

  // ─── Utilities ─────────────────────────────────────────────
  function escapeHtml(s) { return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  function renderMarkdown(text) {
    if (typeof marked === 'undefined') return '<pre>' + escapeHtml(text) + '</pre>';
    var html = marked.parse(text);
    // Sanitize before this HTML hits any innerHTML sink (streaming worker output,
    // ask/summarize panel, review). Modern marked passes raw HTML through, and
    // streamed research/analysis can echo web-derived markup — strip scripts and
    // event handlers so a hostile page can't run JS in the localhost dashboard.
    if (typeof DOMPurify !== 'undefined') return DOMPurify.sanitize(html);
    return html;
  }

  function highlightCode() {
    if (typeof hljs !== 'undefined') {
      document.querySelectorAll('.card-body pre code:not(.hljs)').forEach(function(b) { hljs.highlightElement(b); });
    }
  }

  // Live markdown rendering for streaming worker output. Raw markdown accumulates
  // on each .streaming-text element (el._md); we re-render to formatted HTML at
  // most once per animation frame (coalescing token deltas), following the stream
  // to the bottom unless the user has scrolled up to read.
  var streamPending = new Set();
  var streamRenderScheduled = false;
  function scheduleStreamRender() {
    if (streamRenderScheduled) return;
    streamRenderScheduled = true;
    requestAnimationFrame(function() {
      streamRenderScheduled = false;
      streamPending.forEach(function(el) {
        var nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        el.innerHTML = renderMarkdown(el._md || '');
        if (nearBottom) el.scrollTop = el.scrollHeight;
      });
      streamPending.clear();
      highlightCode();
    });
  }

  function formatTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
  }

  function formatDuration(ms) {
    var s = Math.floor(ms / 1000);
    var m = Math.floor(s / 60);
    s = s % 60;
    if (m >= 60) {
      var h = Math.floor(m / 60);
      m = m % 60;
      return h + ':' + String(m).padStart(2,'0') + ':' + String(s).padStart(2,'0');
    }
    return String(m).padStart(2,'0') + ':' + String(s).padStart(2,'0');
  }

  function formatTimestamp(epochMs, baseMs) {
    if (baseMs) {
      var rel = Math.max(0, epochMs - baseMs);
      return formatDuration(rel);
    }
    return new Date(epochMs).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' });
  }

  // ─── Timer ─────────────────────────────────────────────────
  function startTimer() {
    stopTimer();
    timerInterval = setInterval(function() {
      if (sessionStartTime) {
        sessionTimerEl.textContent = formatDuration(Date.now() - sessionStartTime - pausePausedMs());
        if (stageActive) stageTimerEl.textContent = sessionTimerEl.textContent;
      }
      pauseRender();
    }, 1000);
  }
  function stopTimer() {
    if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  }

  // ─── Post-meeting hand-off ──────────────────────────────────
  // When a meeting ends, open its saved record (summary + self-review, read from
  // the session's own DB) instead of leaving the live view up. The live view can
  // be empty: if the socket drops during wrap-up the finished cards are never
  // delivered, and /present/actions has no live session to read them from.
  // Once per session: "← Back" returns to /present, which the server still
  // reports as archived — that has to land on a fresh setup form, not bounce.
  var ENDED_KEY = 'mc-ended-shown';
  var openingReview = false;
  function endedSummaryShown(id) {
    try { return sessionStorage.getItem(ENDED_KEY) === id; } catch (e) { return false; }
  }
  function openEndedSummary(id) {
    if (isReplay || !id || endedSummaryShown(id) || followUp.hasUnsavedChanges()) return false;
    // No working sessionStorage means no loop guard — stay put rather than risk
    // trapping the user between Back and the redirect.
    try { sessionStorage.setItem(ENDED_KEY, id); } catch (e) { return false; }
    openingReview = true;
    window.location.href = '/present?session=' + encodeURIComponent(id) + '&ended=1';
    return true;
  }

  // ─── Ending watchdog ───────────────────────────────────────
  // Safety net so the UI can never strand on "Ending…". If the server's terminal
  // 'archived' broadcast never arrives within ENDING_WATCHDOG_MS, force the
  // archived view locally. Worker results still stream in via action.status, and
  // any later reconnect re-syncs the real state from the server.
  function armEndingWatchdog() {
    disarmEndingWatchdog();
    endingWatchdog = setTimeout(function() {
      endingWatchdog = null;
      if (sessionState === 'ending') {
        endingMessage = '';
        sessionState = 'archived';
        stopTimer();
        clearAgenda();
        if (openEndedSummary(sessionId)) return;
        updateUI();
      }
    }, ENDING_WATCHDOG_MS);
  }
  function disarmEndingWatchdog() {
    if (endingWatchdog) { clearTimeout(endingWatchdog); endingWatchdog = null; }
  }

  // ─── Stats ─────────────────────────────────────────────────
  function updateStats() {
    document.getElementById('statSegments').textContent = segments.length;
    document.getElementById('statWords').textContent = totalWords;
    document.getElementById('statYou').textContent = segments.some(function(s) { return s.label === '[Mixed]'; }) ? '—' : micWords;
    document.getElementById('statMeeting').textContent = meetingWords;
    var elapsed = sessionStartTime ? (Date.now() - sessionStartTime) / 60000 : 1;
    var pace = elapsed > 0.5 ? Math.round(totalWords / elapsed) : 0;
    document.getElementById('statPace').textContent = pace + '/m';
    updateActionStat();
  }

  // Suggestions tile: total cards the copilot has put up this session, with
  // the still-pending count as the secondary figure. Counted off the rendered
  // cards so no extra state has to be kept in sync with the SSE stream.
  function updateActionStat() {
    var el = document.getElementById('statActions');
    if (!el) return;
    // Fact-check flags render as .card too but were never suggestions — the
    // copilot raises them unprompted, so they must not inflate this count.
    var total = resultsEl.querySelectorAll('.card:not(.factflag)').length;
    var pending = resultsEl.querySelectorAll('.card.suggested').length;
    el.innerHTML = total + (pending > 0 ? ' <small>' + pending + ' pending</small>' : '');
  }

  // ─── Intelligence Status ───────────────────────────────────
  var INTEL_PHASE_TEXT = {
    idle: 'Listening',
    evaluating: 'Evaluating recent conversation\u2026',
    generating: 'Drafting a suggestion\u2026',
  };

  function setIntelPhase(phase) {
    if (!INTEL_PHASE_TEXT[phase]) phase = 'idle';
    intelStatusEl.className = 'intel-status ' + phase;
    intelStatusTextEl.textContent = INTEL_PHASE_TEXT[phase];
    intelStatusEl.title = INTEL_PHASE_TEXT[phase];
  }

  // ─── Intelligence error badge ──────────────────────────────
  // Realtime failures (triage/suggest/agenda/coach/factcheck/compression)
  // used to vanish into server.log; now they count into a small ⚠ badge next
  // to the status row. A degraded message means the AI has stopped (only
  // the budget lockout sends it) and pins the badge until the session changes.
  var intelErrors = [];
  var intelDegraded = false;
  var intelDegradedMessage = '';
  var intelWarnEl = document.getElementById('intelWarn');
  var intelWarnCountEl = document.getElementById('intelWarnCount');
  var intelPopEl = null;
  var INTEL_ERR_WINDOW_MS = 5 * 60 * 1000;

  function recentIntelErrors() {
    var cutoff = Date.now() - INTEL_ERR_WINDOW_MS;
    return intelErrors.filter(function(e) { return e.at >= cutoff; });
  }

  function refreshIntelWarn() {
    if (!intelWarnEl) return;
    var recent = recentIntelErrors();
    if (intelDegraded || recent.length > 0) {
      intelWarnEl.style.display = '';
      intelWarnEl.className = intelDegraded ? 'intel-warn degraded' : 'intel-warn';
      intelWarnCountEl.textContent = intelDegraded ? 'degraded' : String(recent.length);
    } else {
      intelWarnEl.style.display = 'none';
      hideIntelPop();
    }
  }
  setInterval(refreshIntelWarn, 30000); // decay old errors off the badge

  function noteIntelError(msg) {
    intelErrors.push({ source: msg.source || 'triage', message: msg.message || 'error', at: msg.at || Date.now() });
    if (intelErrors.length > 20) intelErrors.shift();
    if (msg.degraded) {
      intelDegraded = true;
      intelDegradedMessage = msg.message || '';
    }
    refreshIntelWarn();
  }

  // Per meeting: a stop in one meeting must not greet the next one.
  function resetIntelWarn() {
    intelErrors = [];
    intelDegraded = false;
    intelDegradedMessage = '';
    refreshIntelWarn();
  }

  function hideIntelPop() {
    if (intelPopEl) { intelPopEl.remove(); intelPopEl = null; }
  }

  if (intelWarnEl) intelWarnEl.onclick = function(e) {
    e.stopPropagation();
    if (intelPopEl) { hideIntelPop(); return; }
    var recent = recentIntelErrors().slice(-5).reverse();
    intelPopEl = document.createElement('div');
    intelPopEl.className = 'intel-pop';
    if (recent.length === 0) {
      intelPopEl.textContent = intelDegraded
        ? (intelDegradedMessage || 'The copilot\u2019s AI is stopped for this session.')
        : 'No recent errors.';
    } else {
      recent.forEach(function(err) {
        var row = document.createElement('div');
        row.className = 'pop-row';
        var src = document.createElement('span');
        src.className = 'pop-src';
        src.textContent = err.source;
        var ago = Math.max(0, Math.round((Date.now() - err.at) / 1000));
        var txt = document.createElement('span');
        txt.textContent = err.message + ' (' + (ago < 60 ? ago + 's' : Math.round(ago / 60) + 'm') + ' ago)';
        row.appendChild(src);
        row.appendChild(txt);
        intelPopEl.appendChild(row);
      });
    }
    var rect = intelWarnEl.getBoundingClientRect();
    intelPopEl.style.left = Math.max(8, rect.left - 40) + 'px';
    intelPopEl.style.top = (rect.bottom + 6) + 'px';
    document.body.appendChild(intelPopEl);
    var onDocDown = function(ev) {
      if (intelPopEl && !intelPopEl.contains(ev.target) && ev.target !== intelWarnEl) {
        hideIntelPop();
        document.removeEventListener('mousedown', onDocDown);
      }
    };
    document.addEventListener('mousedown', onDocDown);
  };

  // ─── UI State Transitions ─────────────────────────────────
  var receivedSessionState = false;
  function updateUI() {
    // Late callbacks can finish between the archived snapshot and navigation.
    if (openingReview) return;
    chatSync();
    if (!isReplay && sessionState !== 'archived') followUp.sync(chatSessionKey(), sessionState === 'ending');
    // State pill
    statePill.className = 'state-pill ' + sessionState;
    statePill.textContent = sessionState.charAt(0).toUpperCase() + sessionState.slice(1);

    // The live-edge caret is a claim that transcription is still flowing —
    // retract it the moment the session stops being live.
    if (sessionState !== 'live') clearLatestSegment();
    if (stageActive) stageSyncState();

    // Wrap-up progress hint (only while ending, and only if the server sent one)
    if (endingHintEl) {
      if (sessionState === 'ending' && endingMessage) {
        endingHintEl.textContent = endingMessage;
        endingHintEl.style.display = '';
      } else {
        endingHintEl.style.display = 'none';
      }
    }

    // Show REC indicator while a session is live or degraded
    var audioIndicator = document.getElementById('audioIndicator');
    if (audioIndicator) {
      var recActive = (sessionState === 'live' || sessionState === 'degraded') && !isReplay;
      audioIndicator.className = 'audio-indicator' + (recActive ? ' visible' : '');
    }

    // Header title
    headerTitle.textContent = sessionTitle || '';

    // Start/Stop button + New Meeting button
    if (!isReplay) {
      if (sessionState === 'archived') {
        // After a session ends, the setup form is no longer in the DOM, so the
        // header Start would launch a session with empty metadata. Hide it and
        // show "← New Meeting" instead, which resets back to the idle setup screen.
        startStopBtn.style.display = 'none';
        newMeetingBtn.style.display = '';
      } else {
        newMeetingBtn.style.display = 'none';
        startStopBtn.style.display = '';
        if (sessionState === 'live' || sessionState === 'degraded') {
          startStopBtn.textContent = 'Stop';
          startStopBtn.className = 'btn btn-red';
          startStopBtn.disabled = false;
        } else if (sessionState === 'ending') {
          startStopBtn.textContent = 'Ending…';
          startStopBtn.className = 'btn btn-ghost';
          startStopBtn.disabled = true;
        } else {
          startStopBtn.textContent = 'Start';
          startStopBtn.className = 'btn btn-green';
          startStopBtn.disabled = false;
        }
      }
    }

    pauseRender();

    // Stats bar
    var showStats = sessionState === 'live' || sessionState === 'degraded' || isReplay;
    statsBar.className = 'stats-bar' + (showStats ? ' visible' : '');

    // Layout columns
    var showCols = sessionState !== 'idle' || isReplay;
    layout.className = 'layout' + (showCols ? ' three-col' : '');

    // Idle overlay
    if (sessionState === 'idle' && !isReplay) {
      // An archived snapshot immediately redirects to review. Avoid
      // starting calendar and prep requests for a form that will disappear.
      if (receivedSessionState) showIdleState();
    } else {
      idleOverlay.innerHTML = '';
    }

    // Quick actions
    if ((sessionState === 'live' || sessionState === 'degraded') && !isReplay) {
      showQuickActions();
    } else {
      quickActionsSlot.innerHTML = '';
      // Questions asked of a meeting that is over will not be answered.
      resetAskBusy();
      coachMenuOpen = false;
    }
    renderCoachHead();
    renderCoachHistory();

    // Intelligence status row + transcript order chip — live sessions only
    var showIntel = (sessionState === 'live' || sessionState === 'degraded') && !isReplay;
    intelStatusEl.style.display = showIntel ? '' : 'none';
    if (!showIntel) {
      setIntelPhase('idle');
      // A "say next" tip is meaningless once the meeting is over.
      if (window.dismissCoach) window.dismissCoach();
    }
    if (transcriptOrderEl) transcriptOrderEl.style.display = (showCols && !isReplay) ? '' : 'none';
  }
  window.updateUI = updateUI;

  // Briefly flash the REC indicator to show audio is actively being transcribed.
  function flashAudioIndicator() {
    var dot = document.getElementById('audioDot');
    if (!dot) return;
    dot.classList.remove('flash');
    // Force reflow so the animation can restart on rapid chunks
    void dot.offsetWidth;
    dot.classList.add('flash');
  }

  // ─── Standing goals (from recent self-reviews) ────────────
  // What the post-meeting reviews keep repeating, pre-filled into the private
  // goals the coach reads. Only while the box is empty and untouched, so it
  // never overwrites the user's own words; fetched once per page.
  var standingGoalsCache = null;
  var goalsTouched = false;

  function prefillStandingGoals() {
    var box = document.getElementById('startGoals');
    if (!box || isReplay) return;
    box.addEventListener('input', function() { goalsTouched = true; });
    function apply(data) {
      var el = document.getElementById('startGoals');
      if (!el || goalsTouched || el.value.trim() || !data || !data.goals || !data.goals.length) return;
      el.value = data.goals.join('\n');
      // The form card is narrow, so a goal wraps to about two lines.
      el.rows = Math.min(7, data.goals.length * 2);
      var hint = document.getElementById('startGoalsHint');
      if (hint) {
        hint.textContent = 'From your last ' + data.reviewed + ' reviews: ' +
          data.evidence.join(' · ') + '. Edit or clear.';
      }
    }
    if (standingGoalsCache) { apply(standingGoalsCache); return; }
    fetch('/coach/standing-goals')
      .then(function(r) { return r.json(); })
      .then(function(data) { standingGoalsCache = data; apply(data); })
      .catch(function() { /* the form works without it */ });
  }

  // ─── Upcoming-Meeting Auto-fill (cxmail invites) ──────────
  // GET /calendar/upcoming reads cxmail's local invite DB. One click
  // prefills the start form from the event; the invite description goes
  // through the normal agenda-extract path (CLI/subscription, click-only).
  var upcomingMeetings = [];
  var appliedMeetingUid = null;

  function refreshCalendarChips() {
    var host = document.getElementById('calChips');
    if (!host || isReplay) return;
    fetch('/calendar/upcoming').then(function(r) {
      return r.json();
    }).then(function(data) {
      upcomingMeetings = (data && data.meetings) || [];
      renderCalendarChips();
    }).catch(function() {
      upcomingMeetings = [];
      renderCalendarChips();
    });
  }

  function formatMeetingTime(iso) {
    var d = new Date(iso);
    var now = new Date();
    var time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return 'Today ' + time;
    if (d.toDateString() === new Date(now.getTime() + 86400000).toDateString()) return 'Tomorrow ' + time;
    return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time;
  }

  function renderCalendarChips() {
    var host = document.getElementById('calChips');
    if (!host) return;
    // Prepped meetings first; an invite with a prep shows only as the prep.
    var preps = stagedPreps.slice(0, 3);
    var covered = {};
    preps.forEach(function(p) { if (p.eventUid) covered[p.eventUid] = true; });
    var inviteIdx = [];
    for (var j = 0; j < upcomingMeetings.length && inviteIdx.length < 3; j++) {
      if (!upcomingMeetings[j].eventUid || !covered[upcomingMeetings[j].eventUid]) inviteIdx.push(j);
    }
    if (!preps.length && !inviteIdx.length) { host.innerHTML = ''; return; }

    var html = '<div class="cal-chips"><span class="cal-chips-label">' +
      (preps.length ? 'Upcoming' : 'Upcoming on your calendar') + '</span>';
    preps.forEach(function(p) {
      var isApplied = appliedPrep !== null && appliedPrep.id === p.id;
      var isSoon = p.startsAt && Date.parse(p.startsAt) - Date.now() < 10 * 60 * 1000;
      html += '<button type="button" class="cal-chip prepped' + (isSoon ? ' soon' : '') + (isApplied ? ' applied' : '') +
        '" data-prep-apply="' + escapeAttr(p.id) + '">' +
        '<span aria-hidden="true">\uD83D\uDCCB</span>' +
        '<span class="cal-chip-title">' + escapeHtml(p.title) + '</span>' +
        '<span class="cal-chip-time">' + escapeHtml(prepWhen(p)) + '</span>' +
        '<span class="cal-chip-fill">' + (isApplied ? 'Filled' : 'Prepped') + '</span>' +
      '</button>';
    });
    for (var k = 0; k < inviteIdx.length; k++) {
      var i = inviteIdx[k];
      var m = upcomingMeetings[i];
      var startMs = Date.parse(m.startsAt);
      // "soon" = starts within 10 min (or already started, within lookback)
      var soon = startMs - Date.now() < 10 * 60 * 1000;
      var applied = appliedMeetingUid !== null && appliedMeetingUid === (m.eventUid || m.title);
      var cls = 'cal-chip' + (soon ? ' soon' : '') + (applied ? ' applied' : '');
      html += '<button type="button" class="' + cls + '" onclick="applyCalendarMeeting(' + i + ')">' +
        '<span aria-hidden="true">\uD83D\uDCC5</span>' +
        '<span class="cal-chip-title">' + escapeHtml(m.title) + '</span>' +
        '<span class="cal-chip-time">' + escapeHtml(formatMeetingTime(m.startsAt)) + '</span>' +
        '<span class="cal-chip-fill">' + (applied ? 'Filled' : 'Auto-fill') + '</span>' +
      '</button>';
    }
    html += '</div>';
    host.innerHTML = html;
  }

  window.applyCalendarMeeting = function(i) {
    var m = upcomingMeetings[i];
    if (!m) return;
    dropAppliedPrep(); // a different meeting: the prep's goals/projects/context aren't its

    if (appliedMeeting !== m) {
      prepResult = null; // a brief about someone else's meeting
      renderPrepBrief();
    }
    appliedMeeting = m;
    if (window.cxDuo) window.cxDuo.invite(m.meetLink);

    var titleInput = document.getElementById('startTitle');
    if (titleInput) titleInput.value = m.title;

    var attendeesInput = document.getElementById('startAttendees');
    if (attendeesInput && m.attendees && m.attendees.length) {
      attendeesInput.value = m.attendees.map(function(a) { return a.name; }).join(', ');
    }

    // Invite description → agenda notes → the normal extract flow. Skip
    // when empty (many invites are just a Meet link).
    if (m.description && m.description.trim()) {
      agendaRawSnapshot = m.description.trim();
      setAgendaState({ kind: 'raw' });
      window.extractAgendaFromNotes();
    }

    appliedMeetingUid = m.eventUid || m.title;
    renderCalendarChips();
    showToast('Prefilled from \u201C' + m.title + '\u201D \u2014 Prep this meeting to research it');
  };

  // ─── Staged preps (prepared ahead by Claude) ──────────────
  // scripts/stage-prep.sh (the meeting-copilot-prep skill) leaves a finished session in
  // ~/.meeting-copilot/staged/; GET /prep/staged lists them, soonest first. The
  // form fills itself from the first one while it is untouched, so all that is
  // left at meeting time is Start. The rest wait as chips.
  var stagedPreps = [];
  var appliedPrep = null;
  var dismissedPrepIds = {}; // Cleared on this page: never auto-filled again

  function prepWhen(prep) {
    return prep.startsAt ? formatMeetingTime(prep.startsAt) : 'no time set';
  }

  // Nothing the user typed or picked would be overwritten.
  function formIsPristine() {
    function val(id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; }
    if (appliedPrep || appliedMeeting || prepResult || goalsTouched) return false;
    if (val('startTitle') || val('startAttendees')) return false;
    if (agendaState.kind !== 'raw' || currentTextareaValue().trim()) return false;
    return selectedProjects.length === 0;
  }

  function refreshStagedPreps(autoFill) {
    if (isReplay || !document.getElementById('startTitle')) return;
    fetch('/prep/staged').then(function(r) { return r.json(); }).then(function(data) {
      if (!document.getElementById('startTitle')) return; // a session started meanwhile
      stagedPreps = (data && data.preps) || [];
      if (appliedPrep) {
        // Staged again (the skill redid it): the newer prep wins.
        var fresh = stagedPreps.filter(function(p) { return p.id === appliedPrep.id; })[0];
        if (fresh && fresh.createdAt !== appliedPrep.createdAt) {
          applyStagedPrep(fresh);
          showToast('Claude updated the prep for \u201C' + fresh.title + '\u201D');
          return;
        }
      } else if (autoFill && formIsPristine()) {
        var next = stagedPreps.filter(function(p) { return !dismissedPrepIds[p.id]; })[0];
        if (next) { applyStagedPrep(next); return; }
      }
      renderCalendarChips();
    }).catch(function() { /* the form works without it */ });
  }

  function applyStagedPrep(prep) {
    // An agenda extraction or Prep run in flight would land on top of this.
    if (agendaAbortController) {
      try { agendaAbortController.abort(); } catch (e) {}
    }
    agendaExtractGen++;
    appliedPrep = prep;

    // The invite, when cxmail has it; otherwise the same shape from the prep.
    // pendingEndsAt reads its end, and a re-prep reads its attendee emails.
    var invite = null;
    for (var i = 0; i < upcomingMeetings.length; i++) {
      if (prep.eventUid && upcomingMeetings[i].eventUid === prep.eventUid) { invite = upcomingMeetings[i]; break; }
    }
    appliedMeeting = invite || {
      eventUid: prep.eventUid, title: prep.title, description: '', location: null, meetLink: null,
      startsAt: prep.startsAt, endsAt: prep.endsAt, organizerName: null, organizerEmail: null,
      attendees: prep.attendees.filter(function(a) { return a.email; }), accounts: [],
    };
    appliedMeetingUid = prep.eventUid || null;
    if (window.cxDuo) window.cxDuo.invite(appliedMeeting.meetLink);

    var title = document.getElementById('startTitle');
    if (title) title.value = prep.title;
    var attendees = document.getElementById('startAttendees');
    if (attendees) attendees.value = prep.attendees.map(function(a) { return a.name; }).join(', ');
    var goals = document.getElementById('startGoals');
    if (goals && prep.goals) {
      goals.value = prep.goals;
      goals.rows = Math.min(7, Math.max(2, prep.goals.split('\n').length * 2));
      var hint = document.getElementById('startGoalsHint');
      if (hint) hint.textContent = 'From the prep. Edit or clear.';
    }
    agendaRawSnapshot = '';
    setAgendaState({ kind: 'extracted', items: prep.agenda.slice() });
    prepResult = prep.brief ? { brief: prep.brief, sources: prep.sources, mode: 'staged', stats: {} } : null;
    renderPrepBrief();
    selectedProjects = prep.projects.slice();
    renderProjectPicker();
    ctxChecked = {};
    prep.contextPaths.forEach(function(p) { ctxChecked[p] = true; });
    renderContextList();
    renderPrepBanner();
    renderStartActions();
    renderCalendarChips();
  }

  // Forget the applied prep's own fields: goals, projects, context, the banner
  // and the one-click Start. Title, attendees and agenda are the caller's.
  function dropAppliedPrep() {
    if (!appliedPrep) return;
    var goals = document.getElementById('startGoals');
    if (goals && appliedPrep.goals && goals.value === appliedPrep.goals) {
      goals.value = '';
      var hint = document.getElementById('startGoalsHint');
      if (hint) hint.textContent = '';
    }
    appliedPrep = null;
    selectedProjects = [];
    ctxChecked = {};
    renderProjectPicker();
    renderContextList();
    renderPrepBanner();
    renderStartActions();
  }

  // The banner's Clear: back to an empty form. The prep stays as a chip.
  function clearAppliedPrep() {
    if (!appliedPrep) return;
    dismissedPrepIds[appliedPrep.id] = true;
    dropAppliedPrep();
    ['startTitle', 'startAttendees', 'startGoals'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.value = '';
    });
    appliedMeeting = null;
    appliedMeetingUid = null;
    prepResult = null;
    renderPrepBrief();
    agendaRawSnapshot = '';
    setAgendaState({ kind: 'raw' });
    goalsTouched = false;
    prefillStandingGoals();
    renderCalendarChips();
  }

  function renderPrepBanner() {
    var host = document.getElementById('prepBanner');
    if (!host) return;
    if (!appliedPrep) { host.innerHTML = ''; return; }
    var made = new Date(appliedPrep.createdAt);
    var clock = made.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    var madeText = made.toDateString() === new Date().toDateString()
      ? clock : made.toLocaleDateString([], { weekday: 'short' }) + ' ' + clock;
    host.innerHTML = '<div class="prep-banner">' +
      '<span><strong>Prepped by Claude</strong> \u00b7 ' + escapeHtml(madeText) + '</span>' +
      (appliedPrep.startsAt ? '<span>for ' + escapeHtml(formatMeetingTime(appliedPrep.startsAt)) + '</span>' : '') +
      '<button type="button" class="prep-banner-clear" data-prep-clear="1">Clear</button>' +
    '</div>';
  }

  // Consent affirmation, per session (CLAUDE.md, Privacy). A fresh form has
  // the checkbox, and Start stays disabled until it is ticked. A prepped form
  // folds it into the button: pressing "Participants informed — Start Session"
  // is the affirmation, so a prepped meeting starts in one click.
  function renderStartActions() {
    var host = document.getElementById('startActions');
    if (!host) return;
    if (appliedPrep) {
      host.innerHTML = '<div class="idle-actions">' +
          '<button class="btn btn-green" id="startBtn" onclick="startSession(true)" disabled>' +
            'Participants informed \u2014 Start Session</button>' +
        '</div>' +
        '<div class="consent-note">Pressing Start confirms you\u2019ve told participants this meeting uses an AI copilot.</div>';
    } else {
      host.innerHTML = '<label class="consent-row"><input type="checkbox" id="consentCheck" onchange="refreshStartButton()"> ' +
          'I\u2019ve informed participants this meeting uses an AI copilot</label>' +
        '<div class="idle-actions">' +
          '<button class="btn btn-green" id="startBtn" onclick="startSession()" disabled>Start Session</button>' +
        '</div>';
    }
    refreshStartButton();
  }

  document.addEventListener('click', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-prep-apply],[data-prep-clear]') : null;
    if (!el) return;
    if (el.hasAttribute('data-prep-clear')) { clearAppliedPrep(); return; }
    var id = el.getAttribute('data-prep-apply');
    if (appliedPrep && appliedPrep.id === id) return;
    var prep = stagedPreps.filter(function(p) { return p.id === id; })[0];
    if (prep) applyStagedPrep(prep);
  });

  // A prep staged while the form is open fills it on the next focus, or
  // within 30 s (the panel doesn't always get a focus event).
  window.addEventListener('focus', function() { refreshStagedPreps(true); });
  document.addEventListener('visibilitychange', function() {
    if (!document.hidden) refreshStagedPreps(true);
  });
  setInterval(function() { refreshStagedPreps(true); }, 30000);

  // ─── Menu bar commands ────────────────────────────────────
  // The native menu bar popover drives the dashboard through this one entry
  // point (SessionManager.runDashboardCommand). start / invite / history need
  // the idle start form, which a past-session view doesn't have, so from
  // there they reload the live dashboard and finish after the reload (#mb=).
  function whenStartForm(then) {
    var tries = 0;
    (function poll() {
      var title = document.getElementById('startTitle');
      if (title) { then(title); return; }
      if (++tries < 50) setTimeout(poll, 100);
    })();
  }

  function applyCalendarMeetingByUid(uid) {
    // A prep for that invite wins over re-extracting the invite. Fetched fresh:
    // this runs right after a load, before refreshStagedPreps may have landed.
    fetch('/prep/staged').then(function(r) { return r.json(); }).catch(function() { return null; }).then(function(data) {
      if (data && data.preps) stagedPreps = data.preps;
      for (var s = 0; s < stagedPreps.length; s++) {
        if (stagedPreps[s].eventUid && stagedPreps[s].eventUid === uid) { applyStagedPrep(stagedPreps[s]); return; }
      }
      applyInviteByUid(uid);
    });
  }

  function applyInviteByUid(uid) {
    function pick() {
      for (var i = 0; i < upcomingMeetings.length; i++) {
        if ((upcomingMeetings[i].eventUid || upcomingMeetings[i].title) === uid) {
          window.applyCalendarMeeting(i);
          return true;
        }
      }
      return false;
    }
    if (pick()) return;
    fetch('/calendar/upcoming').then(function(r) { return r.json(); }).then(function(data) {
      upcomingMeetings = (data && data.meetings) || [];
      renderCalendarChips();
      if (!pick()) showToast('That invite is no longer on your calendar', { error: true });
    }).catch(function() {});
  }

  window.__copilotMenubar = function(cmd, arg) {
    if (cmd === 'chat') {
      chatOpen(true);
      return;
    }
    if (cmd === 'session') {
      if (arg) window.location.href = '/present?session=' + encodeURIComponent(arg);
      return;
    }
    if (cmd === 'settings') {
      if (!document.getElementById('settingsModal')) window.openSettings();
      return;
    }
    if (cmd !== 'start' && cmd !== 'invite' && cmd !== 'history') return;
    if (isReplay) {
      window.location.href = '/present#mb=' + encodeURIComponent(cmd) + (arg ? ':' + encodeURIComponent(arg) : '');
      return;
    }
    whenStartForm(function(title) {
      if (cmd === 'history') { window.showSessionHistory(); return; }
      if (cmd === 'invite' && arg) applyCalendarMeetingByUid(arg);
      title.focus();
      title.scrollIntoView({ block: 'center' });
    });
  };

  (function resumeMenubarCommand() {
    var hash = window.location.hash;
    if (isReplay || hash.indexOf('#mb=') !== 0) return;
    var rest = hash.slice(4);
    var sep = rest.indexOf(':');
    var cmd = decodeURIComponent(sep < 0 ? rest : rest.slice(0, sep));
    var arg = sep < 0 ? null : decodeURIComponent(rest.slice(sep + 1));
    window.history.replaceState(null, '', '/present');
    window.__copilotMenubar(cmd, arg);
  })();

  // What the user has typed into the start form, across a rebuild.
  // showIdleState rebuilds the whole form on every idle updateUI (a WS
  // reconnect, a settings save), and Title, Attendees, Goals, the agenda box
  // and consent live only in the DOM, so a reconnect mid-typing wiped them.
  function captureIdleForm() {
    if (!document.getElementById('startTitle')) return null;
    function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
    var goals = document.getElementById('startGoals');
    var active = document.activeElement;
    var saved = {
      title: val('startTitle'),
      attendees: val('startAttendees'),
      goals: val('startGoals'),
      goalsRows: goals ? goals.rows : 2,
      goalsHint: (document.getElementById('startGoalsHint') || {}).textContent || '',
      consent: !!(document.getElementById('consentCheck') || {}).checked,
      focusId: active && active.id && idleOverlay.contains(active) ? active.id : null,
      selStart: active && typeof active.selectionStart === 'number' ? active.selectionStart : null,
      selEnd: active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
    };
    // Edited agenda items are read back from the DOM at Start, so fold them
    // into state, which renderAgendaEditor draws from. The free-text box has
    // no state of its own and is carried as a value.
    if (agendaState.kind === 'extracted') agendaState.items = snapshotEditorItems();
    else saved.agenda = currentTextareaValue();
    return saved;
  }

  function restoreIdleForm(saved) {
    if (!saved) return;
    function set(id, v) { var el = document.getElementById(id); if (el && v) el.value = v; }
    set('startTitle', saved.title);
    set('startAttendees', saved.attendees);
    set('startGoals', saved.goals);
    var goals = document.getElementById('startGoals');
    if (goals && saved.goals) goals.rows = saved.goalsRows;
    var hint = document.getElementById('startGoalsHint');
    if (hint && saved.goals && saved.goalsHint) hint.textContent = saved.goalsHint;
    if (saved.agenda !== undefined) {
      var ta = document.getElementById('startAgenda');
      if (ta && !ta.readOnly) ta.value = saved.agenda;
    }
    var consent = document.getElementById('consentCheck');
    if (consent && saved.consent) {
      consent.checked = true;
      if (window.refreshStartButton) window.refreshStartButton();
    }
    var focus = saved.focusId && document.getElementById(saved.focusId);
    if (focus) {
      focus.focus();
      if (saved.selStart !== null && typeof focus.setSelectionRange === 'function') {
        try { focus.setSelectionRange(saved.selStart, saved.selEnd); } catch (e) { /* not a text field */ }
      }
    }
  }

  function showIdleState() {
    var savedForm = captureIdleForm();
    var wsConnected = ws && ws.readyState === WebSocket.OPEN;
    var statusMsg = wsConnected ? '' : '<p style="color:var(--gb-red);font-size:11px;margin-top:8px">Connecting to server...</p>';

    // Project picker: an autocomplete combobox. Scrolling a 37-row checkbox
    // grid to find one name was the complaint; the options are rendered by
    // renderProjectPicker() once the DOM exists.
    var projectsHtml = '';
    if (availableProjects.length > 0) {
      projectsHtml = '<label>Projects <span style="font-weight:400;text-transform:none;letter-spacing:0">(optional)</span></label>' +
        '<div class="proj-box">' +
          '<div class="proj-chips" id="projChips"></div>' +
          '<input id="projInput" type="text" autocomplete="off" role="combobox" ' +
            'aria-expanded="false" aria-autocomplete="list" aria-controls="projMenu" ' +
            'placeholder="Type to search ' + availableProjects.length + ' projects…">' +
          '<div class="proj-menu" id="projMenu" role="listbox" hidden></div>' +
          '<div class="proj-suggest" id="projSuggest" hidden></div>' +
        '</div>';
    }

    // Context sources section — always visible with add/remove UI
    var contextHtml = '<div class="ctx-section">' +
      '<label>Context Files &amp; Folders <span style="font-weight:400;text-transform:none;letter-spacing:0">(optional)</span></label>' +
      '<div id="ctxContainer"></div>' +
    '</div>';

    idleOverlay.innerHTML = '<div class="idle-overlay"><div class="idle-card" style="max-width:500px">' +
      '<h2>No Active Meeting</h2>' +
      '<p>Start a session to begin capturing and analyzing your meeting.</p>' +
      '<div id="calChips"></div>' +
      '<div class="idle-form">' +
        '<div id="prepBanner"></div>' +
        '<label>Title</label><input id="startTitle" placeholder="Weekly sync, 1:1, etc.">' +
        '<label>Agenda <span style="font-weight:400;text-transform:none;letter-spacing:0">(tracked live)</span></label>' +
        '<div id="agendaEditor"></div>' +
        '<div id="prepBrief"></div>' +
        '<label>Attendees</label><input id="startAttendees" placeholder="Chris, Alex, Sam">' +
        '<label>Your Goals <span style="font-weight:400;text-transform:none;letter-spacing:0">(optional · private, coach only)</span></label>' +
        '<textarea id="startGoals" rows="2" placeholder="What do you want out of this meeting? Positions, asks, red lines…"></textarea>' +
        '<div id="startGoalsHint" class="goals-hint"></div>' +
        projectsHtml +
        contextHtml +
      '</div>' +
      // Consent affirmation and Start: renderStartActions().
      '<div id="startActions"></div>' +
      statusMsg +
      '<span class="sessions-link" onclick="showSessionHistory()">View Past Sessions</span>' +
    '</div></div>';

    if (window.cxDuo) window.cxDuo.setup();
    // Populate context list and agenda editor after DOM is built
    renderContextList();
    renderAgendaEditor();
    renderPrepBrief();
    renderProjectPicker();
    renderPrepBanner();
    renderStartActions();
    refreshCalendarChips();
    prefillStandingGoals();
    restoreIdleForm(savedForm);
    refreshStagedPreps(true);
  }

  // Workers only: things to make. Research is the one used mid-sentence, so it
  // stays a button; the rest wait in More. The coach's questions, the wrap-up
  // check, the self-review and the coach / fact-check switches live in the
  // coach head.
  function showQuickActions() {
    qaCloseMenu();
    quickActionsSlot.innerHTML = '<div class="quick-actions qa-compact">' +
      '<input class="quick-actions-input" id="quickPrompt" placeholder="Topic or prompt (optional)..." aria-label="Topic or prompt for Quick Actions">' +
      '<button class="btn btn-ghost" onclick="triggerAction(\'fast-research\')" title="Answers in seconds with web search (gpt-6-luna), then Deep research (Opus) adds what it finds about a minute later">Research</button>' +
      '<button class="btn btn-ghost" id="qaMoreBtn" type="button" data-qa-more aria-haspopup="menu" aria-expanded="false" title="Summary, Analysis, Mockup (type a screen in the box first), Code">More &#9662;</button>' +
    '</div>';
  }

  // Quick Actions' More menu: on <body>, fixed, placed from its button. A
  // popover inside the sticky slot can hit-test and never paint (gotcha #27).
  var QA_MORE_ITEMS = [['summary', 'Summary'], ['analysis', 'Analysis'], ['mockup', 'Mockup'], ['codegen', 'Code']];
  var qaMenuEl = null;
  function qaCloseMenu() {
    if (!qaMenuEl) return;
    qaMenuEl.remove();
    qaMenuEl = null;
    var btn = document.getElementById('qaMoreBtn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  function qaOpenMenu(btn) {
    qaCloseMenu();
    qaMenuEl = document.createElement('div');
    qaMenuEl.className = 'qa-menu';
    qaMenuEl.setAttribute('role', 'menu');
    qaMenuEl.innerHTML = QA_MORE_ITEMS.map(function(it) {
      return '<button role="menuitem" type="button" data-qa-act="' + it[0] + '">' + it[1] + '</button>';
    }).join('');
    document.body.appendChild(qaMenuEl);
    var r = btn.getBoundingClientRect();
    var w = qaMenuEl.offsetWidth;
    qaMenuEl.style.top = Math.round(r.bottom + 4) + 'px';
    qaMenuEl.style.left = Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    var first = qaMenuEl.querySelector('button');
    if (first) first.focus();
  }
  document.addEventListener('click', function(e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var act = t.closest('[data-qa-act]');
    if (act) { qaCloseMenu(); window.triggerAction(act.getAttribute('data-qa-act')); return; }
    var more = t.closest('[data-qa-more]');
    if (more) { if (qaMenuEl) qaCloseMenu(); else qaOpenMenu(more); return; }
    if (qaMenuEl && !t.closest('.qa-menu')) qaCloseMenu();
  });
  document.addEventListener('keydown', function(e) { if (e.key === 'Escape' && qaMenuEl) qaCloseMenu(); });
  // No close on the column's scroll (the evidence menu has one): Quick Actions
  // stick to the top, so the button does not move, and an Outline jump's
  // smooth scroll would otherwise shut the menu as it opens.
  window.addEventListener('resize', qaCloseMenu);

  // ─── Focus level + card rows (progressive disclosure) ──────
  // Three levels for the middle column; see the CSS block of the same name.
  // A finished card shows as a one-line row; the newest one is open until a
  // newer one arrives, and a card opened or closed by hand stays that way.
  var DISC_LEVELS = ['quiet', 'glance', 'full'];
  var DISC_LEVEL_LABELS = { quiet: 'Quiet', glance: 'Glance', full: 'Full' };
  var DISC_LEVEL_TITLES = {
    quiet: 'Only the coach line and what needs your approval',
    glance: 'Cards as one-line rows, the newest open',
    full: 'Every card open',
  };
  var DISC_KIND_LABELS = { research: 'Research', summary: 'Summary', analysis: 'Analysis', mockup: 'Mockup', codegen: 'Code', review: 'Review', factflag: 'Fact flags' };
  var discLevel = 'glance';
  try {
    var discSavedLevel = localStorage.getItem('mc-focus-level');
    if (DISC_LEVELS.indexOf(discSavedLevel) >= 0) discLevel = discSavedLevel;
  } catch (e) { /* non-fatal */ }
  var discUser = {};        // card id -> true / false: opened or closed by hand
  var discSeen = {};        // card id -> it has been shown open
  var discPrevState = {};   // card id -> state at its last render
  var discPrevBody = {};    // card id -> body text at its last render
  var discUpdated = {};     // card id -> changed after it finished (Deep research adds)
  var discAutoId = null;    // the newest finished card
  var discFilter = 'all';
  var discUnreadSnap = {};  // the Unread filter keeps the cards unread when it was picked
  var discFilterOn = false; // settings.json showFilterBar

  // Replay reads like a document: always every card open, no dial.
  function discEffectiveLevel() { return isReplay ? 'full' : discLevel; }

  function discDialHtml() {
    return '<span class="focus-dial" role="group" aria-label="How much to show">' + DISC_LEVELS.map(function(l) {
      return '<button type="button" data-focus-level="' + l + '" aria-pressed="' + (l === discLevel ? 'true' : 'false') + '"' +
        ' title="' + DISC_LEVEL_TITLES[l] + ' (&#8963;&#8997;0 cycles)">' + DISC_LEVEL_LABELS[l] + '</button>';
    }).join('') + '</span>';
  }

  function discSetLevel(level) {
    if (DISC_LEVELS.indexOf(level) < 0) return;
    discLevel = level;
    try { localStorage.setItem('mc-focus-level', level); } catch (e) { /* non-fatal */ }
    discApplyAll();
    renderCoachHead();
  }

  function discKind(card) {
    if (card.classList.contains('factflag')) return 'factflag';
    var t = card.querySelector('.card-type');
    var k = t ? t.textContent.trim() : '';
    return k === 'fast-research' ? 'research' : k;
  }

  function discIsOpen(card) {
    if (discEffectiveLevel() === 'full') return true;
    if (card.classList.contains('suggested') || card.querySelector('.card-type.failed')) return true;
    if (discFilter !== 'all') return true;
    var user = discUser[card.id];
    if (user !== undefined) return user;
    return card.classList.contains('running') || card.id === discAutoId;
  }

  function discApply(card) {
    var collapsible = !card.classList.contains('suggested') && !card.querySelector('.card-type.failed');
    var open = discIsOpen(card);
    var hdr = card.querySelector('.card-header');
    card.classList.toggle('disc-row', collapsible);
    card.classList.toggle('collapsed', !open);
    card.setAttribute('data-kind', discKind(card));
    if (open) {
      discSeen[card.id] = 1;
      delete discUpdated[card.id];
      card.classList.remove('unread');
    } else if (!isReplay && (!discSeen[card.id] || discUpdated[card.id])) {
      card.classList.add('unread');
    }
    var tag = hdr ? hdr.querySelector('.disc-updated') : null;
    if (discUpdated[card.id] && hdr && !tag) {
      tag = document.createElement('span');
      tag.className = 'disc-updated';
      tag.textContent = 'updated';
      hdr.insertBefore(tag, hdr.querySelector('.card-time'));
    } else if (!discUpdated[card.id] && tag) {
      tag.remove();
    }
    var keep = discFilter === 'all' || card.classList.contains('suggested') ||
      (discFilter === 'unread' ? !!discUnreadSnap[card.id] : discKind(card) === discFilter);
    card.classList.toggle('filtered-out', !keep);
    if (hdr) {
      if (collapsible && !hdr.querySelector('.disc-caret')) {
        var caret = document.createElement('span');
        caret.className = 'disc-caret';
        caret.setAttribute('aria-hidden', 'true');
        caret.textContent = '\u203A';
        hdr.appendChild(caret);
      }
      if (collapsible) {
        hdr.setAttribute('role', 'button');
        hdr.setAttribute('tabindex', '0');
        hdr.setAttribute('aria-expanded', open ? 'true' : 'false');
      } else {
        hdr.removeAttribute('role');
        hdr.removeAttribute('tabindex');
        hdr.removeAttribute('aria-expanded');
      }
    }
  }

  function discApplyAll() {
    mainCol.setAttribute('data-focus', discEffectiveLevel());
    resultsEl.querySelectorAll('.card').forEach(discApply);
    discRenderBar();
    discRenderQuietNote();
  }

  // After renderAction / renderFactFlag put a card in the DOM. A card that has
  // just finished becomes the open one; a finished card whose text changed
  // (Deep research adds a section a minute later) is marked updated.
  function discOnRender(card, state) {
    var prev = discPrevState[card.id];
    var bodyEl = card.querySelector('.card-body');
    var body = bodyEl ? bodyEl.textContent : '';
    var prevBody = discPrevBody[card.id];
    discPrevState[card.id] = state;
    discPrevBody[card.id] = body;
    if (!isReplay && state === 'completed') {
      if (prev !== 'completed') discAutoId = card.id;
      else if (prevBody !== undefined && prevBody !== body && !discIsOpen(card)) discUpdated[card.id] = 1;
    }
    discApplyAll();
  }

  // Open a card from somewhere else (the Outline): show it whatever hides it.
  function discOpen(id) {
    var card = document.getElementById(id);
    logCard('open', card);
    if (!card) return;
    if (discEffectiveLevel() === 'quiet') discLevel = 'glance';
    if (card.classList.contains('filtered-out')) discFilter = 'all';
    if (card.classList.contains('collapsed')) discUser[id] = true;
    discApplyAll();
    renderCoachHead();
  }

  function discToggle(card) {
    if (!card || !card.classList.contains('disc-row') || discEffectiveLevel() === 'full' || discFilter !== 'all') return;
    if (card.classList.contains('collapsed')) logCard('open',card);
    discUser[card.id] = card.classList.contains('collapsed');
    discApplyAll();
  }

  function discRenderBar() {
    var bar = document.getElementById('cardFilterBar');
    if (!bar) return;
    var counts = {};
    var unread = 0;
    var total = 0;
    resultsEl.querySelectorAll('.card:not(.suggested)').forEach(function(c) {
      var k = discKind(c);
      counts[k] = (counts[k] || 0) + 1;
      total++;
      if (c.classList.contains('unread')) unread++;
    });
    if (!discFilterOn || !total) { bar.innerHTML = ''; return; }
    var chips = [['all', 'All', total]];
    if (unread || discFilter === 'unread') chips.push(['unread', 'Unread', discFilter === 'unread' ? Object.keys(discUnreadSnap).length : unread]);
    Object.keys(DISC_KIND_LABELS).forEach(function(k) { if (counts[k]) chips.push([k, DISC_KIND_LABELS[k], counts[k]]); });
    bar.innerHTML = chips.map(function(c) {
      return '<button type="button" class="disc-chip" data-disc-filter="' + c[0] + '" aria-pressed="' + (c[0] === discFilter ? 'true' : 'false') + '">' +
        escapeHtml(c[1]) + '<span class="n">' + c[2] + '</span></button>';
    }).join('');
  }

  function discRenderQuietNote() {
    var el = document.getElementById('discQuietNote');
    if (!el) return;
    var n = discEffectiveLevel() === 'quiet' ? resultsEl.querySelectorAll('.card:not(.suggested):not(.running)').length : 0;
    el.textContent = n ? n + (n === 1 ? ' card is' : ' cards are') + ' waiting. Glance (\u2303\u23250) shows ' + (n === 1 ? 'it.' : 'them.') : '';
  }

  function discSetFilter(f) {
    discUnreadSnap = {};
    if (f === 'unread') {
      resultsEl.querySelectorAll('.card.unread').forEach(function(c) { discUnreadSnap[c.id] = 1; });
    }
    discFilter = f;
    discApplyAll();
  }

  function discReset() {
    discUser = {};
    discSeen = {};
    discPrevState = {};
    discPrevBody = {};
    discUpdated = {};
    discAutoId = null;
    discFilter = 'all';
    discUnreadSnap = {};
    discApplyAll();
  }

  // The row headline: a research or analysis answer leads with its finding
  // (FAST_RESEARCH_SYSTEM: "lead with the answer"), so its first sentence says
  // more than the request's title. Lists and headings keep the title.
  function discFinding(action) {
    if (action.state !== 'completed' || !action.result || !action.result.artifacts) return '';
    if (action.type !== 'fast-research' && action.type !== 'research' && action.type !== 'analysis') return '';
    var a = action.result.artifacts[0];
    if (!a || (a.type !== 'markdown' && a.type !== 'text')) return '';
    var text = String(a.content || '').trim();
    if (!text || /^([#>|]|[-*+]\s|\d+[.)]\s)/.test(text)) return '';
    text = text.split(/\n\s*\n/)[0]
      .replace(/\(\s*\[[^\]]*\]\([^)]*\)\s*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_\u0060]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([.,;:!?])/g, '$1')
      .trim();
    var m = /^(.{20,}?[.!?])(\s|$)/.exec(text);
    var first = m ? m[1] : text;
    return first.length > 160 ? first.slice(0, 157).replace(/\s+\S*$/, '') + '\u2026' : first;
  }

  resultsEl.addEventListener('click', function(e) {
    var hdr = e.target && e.target.closest ? e.target.closest('.card-header') : null;
    if (!hdr || e.target.closest('button, a, input, textarea, select')) return;
    if (window.getSelection && String(window.getSelection())) return;
    discToggle(hdr.closest('.card'));
  });
  resultsEl.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var hdr = e.target && e.target.classList && e.target.classList.contains('card-header') ? e.target : null;
    if (!hdr) return;
    e.preventDefault();
    discToggle(hdr.closest('.card'));
  });
  document.addEventListener('click', function(e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var lvl = t.closest('[data-focus-level]');
    if (lvl) { discSetLevel(lvl.getAttribute('data-focus-level')); return; }
    var f = t.closest('[data-disc-filter]');
    if (f) { discSetFilter(f.getAttribute('data-disc-filter')); return; }
    var why = t.closest('[data-coach-why]');
    if (why) {
      var which = why.getAttribute('data-coach-why');
      coachWhyOpen[which] = !coachWhyOpen[which];
      if (coachWhyOpen[which]) followUp.log('open', 'coach');
      renderCoachStrips();
    }
  });
  // Ctrl+Opt+0 cycles the level, beside the coach's Ctrl+Opt+1-3 (Cmd+1-9
  // already switch evidence tabs). e.code, because Option changes e.key.
  document.addEventListener('keydown', function(e) {
    if (!e.ctrlKey || !e.altKey || e.metaKey || e.code !== 'Digit0' || isReplay) return;
    e.preventDefault();
    discSetLevel(DISC_LEVELS[(DISC_LEVELS.indexOf(discLevel) + 1) % DISC_LEVELS.length]);
  });

  function discLoadSettings() {
    fetch('/settings').then(function(r) { return r.json(); }).then(function(d) {
      discFilterOn = !!(d && d.settings && d.settings.showFilterBar);
      if (!discFilterOn && discFilter !== 'all') discSetFilter('all');
      else discApplyAll();
    }).catch(function() { /* the bar stays off */ });
  }
  discLoadSettings();
  mainCol.setAttribute('data-focus', discEffectiveLevel());

  window.toggleFeature = function(name) {
    if (name !== 'factcheck' && name !== 'coach') return;
    wsSend({ type: 'feature.toggle', feature: name, enabled: !featureState[name] });
  };

  // ─── Session Controls ─────────────────────────────────────
  window.newMeeting = function() {
    // Reset client-side state from archived → idle so the setup form re-renders.
    // Server is already idle/archived; the next session.start will move it forward.
    disarmEndingWatchdog();
    endingMessage = '';
    goalsTouched = false;
    sessionState = 'idle';
    sessionTitle = '';
    sessionStartTime = null;
    suggestions.reset();
    actionCards.clear();
    factFlagCards.clear();
    window.dismissCoach();
    window.clearCoachHistory();
    window.clearPulse();
    resetIntelWarn();
    resultsEl.innerHTML = '';
    discReset();
    tocEntries.innerHTML = '';
    transcriptFeed.innerHTML = '';
    segments = [];
    segById.clear();
    totalWords = 0; micWords = 0; meetingWords = 0;
    segCountEl.textContent = '0';
    sessionTimerEl.textContent = '';
    clearAgenda();
    clearEvidence();
    // A new meeting gets a blank form: drop the old one before updateUI, so
    // showIdleState has nothing to carry over (consent is per session). The
    // agenda draft is JS state that outlived every form until now, so the last
    // meeting's agenda came back in the next one. Only here, never on the
    // server's session.state idle, which also arrives on every reconnect.
    idleOverlay.innerHTML = '';
    agendaState = { kind: 'raw' };
    agendaRawSnapshot = '';
    updateUI();
  };

  // When running inside the Meeting Copilot app, WKWebView injects
  // window.__copilotNativeBridge so session start/stop routes through the
  // Swift SessionManager (which wires up audio capture). Outside the app
  // (plain browser for debugging), we fall back to direct WebSocket messages.
  function hasNativeBridge() {
    return typeof window.__copilotNativeBridge !== 'undefined';
  }

  // ─── Window drag ──────────────────────────────────────────
  // The page fills the whole panel, title bar included, and the web view takes
  // every click, so without this the only grip is the window's thin border.
  // A press on empty space in a [data-drag-region] (the header, Stage's top
  // bar) hands the press to the app, which starts a native window drag, or on
  // a double-click does what System Settings says a title bar does. Controls
  // inside a region stay controls. Capture phase, so nothing below can eat it.
  var DRAG_EXEMPT = 'button, a, input, select, textarea, label, summary, [onclick], [role="button"], [contenteditable], [data-no-drag]';
  document.addEventListener('mousedown', function(e) {
    if (e.button !== 0 || !hasNativeBridge() || !window.__copilotNativeBridge.startWindowDrag) return;
    var t = e.target;
    if (!t || !t.closest || !t.closest('[data-drag-region]') || t.closest(DRAG_EXEMPT)) return;
    // macOS owns the mouse from here and WebKit never sees it come back up, so
    // the press must not start a text selection or move focus.
    e.preventDefault();
    try { window.__copilotNativeBridge.startWindowDrag(); } catch (err) { /* older app build */ }
  }, true);

  // Called by Swift when a native error occurs (e.g., missing Screen Recording
  // permission). Renders as a persistent banner the user can dismiss.
  window.__copilotShowNativeError = function(message) {
    var existing = document.getElementById('nativeErrorBanner');
    if (existing) existing.remove();
    var banner = document.createElement('div');
    banner.id = 'nativeErrorBanner';
    banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);' +
      'z-index:9999;background:var(--gb-red,#cc241d);color:#fff;padding:12px 18px;' +
      'border-radius:6px;font-family:inherit;font-size:12px;max-width:620px;' +
      'box-shadow:0 4px 16px rgba(0,0,0,0.2);line-height:1.5;';
    var close = document.createElement('span');
    close.textContent = '×';
    close.style.cssText = 'float:right;margin-left:14px;cursor:pointer;font-weight:700;font-size:14px;';
    close.onclick = function() { banner.remove(); };
    banner.appendChild(close);
    var text = document.createElement('span');
    text.textContent = message;
    banner.appendChild(text);
    document.body.appendChild(banner);
  };

  // The page only says "Ending…" once the stop has really gone out; until then
  // the meeting is still recording and the button must say so.
  function enterEnding() {
    // Optimistic UI: the server may take a minute or two to finish stopping
    // (auto-summary, self-review, etc.) before it broadcasts
    // session.state=archived. Flip to "ending" as soon as the stop is
    // confirmed; the authoritative broadcast settles the final state.
    sessionState = 'ending';
    endingMessage = 'Wrapping up — generating summary & self-review…';
    // Arm the safety watchdog immediately on the optimistic flip — even if the
    // server's authoritative 'ending'/'archived' broadcasts never arrive, the
    // UI will recover instead of stranding on "Ending…".
    armEndingWatchdog();
    // Freeze the displayed duration at end-press: the meeting is logically
    // over the moment the stop lands.
    stopTimer();
    updateUI();
  }

  window.toggleSession = function() {
    if (sessionState === 'live' || sessionState === 'degraded') {
      if (window.cxDuo) { window.cxDuo.stop(); return; }
      if (hasNativeBridge()) {
        // The app answers { ok, reason, message } once it has tried to reach
        // the server. Nothing flips until it says ok.
        var pending = window.__copilotNativeBridge.stopSession();
        if (!pending || typeof pending.then !== 'function') { enterEnding(); return; }
        var answered = false;
        var noAnswer = setTimeout(function() {
          if (answered) return;
          showToast('The app did not answer Stop — the meeting is still recording. Try again.', { error: true });
        }, 8000);
        pending.then(function(res) {
          answered = true;
          clearTimeout(noAnswer);
          if (res && res.ok) { enterEnding(); return; }
          if (res && res.reason === 'not-live') {
            // The app holds no live meeting (it restarted, or lost track of it):
            // tell the server directly rather than leave the meeting running.
            if (wsSend({ type: 'session.stop' })) { enterEnding(); return; }
          }
          showToast((res && res.message) || 'Could not end the meeting — it is still recording. Try again in a moment.', { error: true });
        });
        return;
      }
      // Browser path: send FIRST — if the socket is down the stop never
      // reached the server, so flipping to "ending" would be a lie.
      if (!wsSend({ type: 'session.stop' })) {
        showToast('Not connected — could not end the session. Try again in a moment.', { error: true });
        return;
      }
      enterEnding();
    } else {
      // Start with values from form if available, otherwise empty
      window.startSession();
    }
  };

  window.startSession = function(affirmed) {
    // Block start while an extraction is in flight — Start Session must not
    // race against an about-to-settle extract.
    if (agendaState.kind === 'extracting') return;

    // Consent affirmation is required per session: the checkbox, or on a
    // prepped form the "Participants informed — Start Session" button itself,
    // which passes affirmed=true. The button should already be disabled, but
    // guard the programmatic paths (the header Start) too.
    var consentEl = document.getElementById('consentCheck');
    var consentOk = consentEl ? consentEl.checked : (appliedPrep ? affirmed === true : true);
    if (!consentOk) {
      showToast(consentEl ? 'Confirm the consent checkbox to start the session.'
        : 'Press \u201CParticipants informed \u2014 Start Session\u201D to start.', { error: true });
      return;
    }

    var title = (document.getElementById('startTitle') || {}).value || '';
    var agenda = collectAgendaString();
    var attendees = (document.getElementById('startAttendees') || {}).value || '';
    // Goals ride a separate meeting.goals message once the session is live, so
    // the same path works whether start goes through the native bridge or WS.
    pendingGoals = ((document.getElementById('startGoals') || {}).value || '').trim();
    // A meeting started from an invite knows when it ends: the pulse runs its
    // close-out pass five minutes before.
    pendingEndsAt = appliedMeeting && appliedMeeting.endsAt ? appliedMeeting.endsAt : null;
    // The brief reaches the copilot once the session is live (meeting.prep).
    // A staged prep goes by id, so the server moves its file into the session;
    // the brief on screen rides along (a re-prep on the form replaces it).
    var shownBrief = prepResult && prepResult.brief ? prepResult.brief : '';
    pendingPrep = appliedPrep || shownBrief ? {
      prepId: appliedPrep ? appliedPrep.id : undefined,
      brief: shownBrief || undefined,
      sources: prepResult && prepResult.sources ? prepResult.sources : undefined,
    } : null;
    if (window.cxDuo) {
      // Admission can take longer than iOS keeps this page running. Deliver
      // the complete form in one request and leave it intact on cancellation.
      window.cxDuo.start({
        title: title, agenda: agenda, attendees: attendees, projectNames: selectedProjects,
        contextPaths: Array.from(document.querySelectorAll('.ctx-cb:checked'), function(cb) { return cb.value; }),
        goals: pendingGoals, endsAt: pendingEndsAt, prep: pendingPrep, consent: consentOk
      });
      pendingGoals = '';
      pendingEndsAt = null;
      pendingPrep = null;
      return;
    }
    if (appliedPrep) {
      var startedPrepId = appliedPrep.id;
      stagedPreps = stagedPreps.filter(function(p) { return p.id !== startedPrepId; });
    }
    // The brief belongs to this form; don't let it reappear on the next one.
    prepResult = null;
    appliedMeeting = null;
    appliedPrep = null;

    // Projects come straight from the picker's state (selectedProjects, kept by
    // addProject/removeProject) rather than being scraped back out of the DOM.

    // Collect selected context paths
    var selectedContextPaths = [];
    document.querySelectorAll('.ctx-cb:checked').forEach(function(cb) {
      selectedContextPaths.push(cb.value);
    });
    ctxChecked = {};

    if (hasNativeBridge()) {
      window.__copilotNativeBridge.startSession({
        title: title,
        agenda: agenda,
        attendees: attendees,
        projectNames: selectedProjects,
        contextPaths: selectedContextPaths,
        consent: consentOk,
      });
      return;
    }

    // Browser-only fallback (no audio capture — for dashboard debugging)
    var msg = {
      type: 'session.start',
      title: title || undefined,
      agenda: agenda || undefined,
      attendees: attendees || undefined,
      projectNames: selectedProjects.length ? selectedProjects : undefined,
      contextPaths: selectedContextPaths.length ? selectedContextPaths : undefined,
    };
    wsSend(msg);
  };

  // ─── Project picker (autocomplete combobox) ────────────────
  // Replaces a 37-row checkbox grid. Matching is LOCAL — see
  // server/src/project/match.ts for why this is not a model call.
  var selectedProjects = [];
  var projActiveIndex = -1;
  var projSuggestTimer = null;

  function projBadgeHtml(category) {
    if (category === 'xcode') return '<span class="proj-badge ios">iOS</span>';
    if (category === 'client') return '<span class="proj-badge client">CLIENT</span>';
    return '';
  }

  function projSquash(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  // Mirrors filterProjects() in project/match.ts: substring on the squashed
  // name, so "financeapp" finds finance-app. Already-picked ones drop out.
  function projFilter(query) {
    var q = projSquash(query);
    return availableProjects.filter(function(p) {
      if (selectedProjects.indexOf(p.name) !== -1) return false;
      return !q || projSquash(p.name).indexOf(q) !== -1;
    });
  }

  function renderProjectPicker() {
    renderProjChips();
    renderProjMenu(false);
    refreshProjSuggest();
  }

  function renderProjChips() {
    var el = document.getElementById('projChips');
    if (!el) return;
    var html = '';
    selectedProjects.forEach(function(name) {
      html += '<span class="proj-chip">' + escapeHtml(name) +
        '<button type="button" data-proj-remove="' + escapeHtml(name) +
        '" aria-label="Remove ' + escapeHtml(name) + '">×</button></span>';
    });
    el.innerHTML = html;
  }

  function renderProjMenu(open) {
    var menu = document.getElementById('projMenu');
    var input = document.getElementById('projInput');
    if (!menu || !input) return;
    if (!open) {
      menu.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      projActiveIndex = -1;
      return;
    }
    var matches = projFilter(input.value);
    if (matches.length === 0) {
      menu.innerHTML = '<div class="proj-empty">No project matches that.</div>';
    } else {
      var html = '';
      matches.forEach(function(p, i) {
        html += '<div class="proj-opt' + (i === projActiveIndex ? ' active' : '') +
          '" role="option" data-proj-add="' + escapeHtml(p.name) + '">' +
          '<span class="proj-name">' + escapeHtml(p.name) + '</span>' +
          projBadgeHtml(p.category) + '</div>';
      });
      menu.innerHTML = html;
    }
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function addProject(name) {
    if (!name || selectedProjects.indexOf(name) !== -1) return;
    selectedProjects.push(name);
    var input = document.getElementById('projInput');
    if (input) input.value = '';
    projActiveIndex = -1;
    renderProjChips();
    renderProjMenu(false);
    refreshProjSuggest();
  }

  function removeProject(name) {
    selectedProjects = selectedProjects.filter(function(n) { return n !== name; });
    renderProjChips();
    refreshProjSuggest();
  }

  // Local match on the meeting title, offered as a chip to click. Never applied
  // for you: a wrong pre-fill costs more than no pre-fill, so the server only
  // returns matches at or above its confidence floor.
  function refreshProjSuggest() {
    var row = document.getElementById('projSuggest');
    if (!row) return;
    var titleEl = document.getElementById('startTitle');
    var q = titleEl ? (titleEl.value || '') : '';
    if (!q.trim()) { row.hidden = true; return; }
    if (projSuggestTimer) clearTimeout(projSuggestTimer);
    projSuggestTimer = setTimeout(function() {
      fetch('/projects/suggest?q=' + encodeURIComponent(q))
        .then(function(r) { return r.json(); })
        .then(function(d) {
          var picks = (d.suggestions || []).filter(function(sug) {
            return selectedProjects.indexOf(sug.name) === -1;
          });
          if (picks.length === 0) { row.hidden = true; return; }
          var html = 'Looks like:';
          picks.forEach(function(sug) {
            html += '<button type="button" data-proj-add="' + escapeHtml(sug.name) +
              '">+ ' + escapeHtml(sug.name) + '</button>';
          });
          row.innerHTML = html;
          row.hidden = false;
        })
        .catch(function() { row.hidden = true; });
    }, 250);
  }

  // Delegated from document so every handler survives the idle overlay being
  // re-rendered (a WS reconnect rebuilds it).
  document.addEventListener('click', function(e) {
    if (!e.target || !e.target.closest) return;
    var add = e.target.closest('[data-proj-add]');
    if (add) { addProject(add.getAttribute('data-proj-add')); return; }
    var rm = e.target.closest('[data-proj-remove]');
    if (rm) { removeProject(rm.getAttribute('data-proj-remove')); return; }
    if (!e.target.closest('.proj-box')) renderProjMenu(false);
  });

  document.addEventListener('input', function(e) {
    if (!e.target) return;
    if (e.target.id === 'projInput') { projActiveIndex = -1; renderProjMenu(true); }
    if (e.target.id === 'startTitle') refreshProjSuggest();
  });

  document.addEventListener('focusin', function(e) {
    if (e.target && e.target.id === 'projInput') renderProjMenu(true);
  });

  document.addEventListener('keydown', function(e) {
    if (!e.target || e.target.id !== 'projInput') return;
    var input = e.target;
    var matches = projFilter(input.value);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      projActiveIndex = Math.min(projActiveIndex + 1, matches.length - 1);
      renderProjMenu(true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      projActiveIndex = Math.max(projActiveIndex - 1, 0);
      renderProjMenu(true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      var pick = matches[projActiveIndex >= 0 ? projActiveIndex : 0];
      if (pick) addProject(pick.name);
    } else if (e.key === 'Escape') {
      renderProjMenu(false);
    } else if (e.key === 'Backspace' && !input.value && selectedProjects.length > 0) {
      removeProject(selectedProjects[selectedProjects.length - 1]);
    }
  });

  // ─── Toasts ───────────────────────────────────────────────
  function showToast(message, opts) {
    opts = opts || {};
    var duration = opts.duration || 4000;
    var t = document.createElement('div');
    t.className = opts.error ? 'toast toast-error' : 'toast';

    var msgEl = document.createElement('span');
    msgEl.className = 'toast-msg';
    msgEl.textContent = message;
    t.appendChild(msgEl);

    var removed = false;
    function removeToast() {
      if (removed) return;
      removed = true;
      t.remove();
    }

    if (opts.onUndo) {
      var undoBtn = document.createElement('button');
      undoBtn.className = 'toast-undo';
      undoBtn.textContent = 'Undo';
      undoBtn.onclick = function() { opts.onUndo(); removeToast(); };
      t.appendChild(undoBtn);
    }

    var closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.textContent = '\u00d7';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.onclick = removeToast;
    t.appendChild(closeBtn);

    var bar = document.createElement('span');
    bar.className = 'toast-bar';
    bar.style.animation = 'drain ' + duration + 'ms linear forwards';
    t.appendChild(bar);

    toastStackEl.appendChild(t);
    setTimeout(removeToast, duration);
    return removeToast;
  }

  var ACTION_LABELS = { 'fast-research': 'Research', research: 'Deep research', summary: 'Summary', analysis: 'Analysis', review: 'Self-review' };

  window.triggerAction = function(type) {
    var promptEl = document.getElementById('quickPrompt');
    var prompt = (promptEl || {}).value || '';
    if (!wsSend({ type: 'action.trigger', actionType: type, prompt: prompt || undefined })) {
      // Keep the prompt text so the user can retry without retyping.
      showToast('Not connected \u2014 could not queue ' + (ACTION_LABELS[type] || type) + '. Try again in a moment.', { error: true });
      return;
    }
    if (promptEl) promptEl.value = '';
    showToast((ACTION_LABELS[type] || type) + ' queued');
  };

  // ─── Optimistic card feedback ──────────────────────────────
  // Approve/Cancel disable the card's buttons and show a busy label until the
  // server echoes an action.status for that id. If no echo arrives (server
  // silently dropped it, or the socket died right after send), revert and say
  // so — never leave the user believing a click worked when it didn't.
  var OPTIMISTIC_REVERT_MS = 6000;
  var optimisticCards = new Map(); // actionId -> { timer }

  function clearOptimistic(id) {
    var entry = optimisticCards.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    optimisticCards.delete(id);
    var card = actionCards.get(id);
    if (card) delete card.dataset.optimistic;
  }

  function markOptimistic(id, kind, busySelector, busyLabel) {
    var card = actionCards.get(id);
    if (!card) return;
    card.dataset.optimistic = kind;
    var touched = [];
    card.querySelectorAll('.card-actions .btn').forEach(function(b) {
      touched.push({ btn: b, text: b.textContent });
      b.disabled = true;
    });
    var busyBtn = card.querySelector('.card-actions ' + busySelector);
    if (busyBtn) busyBtn.textContent = busyLabel;
    var timer = setTimeout(function() {
      optimisticCards.delete(id);
      if (card.dataset.optimistic !== kind) return;
      delete card.dataset.optimistic;
      touched.forEach(function(t) { t.btn.disabled = false; t.btn.textContent = t.text; });
      showToast('No response from server \u2014 try again', { error: true });
    }, OPTIMISTIC_REVERT_MS);
    optimisticCards.set(id, { timer: timer });
  }

  window.approveAction = function(id) {
    var card = actionCards.get(id);
    if (card && card.dataset.optimistic) return; // click already in flight
    if (!wsSend({ type: 'action.approve', actionId: id })) {
      showToast('Not connected \u2014 approve did not go through. Try again in a moment.', { error: true });
      return;
    }
    logCard('approve',card);
    markOptimistic(id, 'approve', '.btn-green', 'Approving\u2026');
  };

  // Dismissal is irreversible once the server hears about it, so hide the
  // card locally first and only send action.dismiss after the undo window.
  var DISMISS_UNDO_MS = 5000;
  var pendingDismissals = new Map(); // actionId -> { timer }

  window.dismissAction = function(id) {
    stageClearSuggestion(id);
    var card = actionCards.get(id);
    if (!card || pendingDismissals.has(id)) {
      if (!card) wsSend({ type: 'action.dismiss', actionId: id });
      return;
    }
    var titleEl = card.querySelector('.card-title');
    logCard('dismiss',card);
    var label = titleEl ? titleEl.textContent : 'suggestion';

    card.classList.add('fade-out');
    setTimeout(function() {
      if (pendingDismissals.has(id)) card.style.display = 'none';
    }, 350);

    var timer = setTimeout(function() {
      pendingDismissals.delete(id);
      if (!wsSend({ type: 'action.dismiss', actionId: id })) {
        // Server never heard the dismiss — restore the card instead of
        // silently desyncing (it would reappear on reload anyway).
        card.style.display = '';
        card.classList.remove('fade-out');
        showToast('Not connected \u2014 dismiss did not go through; suggestion restored.', { error: true });
        return;
      }
      card.remove();
      actionCards.delete(id);
      rebuildToc();
    }, DISMISS_UNDO_MS);
    pendingDismissals.set(id, { timer: timer });

    showToast('Dismissed \u201C' + label + '\u201D', {
      duration: DISMISS_UNDO_MS,
      onUndo: function() {
        var pending = pendingDismissals.get(id);
        if (!pending) return; // already finalized or expired server-side
        clearTimeout(pending.timer);
        pendingDismissals.delete(id);
        card.style.display = '';
        card.classList.remove('fade-out');
      },
    });
  };

  window.cancelAction = function(id) {
    var card = actionCards.get(id);
    if (card && card.dataset.optimistic) return; // click already in flight
    if (!wsSend({ type: 'action.cancel', actionId: id })) {
      showToast('Not connected \u2014 cancel did not go through. Try again in a moment.', { error: true });
      return;
    }
    markOptimistic(id, 'cancel', '.btn-ghost-red', 'Cancelling\u2026');
  };

  // ─── Mockup ASCII/HTML toggle + open/download ──────────────
  // Escape a full HTML document for use inside an iframe srcdoc="" attribute.
  function escapeSrcdoc(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;'); }

  window.toggleMockupView = function(id, which, btn) {
    var card = document.getElementById('action-' + id);
    if (!card) return;
    card.querySelectorAll('.mockup-pane').forEach(function(p) {
      p.style.display = (p.dataset.pane === which) ? '' : 'none';
    });
    btn.parentNode.querySelectorAll('button[data-view]').forEach(function(b) { b.classList.remove('active'); });
    btn.classList.add('active');
  };

  // A card as its own page (GET /present/action/:id/view). Inside the app the
  // navigation policy hands a same-server path outside /present to the default
  // browser, so this opens a real tab that can go on a screen share. It
  // replaced a blob: URL, which the app's policy blocks.
  function mcExpandUrl(id) {
    return '/present/action/' + encodeURIComponent(id) + '/view' +
      (replaySessionId ? '?session=' + encodeURIComponent(replaySessionId) : '');
  }
  function mcExpandOpen(id) { window.open(mcExpandUrl(id), '_blank'); }

  window.openMockupHtml = function(id) { mcExpandOpen(id); };

  document.addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-mc-expand]') : null;
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    mcExpandOpen(btn.getAttribute('data-mc-expand'));
  });

  // ─── Evidence tabs (a staged prep's live pages + snapshots) ──
  // present/evidence.ts. A staged prep can carry tabs; when its session starts
  // the server sends evidence.tabs and opens the live ones in the default
  // browser (where the logins are). Here they are tabs in Onyx's design atop
  // the main column: "Meeting" is the column as it always was, and each other
  // tab shows one piece of evidence in its place, inside the app, with Copy
  // image / Copy link for the call chat. ↗ Browser tab is the card ↗ path
  // (/present/evidence/:i/view), for a screen share.
  var evTabs = [];
  var evSessionId = null;
  var evActive = 'meeting'; // or a tab's index
  var evClosed = {};        // index -> true: off the strip, back from All tabs
  var evMeetingNew = false; // the meeting moved while evidence was showing
  var EV_X_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

  // The page's escapeHtml leaves quotes alone; attributes need them escaped.
  function evAttr(v) { return escapeHtml(String(v)).replace(/"/g, '&quot;'); }

  function evUrl(i, what) {
    return '/present/evidence/' + i + '/' + what + (evSessionId ? '?session=' + encodeURIComponent(evSessionId) : '');
  }

  // Strip order: Meeting, then the open evidence tabs.
  function evStripKeys() {
    var keys = ['meeting'];
    evTabs.forEach(function(t) { if (!evClosed[t.index]) keys.push(t.index); });
    return keys;
  }

  function evPillHtml(key) {
    var on = evActive === key;
    if (key === 'meeting') {
      return '<div class="ev-tab ev-tab-meeting" role="tab" id="evTab-meeting" data-ev-act="select" data-ev-tab="meeting" aria-selected="' + on +
        '" tabindex="' + (on ? 0 : -1) + '" title="The meeting (\u23181)"><span class="ev-tab-title">Meeting</span>' +
        (evMeetingNew && !on ? '<span class="ev-tab-dot" aria-label="New since you looked"></span>' : '') + '</div>';
    }
    var t = evTabs[key];
    var label = evAttr(t.title);
    return '<div class="ev-tab" role="tab" id="evTab-' + key + '" data-ev-act="select" data-ev-tab="' + key + '" aria-selected="' + on +
      '" tabindex="' + (on ? 0 : -1) + '" aria-label="' + label + '"><span class="ev-tab-title"><span class="ev-tab-text">' + escapeHtml(t.title) + '</span></span>' +
      '<button class="ev-tab-x" type="button" tabindex="-1" data-ev-act="close" data-ev-tab="' + key + '" title="Close tab" aria-label="Close ' + label + '">' + EV_X_ICON + '</button></div>';
  }

  // Onyx's fitTabs: when the pills overflow, hide the ones farthest from the
  // tab showing; the All tabs button says how many are hidden.
  function evFitTabs() {
    var strip = document.getElementById('evTabStrip');
    var list = document.getElementById('evTabList');
    if (!strip || !list) return;
    var pills = Array.prototype.slice.call(strip.children);
    pills.forEach(function(p) { p.hidden = false; });
    var at = pills.findIndex(function(p) { return p.getAttribute('aria-selected') === 'true'; });
    var lo = 0, hi = pills.length - 1;
    while (strip.scrollWidth > strip.clientWidth + 1 && hi > lo) {
      if (hi > at && (hi - at >= at - lo || lo >= at)) { pills[hi].hidden = true; hi--; }
      else if (lo < at && lo !== 0) { pills[lo].hidden = true; lo++; }
      else if (lo === 0 && at > 1) { pills[1].hidden = true; lo = 1; }
      else break;
    }
    var more = pills.filter(function(p) { return p.hidden; }).length + Object.keys(evClosed).length;
    var label = more ? 'All tabs (' + more + ' more)' : 'All tabs';
    list.title = label;
    list.setAttribute('aria-label', label);
  }

  function evRenderView() {
    var main = document.getElementById('mainCol');
    var view = document.getElementById('evView');
    if (!main || !view) return;
    var t = evActive === 'meeting' ? null : evTabs[evActive];
    main.classList.toggle('ev-on', !!t);
    if (!t) { view.innerHTML = ''; return; }
    view.setAttribute('aria-labelledby', 'evTab-' + evActive);
    var i = t.index;
    var acts = '';
    if (t.snapshot && t.snapshot.kind === 'image') acts += '<button class="ev-btn primary" data-ev-act="image" data-ev-i="' + i + '">Copy image</button>';
    if (t.url) acts += '<button class="ev-btn' + (t.snapshot ? '' : ' primary') + '" data-ev-act="link" data-ev-i="' + i + '">Copy link</button>';
    if (t.url) acts += '<button class="ev-btn" data-ev-act="live" data-ev-i="' + i + '" title="Opens in your browser, where you are logged in">\u2197 Open live</button>';
    if (t.snapshot) acts += '<button class="ev-btn" data-ev-act="view" data-ev-i="' + i + '" title="The snapshot in a browser tab, for a screen share">\u2197 Browser tab</button>';
    acts += '<button class="ev-btn" data-ev-act="chat" data-ev-i="' + i + '" title="Ask about this tab in the chat">Add to chat</button>';
    var h = '<div class="ev-view-head"><div><div class="ev-view-title">' + escapeHtml(t.title) + '</div>' +
      (t.note ? '<div class="ev-view-note">' + escapeHtml(t.note) + '</div>' : '') +
      '</div><div class="ev-view-actions">' + acts + '</div></div>';
    if (t.snapshot && t.snapshot.kind === 'image') {
      h += '<figure class="ev-figure"><img src="' + evAttr(evUrl(i, 'file')) + '" alt="' + evAttr(t.title) + '"></figure>';
    } else if (t.snapshot) {
      // A PDF renders in the frame; an html snapshot comes sandboxed (the
      // server's CSP), so its scripts cannot reach this page or the API.
      // An html snapshot reports its selection up (?frame=1), for Add to chat.
      var frameSrc = evUrl(i, 'file');
      if (t.snapshot.kind === 'html') frameSrc += (frameSrc.indexOf('?') < 0 ? '?' : '&') + 'frame=1';
      h += '<iframe class="ev-frame" src="' + evAttr(frameSrc) + '" title="' + evAttr(t.title) + '"' +
        (t.snapshot.kind === 'html' ? ' sandbox="allow-scripts"' : '') + '></iframe>';
    } else {
      h += '<div class="ev-live-card">This page needs your login, so it opens in your browser rather than here.' +
        '<div class="ev-live-url">' + escapeHtml(t.url || '') + '</div>' +
        '<button class="ev-btn primary" data-ev-act="live" data-ev-i="' + i + '">\u2197 Open live</button></div>';
    }
    view.innerHTML = h;
  }

  function renderEvidence() {
    var bar = document.getElementById('evTabBar');
    var strip = document.getElementById('evTabStrip');
    if (!bar || !strip) return;
    if (evActive !== 'meeting' && (!evTabs[evActive] || evClosed[evActive])) evActive = 'meeting';
    if (evActive === 'meeting') evMeetingNew = false;
    bar.hidden = !evTabs.length;
    evStripHold(false); // a held width from before would leave a gap or clip
    evHoverPill = null;
    strip.innerHTML = evTabs.length ? evStripKeys().map(evPillHtml).join('') : '';
    evRenderView();
    evFitTabs();
  }

  // Hovering a truncated pill widens it at once to fit its title (max 360px)
  // while the other evidence pills shrink (to their 88px floor) inside the
  // strip's held width, then rolls whatever is still cut off into view and
  // back. Leaving collapses it more slowly than it grew.
  //
  // Why it is shaped this way (2026-09-24): a centred strip that grew slid
  // the hovered pill from under the pointer and re-triggered it, so its
  // width is held while the pointer is on it, and after the pointer leaves
  // until the collapse is done, so the neighbours grow back smoothly rather
  // than snapping. Only real pointer movement picks the pill (evStripMove):
  // pills that slide under a still pointer never start a resize of their
  // own, which is what let this drop the dwell delay without a sweep
  // cascading. A widened pill stays until the pointer moves onto another,
  // and the two swap in one step.
  var EV_TAB_MAX = 360;
  var EV_TAB_MIN = 88;
  var EV_TAB_BASE = 180;
  var EV_TAB_SHRINK_MS = 320; // matches the .ev-tab width transition
  var evHoverPill = null;
  var evReleaseTimer = null;
  var evLastPt = null;
  function evStripHold(on) {
    var strip = document.getElementById('evTabStrip');
    clearTimeout(evReleaseTimer);
    if (!strip) return;
    if (on && !strip.style.width) { strip.style.width = strip.offsetWidth + 'px'; strip.style.flex = 'none'; }
    if (!on) { strip.style.width = ''; strip.style.flex = ''; }
  }
  function evTabCollapse(pill) {
    clearTimeout(pill._evRollTimer);
    var title = pill.querySelector('.ev-tab-title');
    var text = pill.querySelector('.ev-tab-text');
    if (title && text && title.classList.contains('ev-rolling')) {
      // Glide the rolled text home from wherever it is, instead of a jump.
      var at = getComputedStyle(text).transform;
      title.classList.remove('ev-rolling');
      title.classList.add('ev-unrolling');
      text.style.transform = at === 'none' ? 'translateX(0)' : at;
      void text.offsetWidth;
      text.style.transform = 'translateX(0)';
      clearTimeout(pill._evUnrollTimer);
      pill._evUnrollTimer = setTimeout(function() {
        title.classList.remove('ev-unrolling');
        text.style.transform = '';
      }, EV_TAB_SHRINK_MS);
    }
    pill.classList.remove('ev-wide');
    pill.style.width = '';
  }
  function evTabSettle(pill) {
    if (!pill.isConnected || pill !== evHoverPill || pill.classList.contains('ev-wide')) return;
    var strip = pill.parentNode;
    Array.prototype.forEach.call(strip.querySelectorAll('.ev-tab.ev-wide'), evTabCollapse);
    var title = pill.querySelector('.ev-tab-title');
    var text = pill.querySelector('.ev-tab-text');
    if (!title || !text) return; // the Meeting pill never widens
    clearTimeout(pill._evUnrollTimer);
    title.classList.remove('ev-unrolling');
    text.style.transform = '';
    // Sizes from the layout the swap is heading to, not the one mid-transition.
    var chrome = pill.offsetWidth - title.clientWidth;
    var natural = text.offsetWidth + chrome + 2;
    if (natural <= EV_TAB_BASE) return;
    var others = strip.querySelectorAll('.ev-tab:not([hidden])');
    var room = strip.clientWidth - 4 - 2 * (others.length - 1);
    Array.prototype.forEach.call(others, function(o) {
      if (o === pill) return;
      room -= o.classList.contains('ev-tab-meeting') ? o.offsetWidth : EV_TAB_MIN;
    });
    var target = Math.min(EV_TAB_MAX, natural, room);
    if (target <= Math.min(EV_TAB_BASE, pill.offsetWidth) + 1) return;
    pill.classList.add('ev-wide');
    pill.style.width = target + 'px';
    pill._evRollTimer = setTimeout(function() {
      var over = text.offsetWidth - title.clientWidth;
      if (over <= 1 || !pill.classList.contains('ev-wide')) return;
      title.style.setProperty('--ev-roll', (-over - 4) + 'px');
      title.style.setProperty('--ev-roll-dur', Math.max(2.5, over / 30 + 1.5).toFixed(1) + 's');
      title.classList.add('ev-rolling');
    }, 220);
  }
  function evStripMove(e) {
    // A pill sliding under a still pointer is not the user choosing it.
    if (evLastPt && evLastPt.x === e.clientX && evLastPt.y === e.clientY) return;
    evLastPt = { x: e.clientX, y: e.clientY };
    var pill = e.target && e.target.closest ? e.target.closest('#evTabStrip .ev-tab') : null;
    if (!pill || pill === evHoverPill) return; // the 2px gaps keep the current one
    evStripHold(true);
    evHoverPill = pill;
    evTabSettle(pill);
    if (!pill.classList.contains('ev-wide')) {
      Array.prototype.forEach.call(pill.parentNode.querySelectorAll('.ev-tab.ev-wide'), evTabCollapse);
    }
  }
  (function() {
    var strip = document.getElementById('evTabStrip');
    if (!strip) return;
    strip.addEventListener('mousemove', evStripMove);
    // Leaving collapses everything, and lets go of the width once that is done.
    strip.addEventListener('mouseleave', function() {
      evHoverPill = null;
      evLastPt = null;
      Array.prototype.forEach.call(strip.querySelectorAll('.ev-tab.ev-wide'), evTabCollapse);
      clearTimeout(evReleaseTimer);
      evReleaseTimer = setTimeout(function() { if (!evHoverPill) evStripHold(false); }, EV_TAB_SHRINK_MS + 40);
    });
  })();

  function evSelect(key, focus) {
    evActive = key;
    evCloseMenu();
    renderEvidence();
    if (focus) {
      var pill = document.getElementById('evTab-' + key);
      if (pill) pill.focus();
    }
    var main = document.getElementById('mainCol');
    if (main) main.scrollTop = 0;
  }

  function evCloseTab(key) {
    if (key === 'meeting') return;
    var keys = evStripKeys();
    var at = keys.indexOf(key);
    evClosed[key] = true;
    if (evActive === key) evActive = keys[at + 1] !== undefined ? keys[at + 1] : keys[at - 1];
    renderEvidence();
  }

  function setEvidence(tabs, forSession) {
    var fresh = forSession && forSession !== evSessionId;
    evTabs = Array.isArray(tabs) ? tabs : [];
    if (forSession) evSessionId = forSession;
    if (fresh) { evActive = 'meeting'; evClosed = {}; evMeetingNew = false; }
    renderEvidence();
  }

  function clearEvidence() {
    evTabs = [];
    evSessionId = null;
    evActive = 'meeting';
    evClosed = {};
    evMeetingNew = false;
    evCloseMenu();
    renderEvidence();
  }

  function loadEvidence(forSession) {
    if (!forSession) return;
    fetch('/present/evidence?session=' + encodeURIComponent(forSession))
      .then(function(r) { return r.json(); })
      // Never let a late, empty answer blank tabs the broadcast already brought.
      .then(function(data) { if (data && data.tabs && (data.tabs.length || !evTabs.length)) setEvidence(data.tabs, forSession); })
      .catch(function() { /* the meeting works without it */ });
  }

  // The Meeting pill gets a dot when the pulse or a card changes while
  // evidence is showing, so nothing lands unseen behind a tab. (The coach
  // stays on screen over evidence, so it needs no dot.)
  if (typeof MutationObserver !== 'undefined') {
    var evWatch = new MutationObserver(function() {
      if (evActive !== 'meeting' && !evMeetingNew) { evMeetingNew = true; renderEvidence(); }
    });
    ['results', 'pulseSlot'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) evWatch.observe(el, { childList: true, subtree: true });
    });
  }

  // All tabs: every tab, the hidden and the closed ones included.
  var evMenuEl = null;
  function evCloseMenu() {
    if (!evMenuEl) return;
    evMenuEl.remove();
    evMenuEl = null;
    var list = document.getElementById('evTabList');
    if (list) list.setAttribute('aria-expanded', 'false');
  }
  function evOpenMenu() {
    var list = document.getElementById('evTabList');
    if (!list) return;
    evCloseMenu();
    var row = function(key, title, closed) {
      return '<button role="menuitem" data-ev-act="pick" data-ev-tab="' + key + '"><span class="ev-menu-mark">' + (evActive === key ? '\u2713' : '') + '</span>' +
        '<span class="ev-tab-title">' + escapeHtml(title) + '</span>' + (closed ? '<span class="ev-menu-closed">closed</span>' : '') + '</button>';
    };
    evMenuEl = document.createElement('div');
    evMenuEl.className = 'ev-menu';
    evMenuEl.setAttribute('role', 'menu');
    evMenuEl.setAttribute('aria-label', 'All tabs');
    evMenuEl.innerHTML = row('meeting', 'Meeting', false) + evTabs.map(function(t) { return row(t.index, t.title, !!evClosed[t.index]); }).join('');
    document.body.appendChild(evMenuEl);
    var r = list.getBoundingClientRect();
    evMenuEl.style.top = (r.bottom + 4) + 'px';
    evMenuEl.style.left = Math.max(8, Math.min(r.right - evMenuEl.offsetWidth, window.innerWidth - evMenuEl.offsetWidth - 8)) + 'px';
    list.setAttribute('aria-expanded', 'true');
    var first = evMenuEl.querySelector('button');
    if (first) first.focus();
  }

  function evCopyImage(i) {
    var url = evUrl(i, 'file');
    function ok() { showToast('Image copied \u2014 paste it into the call chat'); }
    function fail() { showToast('Could not copy the image \u2014 open it in a browser tab and copy it there', { error: true }); }
    var nb = window.__copilotNativeBridge;
    // In the app: AppKit puts it on the pasteboard (WKWebView's own clipboard
    // API needs a gesture it doesn't reliably keep across a fetch).
    if (nb && nb.copyImage) { nb.copyImage(url).then(function(done) { done ? ok() : fail(); }); return; }
    if (!navigator.clipboard || !navigator.clipboard.write || typeof ClipboardItem === 'undefined') { fail(); return; }
    // Clipboards take PNG: anything else is redrawn on a canvas first.
    var png = fetch(url).then(function(r) { return r.blob(); }).then(function(blob) {
      if (blob.type === 'image/png') return blob;
      return createImageBitmap(blob).then(function(bmp) {
        var c = document.createElement('canvas');
        c.width = bmp.width; c.height = bmp.height;
        c.getContext('2d').drawImage(bmp, 0, 0);
        return new Promise(function(resolve) { c.toBlob(resolve, 'image/png'); });
      });
    });
    navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(ok, fail);
  }

  function evKey(v) { return v === 'meeting' ? 'meeting' : Number(v); }

  document.addEventListener('click', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-ev-act]') : null;
    if (!el) {
      if (evMenuEl && !(e.target.closest && e.target.closest('.ev-menu'))) evCloseMenu();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    var act = el.getAttribute('data-ev-act');
    if (act === 'menu') { evMenuEl ? evCloseMenu() : evOpenMenu(); return; }
    if (act === 'select') { evSelect(evKey(el.getAttribute('data-ev-tab'))); return; }
    if (act === 'close') { evCloseTab(evKey(el.getAttribute('data-ev-tab'))); return; }
    if (act === 'pick') {
      var key = evKey(el.getAttribute('data-ev-tab'));
      if (key !== 'meeting') delete evClosed[key];
      evSelect(key, true);
      return;
    }
    var i = Number(el.getAttribute('data-ev-i'));
    var t = evTabs[i];
    if (!t) return;
    if (act === 'live' && t.url) window.open(t.url, '_blank');
    else if (act === 'view') window.open(evUrl(i, 'view'), '_blank');
    else if (act === 'link' && t.url) mcPubCopy(t.url);
    else if (act === 'image') evCopyImage(i);
    else if (act === 'chat') chatAttach({ kind: 'tab', label: t.title, text: t.note || '', tabIndex: i });
  });

  // Onyx's keys: arrows, Home and End move along the strip, Delete closes;
  // Escape leaves the menu. ⌘1 is Meeting, ⌘2.. the evidence in strip order.
  document.addEventListener('keydown', function(e) {
    if (evMenuEl && e.key === 'Escape') {
      e.preventDefault();
      evCloseMenu();
      var list = document.getElementById('evTabList');
      if (list) list.focus();
      return;
    }
    if (!evTabs.length) return;
    var pill = e.target && e.target.closest ? e.target.closest('#evTabStrip .ev-tab') : null;
    if (pill) {
      var keys = evStripKeys();
      var n = keys.length;
      var at = keys.indexOf(evKey(pill.getAttribute('data-ev-tab')));
      var to = e.key === 'ArrowRight' ? (at + 1) % n : e.key === 'ArrowLeft' ? (at + n - 1) % n
        : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
      if (to >= 0) { e.preventDefault(); evSelect(keys[to], true); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); evCloseTab(keys[at]); return; }
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
      var target = evStripKeys()[Number(e.key) - 1];
      if (target !== undefined) { e.preventDefault(); evSelect(target, true); }
    }
  });

  window.addEventListener('resize', function() { evCloseMenu(); evStripHold(false); if (evTabs.length) evFitTabs(); });
  // Fixed to the viewport, the menu would float free of its button on scroll.
  (function() {
    var main = document.getElementById('mainCol');
    if (main) main.addEventListener('scroll', evCloseMenu, { passive: true });
  })();

  window.downloadMockupHtml = function(id) {
    var html = mockupHtml.get(id);
    if (!html) return;
    var url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = 'mockup-' + String(id).slice(0, 8) + '.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
  };

  // ─── Publish a card as a public link ──────────────────────
  // Two clicks: "Publish link" turns into "Publish publicly?", and the second
  // click is the approval (no confirm(), which the app's web view may not
  // show). Progress arrives as WS publish.state; the finished link is copied
  // and stays on the card, re-read from GET /present/published on load.
  var mcPub = {}; // actionId -> { phase, url, error, confirm }
  var mcPubConfirmTimer = null;

  function mcSessionQuery() {
    return replaySessionId ? '?session=' + encodeURIComponent(replaySessionId) : '';
  }

  function mcPubPending(action) {
    var arts = (action.result && action.result.artifacts) || [];
    return arts.some(function(a) { return String(a.content || '').indexOf('Deep research is still reading') !== -1; });
  }

  function mcPubCopy(url) {
    function done() { showToast('Link copied'); }
    function legacy() {
      var ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { showToast('Copy failed — select the link instead', { error: true }); }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, legacy);
    else legacy();
  }

  function mcPubPaint(id, cardEl) {
    var card = cardEl || actionCards.get(id);
    if (!card) return;
    var st = mcPub[id] || {};
    var btn = card.querySelector('[data-mc-publish]');
    if (btn) {
      var working = st.phase === 'polishing' || st.phase === 'uploading';
      btn.style.display = st.phase === 'done' ? 'none' : '';
      btn.disabled = working || btn.hasAttribute('data-mc-pending');
      btn.classList.toggle('confirm', !!st.confirm);
      btn.textContent = btn.hasAttribute('data-mc-pending') ? 'Publish after deep research'
        : working ? 'Publishing\u2026'
        : st.confirm ? 'Publish publicly?'
        : st.phase === 'failed' ? 'Retry publish' : 'Publish link';
    }
    var row = card.querySelector('[data-mc-pub-row]');
    if (!row) return;
    if (st.phase === 'polishing' || st.phase === 'uploading') {
      row.innerHTML = '<span class="spinner"></span> ' + (st.phase === 'polishing' ? 'Polishing the page\u2026' : 'Uploading\u2026');
      row.style.display = '';
    } else if (st.phase === 'done' && st.url) {
      row.innerHTML = '<a class="mc-pub-url" href="' + escapeHtml(st.url) + '" target="_blank" rel="noopener">' + escapeHtml(st.url) + '</a>' +
        '<button class="btn btn-ghost" data-mc-pub-copy="' + escapeHtml(id) + '">Copy</button>' +
        '<button class="btn btn-ghost" data-mc-pub-revoke="' + escapeHtml(id) + '">Unpublish</button>';
      row.style.display = '';
    } else if (st.phase === 'failed') {
      row.innerHTML = '<span class="mc-pub-error">Publish failed: ' + escapeHtml(st.error || 'unknown error') + '</span>';
      row.style.display = '';
    } else {
      row.innerHTML = '';
      row.style.display = 'none';
    }
  }

  function mcPubSet(id, next) {
    mcPub[id] = next;
    mcPubPaint(id);
  }

  function mcPubLoad() {
    return fetch('/present/published' + mcSessionQuery()).then(function(r) { return r.ok ? r.json() : null; }).then(function(data) {
      if (!data || !data.records) return;
      Object.keys(data.records).forEach(function(id) {
        var cur = mcPub[id];
        if (cur && (cur.phase === 'polishing' || cur.phase === 'uploading')) return;
        mcPubSet(id, { phase: 'done', url: data.records[id].url });
      });
      // A job in flight or just finished, for a page that missed publish.state
      // (replay has no WebSocket). A 'done' job is already in records.
      Object.keys(data.jobs || {}).forEach(function(id) {
        var job = data.jobs[id];
        var cur = mcPub[id] || {};
        var working = cur.phase === 'polishing' || cur.phase === 'uploading';
        if (job.phase === 'failed' && working) mcPubSet(id, { phase: 'failed', error: job.error });
        else if (job.phase === 'uploading' && cur.phase === 'polishing') mcPubSet(id, { phase: 'uploading' });
        else if (job.phase === 'done' && working && job.url) { mcPubSet(id, { phase: 'done', url: job.url }); mcPubCopy(job.url); }
      });
    }).catch(function() {});
  }

  // Poll while a job runs; stops on its own once no card is working.
  var mcPubPollTimer = null;
  function mcPubPoll() {
    if (mcPubPollTimer) return;
    mcPubPollTimer = setInterval(function() {
      var working = Object.keys(mcPub).some(function(id) { return mcPub[id].phase === 'polishing' || mcPub[id].phase === 'uploading'; });
      if (!working) { clearInterval(mcPubPollTimer); mcPubPollTimer = null; return; }
      mcPubLoad();
    }, 2500);
  }

  function mcPubStart(id) {
    mcPubSet(id, { phase: 'polishing' });
    mcPubPoll();
    fetch('/present/action/' + encodeURIComponent(id) + '/publish' + mcSessionQuery(), { method: 'POST' })
      .then(function(r) { return r.json().then(function(body) { return { status: r.status, body: body }; }); })
      .then(function(res) {
        if (res.status === 200 && res.body.record) {
          mcPubSet(id, { phase: 'done', url: res.body.record.url });
          mcPubCopy(res.body.record.url);
        } else if (res.status !== 202) {
          mcPubSet(id, { phase: 'failed', error: res.body.error || ('HTTP ' + res.status) });
        }
      })
      .catch(function(e) { mcPubSet(id, { phase: 'failed', error: String(e) }); });
  }

  function mcPubRevoke(id) {
    fetch('/present/action/' + encodeURIComponent(id) + '/publish' + mcSessionQuery(), { method: 'DELETE' })
      .then(function(r) { return r.json().then(function(body) { return { ok: r.ok, body: body }; }); })
      .then(function(res) {
        if (res.ok) { mcPubSet(id, {}); showToast('Link taken down'); }
        else showToast(res.body.error || 'Unpublish failed', { error: true });
      })
      .catch(function(e) { showToast(String(e), { error: true }); });
  }

  // From WS publish.state.
  function mcPubOnState(msg) {
    if (msg.phase === 'done') {
      mcPubSet(msg.actionId, { phase: 'done', url: msg.url });
      if (msg.url) mcPubCopy(msg.url);
    } else if (msg.phase === 'revoked') {
      mcPubSet(msg.actionId, {});
    } else {
      mcPubSet(msg.actionId, { phase: msg.phase, error: msg.error });
    }
  }

  document.addEventListener('click', function(e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var pub = t.closest('[data-mc-publish]');
    var copy = t.closest('[data-mc-pub-copy]');
    var revoke = t.closest('[data-mc-pub-revoke]');
    if (!pub && !copy && !revoke) return;
    e.preventDefault();
    e.stopPropagation();
    if (copy) {
      var cst = mcPub[copy.getAttribute('data-mc-pub-copy')];
      if (cst && cst.url) mcPubCopy(cst.url);
      return;
    }
    if (revoke) { mcPubRevoke(revoke.getAttribute('data-mc-pub-revoke')); return; }
    var id = pub.getAttribute('data-mc-publish');
    var st = mcPub[id] || {};
    if (st.phase === 'polishing' || st.phase === 'uploading' || pub.disabled) return;
    if (!st.confirm) {
      Object.keys(mcPub).forEach(function(other) {
        if (other !== id && mcPub[other] && mcPub[other].confirm) mcPubSet(other, Object.assign({}, mcPub[other], { confirm: false }));
      });
      mcPubSet(id, Object.assign({}, st, { confirm: true }));
      clearTimeout(mcPubConfirmTimer);
      mcPubConfirmTimer = setTimeout(function() {
        if (mcPub[id] && mcPub[id].confirm) mcPubSet(id, Object.assign({}, mcPub[id], { confirm: false }));
      }, 5000);
      return;
    }
    clearTimeout(mcPubConfirmTimer);
    mcPubStart(id);
  });

  // ─── Highlight-to-Ask (transcript selection) ──────────────
  // Highlight transcript text → right-click → Fact check / Explain / Custom
  // prompt. Opens a floating panel anchored to the selection that streams
  // the answer from POST /present/ask. Same interaction as ask-widget.
  var askSel = null;
  var askAbort = null;
  var askMenuEl, askMenuInputRow, askMenuInput;
  var askPanelEl, askPanelEyebrow, askPanelQuote, askPanelBody;
  var ASK_LABELS = { factcheck: 'Fact check', explain: 'Explain', custom: 'Your question', summarize: 'Summarize' };

  // Card-level right-click menu (Summarize / Custom prompt / Mockup). Distinct
  // from the transcript ask menu above; shares the .askmenu styles + ask panel.
  var cardSel = null; // { el, actionId, title, text, context, rect, isMock, baseWireframe, baseHtml }
  var cardMenuEl, cardMenuInput, cardMenuInputRow, cardMenuMode;
  var cardMenuCustom, cardMenuMockup;

  function buildAskUi() {
    askMenuEl = document.createElement('div');
    askMenuEl.className = 'askmenu';
    [
      { mode: 'factcheck', ico: '\u2713', label: 'Fact check' },
      { mode: 'explain', ico: '?', label: 'Explain' },
    ].forEach(function(it) {
      var d = document.createElement('div');
      d.className = 'askmenu-item';
      d.innerHTML = '<span class="askmenu-ico">' + it.ico + '</span>' + it.label;
      d.addEventListener('click', function() { startAsk(it.mode, ''); });
      askMenuEl.appendChild(d);
    });
    var custom = document.createElement('div');
    custom.className = 'askmenu-item';
    custom.innerHTML = '<span class="askmenu-ico">\u2026</span>Custom prompt\u2026';
    custom.addEventListener('click', function() {
      askMenuInputRow.classList.add('open');
      askMenuInput.focus();
    });
    askMenuEl.appendChild(custom);

    var askToChat = document.createElement('div');
    askToChat.className = 'askmenu-item';
    askToChat.innerHTML = '<span class="askmenu-ico">+</span>Add to chat';
    askToChat.addEventListener('click', function() { hideAskMenu(); chatAttachSelection(askSel); });
    askMenuEl.appendChild(askToChat);

    askMenuInputRow = document.createElement('div');
    askMenuInputRow.className = 'askmenu-input-row';
    askMenuInput = document.createElement('textarea');
    askMenuInput.rows = 2;
    askMenuInput.placeholder = 'Ask about the highlighted text\u2026';
    askMenuInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitCustomAsk(); }
      if (e.key === 'Escape') hideAskMenu();
      e.stopPropagation();
    });
    var go = document.createElement('button');
    go.className = 'btn btn-green';
    go.textContent = 'Go';
    go.addEventListener('click', submitCustomAsk);
    askMenuInputRow.appendChild(askMenuInput);
    askMenuInputRow.appendChild(go);
    askMenuEl.appendChild(askMenuInputRow);
    document.body.appendChild(askMenuEl);

    askPanelEl = document.createElement('div');
    askPanelEl.className = 'askpanel';
    askPanelEl.innerHTML = '<div class="askpanel-head">' +
        '<div style="flex:1;min-width:0">' +
          '<div class="askpanel-eyebrow"></div>' +
          '<div class="askpanel-quote"></div>' +
        '</div>' +
        '<button class="askpanel-x" title="Close">\u00d7</button>' +
      '</div>' +
      '<div class="card-body askpanel-body"></div>' +
      '<div class="askpanel-foot"><button class="btn btn-ghost askpanel-chat">Continue in chat</button><button class="btn btn-ghost askpanel-copy">Copy</button></div>';
    askPanelEyebrow = askPanelEl.querySelector('.askpanel-eyebrow');
    askPanelQuote = askPanelEl.querySelector('.askpanel-quote');
    askPanelBody = askPanelEl.querySelector('.askpanel-body');
    askPanelEl.querySelector('.askpanel-x').addEventListener('click', closeAskPanel);
    askPanelEl.querySelector('.askpanel-copy').addEventListener('click', function() {
      var t = askPanelBody.innerText || '';
      if (navigator.clipboard && t) {
        navigator.clipboard.writeText(t).then(function() { showToast('Copied to clipboard'); }).catch(function() {});
      }
    });
    // The one-shot answer becomes the start of a thread: the highlight and
    // the answer go to the chat as attachments, ready for a follow-up.
    askPanelEl.querySelector('.askpanel-chat').addEventListener('click', function() {
      var answer = (askPanelBody.innerText || '').trim();
      var sel = askSel;
      closeAskPanel();
      if (sel && sel.text) chatAttachSelection(sel);
      if (answer) chatAttach({ kind: 'answer', label: askPanelEyebrow.textContent || 'Answer', text: answer });
    });
    makeAskDragResize(askPanelEl, askPanelEl.querySelector('.askpanel-head'));
    document.body.appendChild(askPanelEl);
  }

  // Drag the panel by its header; resize from the corner (CSS resize:both).
  // Either gesture "pins" it so auto-positioning stops fighting the user —
  // same behavior as ask-widget's makeDragResize.
  var askPinned = false;
  function makeAskDragResize(panel, handle) {
    handle.addEventListener('mousedown', function(e) {
      if (e.target.closest('.askpanel-x')) return; // close button isn't a drag grip
      e.preventDefault();
      askPinned = true;
      panel.classList.add('pinned');
      var startX = e.clientX, startY = e.clientY;
      var rect = panel.getBoundingClientRect();
      // Freeze the current auto height so dragging doesn't reflow it.
      panel.style.height = rect.height + 'px';
      function mv(ev) {
        panel.style.left = Math.max(0, rect.left + ev.clientX - startX) + 'px';
        panel.style.top = Math.max(0, rect.top + ev.clientY - startY) + 'px';
      }
      function up() {
        document.removeEventListener('mousemove', mv);
        document.removeEventListener('mouseup', up);
      }
      document.addEventListener('mousemove', mv);
      document.addEventListener('mouseup', up);
    });
    // A grab on the bottom-right resize corner also pins.
    panel.addEventListener('mousedown', function(e) {
      var r = panel.getBoundingClientRect();
      if (e.clientX > r.right - 22 && e.clientY > r.bottom - 22) {
        askPinned = true;
        panel.classList.add('pinned');
      }
    });
  }

  function captureTranscriptSelection() {
    var s = window.getSelection();
    if (!s || s.isCollapsed || s.rangeCount === 0) return null;
    var text = s.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    var range = s.getRangeAt(0);
    var node = range.commonAncestorContainer;
    if (node && node.nodeType === 3) node = node.parentElement;
    if (!node || !transcriptFeed.contains(node)) return null;
    // Context: the selected segment row plus its DOM neighbors. Feed is
    // newest-first in live mode, but ordering barely matters for an LLM
    // context blob.
    var seg = node.closest ? node.closest('.seg') : null;
    var ctxParts = [];
    if (seg) {
      [seg.previousElementSibling, seg, seg.nextElementSibling].forEach(function(el) {
        if (el && el.classList && el.classList.contains('seg')) {
          var t = el.querySelector('.seg-text');
          if (t) ctxParts.push(t.textContent);
        }
      });
    }
    return {
      text: text.slice(0, 1500),
      context: ctxParts.join('\n').slice(0, 4000),
      label: 'Transcript',
      turn: seg && seg.dataset.source !== 'system' && seg.dataset.segId,
      rect: range.getBoundingClientRect(),
    };
  }

  function showAskMenu(x, y) {
    askMenuInputRow.classList.remove('open');
    askMenuInput.value = '';
    askMenuEl.style.display = 'block';
    var mw = askMenuEl.offsetWidth || 190;
    var mh = askMenuEl.offsetHeight || 120;
    askMenuEl.style.left = Math.max(6, Math.min(x, window.innerWidth - mw - 8)) + 'px';
    askMenuEl.style.top = Math.max(6, Math.min(y, window.innerHeight - mh - 8)) + 'px';
  }
  function hideAskMenu() { if (askMenuEl) askMenuEl.style.display = 'none'; }

  function submitCustomAsk() {
    var q = askMenuInput.value.trim();
    if (!q) return;
    startAsk('custom', q);
  }

  function positionAskPanel() {
    if (askPinned) return; // user placed it — leave it alone
    if (!askSel || !askSel.rect) return;
    var m = 12, vw = window.innerWidth, vh = window.innerHeight;
    var w = askPanelEl.offsetWidth || 400;
    var h = askPanelEl.offsetHeight || 220;
    var left = askSel.rect.left + askSel.rect.width / 2 - w / 2;
    left = Math.max(m, Math.min(left, vw - w - m));
    var top = askSel.rect.bottom + 8;
    if (top + h > vh - m) top = Math.max(m, askSel.rect.top - 8 - h);
    askPanelEl.style.left = left + 'px';
    askPanelEl.style.top = Math.max(m, Math.min(top, vh - h - m)) + 'px';
  }

  function closeAskPanel() {
    askPanelEl.classList.remove('open');
    if (askAbort) { askAbort.abort(); askAbort = null; }
  }

  function startAsk(mode, question) {
    hideAskMenu();
    if (!askSel) return;
    if (askAbort) askAbort.abort();
    askAbort = new AbortController();
    var myAbort = askAbort;

    askPanelEyebrow.textContent = mode === 'custom' ? question : ASK_LABELS[mode];
    askPanelQuote.textContent = '\u201C' + askSel.text.slice(0, 160) + (askSel.text.length > 160 ? '\u2026' : '') + '\u201D';
    askPanelBody.innerHTML = '<p style="color:var(--gb-overlay2)"><span class="spinner"></span>' +
      (mode === 'factcheck' ? 'Checking\u2026' : 'Thinking\u2026') + '</p>';
    askPanelEl.classList.add('open');
    positionAskPanel();

    var acc = '';
    fetch('/present/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: mode, selection: askSel.text, context: askSel.context, question: question || '' }),
      signal: myAbort.signal,
    }).then(function(resp) {
      if (!resp.ok || !resp.body) throw new Error('HTTP ' + resp.status);
      var reader = resp.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';
      function pump() {
        return reader.read().then(function(r) {
          if (r.done) return;
          buffer += decoder.decode(r.value, { stream: true });
          var lines = buffer.split('\n');
          buffer = lines.pop() || '';
          var evt = '';
          for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (line.indexOf('event: ') === 0) {
              evt = line.slice(7).trim();
            } else if (line.indexOf('data: ') === 0 && evt) {
              var data;
              try { data = JSON.parse(line.slice(6)); } catch (e) { evt = ''; continue; }
              if (evt === 'token') {
                acc += data.text;
                askPanelBody.innerHTML = renderMarkdown(acc);
                askPanelBody.scrollTop = askPanelBody.scrollHeight;
              } else if (evt === 'error') {
                askPanelBody.innerHTML = '<p style="color:var(--gb-red)">' + escapeHtml(data.message || 'Something went wrong.') + '</p>';
                acc = '';
              }
              evt = '';
            }
          }
          return pump();
        });
      }
      return pump();
    }).then(function() {
      highlightCode();
      positionAskPanel();
    }).catch(function(err) {
      if (err && err.name === 'AbortError') return;
      askPanelBody.innerHTML = '<p style="color:var(--gb-red)">Could not reach the server: ' + escapeHtml(String((err && err.message) || err)) + '</p>';
    });
  }

  // ─── Card right-click menu (Summarize / Custom / Mockup) ───
  // Mirrors the ask widget: right-click a result card with no text selected to
  // act on the WHOLE card. Highlighting text inside a card instead opens the
  // same ask menu the transcript uses (handled in the resultsEl listener below).
  function buildCardMenu() {
    cardMenuEl = document.createElement('div');
    cardMenuEl.className = 'askmenu';

    var summarize = document.createElement('div');
    summarize.className = 'askmenu-item';
    summarize.innerHTML = '<span class="askmenu-ico">\u2261</span>Summarize';
    summarize.addEventListener('click', function() { startCardPanelAsk('summarize', ''); });
    cardMenuEl.appendChild(summarize);

    cardMenuCustom = document.createElement('div');
    cardMenuCustom.className = 'askmenu-item';
    cardMenuCustom.addEventListener('click', function() { openCardInput('custom'); });
    cardMenuEl.appendChild(cardMenuCustom);

    cardMenuMockup = document.createElement('div');
    cardMenuMockup.className = 'askmenu-item';
    cardMenuMockup.innerHTML = '<span class="askmenu-ico">\u25A5</span>Mockup\u2026';
    cardMenuMockup.addEventListener('click', function() { openCardInput('mockup'); });
    cardMenuEl.appendChild(cardMenuMockup);

    var cardToChat = document.createElement('div');
    cardToChat.className = 'askmenu-item';
    cardToChat.innerHTML = '<span class="askmenu-ico">+</span>Add to chat';
    cardToChat.addEventListener('click', function() { hideCardMenu(); chatAttachCard(cardSel); });
    cardMenuEl.appendChild(cardToChat);

    cardMenuInputRow = document.createElement('div');
    cardMenuInputRow.className = 'askmenu-input-row';
    cardMenuInput = document.createElement('textarea');
    cardMenuInput.rows = 2;
    cardMenuInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitCardInput(); }
      if (e.key === 'Escape') hideCardMenu();
      e.stopPropagation();
    });
    var go = document.createElement('button');
    go.className = 'btn btn-green';
    go.textContent = 'Go';
    go.addEventListener('click', submitCardInput);
    cardMenuInputRow.appendChild(cardMenuInput);
    cardMenuInputRow.appendChild(go);
    cardMenuEl.appendChild(cardMenuInputRow);
    document.body.appendChild(cardMenuEl);
  }

  // Snapshot the card under the cursor: its text (title + body), whether it's a
  // mockup, and — if so — the base wireframe/HTML to revise.
  function buildCardSel(cardEl) {
    var actionId = (cardEl.id || '').replace('action-', '');
    var titleEl = cardEl.querySelector('.card-title');
    var bodyEl = cardEl.querySelector('.card-body');
    var title = titleEl ? (titleEl.innerText || '') : '';
    var bodyText = bodyEl ? (bodyEl.innerText || '') : '';
    var text = (title + (bodyText ? '\n\n' + bodyText : '')).trim().slice(0, 6000);
    var isMock = !!cardEl.querySelector('.mockup-pane');
    var baseWireframe = '', baseHtml = '';
    if (isMock) {
      var asciiEl = cardEl.querySelector('.mockup-pane[data-pane="ascii"] code');
      if (asciiEl) baseWireframe = (asciiEl.innerText || '').slice(0, 8000);
      baseHtml = (mockupHtml.get(actionId) || '').slice(0, 16000);
    }
    return {
      el: cardEl, actionId: actionId, title: title,
      text: text || title || 'this card',
      context: text,
      rect: cardEl.getBoundingClientRect(),
      isMock: isMock, baseWireframe: baseWireframe, baseHtml: baseHtml,
    };
  }

  function showCardMenu(x, y) {
    cardMenuInputRow.classList.remove('open');
    cardMenuInput.value = '';
    cardMenuMode = null;
    var mockLive = cardSel && cardSel.isMock && !isReplay;
    // On a live mock card, "Custom prompt" revises the mock into a new card
    // (per request); otherwise it's a plain ask-about-this-card.
    cardMenuCustom.innerHTML = mockLive
      ? '<span class="askmenu-ico">\u270E</span>Revise mock\u2026'
      : '<span class="askmenu-ico">\u2026</span>Custom prompt\u2026';
    // Generate-a-new-mockup only makes sense on non-mock cards in a live session.
    cardMenuMockup.style.display = (cardSel && !cardSel.isMock && !isReplay) ? '' : 'none';
    cardMenuEl.style.display = 'block';
    var mw = cardMenuEl.offsetWidth || 200;
    var mh = cardMenuEl.offsetHeight || 130;
    cardMenuEl.style.left = Math.max(6, Math.min(x, window.innerWidth - mw - 8)) + 'px';
    cardMenuEl.style.top = Math.max(6, Math.min(y, window.innerHeight - mh - 8)) + 'px';
  }
  function hideCardMenu() { if (cardMenuEl) cardMenuEl.style.display = 'none'; }

  function openCardInput(mode) {
    cardMenuMode = mode;
    var mockLive = cardSel && cardSel.isMock && !isReplay;
    if (mode === 'mockup') {
      cardMenuInput.placeholder = 'Describe the screen to mock (optional)\u2026';
    } else {
      cardMenuInput.placeholder = mockLive
        ? 'Describe changes \u2014 renders a new mock card\u2026'
        : 'Ask about this card\u2026';
    }
    cardMenuInputRow.classList.add('open');
    cardMenuInput.focus();
  }

  function submitCardInput() {
    var q = cardMenuInput.value.trim();
    if (cardMenuMode === 'mockup') {
      spawnMockup(q, false); // new mockup from this card's content (desc optional)
    } else { // custom
      if (cardSel && cardSel.isMock && !isReplay) {
        if (!q) return;            // a revision needs a concrete change to apply
        spawnMockup(q, true);      // revise base → new card
      } else {
        if (!q) return;
        startCardPanelAsk('custom', q);
      }
    }
  }

  // Reuse the transcript ask panel for card Summarize/Custom (streamed answer).
  // Selection carries only a short headline (the card title) so the server's
  // 1500-char selection clamp can't truncate it; the full card text rides in
  // context (no duplication) where it's clamped at a roomier budget.
  function startCardPanelAsk(mode, question) {
    if (!cardSel) return;
    var headline = (cardSel.title || cardSel.text || 'this card').slice(0, 300);
    askSel = { text: headline, context: cardSel.text, label: cardSel.title || 'Card', rect: cardSel.rect };
    hideCardMenu();
    startAsk(mode, question);
  }

  // Spawn a real mockup worker card. withBase=true sends the existing
  // wireframe/HTML so the worker revises rather than starting from scratch.
  function spawnMockup(instruction, withBase) {
    if (isReplay) { showToast('Mockup needs a live session'); hideCardMenu(); return; }
    if (!cardSel) { hideCardMenu(); return; }
    var msg = { type: 'action.trigger', actionType: 'mockup' };
    if (instruction) msg.prompt = instruction;
    if (cardSel.text) msg.cardContent = cardSel.text.slice(0, 6000);
    if (withBase) {
      if (cardSel.baseWireframe) msg.baseWireframe = cardSel.baseWireframe;
      if (cardSel.baseHtml) msg.baseHtml = cardSel.baseHtml;
    }
    wsSend(msg);
    showToast(withBase ? 'Mockup revision queued' : 'Mockup queued');
    hideCardMenu();
  }

  // Text highlighted inside a result card → same Fact check/Explain/Custom menu
  // the transcript uses. Returns null unless the selection is inside a card body.
  function captureCardSelection() {
    var s = window.getSelection();
    if (!s || s.isCollapsed || s.rangeCount === 0) return null;
    var text = s.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    var range = s.getRangeAt(0);
    var node = range.commonAncestorContainer;
    if (node && node.nodeType === 3) node = node.parentElement;
    if (!node || !resultsEl.contains(node)) return null;
    var bodyEl = node.closest ? node.closest('.card-body') : null;
    if (!bodyEl) return null;
    var cardEl = node.closest('.card');
    var ctx = '';
    if (cardEl) {
      var t = cardEl.querySelector('.card-title');
      ctx = ((t ? t.innerText + '\n' : '') + (bodyEl.innerText || '')).slice(0, 4000);
    }
    var cardTitleEl = cardEl ? cardEl.querySelector('.card-title') : null;
    return { text: text.slice(0, 1500), context: ctx, label: cardTitleEl ? (cardTitleEl.innerText || 'Card') : 'Card', rect: range.getBoundingClientRect() };
  }

  // ─── Selection mini-toolbar ────────────────────────────────
  // Highlight-to-ask used to be reachable ONLY via right-click — zero
  // affordance. A floating toolbar now appears over any text selection in
  // the transcript or result cards, offering the same startAsk actions.
  // The right-click menus still work and take precedence when opened.
  var selBarEl = null;
  var selBarInputRow = null;
  var selBarInput = null;
  var selChangeTimer = null;

  function buildSelBar() {
    selBarEl = document.createElement('div');
    selBarEl.className = 'selbar';

    function mkBtn(label, ico, onClick) {
      var b = document.createElement('button');
      b.className = 'selbar-btn';
      b.innerHTML = '<span class="askmenu-ico">' + ico + '</span>' + label;
      // Keep the text selection alive while clicking the toolbar.
      b.addEventListener('mousedown', function(e) { e.preventDefault(); e.stopPropagation(); });
      b.addEventListener('click', function(e) { e.stopPropagation(); onClick(); });
      selBarEl.appendChild(b);
    }

    mkBtn('Fact check', '\u2713', function() { hideSelBar(); startAsk('factcheck', ''); });
    mkBtn('Explain', '?', function() { hideSelBar(); startAsk('explain', ''); });
    mkBtn('Ask\u2026', '\u270E', function() {
      selBarInputRow.classList.add('open');
      selBarInput.value = '';
      selBarInput.focus();
    });
    mkBtn('Add to chat', '+', function() { var sel = askSel; hideSelBar(); chatAttachSelection(sel); });

    mkBtn('Track', '↳', function() {
      var sel = askSel;
      hideSelBar();
      window.getSelection()?.removeAllRanges();
      if (mainCol.classList.contains('ev-on')) evSelect('meeting');
      followUp.pin(sel.turn, sel.text.replace(/\s+/g, ' ').trim().slice(0, 500));
    });
    selBarEl.lastChild.dataset.track = '1';
    selBarInputRow = document.createElement('div');
    selBarInputRow.className = 'selbar-input-row';
    selBarInput = document.createElement('input');
    selBarInput.placeholder = 'Ask about the selection\u2026';
    selBarInput.addEventListener('mousedown', function(e) { e.stopPropagation(); });
    selBarInput.addEventListener('keydown', function(e) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        var q = selBarInput.value.trim();
        if (q) { hideSelBar(); startAsk('custom', q); }
      } else if (e.key === 'Escape') {
        hideSelBar();
      }
    });
    selBarInputRow.appendChild(selBarInput);
    selBarEl.appendChild(selBarInputRow);
    document.body.appendChild(selBarEl);
  }

  function hideSelBar() {
    chatFrameSel = false;
    if (selBarEl) {
      selBarEl.style.display = 'none';
      selBarInputRow.classList.remove('open');
    }
  }

  function maybeShowSelBar() {
    var captured = captureTranscriptSelection() || captureCardSelection() || chatCaptureOtherSelection();
    if (!captured) { hideSelBar(); return; }
    showSelBarFor(captured);
  }

  function showSelBarFor(captured) {
    askSel = captured;
    if (!selBarEl) buildSelBar();
    selBarInputRow.classList.remove('open');
    selBarEl.querySelector('[data-track]').style.display = captured.turn ? '' : 'none';
    selBarEl.style.display = 'flex';
    var w = selBarEl.offsetWidth || 240;
    var h = selBarEl.offsetHeight || 34;
    var left = captured.rect.left + captured.rect.width / 2 - w / 2;
    selBarEl.style.left = Math.max(8, Math.min(left, window.innerWidth - w - 8)) + 'px';
    var top = captured.rect.top - h - 8;
    if (top < 8) top = captured.rect.bottom + 8;
    selBarEl.style.top = Math.max(8, Math.min(top, window.innerHeight - h - 8)) + 'px';
  }

  document.addEventListener('mouseup', function(e) {
    if (selBarEl && selBarEl.contains(e.target)) return;
    // Defer one tick — the selection settles after mouseup.
    setTimeout(maybeShowSelBar, 10);
  });
  // Covers keyboard selection + collapse; debounced so drags don't flicker.
  document.addEventListener('selectionchange', function() {
    clearTimeout(selChangeTimer);
    selChangeTimer = setTimeout(function() {
      var s = window.getSelection();
      // Focusing the Ask… input collapses the page selection; the bar must stay.
      if (selBarEl && selBarEl.contains(document.activeElement)) return;
      // A selection inside an evidence frame leaves this page's collapsed.
      if ((!s || s.isCollapsed) && !chatFrameSel) hideSelBar();
    }, 150);
  });

  // Keyboard access for the popup menus — the items are divs, not buttons,
  // so give them menu semantics + Enter/Space/arrow-key handling.
  function makeMenuAccessible(menuEl) {
    if (!menuEl) return;
    menuEl.setAttribute('role', 'menu');
    menuEl.querySelectorAll('.askmenu-item').forEach(function(item) {
      item.setAttribute('role', 'menuitem');
      item.setAttribute('tabindex', '0');
      item.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          item.click();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          var list = Array.prototype.slice.call(menuEl.querySelectorAll('.askmenu-item'));
          var i = list.indexOf(item);
          var next = e.key === 'ArrowDown' ? list[(i + 1) % list.length] : list[(i - 1 + list.length) % list.length];
          if (next) next.focus();
        }
      });
    });
  }

  buildAskUi();
  buildCardMenu();
  makeMenuAccessible(askMenuEl);
  makeMenuAccessible(cardMenuEl);
  transcriptFeed.addEventListener('contextmenu', function(e) {
    var captured = captureTranscriptSelection();
    if (!captured) { hideAskMenu(); return; }
    askSel = captured;
    hideSelBar(); // context menu takes precedence over the selection toolbar
    e.preventDefault();
    showAskMenu(e.clientX, e.clientY);
  });
  resultsEl.addEventListener('contextmenu', function(e) {
    // Text selected inside a card body → highlight-to-ask (reuse ask menu).
    var sel = captureCardSelection();
    if (sel) {
      askSel = sel;
      hideCardMenu();
      hideSelBar();
      e.preventDefault();
      showAskMenu(e.clientX, e.clientY);
      return;
    }
    // Otherwise, right-click an action card → the card-level menu.
    var cardEl = e.target.closest ? e.target.closest('.card') : null;
    if (!cardEl || (cardEl.id || '').indexOf('action-') !== 0) { hideCardMenu(); return; }
    cardSel = buildCardSel(cardEl);
    hideAskMenu();
    e.preventDefault();
    showCardMenu(e.clientX, e.clientY);
  });
  document.addEventListener('mousedown', function(e) {
    if (askMenuEl && askMenuEl.style.display === 'block' && !askMenuEl.contains(e.target)) hideAskMenu();
    if (cardMenuEl && cardMenuEl.style.display === 'block' && !cardMenuEl.contains(e.target)) hideCardMenu();
  });
  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    // Modals sit on top of everything — close them first. Route through their
    // Close buttons so modal-local cleanup (progress timers, focus restore) runs.
    var modalClose = document.querySelector('#settingsModal #settingsClose, #reviewModal #reviewModalClose');
    if (modalClose) { modalClose.click(); return; }
    if (selBarEl && selBarEl.style.display === 'flex') hideSelBar();
    else if (cardMenuEl && cardMenuEl.style.display === 'block') hideCardMenu();
    else if (askMenuEl && askMenuEl.style.display === 'block') hideAskMenu();
    else if (askPanelEl && askPanelEl.classList.contains('open')) closeAskPanel();
  });

  // ─── Meeting chat (chat/service.ts) ───────────────────────
  // A drawer with a thread per meeting and the whole meeting as its context.
  // Anything on the page can be attached: a highlight (the selection toolbar,
  // the right-click menus), a whole card, an evidence tab, the pulse. This
  // page's own turns stream back over the POST, because a replay has no
  // socket; the socket carries them too, and every turn asked elsewhere (the
  // menu bar's Ask). Deltas are numbered, so one that arrives both ways
  // lands once.
  var chatDrawerEl = document.getElementById('chatDrawer');
  var chatThreadEl = document.getElementById('chatThread');
  var chatChipsEl = document.getElementById('chatChips');
  var chatInputEl = document.getElementById('chatInput');
  var chatSendEl = document.getElementById('chatSend');
  var chatSubEl = document.getElementById('chatSub');
  var chatBtnEl = document.getElementById('chatBtn');
  var chatMessages = [];
  var chatById = {};
  var chatPending = [];
  var chatLoadedFor = null;
  var chatLoading = false;
  var chatRenderQueued = {};
  var chatFrameSel = false;
  var CHAT_MAX_ATTACH = 6;
  var CHAT_ICONS = { quote: '\u201C', card: '\u25A4', tab: '\u29C9', pulse: '\u25C9', answer: '\u21A9' };
  var CHAT_KIND_NAMES = { card: 'Card', tab: 'Tab', pulse: 'Pulse', answer: 'Answer' };
  var CHAT_EXAMPLES = ['What has been decided so far?', 'What did they ask that I have not answered yet?', 'Draft a short follow-up email'];

  // The meeting the page is showing: a replay's, or the live one (none on
  // the start form).
  function chatSessionKey() {
    if (replaySessionId) return replaySessionId;
    return sessionState === 'idle' ? null : (sessionId || null);
  }
  function chatIsOpen() { return !!chatDrawerEl && !chatDrawerEl.hidden; }

  function chatOpen(focus) {
    if (!chatDrawerEl) return;
    chatSync();
    chatDrawerEl.hidden = false;
    document.body.classList.add('chat-open');
    chatBtnEl.setAttribute('aria-pressed', 'true');
    chatBtnEl.classList.remove('unread');
    if (evTabs.length) evFitTabs();
    chatScrollToEnd(true);
    if (focus && !chatInputEl.disabled) chatInputEl.focus();
  }
  function chatClose() {
    if (!chatDrawerEl) return;
    chatDrawerEl.hidden = true;
    document.body.classList.remove('chat-open');
    chatBtnEl.setAttribute('aria-pressed', 'false');
    if (evTabs.length) evFitTabs();
  }

  // Follow the meeting: a different one empties the thread and loads its own.
  function chatSync() {
    if (!chatDrawerEl) return;
    var key = chatSessionKey();
    chatInputEl.disabled = !key;
    chatSubEl.textContent = !key ? 'No meeting yet'
      : replaySessionId ? 'About this past meeting'
      : (sessionState === 'live' || sessionState === 'degraded') ? 'About this meeting, live'
      : 'About this meeting';
    if (key === chatLoadedFor) return;
    chatMessages = [];
    chatById = {};
    chatPending = [];
    chatLoadedFor = key;
    chatRenderChips();
    chatRender();
    if (key) chatLoad(key);
  }

  function chatLoad(key) {
    chatLoading = true;
    if (!chatMessages.length) chatRender();
    fetch('/present/chat?session=' + encodeURIComponent(key)).then(function(r) { return r.json(); }).then(function(data) {
      if (chatLoadedFor !== key) return;
      chatLoading = false;
      (data.messages || []).forEach(chatStore);
      chatRender();
      chatScrollToEnd(true);
    }).catch(function() {
      chatLoading = false;
      chatRender();
    });
  }

  // One reducer for both channels. A message already here is only replaced
  // by a finished one: a second "streaming" copy would wipe what streamed.
  function chatStore(m) {
    var have = chatById[m.id];
    if (have) {
      if (m.state === 'streaming') return have;
      Object.keys(m).forEach(function(k) { have[k] = m[k]; });
      return have;
    }
    var copy = Object.assign({}, m);
    chatMessages.push(copy);
    chatById[copy.id] = copy;
    return copy;
  }

  function chatReceive(m) {
    if (m?.drafts) followUp.refresh();
    var isNew = !chatById[m.id];
    var near = chatNearEnd();
    var stored = chatStore(m);
    // Seen from its start, so its deltas count from 1. One loaded mid-answer
    // (a reload) takes its first delta as the start instead.
    if (isNew && stored.state === 'streaming') stored._seq = 0;
    if (isNew) chatRender(); else chatRenderOne(m.id);
    if (isNew || near) chatScrollToEnd(true);
    if (m.role === 'assistant' && m.state === 'done' && !chatIsOpen()) chatBtnEl.classList.add('unread');
  }

  // The page that asked gets each delta twice, over its POST and the socket,
  // and the two need not arrive in the same order: apply each seq once, in
  // order, holding any that come early.
  function chatApplyDelta(d) {
    var m = chatById[d.id];
    if (!m || m.state !== 'streaming') return;
    var seq = d.seq || (m._seq || 0) + 1;
    if (m._seq !== undefined && seq <= m._seq) return;
    if (m._seq !== undefined && seq > m._seq + 1) {
      m._ahead = m._ahead || {};
      m._ahead[seq] = d.text || '';
      return;
    }
    m._seq = seq;
    m.content = (m.content || '') + (d.text || '');
    while (m._ahead && m._ahead[m._seq + 1] !== undefined) {
      m._seq += 1;
      m.content += m._ahead[m._seq];
      delete m._ahead[m._seq];
    }
    chatQueueRender(d.id);
  }

  function chatOnSocket(msg) {
    if (msg.type === 'chat.delta') {
      if (msg.sessionId === chatLoadedFor) chatApplyDelta(msg);
      return;
    }
    var m = msg.message;
    if (!m || msg.sessionId !== chatLoadedFor) return;
    var fromMenubar = m.role === 'user' && m.origin === 'menubar' && !chatById[m.id];
    chatReceive(m);
    // Asked from the menu bar: the thread is waiting here when the panel opens.
    if (fromMenubar && !chatIsOpen()) chatOpen(false);
  }

  function chatChipHtml(a, removable, i) {
    var name = a.kind === 'quote'
      ? '\u201C' + (a.text || '').slice(0, 44) + ((a.text || '').length > 44 ? '\u2026' : '') + '\u201D'
      : (CHAT_KIND_NAMES[a.kind] || a.kind) + ': ' + a.label;
    var tip = (a.kind === 'quote' ? a.label + ': ' : '') + (a.text || a.label || '').slice(0, 400);
    return '<span class="chat-chip" title="' + evAttr(tip) + '"><span class="chat-chip-ico" aria-hidden="true">' + (CHAT_ICONS[a.kind] || '+') + '</span>' +
      '<span class="chat-chip-text">' + escapeHtml(name) + '</span>' +
      (removable ? '<button class="chat-chip-x" type="button" data-chat-act="unattach" data-chat-i="' + i + '" aria-label="Remove ' + evAttr(name) + '">&times;</button>' : '') +
      '</span>';
  }

  function chatMsgHtml(m) {
    var id = evAttr(m.id);
    if (m.role === 'user') {
      var chips = (m.attachments || []).map(function(a) { return chatChipHtml(a, false); }).join('');
      return '<div class="chat-msg user" data-chat-id="' + id + '">' +
        (m.origin === 'menubar' ? '<div class="chat-origin">From the menu bar</div>' : '') +
        (chips ? '<div class="chat-chips">' + chips + '</div>' : '') +
        (m.content ? '<div class="chat-text">' + escapeHtml(m.content) + '</div>' : '') +
      '</div>';
    }
    var body = m.state === 'streaming' && !m.content
      ? '<div class="chat-thinking"><span class="spinner"></span>Reading the meeting&hellip;</div>'
      : (m.content ? '<div class="card-body chat-body">' + renderMarkdown(m.content) + '</div>' : '');
    var meta = '';
    if (m.state === 'error') {
      meta = '<span class="chat-note">' + escapeHtml(m.error || 'The answer did not come back.') + '</span>' +
        '<button type="button" data-chat-act="retry" data-chat-id="' + id + '">Try again</button>';
    } else if (m.state === 'cancelled') {
      meta = '<span class="chat-note">Stopped</span><button type="button" data-chat-act="retry" data-chat-id="' + id + '">Ask again</button>';
    } else if (m.state === 'done') {
      meta = '<button type="button" data-chat-act="copy" data-chat-id="' + id + '">Copy</button>' +
        (m.via ? '<span>' + escapeHtml(m.via) + '</span>' : '');
    }
    var drafts = (m.drafts || []).map(chatTaskHtml).join('');
    return '<div class="chat-msg assistant ' + evAttr(m.state) + '" data-chat-id="' + id + '">' + body + drafts +
      (meta ? '<div class="chat-meta">' + meta + '</div>' : '') + '</div>';
  }

  // ─── Task drafts (chat/tasks.ts) ─────────────────────────────
  // Unsent edits live here so a re-render (a new message) keeps them.
  var chatTaskEdits = {};
  var CHAT_TASK_PRIORITIES = [[0, 'P0 Urgent'], [1, 'P1 High'], [2, 'P2 Normal'], [3, 'P3 Low']];

  function chatTaskValue(d, field) {
    var e = chatTaskEdits[d.id];
    return e && e[field] !== undefined ? e[field] : d[field];
  }

  function chatTaskHtml(d) {
    var id = evAttr(d.id);
    if (d.state === 'filed') {
      return '<div class="chat-task done" data-task-id="' + id + '"><span>Filed as</span><span class="chat-task-ref">' + escapeHtml(d.taskRef || '') + '</span>' +
        '<span class="chat-task-name" title="' + evAttr(d.title) + '">' + escapeHtml(d.title) + '</span>' +
        (d.taskId ? '<a href="cxtasks://task/' + evAttr(d.taskId) + '" title="Open in CXTasks">Open &#8599;</a>' : '') + '</div>';
    }
    if (d.state === 'dismissed') {
      return '<div class="chat-task done dismissed" data-task-id="' + id + '"><span class="chat-task-name">' + escapeHtml(d.title) + '</span></div>';
    }
    var filing = d.state === 'filing';
    var dis = filing ? ' disabled' : '';
    var pri = Number(chatTaskValue(d, 'priority'));
    var note = filing ? 'Filing&hellip;'
      : d.state === 'error' ? escapeHtml(d.error || 'Filing failed.')
      : (d.source === 'follow-up' ? 'From Follow-up. ' : d.source === 'pulse' ? 'From the pulse. ' : '') + 'Nothing is filed until you press File.';
    return '<div class="chat-task ' + evAttr(d.state) + '" data-task-id="' + id + '">' +
      '<div class="chat-task-label">CXTasks task</div>' +
      '<input class="chat-task-title" data-task-field="title" aria-label="Task title" maxlength="200" value="' + evAttr(chatTaskValue(d, 'title')) + '"' + dis + '>' +
      '<textarea data-task-field="body" aria-label="Task notes" rows="3" placeholder="Notes"' + dis + '>' + escapeHtml(chatTaskValue(d, 'body') || '') + '</textarea>' +
      '<div class="chat-task-row">' +
        '<label>Due</label><input type="date" data-task-field="due" aria-label="Due date"' + (chatTaskValue(d, 'due') ? '' : ' class="empty"') +
          ' value="' + evAttr(chatTaskValue(d, 'due') || '') + '"' + dis + '>' +
        '<select data-task-field="priority" aria-label="Priority"' + dis + '>' + CHAT_TASK_PRIORITIES.map(function(p) {
          return '<option value="' + p[0] + '"' + (p[0] === pri ? ' selected' : '') + '>' + p[1] + '</option>';
        }).join('') + '</select>' +
      '</div>' +
      '<div class="chat-task-actions"><span class="chat-task-note">' + note + '</span>' +
        (filing ? '' : '<button type="button" class="chat-task-dismiss" data-chat-act="task-dismiss" data-task-id="' + id + '">Dismiss</button>' +
          '<button type="button" class="btn btn-green btn-sm" data-chat-act="task-file" data-task-id="' + id + '">' + (d.state === 'error' ? 'Try again' : 'File') + '</button>') +
      '</div></div>';
  }

  // The message holding a draft, and the draft.
  function chatTaskFind(draftId) {
    for (var i = 0; i < chatMessages.length; i++) {
      var ds = chatMessages[i].drafts || [];
      for (var j = 0; j < ds.length; j++) if (ds[j].id === draftId) return { message: chatMessages[i], draft: ds[j], index: j };
    }
    return null;
  }

  // A draft as the server returned it (a replay page has no socket to hear it).
  function chatTaskApply(draft) {
    var hit = draft && chatTaskFind(draft.id);
    if (!hit) return;
    hit.message.drafts[hit.index] = draft;
    if (draft.state === 'filed' || draft.state === 'dismissed') {
      delete chatTaskEdits[draft.id];
      // Replay has no socket to sync the linked commitment after File or Dismiss.
      followUp.refresh();
    }
    chatRenderOne(hit.message.id);
  }

  function chatTaskPost(path, body) {
    return fetch(path + '?session=' + encodeURIComponent(chatLoadedFor), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function(r) {
      return r.json().catch(function() { return {}; }).then(function(d) {
        if (d.draft) chatTaskApply(d.draft);
        if (!r.ok && !d.draft) throw new Error(d.error || ('HTTP ' + r.status));
        return d;
      });
    });
  }

  function chatTaskFile(draftId) {
    var hit = chatTaskFind(draftId);
    if (!hit || !chatLoadedFor) return;
    var d = hit.draft;
    var title = String(chatTaskValue(d, 'title') || '').trim();
    if (!title) { showToast('Give the task a title first.', { error: true }); return; }
    var fields = { draftId: draftId, title: title, body: chatTaskValue(d, 'body') || '', due: chatTaskValue(d, 'due') || '', priority: Number(chatTaskValue(d, 'priority')) };
    chatTaskApply(Object.assign({}, d, { state: 'filing' }));
    chatTaskPost('/present/chat/task/file', fields).then(function(r) {
      if (r.draft && r.draft.state === 'filed') showToast('Filed ' + r.draft.taskRef + ' in CXTasks');
      else if (r.draft && r.draft.error) showToast('Not filed: ' + r.draft.error, { error: true });
    }).catch(function(err) {
      chatTaskApply(Object.assign({}, d, { state: 'error', error: (err && err.message) || String(err) }));
    });
  }

  function chatTaskDismiss(draftId) {
    if (!chatLoadedFor) return;
    chatTaskPost('/present/chat/task/dismiss', { draftId: draftId }).catch(function(err) {
      showToast('Could not dismiss: ' + ((err && err.message) || err), { error: true });
    });
  }

  // The pulse's + Task: the draft opens in the chat.
  function chatTaskFromPulse(el) {
    var key = chatSessionKey();
    if (!key) return;
    chatOpen(false);
    fetch('/present/chat/task/pulse?session=' + encodeURIComponent(key), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: el.getAttribute('data-task-text') || '', why: el.getAttribute('data-task-why') || '' }),
    }).then(function(r) {
      return r.json().catch(function() { return {}; }).then(function(d) {
        if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
        if (d.message && chatLoadedFor === key) chatReceive(d.message);
      });
    }).catch(function(err) {
      showToast('Could not draft the task: ' + ((err && err.message) || err), { error: true });
    });
  }

  if (chatThreadEl) {
    chatThreadEl.addEventListener('input', function(e) {
      var f = e.target && e.target.getAttribute && e.target.getAttribute('data-task-field');
      var card = f && e.target.closest('.chat-task');
      if (!card) return;
      var draftId = card.getAttribute('data-task-id');
      chatTaskEdits[draftId] = chatTaskEdits[draftId] || {};
      chatTaskEdits[draftId][f] = f === 'priority' ? Number(e.target.value) : e.target.value;
      if (f === 'due') e.target.classList.toggle('empty', !e.target.value);
    });
    chatThreadEl.addEventListener('change', function(e) {
      if (e.target && e.target.tagName === 'SELECT' && e.target.getAttribute('data-task-field')) {
        e.target.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    // Typing in a draft must not drive the page's other keys; Enter in the title files it.
    chatThreadEl.addEventListener('keydown', function(e) {
      var card = e.target && e.target.closest ? e.target.closest('.chat-task') : null;
      if (!card || !e.target.getAttribute('data-task-field')) return;
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT') {
        e.preventDefault();
        chatTaskFile(card.getAttribute('data-task-id'));
      }
    });
  }

  function chatEmptyHtml() {
    return '<div class="chat-empty"><p>Ask anything about this meeting: what was said, what is still open, a draft to send. ' +
      'The chat reads the whole transcript, the agenda, the pulse, the prep and every card, and searches the web when it needs to.</p>' +
      '<p>Highlight text anywhere (transcript, cards, evidence) and choose <b>Add to chat</b> to ask about it.</p>' +
      '<div class="chat-examples">' + CHAT_EXAMPLES.map(function(q) {
        return '<button type="button" class="chat-example" data-chat-act="example" data-chat-text="' + evAttr(q) + '">' + escapeHtml(q) + '</button>';
      }).join('') + '</div></div>';
  }

  function chatRender() {
    if (!chatThreadEl) return;
    var html;
    if (!chatLoadedFor) {
      html = '<div class="chat-empty"><p>No meeting yet. Start one, or open a past meeting from History, and ask anything about it here.</p></div>';
    } else if (!chatMessages.length) {
      html = chatLoading ? '<div class="chat-thinking"><span class="spinner"></span>Loading&hellip;</div>' : chatEmptyHtml();
    } else {
      html = chatMessages.map(chatMsgHtml).join('');
    }
    chatThreadEl.innerHTML = html;
    highlightCode();
    chatSyncSend();
  }

  function chatRenderOne(id) {
    var m = chatById[id];
    var el = null;
    var nodes = chatThreadEl.querySelectorAll('.chat-msg');
    for (var i = 0; i < nodes.length; i++) if (nodes[i].getAttribute('data-chat-id') === id) { el = nodes[i]; break; }
    if (!m || !el) { chatRender(); return; }
    var near = chatNearEnd();
    var holder = document.createElement('div');
    holder.innerHTML = chatMsgHtml(m);
    el.replaceWith(holder.firstChild);
    highlightCode();
    if (near) chatScrollToEnd(true);
    chatSyncSend();
  }

  // Deltas re-render at most once a frame, as the cards' streams do.
  function chatQueueRender(id) {
    if (chatRenderQueued[id]) return;
    chatRenderQueued[id] = true;
    requestAnimationFrame(function() {
      delete chatRenderQueued[id];
      chatRenderOne(id);
    });
  }

  function chatNearEnd() {
    return !chatThreadEl || chatThreadEl.scrollHeight - chatThreadEl.scrollTop - chatThreadEl.clientHeight < 80;
  }
  function chatScrollToEnd(force) {
    if (chatThreadEl && (force || chatNearEnd())) chatThreadEl.scrollTop = chatThreadEl.scrollHeight;
  }

  function chatBusy() {
    return chatMessages.some(function(m) { return m.role === 'assistant' && m.state === 'streaming'; });
  }
  // While an answer streams the button stops it; Enter still asks, and the
  // server answers in order.
  function chatSyncSend() {
    if (!chatSendEl) return;
    var busy = chatBusy();
    chatSendEl.textContent = busy ? 'Stop' : 'Send';
    chatSendEl.setAttribute('data-chat-act', busy ? 'stop' : 'send');
    chatSendEl.className = busy ? 'btn btn-ghost btn-sm' : 'btn btn-green btn-sm';
    chatSendEl.disabled = !chatLoadedFor;
  }

  function chatRenderChips() {
    if (!chatChipsEl) return;
    chatChipsEl.innerHTML = chatPending.map(function(a, i) { return chatChipHtml(a, true, i); }).join('');
  }

  function chatAutosize() {
    chatInputEl.style.height = 'auto';
    chatInputEl.style.height = Math.min(160, chatInputEl.scrollHeight + 2) + 'px';
  }

  function chatAttach(att) {
    if (!att || !chatDrawerEl) return;
    chatSync();
    if (!chatSessionKey()) {
      showToast('Start a meeting, or open a past one, to chat about it.', { error: true });
      return;
    }
    var dup = chatPending.some(function(a) {
      return a.kind === att.kind && a.label === att.label && a.text === att.text && a.tabIndex === att.tabIndex;
    });
    if (!dup) {
      if (chatPending.length >= CHAT_MAX_ATTACH) showToast('Six attachments at most. Send, or remove one first.', { error: true });
      else {
        chatPending.push(att);
        if (att.kind === 'card') logCard('attach', actionCards.get(att.actionId));
        if (att.kind === 'pulse') followUp.log('attach','pulse');
        if (att.kind === 'quote' && att.label === 'Coach') followUp.log('attach','coach');
      }
    }
    chatRenderChips();
    chatOpen(true);
  }

  function chatAttachSelection(sel) {
    if (!sel || !sel.text) return;
    chatAttach({ kind: 'quote', label: sel.label || 'Transcript', text: sel.text, context: sel.context || '' });
  }

  function chatAttachCard(sel) {
    if (!sel) return;
    chatAttach({ kind: 'card', label: sel.title || 'Card', text: sel.text || '', actionId: sel.actionId || '' });
  }

  function chatAttachPulse() {
    var p = pulseAnswer && pulseAnswer.pulse;
    if (!p) return;
    var parts = [p.read];
    function add(title, items) {
      if (items && items.length) parts.push(title + ':\n' + items.map(function(it) { return '- ' + it.text; }).join('\n'));
    }
    add('Escalate now', p.escalations);
    add('Close out before the end', p.closeOut);
    add('May have been missed', p.missed);
    chatAttach({ kind: 'pulse', label: pulseLabel(p) + ', minute ' + p.minutesIn, text: parts.join('\n\n') });
  }

  function chatSend(textOverride, attachmentsOverride) {
    var key = chatLoadedFor;
    if (!key) return;
    var fromInput = typeof textOverride !== 'string';
    var text = fromInput ? chatInputEl.value.trim() : textOverride;
    var atts = attachmentsOverride || chatPending.slice();
    if (!text && !atts.length) { chatInputEl.focus(); return; }
    if (fromInput) {
      chatInputEl.value = '';
      chatPending = [];
      chatRenderChips();
      chatAutosize();
    }
    var asked = false;
    fetch('/present/chat?session=' + encodeURIComponent(key), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, attachments: atts }),
    }).then(function(resp) {
      if (!resp.ok || !resp.body) {
        return resp.json().catch(function() { return {}; }).then(function(d) { throw new Error(d.error || ('HTTP ' + resp.status)); });
      }
      var reader = resp.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';
      var evt = '';
      function pump() {
        return reader.read().then(function(r) {
          if (r.done) return;
          buffer += decoder.decode(r.value, { stream: true });
          var lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (line.indexOf('event: ') === 0) { evt = line.slice(7).trim(); continue; }
            if (line.indexOf('data: ') !== 0 || !evt) continue;
            var data;
            try { data = JSON.parse(line.slice(6)); } catch (e) { evt = ''; continue; }
            // The page moved to another meeting mid-answer: it is saved there.
            if (chatLoadedFor === key) {
              if (evt === 'message') { asked = true; chatReceive(data); }
              else if (evt === 'delta') chatApplyDelta(data);
            }
            evt = '';
          }
          return pump();
        });
      }
      return pump();
    }).catch(function(err) {
      // Nothing was asked: give the question back rather than lose it.
      if (!asked && fromInput && chatLoadedFor === key) {
        if (!chatInputEl.value) chatInputEl.value = text;
        chatPending = atts.concat(chatPending).slice(0, CHAT_MAX_ATTACH);
        chatRenderChips();
        chatAutosize();
      }
      showToast('The chat could not ask: ' + ((err && err.message) || err), { error: true });
    }).then(chatSyncSend);
  }

  function chatStop() {
    if (!chatLoadedFor) return;
    fetch('/present/chat/cancel?session=' + encodeURIComponent(chatLoadedFor), { method: 'POST' }).catch(function() {});
  }

  function chatCopy(id) {
    var m = chatById[id];
    if (!m || !navigator.clipboard) return;
    navigator.clipboard.writeText(m.content || '').then(function() { showToast('Copied to clipboard'); }).catch(function() {});
  }

  // Ask the question behind a failed or stopped answer again.
  function chatRetry(id) {
    var at = -1;
    for (var i = 0; i < chatMessages.length; i++) if (chatMessages[i].id === id) at = i;
    for (var j = at - 1; j >= 0; j--) {
      if (chatMessages[j].role === 'user') {
        chatSend(chatMessages[j].content || '', (chatMessages[j].attachments || []).slice());
        return;
      }
    }
  }

  // Text selected in the pulse, the coach or the agenda: the transcript and
  // the cards have their own captures above.
  var CHAT_SELECT_AREAS = [['#pulseSlot', 'Meeting pulse'], ['#coachDock', 'Coach'], ['#coachHistory', 'Coach'], ['#agendaPanel', 'Agenda'], ['#evView', 'Evidence']];
  function chatCaptureOtherSelection() {
    var s = window.getSelection();
    if (!s || s.isCollapsed || s.rangeCount === 0) return null;
    var text = s.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    var range = s.getRangeAt(0);
    var node = range.commonAncestorContainer;
    if (node && node.nodeType === 3) node = node.parentElement;
    if (!node || !node.closest) return null;
    for (var i = 0; i < CHAT_SELECT_AREAS.length; i++) {
      var area = node.closest(CHAT_SELECT_AREAS[i][0]);
      if (!area) continue;
      var block = node.closest('.pulse-card') || area;
      return { text: text.slice(0, 1500), context: (block.innerText || '').slice(0, 2000), label: CHAT_SELECT_AREAS[i][1], rect: range.getBoundingClientRect() };
    }
    return null;
  }

  // An html evidence snapshot reports its selection from inside its sandbox
  // (withSelectionBridge in present/evidence.ts). Only this page's own frame
  // is believed.
  window.addEventListener('message', function(e) {
    var d = e.data;
    if (!d || d.mcEvidenceSelection !== 1) return;
    var frame = document.querySelector('#evView iframe.ev-frame');
    if (!frame || e.source !== frame.contentWindow) return;
    var t = evActive === 'meeting' ? null : evTabs[evActive];
    if (!d.text || !t) {
      if (chatFrameSel) hideSelBar();
      return;
    }
    var fr = frame.getBoundingClientRect();
    var r = d.rect || { left: 0, top: 0, width: 0, height: 0, bottom: 0 };
    showSelBarFor({
      text: String(d.text).slice(0, 1500),
      context: (t.title + (t.note ? '\n' + t.note : '')).slice(0, 2000),
      label: t.title,
      rect: { left: fr.left + r.left, top: fr.top + r.top, width: r.width, height: r.height, bottom: fr.top + r.bottom, right: fr.left + r.left + r.width },
    });
    chatFrameSel = true;
  });

  document.addEventListener('click', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-chat-act]') : null;
    if (!el) return;
    e.preventDefault();
    var act = el.getAttribute('data-chat-act');
    if (act === 'toggle') { if (chatIsOpen()) chatClose(); else chatOpen(true); }
    else if (act === 'close') chatClose();
    else if (act === 'send') chatSend();
    else if (act === 'stop') chatStop();
    else if (act === 'unattach') {
      chatPending.splice(Number(el.getAttribute('data-chat-i')), 1);
      chatRenderChips();
      chatInputEl.focus();
    }
    else if (act === 'example') { chatInputEl.value = el.getAttribute('data-chat-text') || ''; chatSend(); }
    else if (act === 'copy') chatCopy(el.getAttribute('data-chat-id'));
    else if (act === 'retry') chatRetry(el.getAttribute('data-chat-id'));
    else if (act === 'pulse') chatAttachPulse();
    else if (act === 'task-file') chatTaskFile(el.getAttribute('data-task-id'));
    else if (act === 'task-dismiss') chatTaskDismiss(el.getAttribute('data-task-id'));
    else if (act === 'task-pulse') chatTaskFromPulse(el);
  });

  if (chatInputEl) {
    chatInputEl.addEventListener('input', chatAutosize);
    // Typing here must not drive the page's other keys (⌘1-9, arrows).
    chatInputEl.addEventListener('keydown', function(e) {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); chatSend(); }
      else if (e.key === 'Escape') { e.preventDefault(); chatClose(); }
      else if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'j' || e.key === 'J')) { e.preventDefault(); chatClose(); }
    });
  }

  // ⌘J opens and closes it; Escape closes it from inside.
  document.addEventListener('keydown', function(e) {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'j' || e.key === 'J')) {
      e.preventDefault();
      if (chatIsOpen()) chatClose(); else chatOpen(true);
    } else if (e.key === 'Escape' && chatIsOpen() && chatDrawerEl.contains(document.activeElement)) {
      chatClose();
    }
  });

  chatSync();

  // Focus handling for modal overlays: focus the close button on open, keep
  // Tab inside the card, hand focus back where it was on close.
  function wireModalFocus(modal, card, closeBtn) {
    var prior = document.activeElement;
    if (closeBtn) closeBtn.focus();
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.addEventListener('keydown', function(e) {
      if (e.key !== 'Tab') return;
      var focusables = card.querySelectorAll('button, input, [tabindex="0"], a[href], select, textarea');
      if (!focusables.length) return;
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    return function restoreFocus() {
      if (prior && typeof prior.focus === 'function') { try { prior.focus(); } catch (err) {} }
    };
  }

  // ─── Transcript ───────────────────────────────────────────
  // ─── Pausable auto-scroll ──────────────────────────────────
  // Live mode is newest-first (pinned edge = top); replay is chronological
  // (pinned edge = bottom). Scrolling away suspends the auto-scroll so the
  // feed stops yanking mid-read; new segments count into a pill instead.
  var newSegPill = document.getElementById('newSegPill');
  var unseenSegments = 0;

  function atPinnedEdge() {
    if (isReplay) {
      return transcriptFeed.scrollHeight - transcriptFeed.scrollTop - transcriptFeed.clientHeight <= 8;
    }
    return transcriptFeed.scrollTop <= 8;
  }

  function updateNewSegPill() {
    if (!newSegPill) return;
    if (autoScroll || unseenSegments === 0) {
      newSegPill.style.display = 'none';
    } else {
      newSegPill.style.display = '';
      newSegPill.textContent = (isReplay ? '\u2193 ' : '\u2191 ') + unseenSegments + ' new';
    }
  }

  transcriptFeed.addEventListener('scroll', function() {
    hideSelBar(); // fixed-position toolbar would drift from its selection
    var pinned = atPinnedEdge();
    if (pinned && !autoScroll) {
      autoScroll = true;
      unseenSegments = 0;
    } else if (!pinned && autoScroll) {
      autoScroll = false;
    }
    updateNewSegPill();
  }, { passive: true });

  if (newSegPill) newSegPill.onclick = function() {
    autoScroll = true;
    unseenSegments = 0;
    transcriptFeed.scrollTop = isReplay ? transcriptFeed.scrollHeight : 0;
    updateNewSegPill();
  };

  function addSegment(seg) {
    if (seg.source === 'system') {
      if (seg.id != null && segById.has(seg.id)) return;
      segments.push(seg);
      var markEl = renderSegment(seg);
      if (markEl && seg.id != null) segById.set(seg.id, { el: markEl, wordCount: 0, source: 'system' });
      return;
    }
    var wc = seg.wordCount || (seg.text ? seg.text.split(/\s+/).filter(Boolean).length : 0);
    var prior = (seg.id != null && seg.replace) ? segById.get(seg.id) : null;

    if (prior) {
      // Stitcher in-place growth: the open segment grew/closed under the same
      // stable id. Adjust the running counts by the word-count delta and
      // update the rendered line's text rather than inserting a new one.
      var delta = wc - prior.wordCount;
      totalWords += delta;
      if (seg.source === 'mic') micWords += delta;
      else meetingWords += delta;
      prior.wordCount = wc;
      updateStats();
      updateSegmentEl(prior.el, seg);
      stageOnSegment(seg);
      return;
    }

    segments.push(seg);
    totalWords += wc;
    if (seg.source === 'mic') micWords += wc;
    else meetingWords += wc;

    segCountEl.textContent = segments.length;
    updateStats();
    var el = renderSegment(seg);
    if (el && seg.id != null) segById.set(seg.id, { el: el, wordCount: wc, source: seg.source });
    if (el && !isReplay) markLatestSegment(el);
    stageOnSegment(seg);
  }

  // Live-edge marker. Only one segment carries it, so moving it is a clear +
  // set rather than a class toggle across the whole feed.
  var latestSegEl = null;
  function markLatestSegment(el) {
    if (latestSegEl === el) return;
    if (latestSegEl) latestSegEl.classList.remove('latest');
    el.classList.add('latest');
    latestSegEl = el;
  }
  function clearLatestSegment() {
    if (latestSegEl) latestSegEl.classList.remove('latest');
    latestSegEl = null;
  }

  // Update an already-rendered segment line in place as its text grows.
  function updateSegmentEl(el, seg) {
    if (!el) return;
    el.dataset.text = (seg.text || '').toLowerCase();
    var textEl = el.querySelector('.seg-text');
    if (textEl) textEl.textContent = seg.text || '';
    // Re-evaluate signal tags as the sentence fills in.
    var top = el.querySelector('.seg-top');
    if (top) {
      var existingTags = top.querySelectorAll('.signal-tag');
      existingTags.forEach(function(t) { t.remove(); });
      var srcSpan = top.querySelector('.seg-source');
      detectSignals(seg.text || '').forEach(function(s) {
        var tag = document.createElement('span');
        tag.className = 'signal-tag ' + s;
        tag.textContent = s;
        if (srcSpan && srcSpan.nextSibling) top.insertBefore(tag, srcSpan.nextSibling);
        else top.appendChild(tag);
      });
    }
  }

  // Build a segment row element (no insertion — renderSegment and the
  // show-older re-render both use this).
  function buildSegmentEl(seg) {
    if (seg.source === 'system') {
      // Not speech: where a pause was (session/pause.ts).
      var mark = document.createElement('div');
      mark.className = 'seg pause-mark';
      mark.dataset.source = 'system';
      mark.dataset.text = (seg.text || '').toLowerCase();
      if (seg.id != null) mark.dataset.segId = seg.id;
      mark.textContent = seg.text || '';
      return mark;
    }
    var srcClass = seg.source === 'mic' ? 'mic' : 'meeting';
    var srcLabel = seg.source === 'mic' ? 'You' : 'Meeting';
    var signals = detectSignals(seg.text);
    var ts = formatTimestamp(typeof seg.timestamp === 'string' ? new Date(seg.timestamp).getTime() : seg.timestamp, sessionStartTime);

    var el = document.createElement('div');
    el.className = 'seg ' + srcClass;
    el.dataset.source = seg.source;
    el.dataset.text = seg.text.toLowerCase();
    if (seg.id != null) el.dataset.segId = seg.id;

    var signalHtml = signals.map(function(s) { return '<span class="signal-tag ' + s + '">' + s + '</span>'; }).join('');

    el.innerHTML = '<div class="seg-top">' +
      '<span class="seg-source ' + srcClass + '">' + srcLabel + '</span>' +
      signalHtml +
      '<span class="seg-time">' + ts + '</span>' +
    '</div>' +
    '<div class="seg-text">' + escapeHtml(seg.text) + '</div>';

    // Apply current filter
    if (currentFilter !== 'all' && seg.source !== currentFilter) {
      el.style.display = 'none';
    }
    return el;
  }

  // ─── Transcript DOM cap ────────────────────────────────────
  // Long meetings accumulate thousands of rows; keep at most 400 in the DOM
  // (data stays in segments[]). A "Show N older" button at the oldest edge
  // re-renders everything on demand, and a text search does so automatically
  // so search never silently misses trimmed rows.
  var MAX_RENDERED_SEGMENTS = 400;
  var showAllSegments = false;
  var showOlderBtn = null;

  function ensureShowOlderBtn() {
    if (!showOlderBtn) {
      showOlderBtn = document.createElement('button');
      showOlderBtn.className = 'show-older-btn';
      showOlderBtn.onclick = function() { renderAllSegments(); };
    }
    return showOlderBtn;
  }

  function enforceSegmentCap() {
    if (showAllSegments) return;
    var rows = transcriptFeed.querySelectorAll('.seg');
    var overflow = rows.length - MAX_RENDERED_SEGMENTS;
    if (overflow <= 0) return;
    // Oldest rows sit at the bottom in live (newest-first) mode, at the top
    // in replay (chronological) mode.
    for (var i = 0; i < overflow; i++) {
      var victim = isReplay ? rows[i] : rows[rows.length - 1 - i];
      victim.remove();
    }
    var hidden = segments.length - MAX_RENDERED_SEGMENTS;
    var btn = ensureShowOlderBtn();
    btn.textContent = 'Show ' + hidden + ' older segment' + (hidden === 1 ? '' : 's');
    if (isReplay) transcriptFeed.insertBefore(btn, transcriptFeed.firstChild);
    else transcriptFeed.appendChild(btn);
  }

  function renderAllSegments() {
    showAllSegments = true;
    if (showOlderBtn) showOlderBtn.remove();
    // Full rebuild from data — one-time cost on an explicit user ask.
    transcriptFeed.innerHTML = '';
    var ordered = isReplay ? segments : segments.slice().reverse();
    ordered.forEach(function(seg) {
      if (!seg.text || seg.text.trim() === '') return;
      var el = buildSegmentEl(seg);
      transcriptFeed.appendChild(el);
      if (seg.id != null) {
        var entry = segById.get(seg.id);
        if (entry) entry.el = el;
      }
    });
    window.filterTranscript();
  }

  function renderSegment(seg) {
    if (!seg.text || seg.text.trim() === '') return null;

    var el = buildSegmentEl(seg);

    if (isReplay) {
      // Replay reads top-down like a document — keep chronological order.
      transcriptFeed.appendChild(el);
      if (autoScroll) transcriptFeed.scrollTop = transcriptFeed.scrollHeight;
      else { unseenSegments++; updateNewSegPill(); }
    } else {
      // Live: newest-first so the latest line is always visible without scrolling.
      var prevNewest = transcriptFeed.querySelector('.seg.newest');
      if (prevNewest) prevNewest.classList.remove('newest');
      el.classList.add('newest');
      transcriptFeed.insertBefore(el, transcriptFeed.firstChild);
      if (autoScroll) transcriptFeed.scrollTop = 0;
      else { unseenSegments++; updateNewSegPill(); }
    }
    enforceSegmentCap();
    return el;
  }

  window.setFilter = function(filter, btn) {
    currentFilter = filter;
    document.querySelectorAll('.filter-btn').forEach(function(b) { b.classList.toggle('active', b === btn); });
    window.filterTranscript();
  };

  window.filterTranscript = function() {
    var search = (document.getElementById('transcriptSearch') || {}).value || '';
    search = search.toLowerCase();
    // Searching must cover DOM-trimmed rows too — render everything once.
    if (search && !showAllSegments && segments.length > MAX_RENDERED_SEGMENTS) {
      renderAllSegments(); // calls back into filterTranscript with all rows present
      return;
    }
    transcriptFeed.querySelectorAll('.seg').forEach(function(el) {
      var matchSource = currentFilter === 'all' || el.dataset.source === currentFilter || el.dataset.source === 'system';
      var matchSearch = !search || el.dataset.text.includes(search);
      el.style.display = (matchSource && matchSearch) ? '' : 'none';
    });
  };

  // ─── Action Card Rendering ────────────────────────────────
  // Render a result's artifacts as card-body inner HTML (no wrapper div).
  // Handles markdown / code / text and, for mockups, an ASCII⇄HTML toggle
  // (ASCII <pre><code> + a sandboxed HTML iframe) plus open/download. When
  // both a 'code' (ASCII) and 'html' artifact are present they share one
  // toggle; otherwise artifacts render as a stacked list. Generalizes to any
  // worker that emits an 'html' artifact (e.g. CodeGen previews later).
  function renderArtifactsInner(action) {
    var arts = action.result.artifacts;
    var asciiArt = null, htmlArt = null;
    arts.forEach(function(a) {
      if (a.type === 'code' && !asciiArt) asciiArt = a;
      if (a.type === 'html' && !htmlArt) htmlArt = a;
    });

    if (asciiArt && htmlArt) {
      mockupHtml.set(action.id, htmlArt.content);
      return '<div class="mockup-toggle">' +
          '<button class="btn btn-ghost active" data-view onclick="toggleMockupView(\'' + action.id + '\',\'ascii\',this)">ASCII</button>' +
          '<button class="btn btn-ghost" data-view onclick="toggleMockupView(\'' + action.id + '\',\'html\',this)">HTML</button>' +
          '<button class="btn btn-ghost" onclick="openMockupHtml(\'' + action.id + '\')">Open in new tab</button>' +
          '<button class="btn btn-ghost" onclick="downloadMockupHtml(\'' + action.id + '\')">Download .html</button>' +
        '</div>' +
        '<div class="mockup-pane" data-pane="ascii"><pre><code>' + escapeHtml(asciiArt.content) + '</code></pre></div>' +
        '<div class="mockup-pane" data-pane="html" style="display:none"><iframe class="mockup-frame" sandbox="allow-same-origin" srcdoc="' + escapeSrcdoc(htmlArt.content) + '"></iframe></div>';
    }

    var inner = '';
    arts.forEach(function(artifact, i) {
      if (i > 0) inner += '<div class="artifact-divider"></div>';
      if (artifact.title) inner += '<div class="artifact-label">' + escapeHtml(artifact.title) + '</div>';
      if (artifact.type === 'markdown') inner += renderMarkdown(artifact.content);
      else if (artifact.type === 'code') inner += '<pre><code>' + escapeHtml(artifact.content) + '</code></pre>';
      else if (artifact.type === 'html') {
        mockupHtml.set(action.id, artifact.content);
        inner += '<div class="mockup-toggle">' +
            '<button class="btn btn-ghost" onclick="openMockupHtml(\'' + action.id + '\')">Open in new tab</button>' +
            '<button class="btn btn-ghost" onclick="downloadMockupHtml(\'' + action.id + '\')">Download .html</button>' +
          '</div>' +
          '<div class="mockup-pane" data-pane="html"><iframe class="mockup-frame" sandbox="allow-same-origin" srcdoc="' + escapeSrcdoc(artifact.content) + '"></iframe></div>';
      }
      else inner += '<pre>' + escapeHtml(artifact.content) + '</pre>';
    });
    return inner;
  }

  // Update a still-streaming suggested card in place — never replaces the card
  // element, so the Approve button stays clickable while the description grows.
  function updateStreamingCardInPlace(action) {
    var card = actionCards.get(action.id);
    if (!card) return;
    var titleEl = card.querySelector('.card-title');
    if (titleEl) titleEl.textContent = action.title || '';
    var descEl = card.querySelector('.card-desc');
    if (descEl) descEl.textContent = action.description || '';
    var trigEl = card.querySelector('.card-trigger');
    if (trigEl) {
      if (action.triggerQuote) {
        trigEl.style.display = '';
        trigEl.textContent = '"' + action.triggerQuote.slice(0, 120) + (action.triggerQuote.length > 120 ? '...' : '') + '"';
      } else {
        trigEl.style.display = 'none';
      }
    }
    var cta = card.querySelector('.card-cta');
    if (cta && action.pendingApproval && !cta.querySelector('.pending-approve')) {
      cta.innerHTML = '<span class="pending-approve" style="color:rgb(var(--accent));font-size:13px;font-weight:600">\u2713 Approved \u2014 starting when ready\u2026</span>';
    }
    if (!action.streaming) {
      var pill = card.querySelector('.streaming-pill');
      if (pill) pill.style.display = 'none';
    }
  }

  function mcCanExpand(action) {
    return action.state === 'completed' && !!action.result && !!action.result.artifacts && action.result.artifacts.length > 0;
  }

  function renderAction(action) {
    var existing = actionCards.get(action.id);

    var card = document.createElement('div');
    card.className = 'card' + (action.type === 'summary' || action.type === 'review' ? ' card-doc' : '') +
      (action.state === 'running' && !isReplay ? ' running' : action.state === 'suggested' ? ' suggested' : '');
    card.id = 'action-' + action.id;

    var typeClass = action.state === 'failed' ? 'failed' : action.type;
    var finding = discFinding(action);
    if (finding) card.classList.add('has-finding');
    var header = '<div class="card-header">' +
      '<span class="card-type ' + typeClass + '">' + escapeHtml(action.type) + '</span>' +
      '<span class="card-title">' + escapeHtml(action.title) + '</span>' +
      (finding ? '<span class="card-finding">' + escapeHtml(finding) + '</span>' : '') +
      '<span class="card-time">' + formatTime(action.completedAt) + '</span>' +
      (mcCanExpand(action)
        ? '<button class="card-publish" data-mc-publish="' + escapeHtml(action.id) + '"' + (mcPubPending(action) ? ' data-mc-pending' : '') + ' title="Publish a polished copy at a public link">Publish link</button>' +
          '<button class="card-expand" data-mc-expand="' + escapeHtml(action.id) + '" title="Open in a browser tab" aria-label="Open in a browser tab">↗</button>'
        : '') +
    '</div>' +
    (mcCanExpand(action) ? '<div class="mc-pub-row" data-mc-pub-row style="display:none"></div>' : '');

    var body = '';

    if (action.state === 'suggested') {
      var pill = action.streaming
        ? '<span class="streaming-pill" style="display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--gb-overlay2);margin-bottom:6px"><span class="spinner"></span>generating\u2026</span>'
        : '';
      body = '<div class="card-body">' + pill + '<p class="card-desc">' + escapeHtml(action.description || '') + '</p>';
      body += '<div class="card-trigger"' + (action.triggerQuote ? '' : ' style="display:none"') + '>' +
        (action.triggerQuote ? '"' + escapeHtml(action.triggerQuote.slice(0, 120)) + (action.triggerQuote.length > 120 ? '...' : '') + '"' : '') + '</div>';
      if (!isReplay) {
        body += '<div class="card-actions card-cta">';
        if (action.pendingApproval) {
          body += '<span class="pending-approve" style="color:rgb(var(--accent));font-size:13px;font-weight:600">\u2713 Approved \u2014 starting when ready\u2026</span>';
        } else {
          // Approve is live even while streaming: pre-approve and the worker
          // launches the instant params finish (no need to read the whole card).
          body += '<button class="btn btn-green" onclick="approveAction(\'' + action.id + '\')">Approve</button>' +
            '<button class="btn btn-ghost" onclick="dismissAction(\'' + action.id + '\')">Dismiss</button>';
        }
        body += '</div>';
      }
      body += '</div>';
    } else if (action.state === 'running') {
      if (isReplay) {
        body = '<div class="card-body"><p style="color:var(--gb-overlay2)">Did not complete during session.</p></div>';
      } else if (action.result && action.result.artifacts && action.result.artifacts.length > 0) {
        // Partial result already streamed in (e.g. mockup ASCII before the
        // HTML phase finishes). Render it as a first-class result with a
        // "still working" footer so the fast output shows immediately.
        body = '<div class="card-body">' +
          renderArtifactsInner(action) +
          '<div class="streaming-placeholder"><span class="spinner"></span> Rendering HTML\u2026</div>' +
          '<div class="card-actions"><button class="btn btn-ghost-red" onclick="cancelAction(\'' + action.id + '\')">Cancel</button></div>' +
        '</div>';
      } else {
        // Streaming-ready running body: placeholder shown until first delta,
        // then the streaming-text div is appended to by the action.stream handler.
        body = '<div class="card-body">' +
          '<div class="streaming-placeholder"><span class="spinner"></span> Running...</div>' +
          '<div class="streaming-text card-scroll" style="font-size:13px;line-height:1.55;color:var(--gb-text)"></div>' +
          '<div class="card-actions"><button class="btn btn-ghost-red" onclick="cancelAction(\'' + action.id + '\')">Cancel</button></div>' +
        '</div>';
      }
    } else if (action.state !== 'failed' && action.result && action.result.artifacts && action.result.artifacts.length > 0) {
      body = '<div class="card-body card-scroll fit">' + renderArtifactsInner(action) + '</div>';
    } else if (action.state !== 'failed' && action.result && action.result.summary) {
      body = '<div class="card-body card-scroll fit"><p>' + escapeHtml(action.result.summary) + '</p></div>';
    } else if (action.state === 'failed') {
      // Failed results carry a descriptive summary ("Research failed: …") — show
      // it, and ALWAYS render Retry (this branch must win over the summary branch
      // above, hence the explicit !== 'failed' guards there).
      var errMsg = (action.result && (action.result.summary || action.result.error)) || 'Unknown error';
      body = '<div class="card-body"><p style="color:var(--gb-red)">' + escapeHtml(errMsg) + '</p>';
      // Failed/timed-out workers are re-runnable: action.approve resets the
      // failed action and re-executes it (registry.approve handles the reset).
      if (!isReplay) {
        body += '<div class="card-actions">' +
          '<button class="btn btn-green" onclick="approveAction(\'' + action.id + '\')">Retry</button>' +
        '</div>';
      }
      body += '</div>';
    }

    card.innerHTML = header + body;
    mcPubPaint(action.id, card);
    // Summaries write sub-headings as a paragraph that is all bold
    // ("**Backgrounds and rapport**") rather than ###; mark those so they take
    // the vault's h3 hue instead of reading as black body text.
    if (card.classList.contains('card-doc')) {
      card.querySelectorAll('.card-body p').forEach(function(p) {
        var b = p.children.length === 1 && p.firstElementChild.tagName === 'STRONG' ? p.firstElementChild : null;
        if (b && b.textContent.trim() === p.textContent.trim()) p.classList.add('doc-subhead');
      });
    }
    suggestions.mount(card, existing, action, isReplay);
    actionCards.set(action.id, card);
    followUp.watch(card,action);
    discOnRender(card, action.state);
    highlightCode();
    rebuildToc();
    updateActionStat();
    // Stage shows only what needs a decision: raise on suggest, retract the
    // moment it starts running, completes, or fails.
    if (action.state === 'suggested' && !isReplay && !action.streaming && !action.pendingApproval && action.attention?.level === 'urgent') stageSetSuggestion(action);
    else stageClearSuggestion(action.id);
  }

  // ─── Fact-check Flags ─────────────────────────────────────
  function renderFactFlag(flag) {
    if (factFlagCards.has(flag.id)) return; // replayed on reconnect
    var card = document.createElement('div');
    card.className = 'card factflag';
    card.id = 'factflag-' + flag.id;

    var verdictLabel = flag.verdict === 'disputed' ? 'Disputed' : 'Likely incorrect';
    var saidBy = flag.speaker === 'you' ? 'you' : 'meeting';
    var basis = flag.webSearched ? '' : ' \u00b7 model knowledge only';
    var srcHtml = '';
    if (flag.sources && flag.sources.length > 0) {
      srcHtml = '<div class="fact-sources">' + flag.sources.slice(0, 3).map(function(s) {
        return '<a href="' + escapeHtml(s.url) + '" target="_blank" rel="noopener">' + escapeHtml(s.title || s.url) + '</a>';
      }).join(' &middot; ') + '</div>';
    }

    card.innerHTML = '<div class="card-header">' +
      '<span class="card-type factcheck">factcheck</span>' +
      '<span class="card-title">' + escapeHtml(flag.claim) + '</span>' +
      '<span class="card-time">' + formatTime(new Date(flag.checkedAt).toISOString()) + '</span>' +
    '</div>' +
    '<div class="card-body">' +
      '<p><span class="fact-verdict ' + escapeHtml(flag.verdict) + '">' + verdictLabel + '</span> ' +
        '<span style="color:var(--gb-overlay2);font-size:11px">said by ' + saidBy + basis + '</span></p>' +
      (flag.correction ? '<p><strong>Correction:</strong> ' + escapeHtml(flag.correction) + '</p>' : '') +
      (flag.explanation ? '<p>' + escapeHtml(flag.explanation) + '</p>' : '') +
      '<div class="card-trigger">"' + escapeHtml(flag.quote) + '"</div>' +
      srcHtml +
    '</div>';

    resultsEl.insertBefore(card, resultsEl.firstChild);
    factFlagCards.set(flag.id, card);
    // A flag is about something just said: it opens like a finished card.
    if (!isReplay) discAutoId = card.id;
    discApplyAll();
    rebuildToc();
  }

  // ─── Coach Strip ("say next") ─────────────────────────────
  var COACH_LABELS = {
    pressure: 'Pressure',
    objection: 'Objection',
    bad_answer: 'Recover',
    overcommitment: 'Qualify',
    confusion: 'Clarify',
    contradiction: 'Correct',
    agenda_risk: 'Agenda',
    decision: 'Decision',
    commitment: 'Commitment',
    question: 'Answer',
  };
  function coachIncident(s) { return s.incidentType || s.kind || 'address'; }
  function coachLabel(s) { return s.asked ? 'Suggest' : (COACH_LABELS[coachIncident(s)] || 'Coach'); }

  // Two cards can share the strip. An unasked card fades after 8-30s; a
  // Suggest card stays until closed. A new unasked card never replaces the
  // one someone asked for: the live one stacks above it instead.
  var liveCoachCard = null;
  var askedCoachCard = null;
  var dismissedCoachIds = {};
  // Closed while its answer was still being written: the finished card stays closed too.
  var coachStreamDismissed = false;

  // "Why?" on the live and asked strips, by slot; a new card closes it again.
  var coachWhyOpen = { live: false, asked: false };

  function coachStripHtml(s, which) {
    var incident = s.asked ? 'asked' : coachIncident(s);
    var whyOpen = !!coachWhyOpen[which];
    var hasWhy = !!(s.headline || s.why);
    return '<div class="coach-strip' + (s.asked ? ' asked' : '') + (whyOpen ? ' why-open' : '') + '">' +
      '<span class="coach-kind ' + escapeHtml(incident) + '">' + escapeHtml(coachLabel(s)) + '</span>' +
      '<div class="coach-body">' +
        '<div class="coach-phrasing">' + escapeHtml(s.phrasing) + '</div>' +
        '<div class="coach-why">' + escapeHtml(s.headline) + (s.why ? ' \u2014 ' + escapeHtml(s.why) : '') + '</div>' +
        (hasWhy ? '<button class="coach-why-toggle" type="button" data-coach-why="' + escapeHtml(which) + '">' + (whyOpen ? 'Hide why' : 'Why?') + '</button>' : '') +
      '</div>' +
      '<button class="coach-close" data-coach="dismiss-' + which + '" title="Dismiss">&times;</button>' +
    '</div>';
  }

  function renderCoachStrips() {
    coachSlot.innerHTML = (liveCoachCard ? coachStripHtml(liveCoachCard, 'live') : '') +
      (askedCoachCard ? coachStripHtml(askedCoachCard, 'asked') : '');
    var top = liveCoachCard || askedCoachCard;
    if (top) stageSetCoach(top, coachLabel(top));
    else stageClearCoach();
  }

  // A Suggest answer while it is being written (coach.partial). The finished
  // card from coach.suggestion replaces it.
  function renderCoachPartial(p) {
    if (coachStreamDismissed || !p || !p.phrasing) return;
    askedCoachCard = { asked: true, streaming: true, headline: p.headline || '', phrasing: p.phrasing, why: '' };
    renderCoachStrips();
  }

  function renderCoachSuggestion(s) {
    addCoachHistory(s);
    if (!s.asked && (s.priority < 3 || s.confidence < 0.7)) return;
    if (s.asked && coachStreamDismissed) {
      coachStreamDismissed = false;
      if (s.id) dismissedCoachIds[s.id] = 1;
      return;
    }
    // A reconnect replays the last card; one already dismissed stays gone.
    if (s.id && dismissedCoachIds[s.id]) return;
    var expiresAt = Number(s.expiresAt || 0);
    var remainingMs = expiresAt ? expiresAt - Date.now() : 15000;
    if (remainingMs <= 0) return;
    if (s.asked) {
      if (!askedCoachCard || askedCoachCard.id !== s.id) coachWhyOpen.asked = false;
      askedCoachCard = s;
    } else {
      if (!liveCoachCard || liveCoachCard.id !== s.id) coachWhyOpen.live = false;
      liveCoachCard = s;
      if (coachExpireTimer) clearTimeout(coachExpireTimer);
      coachExpireTimer = setTimeout(function() { dismissCoachCard('live'); }, Math.min(30000, remainingMs));
    }
    renderCoachStrips();
  }

  function dismissCoachCard(which) {
    var card = which === 'asked' ? askedCoachCard : liveCoachCard;
    if (card && card.id) dismissedCoachIds[card.id] = 1;
    if (card && card.streaming) coachStreamDismissed = true;
    if (which === 'asked') {
      askedCoachCard = null;
    } else {
      liveCoachCard = null;
      if (coachExpireTimer) { clearTimeout(coachExpireTimer); coachExpireTimer = null; }
    }
    renderCoachStrips();
  }

  // Stage shows one card, the top one; its Dismiss closes just that.
  window.dismissCoachTop = function() {
    dismissCoachCard(liveCoachCard ? 'live' : 'asked');
  };

  // Clears both cards (the meeting ended, or a new one started). The history keeps them.
  window.dismissCoach = function() {
    dismissCoachCard('live');
    dismissCoachCard('asked');
  };

  function addCoachHistory(s) {
    if (!s || !s.id) return;
    for (var i = 0; i < coachHistory.length; i++) {
      if (coachHistory[i].id === s.id) return;
    }
    coachHistory.push(s);
    renderCoachHistory();
  }

  function setCoachHistory(list, open) {
    coachHistory = (list || []).slice().sort(function(a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    if (open !== undefined) coachHistoryOpen = open;
    renderCoachHistory();
  }

  function coachHistoryItem(s) {
    // Cards recovered from an older session's event log have no wording.
    var main = s.phrasing || s.headline || '';
    var sub = s.phrasing ? (s.headline || '') + (s.why ? ' \u2014 ' + s.why : '') : (s.why || '');
    return '<li class="coach-history-item">' +
      '<span class="coach-kind ' + escapeHtml(s.asked ? 'asked' : coachIncident(s)) + '">' + escapeHtml(coachLabel(s)) + '</span>' +
      '<div class="coach-body">' +
        '<div class="coach-phrasing">' + escapeHtml(main) + '</div>' +
        (sub ? '<div class="coach-why">' + escapeHtml(sub) + '</div>' : '') +
      '</div>' +
      '<span class="coach-history-time">' + escapeHtml(formatTime(new Date(s.createdAt).toISOString())) + '</span>' +
    '</li>';
  }

  function pulseHistoryItem(p) {
    var items = [].concat(p.escalations || [], p.missed || [], p.closeOut || []).map(function(i) { return i.text; });
    return '<li class="coach-history-item">' +
      '<span class="coach-kind pulse">' + escapeHtml(pulseLabel(p)) + '</span>' +
      '<div class="coach-body">' +
        '<div class="coach-phrasing">' + escapeHtml((PULSE_STATUS[p.status] || p.status) + ': ' + (p.read || '')) + '</div>' +
        (items.length ? '<div class="coach-why">' + escapeHtml(items.join(' \u00b7 ')) + '</div>' : '') +
      '</div>' +
      '<span class="coach-history-time">' + escapeHtml(formatTime(new Date(p.createdAt).toISOString())) + '</span>' +
    '</li>';
  }

  // Coach cards and pulse reads, newest first. During a meeting this sits
  // under the coach head as "Earlier"; after it, it is the coach's record.
  function renderCoachHistory() {
    if (!coachHistoryEl) return;
    var entries = coachHistory.map(function(s) { return { at: s.createdAt || 0, coach: s }; })
      .concat(pulseHistory.map(function(p) { return { at: p.createdAt || 0, pulse: p }; }));
    if (entries.length === 0) { coachHistoryEl.innerHTML = ''; return; }
    entries.sort(function(a, b) { return b.at - a.at; });
    var live = (sessionState === 'live' || sessionState === 'degraded') && !isReplay;
    var items = entries.map(function(e) { return e.coach ? coachHistoryItem(e.coach) : pulseHistoryItem(e.pulse); }).join('');
    coachHistoryEl.innerHTML = '<details class="coach-history"' + (coachHistoryOpen ? ' open' : '') + '>' +
      '<summary>' + (live ? 'Earlier' : 'Coach') + ' \u00b7 ' + entries.length + '</summary>' +
      '<ol class="coach-history-list"' + (coachHistoryHeight ? ' style="height:' + coachHistoryHeight + 'px"' : '') + '>' + items + '</ol>' +
      '<div class="coach-history-grip" role="separator" aria-orientation="horizontal" aria-label="Resize coach history" title="Drag to resize \u00b7 double-click to fit"></div>' +
    '</details>';
    var details = coachHistoryEl.querySelector('details');
    if (details) details.addEventListener('toggle', function() { coachHistoryOpen = details.open; });
    var grip = coachHistoryEl.querySelector('.coach-history-grip');
    var list = coachHistoryEl.querySelector('.coach-history-list');
    if (grip && list) coachHistoryWireGrip(grip, list);
  }

  function coachHistorySaveHeight() {
    try {
      if (coachHistoryHeight) localStorage.setItem('mc-coach-history-h', String(coachHistoryHeight));
      else localStorage.removeItem('mc-coach-history-h');
    } catch (e) { /* non-fatal */ }
  }

  // Drag the grip to set the list's height; double-click returns it to fit.
  function coachHistoryWireGrip(grip, list) {
    grip.addEventListener('pointerdown', function(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      var startY = e.clientY;
      var startH = list.getBoundingClientRect().height;
      try { grip.setPointerCapture(e.pointerId); } catch (err) { /* non-fatal */ }
      grip.classList.add('dragging');
      function move(ev) {
        coachHistoryHeight = Math.max(80, Math.round(startH + ev.clientY - startY));
        list.style.height = coachHistoryHeight + 'px';
      }
      function up() {
        grip.classList.remove('dragging');
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        coachHistorySaveHeight();
      }
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', function() {
      coachHistoryHeight = 0;
      list.style.height = '';
      coachHistorySaveHeight();
    });
  }

  window.clearCoachHistory = function() { setCoachHistory([], false); };

  // ─── Theme ────────────────────────────────────────────────
  // data-theme on <html> drives every token; the pre-paint script in <head>
  // has already applied the stored choice, so this only has to keep the
  // button label in sync and write changes back.
  function wearingVault() {
    return document.documentElement.classList.contains('vault-look');
  }

  // Syntax highlighting is a separate stylesheet pair — swap which is live.
  function syncHljs(mode) {
    var light = document.getElementById('hljsLight');
    var dark = document.getElementById('hljsDark');
    if (light) light.disabled = (mode !== 'light');
    if (dark) dark.disabled = (mode === 'light');
  }

  function syncThemeBtn() {
    var btn = document.getElementById('themeBtn');
    if (!btn) return;
    var vault = wearingVault();
    var dark = document.documentElement.getAttribute('data-theme') !== 'light';
    // Label shows the destination, not the current state.
    btn.textContent = vault ? 'Vault' : (dark ? 'Light' : 'Dark');
    btn.disabled = vault;
    btn.title = vault
      ? 'Following the Obsidian vault\u2019s appearance \u2014 turn off Match vault appearance in Settings to choose'
      : 'Switch between light and dark';
  }

  // Borderless panel: nothing native is left to repaint but the traffic lights,
  // sheets and scrollers — push the page's mode at them whenever it changes.
  function syncNativeAppearance(mode) {
    if (!hasNativeBridge() || !window.__copilotNativeBridge.setAppearance) return;
    try { window.__copilotNativeBridge.setAppearance(mode); } catch (e) { /* non-fatal */ }
  }

  window.toggleTheme = function() {
    // While the vault drives the palette there is nothing to toggle; the switch
    // for that lives in Settings, as it does in Onyx.
    if (wearingVault()) return;
    var next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    syncHljs(next);
    syncNativeAppearance(next);
    try { localStorage.setItem('mc-theme', next); } catch (e) { /* non-fatal */ }
    syncThemeBtn();
  };
  syncThemeBtn();

  // ─── Vault look ───────────────────────────────────────────
  // The server dressed this page at first paint. This only has to notice a
  // LATER change — the Obsidian theme flipped, or Match vault appearance was
  // switched — and swap the palette in place, keyed on the revision so an
  // unchanged look costs nothing. Called on (re)connect and on regaining
  // visibility; never on a timer, because nothing here changes on its own.
  function applyVaultLook(look) {
    var root = document.documentElement;
    var style = document.getElementById('mcVaultLook');
    var meta = document.querySelector('meta[name="mc-vault-revision"]');
    if (look && look.css && look.mode) {
      if (!style) {
        style = document.createElement('style');
        style.id = 'mcVaultLook';
        document.head.appendChild(style);
      }
      style.textContent = look.css;
      root.classList.add('vault-look');
      root.setAttribute('data-theme', look.mode);
      syncHljs(look.mode);
      syncNativeAppearance(look.mode);
    } else {
      if (style) style.remove();
      root.classList.remove('vault-look');
      // Back to the remembered preference, or the dark default.
      var stored = 'dark';
      try {
        var saved = localStorage.getItem('mc-theme');
        if (saved === 'light' || saved === 'dark') stored = saved;
      } catch (e) { /* private mode */ }
      root.setAttribute('data-theme', stored);
      syncHljs(stored);
      syncNativeAppearance(stored);
    }
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'mc-vault-revision';
      document.head.appendChild(meta);
    }
    meta.content = (look && look.revision) || '';
    syncThemeBtn();
  }

  window.refreshVaultLook = function() {
    return fetch('/present/vault-look').then(function(r) { return r.json(); }).then(function(look) {
      var meta = document.querySelector('meta[name="mc-vault-revision"]');
      var current = meta ? meta.content : '';
      if (((look && look.revision) || '') === current) return;
      applyVaultLook(look);
    }).catch(function() { /* server unreachable — keep the palette we have */ });
  };

  document.addEventListener('visibilitychange', function() {
    if (!document.hidden) window.refreshVaultLook();
  });

  // ─── Stage View ───────────────────────────────────────────
  // Full-screen presentation mode: agenda dots, a large teleprompter, and
  // only the two things worth interrupting for (a suggestion, a coach line).
  //
  // It is a pure VIEW over state the dashboard already maintains — it never
  // fetches, subscribes, or keeps its own copy of the transcript, so it
  // cannot drift from the panel behind it. Every hook below is a one-liner
  // called from the existing render path.
  var stageEl = document.getElementById('stageView');
  var stagePrompterEl = document.getElementById('stagePrompter');
  var stageFeedEl = document.getElementById('stageFeed');
  var stageJumpEl = document.getElementById('stageJump');
  var stageAgendaEl = document.getElementById('stageAgenda');
  var stageToastsEl = document.getElementById('stageToasts');
  var stageTimerEl = document.getElementById('stageTimer');
  var stagePillEl = document.getElementById('stagePill');
  var stageRecEl = document.getElementById('stageRec');
  var stageBtnEl = document.getElementById('stageBtn');
  var stageActive = false;
  var stageLastAgenda = null;
  var stageLiveKey = null;   // which segment the big line is showing
  var stageLiveWords = 0;    // words already painted, so growth only adds
  var stageSuggestion = null;
  var stageCoach = null;

  // Ambient bars — decorative, built once. Not amplitude-driven; the REC dot
  // is the honest signal and app.log peak= is the truth (gotcha #12).
  (function buildStageWave() {
    var waveEl = document.getElementById('stageWave');
    if (!waveEl) return;
    var html = '';
    for (var i = 0; i < 44; i++) {
      var h = 20 + Math.round(60 * Math.abs(Math.sin(i * 0.9)));
      html += '<i style="height:' + h + '%;animation-delay:' + ((i % 8) * 0.12).toFixed(2) + 's"></i>';
    }
    waveEl.innerHTML = html;
  })();

  window.toggleStage = function() {
    stageActive = !stageActive;
    stageEl.classList.toggle('active', stageActive);
    if (stageBtnEl) {
      stageBtnEl.classList.toggle('btn-blue', stageActive);
      stageBtnEl.classList.toggle('btn-ghost', !stageActive);
    }
    if (stageActive) stageSyncAll();
  };

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && stageActive) {
      e.preventDefault();
      window.toggleStage();
    }
  });

  function stageSyncAll() {
    // Entering always lands on the calm prompter, whatever the reader had
    // scrolled back to last time.
    stageMode = 'live';
    stageJumpEl.classList.remove('visible');
    stageRenderAgenda();
    stageRenderPrompter(false);
    stageRenderToasts();
    stageSyncState();
    stageTimerEl.textContent = sessionTimerEl.textContent;
  }

  // Mirrors the header's live/idle state so the stage never implies a meeting
  // is running when it has stopped.
  function stageSyncState() {
    var live = sessionState === 'live';
    stageEl.classList.toggle('paused', !live);
    stageRecEl.className = 'stage-rec' + (live ? '' : ' off');
    stagePillEl.textContent = sessionState.charAt(0).toUpperCase() + sessionState.slice(1);
  }

  function stageKeyFor(seg) {
    return seg.id != null ? 's' + seg.id : 't' + seg.timestamp;
  }
  function stageSpeaker(seg) {
    return seg.source === 'mic' ? 'You' : 'Meeting';
  }

  function stageRenderAgenda() {
    if (!stageLastAgenda || !stageLastAgenda.items || stageLastAgenda.items.length === 0) {
      stageAgendaEl.innerHTML = '';
      return;
    }
    var html = '';
    for (var i = 0; i < stageLastAgenda.items.length; i++) {
      var item = stageLastAgenda.items[i];
      var state = item.state || 'pending';
      html += '<span class="stage-step state-' + state + '" title="' + escapeHtml(item.text) + '">' +
        '<span class="sdot"></span><span class="stext">' + escapeHtml(item.text) + '</span></span>';
    }
    stageAgendaEl.innerHTML = html;
  }

  // History is capped like the main panel — a long meeting is thousands of
  // rows. "Show older" lifts the cap for the rest of the view's lifetime.
  var STAGE_MAX_RENDERED = 200;
  var stageShowAll = false;
  var stageMode = 'live'; // 'live' (centred prompter) | 'history' (scrollback)

  function stageHistHtml(seg, older) {
    return '<p class="stage-hist ' + (seg.source === 'mic' ? 'mic' : 'meeting') +
      (older ? ' older' : '') + '"><span class="who">' + escapeHtml(stageSpeaker(seg)) +
      '</span> \u2014 ' + escapeHtml(seg.text) + '</p>';
  }

  function stageLiveBlockHtml(seg) {
    return '<div class="stage-live" id="stageLiveBlock"><span class="who">' +
      escapeHtml(stageSpeaker(seg)) + ' \u00b7 speaking</span><span id="stageLiveText"></span></div>';
  }

  function stageRenderPrompter(animateLive) {
    if (stageMode === 'history') return stageRenderHistory();
    stagePrompterEl.className = 'stage-prompter mode-live';
    if (segments.length === 0) {
      stageFeedEl.innerHTML = '<div class="stage-empty">Waiting for the first words\u2026</div>';
      stageLiveKey = null;
      stageLiveWords = 0;
      return;
    }
    var live = segments[segments.length - 1];
    var prev = segments[segments.length - 2];
    var older = segments[segments.length - 3];
    var html = '';
    if (older) html += stageHistHtml(older, true);
    if (prev) html += stageHistHtml(prev, false);
    html += stageLiveBlockHtml(live);
    stageFeedEl.innerHTML = html;
    stageLiveKey = stageKeyFor(live);
    stageLiveWords = 0;
    stagePaintWords(live.text, !!animateLive);
  }

  function stageRenderHistory() {
    stagePrompterEl.className = 'stage-prompter mode-history';
    if (segments.length === 0) {
      stageFeedEl.innerHTML = '<div class="stage-empty">Waiting for the first words\u2026</div>';
      return;
    }
    var start = stageShowAll ? 0 : Math.max(0, segments.length - STAGE_MAX_RENDERED);
    var html = '';
    if (start > 0) {
      html += '<button class="stage-older-btn" onclick="stageShowOlder()">Show ' + start +
        ' older segment' + (start === 1 ? '' : 's') + '</button>';
    }
    for (var i = start; i < segments.length - 1; i++) html += stageHistHtml(segments[i], false);
    var live = segments[segments.length - 1];
    html += stageLiveBlockHtml(live);
    stageFeedEl.innerHTML = html;
    stageLiveKey = stageKeyFor(live);
    stageLiveWords = 0;
    stagePaintWords(live.text, false);
    stagePrompterEl.scrollTop = stagePrompterEl.scrollHeight;
  }

  // Suppresses the auto-return while a PROGRAMMATIC scrollTop assignment's
  // scroll event lands. Without it, entering history sets scrollTop to the
  // bottom, the resulting event reads "you're caught up", and the view snaps
  // straight back to live — history would flash for one frame and vanish.
  var stageIgnoreScrollUntil = 0;

  function stageEnterHistory() {
    if (stageMode === 'history') return;
    stageMode = 'history';
    stageRenderHistory();
    stageJumpEl.classList.add('visible');
    // The reader pushed UP — actually move up a notch, so the gesture visibly
    // does something and we don't sit pinned to the auto-return threshold.
    var step = 160;
    stageIgnoreScrollUntil = Date.now() + 400;
    stagePrompterEl.scrollTop = Math.max(
      0,
      stagePrompterEl.scrollHeight - stagePrompterEl.clientHeight - step
    );
  }

  window.stageJumpToLive = function() {
    stageMode = 'live';
    stageJumpEl.classList.remove('visible');
    stageRenderPrompter(false);
  };

  window.stageShowOlder = function() {
    stageShowAll = true;
    stageRenderHistory();
  };

  // A new segment demotes the current live block to history and opens a fresh
  // one, rather than rebuilding the feed — in history mode that also keeps the
  // reader's scroll position from jumping under them.
  function stageAppendSegment(seg) {
    var block = document.getElementById('stageLiveBlock');
    if (!block) { stageRenderPrompter(true); return; }
    if (stageMode === 'live') {
      // Only three lines live here, so a re-render is the cheapest way to
      // roll the fade ramp forward (prev becomes older, live becomes prev).
      stageRenderPrompter(true);
      return;
    }
    var prevIdx = segments.length - 2;
    if (prevIdx >= 0) {
      var holder = document.createElement('div');
      holder.innerHTML = stageHistHtml(segments[prevIdx], false);
      stageFeedEl.insertBefore(holder.firstChild, block);
    }
    block.innerHTML = '<span class="who">' + escapeHtml(stageSpeaker(seg)) +
      ' \u00b7 speaking</span><span id="stageLiveText"></span>';
    stageLiveKey = stageKeyFor(seg);
    stageLiveWords = 0;
    stagePaintWords(seg.text, true);
    stageTrimFeed();
  }

  // Trimming removes rows from the TOP, which would shift the page under
  // someone reading the middle of it. While history is open the cap is left
  // alone; returning to live re-renders from segments[] anyway, so nothing
  // accumulates permanently.
  function stageTrimFeed() {
    if (stageShowAll || stageMode === 'history') return;
    var rows = stageFeedEl.querySelectorAll('.stage-hist');
    for (var i = 0; i < rows.length - STAGE_MAX_RENDERED; i++) rows[i].remove();
  }

  // Live mode has nothing to scroll, so reaching for history is expressed as
  // scroll INTENT — a wheel/trackpad push upward, or the usual back-up keys.
  stagePrompterEl.addEventListener('wheel', function(e) {
    if (stageMode === 'live' && e.deltaY < 0) stageEnterHistory();
  }, { passive: true });

  document.addEventListener('keydown', function(e) {
    if (!stageActive || stageMode !== 'live') return;
    if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') stageEnterHistory();
  });

  // Scrolling back down to the bottom means "I'm caught up" — return to the
  // prompter so the default view is always the calm one.
  stagePrompterEl.addEventListener('scroll', function() {
    if (stageMode !== 'history') return;
    if (Date.now() < stageIgnoreScrollUntil) return;
    var dist = stagePrompterEl.scrollHeight - stagePrompterEl.scrollTop - stagePrompterEl.clientHeight;
    if (dist <= 2) window.stageJumpToLive();
  });

  // Paints only the words that are new since the last call, so an open
  // segment growing under a stable id reveals word-by-word instead of
  // re-animating the whole line on every stitcher update.
  function stagePaintWords(text, animate) {
    var host = document.getElementById('stageLiveText');
    if (!host) return;
    var words = String(text || '').split(/\s+/).filter(Boolean);
    if (words.length < stageLiveWords) {
      // The stitcher re-cut the sentence shorter — repaint from scratch.
      host.innerHTML = '';
      stageLiveWords = 0;
    }
    for (var i = stageLiveWords; i < words.length; i++) {
      var span = document.createElement('span');
      if (animate) {
        span.className = 'w';
        span.style.animationDelay = ((i - stageLiveWords) * 55) + 'ms';
      }
      span.textContent = words[i] + ' ';
      host.appendChild(span);
    }
    stageLiveWords = words.length;
  }

  function stageOnSegment(seg) {
    if (!stageActive) return;
    if (stageKeyFor(seg) === stageLiveKey) {
      // Same open segment growing under a stable id — reveal the new words.
      // Note there is deliberately no auto-scroll in history mode: the reader
      // opened it to read, and yanking them to the bottom on every stitcher
      // update would both fight them and trip the caught-up auto-return.
      stagePaintWords(seg.text, true);
    } else {
      stageAppendSegment(seg);
    }
  }

  function stageRenderToasts() {
    if (!stageActive) return;
    var html = '';
    if (stageCoach) {
      html += '<div class="stage-toast">' +
        '<div class="head">Coach \u00b7 ' + escapeHtml(stageCoach.label) +
          '<span class="stage-ttl"><svg width="26" height="26" viewBox="0 0 26 26">' +
            '<circle class="track" cx="13" cy="13" r="10" fill="none" stroke-width="2.5"></circle>' +
            '<circle class="arc" id="stageTtlArc" cx="13" cy="13" r="10" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="62.83"></circle>' +
          '</svg><b id="stageTtlNum"></b></span>' +
        '</div>' +
        '<div class="title">' + escapeHtml(stageCoach.phrasing) + '</div>' +
        (stageCoach.why ? '<div class="why">' + escapeHtml(stageCoach.why) + '</div>' : '') +
        '<div class="row"><button class="stage-btn ghost" onclick="dismissCoachTop()">Dismiss</button></div>' +
      '</div>';
    }
    if (stageSuggestion) {
      html += '<div class="stage-toast">' +
        '<div class="head">Suggested \u00b7 ' + escapeHtml(stageSuggestion.type) + '</div>' +
        '<div class="title">' + escapeHtml(stageSuggestion.title) + '</div>' +
        (stageSuggestion.description ? '<div class="why">' + escapeHtml(stageSuggestion.description) + '</div>' : '') +
        '<div class="row">' +
          '<button class="stage-btn primary" onclick="approveAction(\'' + stageSuggestion.id + '\')">Approve</button>' +
          '<button class="stage-btn ghost" onclick="dismissAction(\'' + stageSuggestion.id + '\')">Skip</button>' +
        '</div>' +
      '</div>';
    }
    stageToastsEl.innerHTML = html;
    stageTickCoach();
  }

  function stageSetSuggestion(action) {
    stageSuggestion = { id: action.id, type: action.type, title: action.title, description: action.description || '' };
    stageRenderToasts();
  }
  function stageClearSuggestion(id) {
    if (stageSuggestion && stageSuggestion.id === id) {
      stageSuggestion = null;
      stageRenderToasts();
    }
  }
  function stageSetCoach(s, label) {
    var expiresAt = Number(s.expiresAt || 0) || (Date.now() + 15000);
    stageCoach = {
      label: label,
      phrasing: s.phrasing,
      why: s.headline || '',
      expiresAt: expiresAt,
      totalMs: Math.max(1, expiresAt - Date.now()),
    };
    stageRenderToasts();
  }
  function stageClearCoach() {
    if (!stageCoach) return;
    stageCoach = null;
    stageRenderToasts();
  }

  // Ring is updated in place — re-rendering the toast each second would
  // restart its entry animation and steal focus from the buttons.
  function stageTickCoach() {
    if (!stageCoach || !stageActive) return;
    var arc = document.getElementById('stageTtlArc');
    var num = document.getElementById('stageTtlNum');
    if (!arc || !num) return;
    var left = Math.max(0, stageCoach.expiresAt - Date.now());
    num.textContent = String(Math.ceil(left / 1000));
    arc.style.strokeDashoffset = (62.83 * (1 - left / stageCoach.totalMs)).toFixed(2);
  }
  setInterval(stageTickCoach, 1000);

  // Debug hooks: render monitor output without a live meeting (local-only
  // dashboard, so exposing these is harmless and useful for UI testing).
  window.__copilotDebug = {
    renderFactFlag: renderFactFlag,
    renderCoachSuggestion: renderCoachSuggestion,
  };

  // ─── TOC ──────────────────────────────────────────────────
  function rebuildToc() {
    tocEntries.innerHTML = '';
    resultsEl.querySelectorAll('.card').forEach(function(card) {
      var titleEl = card.querySelector('.card-title');
      var typeEl = card.querySelector('.card-type');
      if (!titleEl) return;

      var section = document.createElement('div');
      section.className = 'toc-section';

      var cardLink = document.createElement('div');
      cardLink.className = 'toc-card-title';
      cardLink.dataset.target = card.id;
      if (typeEl) {
        var badge = document.createElement('span');
        badge.className = 'toc-badge ' + (typeEl.textContent || '').trim().toLowerCase();
        badge.textContent = (typeEl.textContent || '').trim().slice(0, 3);
        cardLink.appendChild(badge);
      }
      var label = document.createElement('span');
      label.textContent = titleEl.textContent;
      label.style.cssText = '';
      cardLink.appendChild(label);
      cardLink.addEventListener('click', function() {
        discOpen(card.id);
        document.getElementById(card.id).scrollIntoView({ behavior:'smooth', block:'start' });
      });
      section.appendChild(cardLink);

      card.querySelectorAll('.card-body h1, .card-body h2, .card-body h3').forEach(function(h) {
        if (!h.id) h.id = 'toc-h-' + (++headingIdCounter);
        var depth = parseInt(h.tagName.charAt(1), 10);
        var link = document.createElement('a');
        link.className = 'toc-heading' + (depth >= 3 ? ' depth-3' : '');
        link.textContent = h.textContent;
        link.href = '#' + h.id;
        link.addEventListener('click', function(e) {
          e.preventDefault();
          discOpen(card.id);
          h.scrollIntoView({ behavior:'smooth', block:'start' });
        });
        section.appendChild(link);
      });

      tocEntries.appendChild(section);
    });
  }

  // Scroll spy for TOC
  var scrollRaf = null;
  // Scroll-spy listens on .main — the actual scroll container (the window
  // never scrolls in this fixed-height layout, so a window listener was dead
  // code and the TOC highlight never updated).
  var mainColEl = document.querySelector('.main');
  if (mainColEl) mainColEl.addEventListener('scroll', function() {
    hideSelBar(); // fixed-position toolbar would drift from its selection
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(function() {
      scrollRaf = null;
      // A heading/card is "active" when it has scrolled up to within 120px
      // of the top of the visible main column.
      var threshold = mainColEl.getBoundingClientRect().top + 120;
      var activeHeadingId = null;
      var activeCardId = null;

      resultsEl.querySelectorAll('.card-body h1[id], .card-body h2[id], .card-body h3[id]').forEach(function(h) {
        if (h.getBoundingClientRect().top <= threshold) activeHeadingId = h.id;
      });
      resultsEl.querySelectorAll('.card').forEach(function(c) {
        if (c.getBoundingClientRect().top <= threshold) activeCardId = c.id;
      });

      tocEntries.querySelectorAll('.toc-heading').forEach(function(l) {
        l.classList.toggle('active', l.getAttribute('href') === '#' + activeHeadingId);
      });
      tocEntries.querySelectorAll('.toc-card-title').forEach(function(l) {
        l.classList.toggle('active', l.dataset.target === activeCardId);
      });
    });
  }, { passive: true });

  // ─── Session History ──────────────────────────────────────
  var sessionManageMode = false;

  window.showSessionHistory = function() {
    sessionManageMode = false;
    idleOverlay.innerHTML = '<div class="idle-overlay"><div class="idle-card" style="max-width:560px">' +
      '<h2>Past Sessions</h2>' +
      '<div class="session-toolbar">' +
        '<p style="margin:0">Review or manage previous meetings.</p>' +
        '<button class="btn btn-ghost btn-sm" id="manageToggle" onclick="toggleManageMode()">Manage</button>' +
      '</div>' +
      '<div id="sessionBulkBar" style="display:none"></div>' +
      '<div id="sessionListItems" style="margin:8px 0"><p style="color:var(--gb-overlay2)">Loading...</p></div>' +
      '<button class="btn btn-ghost" onclick="updateUI()">Back</button>' +
    '</div></div>';

    loadSessionList();
  };

  function loadSessionList() {
    var sessUrl = '/present/sessions' + (sessionManageMode ? '?all=1' : '');
    fetch(sessUrl).then(function(r) { return r.json(); }).then(function(data) {
      var el = document.getElementById('sessionListItems');
      if (!el) return;
      if (!data.sessions || data.sessions.length === 0) {
        el.innerHTML = '<p style="color:var(--gb-overlay2);text-align:center;padding:20px">No sessions found.</p>';
        var bulkBar = document.getElementById('sessionBulkBar');
        if (bulkBar) bulkBar.style.display = 'none';
        var manageBtn = document.getElementById('manageToggle');
        if (manageBtn) manageBtn.style.display = 'none';
        return;
      }
      el.innerHTML = '';
      data.sessions.forEach(function(s) {
        var date = s.startedAt ? new Date(s.startedAt) : null;
        var endDate = s.endedAt ? new Date(s.endedAt) : null;
        var duration = '';
        if (date && endDate) {
          var mins = Math.round((endDate - date) / 60000);
          duration = mins >= 60 ? Math.floor(mins/60) + 'h ' + (mins%60) + 'm' : mins + ' min';
        }

        var item = document.createElement('div');
        item.className = 'session-item';
        item.dataset.sessionId = s.id;

        if (!sessionManageMode) {
          item.onclick = function() { window.location.href = '/present?session=' + s.id; };
        } else {
          item.style.cursor = 'default';
        }

        var titleStyle = s.empty ? 'color:var(--gb-overlay2);font-style:italic' : '';
        item.innerHTML =
          (sessionManageMode ? '<input type="checkbox" class="session-select-cb" data-id="' + s.id + '">' : '') +
          '<div style="min-width:0;flex:1">' +
            '<div class="session-item-title" style="' + titleStyle + '">' + escapeHtml(s.title) + '</div>' +
            '<div class="session-item-meta">' +
              (date ? date.toLocaleDateString([], {month:'short',day:'numeric',year:'numeric'}) + ' at ' +
                date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : 'Unknown date') +
              (duration ? '  &middot;  ' + duration : '') +
            '</div>' +
          '</div>' +
          '<div class="session-item-stats">' +
            '<div>' + (s.actionCount || 0) + ' actions</div>' +
            '<div>' + (s.segmentCount || 0) + ' segments</div>' +
          '</div>' +
          (!sessionManageMode && (s.segmentCount || 0) > 0
            ? '<button class="btn btn-ghost btn-sm session-review-btn" title="Review this meeting — how you did">Review</button>'
            : '') +
          (sessionManageMode ? '<button class="session-delete-btn" title="Delete">&#x2715;</button>' : '');

        // Attach event listeners via DOM instead of inline onclick
        if (sessionManageMode) {
          var cb = item.querySelector('.session-select-cb');
          if (cb) cb.addEventListener('click', function(e) { e.stopPropagation(); window.updateBulkBar(); });
          var delBtn = item.querySelector('.session-delete-btn');
          if (delBtn) {
            (function(sid, stitle) {
              delBtn.addEventListener('click', function(e) { e.stopPropagation(); window.deleteSession(sid, stitle); });
            })(s.id, s.title);
          }
        } else {
          var revBtn = item.querySelector('.session-review-btn');
          if (revBtn) {
            (function(sid, stitle) {
              revBtn.addEventListener('click', function(e) { e.stopPropagation(); window.reviewSession(sid, stitle); });
            })(s.id, s.title);
          }
        }

        el.appendChild(item);
      });
      window.updateBulkBar();
    });
  }

  // ─── Settings ──────────────────────────────────────────────
  function settingsMicBridge() {
    return !!(window.__copilotNativeBridge && window.__copilotNativeBridge.listMics);
  }

  // mics: { devices: [{name, builtIn}], preference: 'builtin'|'default'|name,
  // current: name|null } from the app (MicDevicePicker.choices). Returns the
  // value the select started on, so Save only sends a real change.
  function settingsMicFill(mics) {
    var select = document.getElementById('setMic');
    if (!select || !mics) return null;
    var builtIn = (mics.devices || []).filter(function(d) { return d.builtIn; })[0];
    var opts = [
      ['builtin', builtIn ? 'Built-in: ' + builtIn.name + ' (recommended)' : 'Built-in microphone (none on this Mac)'],
      ['default', 'System default input (follows macOS)'],
    ];
    (mics.devices || []).forEach(function(d) { if (!d.builtIn) opts.push([d.name, d.name]); });
    var pref = mics.preference || 'builtin';
    if (!opts.some(function(o) { return o[0] === pref; })) opts.push([pref, pref + ' (not connected)']);
    select.innerHTML = opts.map(function(o) {
      return '<option value="' + escapeAttr(o[0]) + '"' + (o[0] === pref ? ' selected' : '') + '>' + escapeHtml(o[1]) + '</option>';
    }).join('');
    select.disabled = false;
    var hint = document.getElementById('setMicHint');
    if (hint && mics.current) hint.textContent = 'Recording from ' + mics.current + ' now. ' + hint.textContent;
    return pref;
  }

  // Gear in the header → modal backed by GET/POST /settings. The server
  // persists to ~/.meeting-copilot/settings.json and applies changes live
  // (eval cadence, suggestion TTL, retention, monitor defaults, summary
  // auto-save).
  window.openSettings = function() {
    var existing = document.getElementById('settingsModal');
    if (existing) { existing.remove(); return; }

    var modal = document.createElement('div');
    modal.id = 'settingsModal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:24px';
    var card = document.createElement('div');
    card.style.cssText = 'background:var(--gb-base);color:var(--gb-text);max-width:460px;width:100%;max-height:85vh;overflow:auto;border:1px solid var(--gb-surface2);box-shadow:0 10px 40px rgba(0,0,0,.3)';
    card.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--gb-overlay0)">' +
        '<strong style="font-size:14px">Settings</strong>' +
        '<button class="btn btn-ghost btn-sm" id="settingsClose">Close</button>' +
      '</div>' +
      '<div id="settingsBody" style="padding:16px 20px;font-size:12px">Loading\u2026</div>';
    modal.appendChild(card);
    document.body.appendChild(modal);
    var restoreFocus = wireModalFocus(modal, card, card.querySelector('#settingsClose'));
    var close = function() { modal.remove(); restoreFocus(); };
    card.querySelector('#settingsClose').onclick = close;
    modal.addEventListener('click', function(e) { if (e.target === modal) close(); });

    fetch('/settings').then(function(r) { return r.json(); }).then(function(d) {
      var s = d.settings || {};
      var body = document.getElementById('settingsBody');
      if (!body) return;
      body.innerHTML =
        // Microphone: the app owns the device, so only its panel shows this
        // (a browser tab has no bridge). Filled by settingsMicFill below.
        (settingsMicBridge() ? '<div class="settings-field"><label>Microphone</label>' +
          '<select id="setMic" disabled><option>Loading…</option></select>' +
          '<div class="settings-hint" id="setMicHint">Built-in is the steadiest: an AirPods mic can drop when the call changes. If the chosen mic will not start, the system default is used. During a meeting, Save switches it at once.</div></div>' : '') +
        '<div class="settings-field"><label>Suggestion cadence (seconds)</label>' +
          '<input type="number" id="setCadence" min="10" max="60" step="5" value="' + Math.round((s.evalCadenceMs || 15000) / 1000) + '">' +
          '<div class="settings-hint">How often the transcript is evaluated for suggestions (10\u201360s). Backoff doubles this when nothing is actionable.</div></div>' +
        '<div class="settings-field"><label>Move suggestions to For later after (seconds)</label>' +
          '<input type="number" id="setTtl" min="30" max="300" step="15" value="' + Math.round((s.suggestionTtlMs || 60000) / 1000) + '">' +
          '<div class="settings-hint">Unapproved suggestions stay available until the meeting ends. Choose how long to keep them in view (30\u2013300s).</div></div>' +
        '<div class="settings-field"><label>Session retention (days)</label>' +
          '<input type="number" id="setRetention" min="7" max="3650" value="' + (s.retentionDays || 90) + '">' +
          '<div class="settings-hint">Sessions older than this are deleted at startup and on save.</div></div>' +
        '<div class="settings-field"><label>Live assistance on by default</label>' +
          '<label class="settings-check"><input type="checkbox" id="setCoach"' + (s.monitorDefaults && s.monitorDefaults.coach ? ' checked' : '') + '> Recovery coach (recommended)</label>' +
          '<label class="settings-check" style="margin-top:4px"><input type="checkbox" id="setFactcheck"' + (s.monitorDefaults && s.monitorDefaults.factcheck ? ' checked' : '') + '> Fact-check (extra cost while on)</label></div>' +
        (window.cxDuo && !d.vaultReady ?
          '<div class="settings-field"><label>Summaries</label><div class="settings-hint">Vault unavailable on the mini. Summaries stay with the meeting.</div></div>' :
          '<div class="settings-field"><label>Summaries</label>' +
          '<label class="settings-check"><input type="checkbox" id="setAutoWrite"' + (s.summaryAutoWrite ? ' checked' : '') + '> Save a note to ~/Documents/CX/Meetings after a call</label>' +
          '<div class="settings-hint">Skipped when CXNotes recorded the same call, because it files its own note. Never replaces an existing note.</div></div>') +
        '<div class="settings-field"><label>Appearance</label>' +
          '<label class="settings-check"><input type="checkbox" id="setVaultLook"' + (s.matchVaultAppearance ? ' checked' : '') + '> Match vault appearance (the Obsidian theme, via Onyx)</label>' +
          '<div class="settings-hint">Wears the palette Onyx derives from your vault\u2019s theme. Off, or with Onyx not running and nothing cached, the dashboard uses its own light/dark themes.</div></div>' +
        '<div class="settings-field"><label>Cards</label>' +
          '<label class="settings-check"><input type="checkbox" id="setFilterBar"' + (s.showFilterBar ? ' checked' : '') + '> Show a filter bar over the cards</label>' +
          '<div class="settings-hint">Chips for All, Unread and each card type; one click narrows the cards to that type. Hidden at Quiet.</div></div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">' +
          '<button class="btn btn-green" id="settingsSave">Save</button>' +
        '</div>';
      var micStart = null;
      if (settingsMicBridge()) {
        window.__copilotNativeBridge.listMics().then(function(mics) {
          micStart = settingsMicFill(mics);
        });
      }
      document.getElementById('settingsSave').onclick = function() {
        var micSelect = document.getElementById('setMic');
        if (micSelect && micStart !== null && micSelect.value !== micStart) {
          window.__copilotNativeBridge.setMic(micSelect.value);
        }
        var payload = {
          evalCadenceMs: (parseInt(document.getElementById('setCadence').value, 10) || 15) * 1000,
          suggestionTtlMs: (parseInt(document.getElementById('setTtl').value, 10) || 60) * 1000,
          retentionDays: parseInt(document.getElementById('setRetention').value, 10) || 90,
          monitorDefaults: {
            coach: document.getElementById('setCoach').checked,
            factcheck: document.getElementById('setFactcheck').checked,
          },
          summaryAutoWrite: document.getElementById('setAutoWrite')?.checked,
          matchVaultAppearance: document.getElementById('setVaultLook').checked,
          showFilterBar: document.getElementById('setFilterBar').checked,
        };
        fetch('/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).then(function(r) { return r.json(); }).then(function(res) {
          if (res && res.success) {
            // Appearance is the one setting you can see change — apply it now
            // rather than on the next load.
            if (window.refreshVaultLook) window.refreshVaultLook();
            discLoadSettings();
            showToast('Settings saved'); close();
          }
          else { showToast('Could not save settings', { error: true }); }
        }).catch(function() {
          showToast('Could not save settings \u2014 server unreachable', { error: true });
        });
      };
    }).catch(function() {
      var body = document.getElementById('settingsBody');
      if (body) body.innerHTML = '<p style="color:var(--gb-red)">Could not load settings \u2014 server unreachable.</p>';
    });
  };

  // Review a PAST (ended) meeting on demand — POSTs to /present/review, which
  // runs the ReviewWorker on that session's stored transcript and returns the
  // scorecard markdown. Rendered in a self-contained overlay (no alert/confirm —
  // those are blocked in WKWebView).
  window.reviewSession = function(id, title) {
    var existing = document.getElementById('reviewModal');
    if (existing) existing.remove();

    var modal = document.createElement('div');
    modal.id = 'reviewModal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:24px';
    var card = document.createElement('div');
    card.style.cssText = 'background:var(--gb-base);color:var(--gb-text);max-width:760px;width:100%;max-height:85vh;overflow:auto;border:1px solid var(--gb-surface2);box-shadow:0 10px 40px rgba(0,0,0,.3)';
    card.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--gb-overlay0);position:sticky;top:0;z-index:1;background:var(--gb-base)">' +
        '<strong style="font-size:14px">Self-Review &mdash; ' + escapeHtml(title || 'Meeting') + '</strong>' +
        '<div style="display:flex;gap:8px">' +
          '<button class="btn btn-ghost btn-sm" id="reviewModalRerun" style="display:none">&#8635; Re-run</button>' +
          '<button class="btn btn-ghost btn-sm" id="reviewModalClose">Close</button>' +
        '</div>' +
      '</div>' +
      '<div id="reviewModalBody" style="padding:16px 20px;font-size:13px;line-height:1.55"></div>';
    modal.appendChild(card);
    document.body.appendChild(modal);

    var rerunBtn = card.querySelector('#reviewModalRerun');
    var progressTimer = null;
    function stopProgress() { if (progressTimer) { clearInterval(progressTimer); progressTimer = null; } }

    var restoreFocus = wireModalFocus(modal, card, card.querySelector('#reviewModalClose'));
    var close = function() { stopProgress(); modal.remove(); restoreFocus(); };
    card.querySelector('#reviewModalClose').onclick = close;
    modal.addEventListener('click', function(e) { if (e.target === modal) close(); });

    // The review is a single blocking call (no streaming), so the bar is a
    // time-based estimate: it eases toward ~92% over the expected window and
    // snaps to 100% when the response lands. Never claims done before it is.
    function showProcessing(refresh) {
      var body = document.getElementById('reviewModalBody');
      if (!body) return;
      body.innerHTML =
        '<div style="display:flex;align-items:flex-start;color:var(--gb-overlay2)">' +
          '<span class="review-spinner"></span>' +
          '<span>' + (refresh ? 'Regenerating the review' : 'Loading the review') +
          '&hellip; a fresh run uses Opus on the full transcript and can take ~30&ndash;120s.</span>' +
        '</div>' +
        '<div class="review-progress"><div class="review-progress-bar" id="reviewProgressBar"></div></div>';
      var bar = document.getElementById('reviewProgressBar');
      var start = Date.now();
      var ESTIMATE_MS = 45000; // easing time-constant
      stopProgress();
      progressTimer = setInterval(function() {
        var pct = 92 * (1 - Math.exp(-(Date.now() - start) / ESTIMATE_MS));
        if (bar) bar.style.width = pct.toFixed(1) + '%';
      }, 200);
    }
    // Snap the bar to 100%, then run cb after the fill transition so the
    // completed bar is briefly visible before the result replaces it.
    function finishProgress(cb) {
      stopProgress();
      var bar = document.getElementById('reviewProgressBar');
      if (bar) { bar.style.width = '100%'; setTimeout(cb, 200); } else { cb(); }
    }

    // refresh=false → return the review saved with the meeting if one exists
    // (instant); refresh=true → regenerate with Opus and re-save.
    function loadReview(refresh) {
      rerunBtn.style.display = 'none';
      showProcessing(refresh);
      fetch('/present/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, refresh: !!refresh }),
      })
        .then(function(r) { return r.json().then(function(j) { return { ok: r.ok, j: j }; }); })
        .then(function(res) {
          finishProgress(function() {
            var b = document.getElementById('reviewModalBody');
            if (!b) return;
            if (!res.ok || !res.j || res.j.error) {
              b.innerHTML = '<p style="color:var(--gb-red)">Review failed: ' + escapeHtml((res.j && res.j.error) || 'unknown error') + '</p>';
              rerunBtn.style.display = '';
              return;
            }
            var footer = res.j.cached
              ? '<p style="color:var(--gb-overlay2);font-size:11px;margin-top:18px;padding-top:10px;border-top:1px solid var(--gb-overlay0)">Saved review &middot; press &#8635; Re-run to regenerate with Opus.</p>'
              : '';
            b.innerHTML = '<div class="review-md">' + renderMarkdown(res.j.markdown || '(empty review)') + '</div>' + footer;
            rerunBtn.style.display = '';
          });
        })
        .catch(function(err) {
          stopProgress();
          var b = document.getElementById('reviewModalBody');
          if (b) b.innerHTML = '<p style="color:var(--gb-red)">Review failed: ' + escapeHtml(String(err)) + '</p>';
          rerunBtn.style.display = '';
        });
    }

    rerunBtn.onclick = function() { loadReview(true); };
    loadReview(false);
  };

  window.toggleManageMode = function() {
    sessionManageMode = !sessionManageMode;
    var btn = document.getElementById('manageToggle');
    if (btn) btn.textContent = sessionManageMode ? 'Done' : 'Manage';
    loadSessionList();
  };

  window.updateBulkBar = function() {
    var bar = document.getElementById('sessionBulkBar');
    if (!bar) return;
    if (!sessionManageMode) { bar.style.display = 'none'; return; }

    var checked = document.querySelectorAll('.session-select-cb:checked');
    if (checked.length === 0) {
      bar.style.display = 'none';
      return;
    }
    bar.style.display = 'flex';
    bar.innerHTML = '<span>' + checked.length + ' selected</span>' +
      '<button class="btn btn-ghost btn-sm" onclick="selectAllSessions()">Select All</button>' +
      '<button class="btn btn-sm" style="background:var(--gb-red);color:#fff;border:none;margin-left:auto" onclick="deleteSelectedSessions()">Delete Selected</button>';
  };

  window.selectAllSessions = function() {
    var cbs = document.querySelectorAll('.session-select-cb');
    var allChecked = Array.from(cbs).every(function(cb) { return cb.checked; });
    cbs.forEach(function(cb) { cb.checked = !allChecked; });
    window.updateBulkBar();
  };

  // Inline confirmation (WKWebView blocks confirm()/alert())
  function showConfirmBar(message, onConfirm) {
    var bar = document.getElementById('sessionBulkBar');
    if (!bar) return;
    bar.style.display = 'flex';
    bar.className = 'session-confirm-bar';
    bar.innerHTML = '<span style="flex:1">' + escapeHtml(message) + '</span>' +
      '<button class="btn btn-ghost btn-sm" id="confirmCancel">Cancel</button>' +
      '<button class="btn btn-sm" style="background:var(--gb-red);color:#fff;border:none" id="confirmYes">Delete</button>';
    document.getElementById('confirmCancel').onclick = function() {
      bar.className = 'session-bulk-bar';
      window.updateBulkBar();
    };
    document.getElementById('confirmYes').onclick = function() {
      bar.className = 'session-bulk-bar';
      onConfirm();
    };
  }

  window.deleteSession = function(id, title) {
    showConfirmBar('Delete "' + title + '"?', function() {
      fetch('/sessions/' + id, { method: 'DELETE' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
          if (data.success) {
            var item = document.querySelector('[data-session-id="' + id + '"]');
            if (item) item.remove();
            var remaining = document.querySelectorAll('.session-item');
            if (remaining.length === 0) {
              var el = document.getElementById('sessionListItems');
              if (el) el.innerHTML = '<p style="color:var(--gb-overlay2);text-align:center;padding:20px">No sessions found.</p>';
              var manageBtn = document.getElementById('manageToggle');
              if (manageBtn) manageBtn.style.display = 'none';
            }
            window.updateBulkBar();
          }
        });
    });
  };

  window.deleteSelectedSessions = function() {
    var checked = document.querySelectorAll('.session-select-cb:checked');
    var ids = Array.from(checked).map(function(cb) { return cb.dataset.id; });
    if (ids.length === 0) return;

    showConfirmBar('Delete ' + ids.length + ' session(s)? This cannot be undone.', function() {
      fetch('/sessions/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ids }),
      }).then(function(r) { return r.json(); })
        .then(function(data) {
          if (data.deleted && data.deleted.length > 0) {
            loadSessionList();
          }
        });
    });
  };

  // ─── Pause / Resume ───────────────────────────────────────
  // The server owns it (session/pause.ts); this page shows it and asks.
  // Names carry a pause prefix: one script scope (gotcha #24).
  var pauseState = { paused: false, pausedAt: null, pausedMs: 0, at: 0 };
  function pausePausedMs() {
    // pausedMs was true when the message arrived; an open pause keeps growing.
    if (!pauseState) return 0; // updateUI can run before this block does
    return pauseState.pausedMs + (pauseState.paused ? Date.now() - pauseState.at : 0);
  }
  function pauseOnState(msg) {
    pauseState = { paused: !!msg.paused, pausedAt: msg.pausedAt || null, pausedMs: msg.pausedMs || 0, at: Date.now() };
    if (msg.marker) addSegment({ id: msg.marker.id, text: msg.marker.text, label: msg.marker.label, source: 'system', timestamp: msg.marker.timestamp, wordCount: 0 });
    pauseRender();
  }
  function pauseReset() {
    pauseState = { paused: false, pausedAt: null, pausedMs: 0, at: 0 };
    pauseRender();
  }
  function pauseRender() {
    if (!pauseState) return;
    var live = (sessionState === 'live' || sessionState === 'degraded') && !isReplay;
    var paused = live && pauseState.paused;
    var btn = document.getElementById('pauseBtn');
    if (btn) {
      btn.style.display = live ? '' : 'none';
      btn.textContent = paused ? 'Resume' : 'Pause';
      btn.dataset.pauseAct = paused ? 'resume' : 'pause';
      btn.title = paused ? 'Resume recording' : 'Pause: nothing is recorded or sent until you resume';
    }
    var banner = document.getElementById('pauseBanner');
    if (banner) banner.hidden = !paused;
    var since = document.getElementById('pauseSince');
    if (since) since.textContent = paused && pauseState.pausedAt ? 'Paused for ' + formatDuration(Date.now() - pauseState.pausedAt) + '.' : '';
    var ind = document.getElementById('audioIndicator');
    if (ind) ind.classList.toggle('paused', paused);
    var label = document.getElementById('audioLabel');
    if (label) label.textContent = paused ? 'PAUSED' : 'REC';
  }
  document.addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-pause-act]') : null;
    if (!btn) return;
    var act = btn.dataset.pauseAct;
    if (act === 'toggle') act = pauseState.paused ? 'resume' : 'pause';
    if (!wsSend({ type: act === 'resume' ? 'session.resume' : 'session.pause' })) {
      showToast('Not connected — could not ' + act + ' the meeting. Try again in a moment.', { error: true });
    }
  });

  // ─── Capture health banner ────────────────────────────────
  // The server's own watchdog (capture/track-watch.ts) says a track is not
  // arriving. Only the mic gets a banner: it is the side nothing else reports.
  function capShowHealth(h) {
    var banner = document.getElementById('capBanner');
    var text = document.getElementById('capBannerText');
    if (!banner || !text) return;
    var mic = h && h.mic;
    if (mic === 'stalled' || mic === 'silent') {
      text.textContent = mic === 'stalled'
        ? 'Your mic is not reaching Meeting Copilot. Your side of the meeting is not being heard.'
        : 'Your mic is sending pure silence (muted or wedged). Your side of the meeting is not being heard.';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }
  document.addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-cap-act="restart-mic"]') : null;
    if (!btn) return;
    if (wsSend({ type: 'capture.restartMic' })) {
      btn.textContent = 'Restarting…';
      setTimeout(function() { btn.textContent = 'Restart mic'; }, 4000);
    }
  });

  // ─── WebSocket ────────────────────────────────────────────
  var wsRetries = 0;
  var maxRetries = 20;

  // Returns true only when the message was actually handed to an OPEN socket —
  // callers use this to give honest feedback instead of pretending it sent.
  function wsSend(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(msg));
        return true;
      } catch (e) {
        console.warn('[WS] Send failed:', msg.type, e);
        return false;
      }
    }
    console.warn('[WS] Not connected, cannot send:', msg.type);
    // Try reconnecting
    if (!ws || ws.readyState === WebSocket.CLOSED) connectWS();
    return false;
  }

  // Fetch the server's current action set and (re)render — renderAction is
  // idempotent by id, so this is safe on initial load AND on WS reconnect
  // (cards suggested while the socket was down would otherwise be lost).
  function refreshActions(forSession) {
    fetch('/present/actions')
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (openingReview || sessionId !== forSession) return;
        if (data.actions && data.actions.length > 0) {
          data.actions.forEach(renderAction);
        }
      })
      .catch(function() {});
  }

  if (window.cxDuo) document.addEventListener('visibilitychange', function() {
    if (!document.hidden) { wsRetries = 0; connectWS(); }
  });

  function connectWS() {
    if (isReplay) return;
    if (window.cxDuo && ws && ws.readyState < 2) return;

    var port = window.location.port || '17890';
    ws = new WebSocket(window.cxDuo ? window.cxDuo.socket : 'ws://localhost:' + port);

    // The first socket message is the authoritative snapshot. Starting a
    // separate health request can restore a stale meeting during navigation.
    var initialSnapshot = true;
    function resumeDashboard(snapshot) {
      wsRetries = 0;
      if (snapshot.state === 'archived' && snapshot.sessionId && !endedSummaryShown(snapshot.sessionId)
          && !followUp.hasUnsavedChanges()) return;
      statusDot.className = 'status-dot connected';
      if (window.refreshVaultLook) window.refreshVaultLook();
      mcPubLoad();
      if (chatLoadedFor) chatLoad(chatLoadedFor);
      refreshStartButton();
      var connMsg = idleOverlay.querySelector('p[style*="red"]');
      if (connMsg) connMsg.remove();
      if (!['live','degraded','ending'].includes(snapshot.state)) return;
      if (sessionId && sessionId !== snapshot.sessionId) {
        // Reconnecting to an entirely different call. Never merge the
        // previous transcript or saved ideas into the new snapshot.
        window.newMeeting();
      }
      refreshActions(snapshot.sessionId);
      fetch('/transcript').then(function(r) { return r.json(); }).then(function(t) {
        if (openingReview || snapshot.sessionId !== sessionId || !t.segments?.length) return;
        // The transcript can receive another update while the snapshot loads.
        // addSegment updates rows by id. Retain anything already on screen.
        var existing = segments.slice();
        transcriptFeed.innerHTML = '';
        segments = [];
        segById.clear();
        totalWords = 0; micWords = 0; meetingWords = 0;
        t.segments.forEach(function(seg) { addSegment(seg); });
        existing.forEach(function(seg) { if (seg.id && !segById.has(seg.id)) addSegment(seg); });
        setTimeout(function() { transcriptFeed.scrollTop = 0; }, 100);
      }).catch(function() {});
    }

    ws.onclose = function() {
      statusDot.className = 'status-dot disconnected';
      if (wsRetries < maxRetries) {
        wsRetries++;
        var delay = Math.min(1000 * Math.pow(1.5, wsRetries), 30000);
        setTimeout(connectWS, delay);
      }
    };

    ws.onerror = function() {};

    ws.onmessage = function(evt) {
      var msg;
      try { msg = JSON.parse(evt.data); } catch { return; }

      switch (msg.type) {
        case 'capture.health':
          capShowHealth(msg);
          break;
        case 'session.paused':
          pauseOnState(msg);
          break;
        case 'call.dialing':
          // cxventures.io/call dialed a business: the divider between calls.
          if (msg.marker) addSegment({ id: msg.marker.id, text: msg.marker.text, label: msg.marker.label, source: 'system', timestamp: msg.marker.timestamp, wordCount: 0 });
          break;
        case 'chat.message':
        case 'chat.delta':
          chatOnSocket(msg);
          if (msg.message?.drafts) followUp.refresh();
          break;
        case 'session.state':
          receivedSessionState = true;
          if (initialSnapshot) { initialSnapshot = false; resumeDashboard(msg); }
          if (msg.state !== 'live' && msg.state !== 'degraded') capShowHealth({ mic: 'ok', meeting: 'ok' });
          // Back from the post-meeting summary: the server still says archived
          // for the meeting just reviewed. Treat it as idle so the setup form
          // shows (and a later reconnect can't wipe a half-filled form).
          if (msg.state === 'archived' && msg.sessionId && endedSummaryShown(msg.sessionId)) {
            if (sessionState !== 'idle') window.newMeeting();
            else if (!document.getElementById('startTitle')) updateUI();
            break;
          }
          if (msg.sessionId && sessionId && msg.sessionId !== sessionId) { resetIntelWarn(); pauseReset(); }
          if (msg.state !== 'live' && msg.state !== 'degraded') pauseReset();
          sessionState = msg.state;
          sessionId = msg.sessionId || sessionId;
          // Adopt the server's authoritative start time whenever it sends one.
          if (typeof msg.startedAt === 'number' && msg.startedAt > 0) {
            sessionStartTime = msg.startedAt;
          }
          // Manage the wrap-up watchdog: arm it on 'ending', disarm on any
          // terminal/other state so it can't fire after the session resolves.
          if (msg.state === 'ending') {
            if (!followUp.hasUnsavedChanges() && mainCol.classList.contains('ev-on')) evSelect('meeting');
            endingMessage = msg.message || 'Wrapping up…';
            armEndingWatchdog();
          } else {
            endingMessage = '';
            disarmEndingWatchdog();
          }
          if (msg.state === 'live' && !sessionStartTime) {
            // Fallback for old servers that don't send startedAt.
            sessionStartTime = Date.now();
          }
          if (msg.state === 'live') {
            startTimer();
            // A reload mid-meeting. On Start the prep is still to be sent, and
            // its evidence.tabs broadcast brings the tabs instead.
            if (msg.sessionId && msg.sessionId !== evSessionId && !pendingPrep) loadEvidence(msg.sessionId);
            if (pendingGoals) {
              wsSend({ type: 'meeting.goals', goals: pendingGoals });
              pendingGoals = '';
            }
            if (pendingEndsAt) {
              wsSend({ type: 'meeting.schedule', endsAt: pendingEndsAt });
              pendingEndsAt = null;
            }
            if (pendingPrep) {
              wsSend(Object.assign({ type: 'meeting.prep' }, pendingPrep));
              pendingPrep = null;
            }
          } else if (msg.state === 'archived') {
            // Session just ended — keep transcript visible so the user can
            // review what was said. Only stop the running clock. Agenda
            // tracking is live-only; clear the panel so stale coverage
            // doesn't sit in the TOC after the meeting ends.
            stopTimer();
            clearAgenda();
            if (openEndedSummary(sessionId)) { sessionState = 'idle'; break; }
          } else if (msg.state === 'idle') {
            // Hard reset for a new meeting (user clicked "New Meeting").
            stopTimer();
            clearEvidence();
            sessionStartTime = null;
            totalWords = 0; micWords = 0; meetingWords = 0;
            segments = [];
            segById.clear();
            transcriptFeed.innerHTML = '';
            segCountEl.textContent = '0';
            clearAgenda();
            resultsEl.innerHTML = '';
            optimisticCards.forEach(function(entry) { clearTimeout(entry.timer); });
            optimisticCards.clear();
            suggestions.reset();
            actionCards.clear();
            factFlagCards.clear();
            autoScroll = true;
            unseenSegments = 0;
            updateNewSegPill();
            showAllSegments = false;
            window.dismissCoach();
            window.clearCoachHistory();
            window.clearPulse();
          }
          updateUI();
          break;

        case 'transcript.update':
          if (msg.segment) { addSegment(msg.segment); followUp.refresh(); }
          flashAudioIndicator();
          break;

        case 'action.suggested':
          if (msg.action) {
            // Announce genuinely-new suggestions to screen readers (streaming
            // updates re-fire this message with the same id — announce once).
            if (msg.action.attention?.level === 'urgent' && !msg.action.streaming && !msg.action.pendingApproval && msg.action.state === 'suggested' && !announcedSuggestions.has(msg.action.id)) {
              announcedSuggestions.add(msg.action.id);
              var srEl = document.getElementById('srAnnouncer');
              if (srEl) srEl.textContent = 'New suggestion: ' + (msg.action.title || msg.action.type);
            }
            var sa = {
              id: msg.action.id,
              type: msg.action.type,
              title: msg.action.title,
              description: msg.action.description,
              attention: msg.action.attention,
              triggerQuote: msg.action.streaming && msg.action.attention ? '' : msg.action.triggerQuote,
              estimatedDurationSec: msg.action.estimatedDurationSec,
              state: msg.action.state || 'suggested',
              completedAt: null,
              result: null,
              streaming: msg.action.streaming,
              paramsReady: msg.action.paramsReady,
              pendingApproval: msg.action.pendingApproval,
            };
            // While streaming, grow the existing card in place (stable Approve
            // button); for a new card or the final settle, do a full render.
            if (sa.streaming && actionCards.get(sa.id) && actionCards.get(sa.id).dataset.attention === sa.attention?.level) updateStreamingCardInPlace(sa);
            else renderAction(sa);
          }
          break;

        case 'intelligence.status':
          setIntelPhase(msg.phase);
          break;

        case 'feature.state':
          if (msg.features) {
            featureState = msg.features;
            renderCoachHead();
          }
          break;

        case 'factcheck.flag':
          if (msg.flag) renderFactFlag(msg.flag);
          break;

        case 'coach.suggestion':
          if (msg.suggestion) renderCoachSuggestion(msg.suggestion);
          break;

        case 'coach.partial':
          renderCoachPartial(msg);
          break;

        case 'coach.history':
          setCoachHistory(msg.suggestions);
          break;

        case 'pulse.update':
          onPulse(msg.pulse);
          followUp.refresh();
          break;

        case 'pulse.history':
          setPulseHistory(msg.pulses);
          break;

        case 'pulse.running':
          if (!ASKED_TRIGGERS[msg.trigger]) { autoPulseRunning = true; renderCoachHead(); }
          break;

        case 'pulse.failed':
          // An asked read's failure arrives as ask.state, with a toast.
          if (!ASKED_TRIGGERS[msg.trigger]) { autoPulseRunning = false; renderCoachHead(); }
          break;

        case 'ask.state':
          followUp.preview(msg);
          if (msg.phase === 'started') {
            if (msg.kind === 'suggest') coachStreamDismissed = false;
            setAskBusy(msg.kind, true);
          } else {
            // An answer that streamed in but then failed its checks, or came back empty.
            if (msg.kind === 'suggest' && askedCoachCard && askedCoachCard.streaming) {
              askedCoachCard = null;
              renderCoachStrips();
            }
            setAskBusy(msg.kind, false);
            if (msg.phase === 'failed') showToast((msg.title || 'The coach') + (msg.body ? ': ' + msg.body : ''), { error: true });
            else if (msg.empty) showToast(msg.body || 'Nothing worth saying right now.');
          }
          break;

        case 'intelligence.error':
          noteIntelError(msg);
          break;

        case 'action.status':
          // Server echoed a state change — the optimistic click (if any) is
          // reconciled; renderAction below repaints the card authoritatively.
          clearOptimistic(msg.actionId);
          if (msg.state === 'expired' || msg.state === 'cancelled') {
            stageClearSuggestion(msg.actionId);
            // Server expired it — a pending local dismissal is now moot.
            var pendingExpired = pendingDismissals.get(msg.actionId);
            if (pendingExpired) {
              clearTimeout(pendingExpired.timer);
              pendingDismissals.delete(msg.actionId);
            }
            var expiredCard = actionCards.get(msg.actionId);
            if (expiredCard) {
              expiredCard.classList.add('fade-out');
              setTimeout(function () {
                expiredCard.remove();
                actionCards.delete(msg.actionId);
                rebuildToc();
              }, 350); // match the CSS transition
            }
            break;
          }
          // 'suggested' (incl. streaming + pre-approval) updates arrive via
          // action.suggested, which preserves the growing card text. Skip here
          // so this DOM-derived re-render doesn't wipe the streamed description.
          if (msg.state === 'suggested') break;
          var existing = actionCards.get(msg.actionId);
          if (existing) {
            // Re-render with updated state
            renderAction({
              id: msg.actionId,
              type: existing.querySelector('.card-type') ? existing.querySelector('.card-type').textContent : '',
              title: existing.querySelector('.card-title') ? existing.querySelector('.card-title').textContent : '',
              description: '',
              state: msg.state,
              result: msg.result || null,
              completedAt: msg.state === 'completed' || msg.state === 'failed' ? new Date().toISOString() : null,
            });
          }
          break;

        case 'evidence.tabs':
          setEvidence(msg.tabs, sessionId);
          break;

        case 'publish.state':
          mcPubOnState(msg);
          break;

        case 'agenda.status':
          if (msg.status) renderAgendaStatus(msg.status);
          break;

        case 'action.stream':
          var streamCard = actionCards.get(msg.actionId);
          if (streamCard) {
            var streamText = streamCard.querySelector('.streaming-text');
            if (streamText) {
              // Hide the "Running..." placeholder on the first delta.
              var placeholder = streamCard.querySelector('.streaming-placeholder');
              if (placeholder && !streamText._md) placeholder.style.display = 'none';
              // Accumulate raw markdown on the element; render it formatted,
              // throttled to one paint per frame (the box stays fixed-height +
              // scrollable, following the stream unless the user scrolls up).
              streamText._md = (streamText._md || '') + msg.delta;
              streamPending.add(streamText);
              scheduleStreamRender();
            }
          }
          break;
      }
    };
  }

  // The stream is global. Only accept updates to cards this replay
  // already loaded from its own meeting (e.g. delayed deeper research).
  function connectSSE() {
    var source = new EventSource('/present/events');
    function updateKnown(e) {
      var action = JSON.parse(e.data);
      if (actionCards.has(action.id)) renderAction(action);
    }
    source.addEventListener('action.completed', updateKnown);
    source.addEventListener('action.running', updateKnown);
    source.onopen = function() { statusDot.className = 'status-dot connected'; };
    source.onerror = function() { statusDot.className = 'status-dot disconnected'; };
  }

  // ─── Init ─────────────────────────────────────────────────
  if (isReplay) {
    // Replay mode: load from stored session
    sessionState = 'archived';
    statePill.className = 'state-pill archived';
    statePill.textContent = 'Replay';
    startStopBtn.style.display = 'none';

    followUp.sync(replaySessionId, params.get('ended') === '1');
    loadEvidence(replaySessionId);

    // Load actions
    fetch('/present/actions?session=' + encodeURIComponent(replaySessionId))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (data.actions && data.actions.length > 0) {
          data.actions.forEach(renderAction);
          if (params.get('ended') === '1') mainCol.scrollTop = 0;
          mcPubLoad();
        }
        headerTitle.innerHTML = '<span style="cursor:pointer;color:var(--gb-blue);margin-right:8px" onclick="window.location.href=\'/present\'">&larr; Back</span> Session Replay';
      });

    // The last meeting pulse — for a just-ended call, the close-out list.
    fetch('/present/pulse?session=' + encodeURIComponent(replaySessionId))
      .then(function(r) { return r.ok ? r.json() : { pulses: [] }; })
      .then(function(data) {
        var pulses = data.pulses || [];
        setPulseHistory(pulses);
        if (pulses.length) setPulse(pulses[pulses.length - 1]);
      })
      .catch(function() { /* replay still works without it */ });

    // Coach cards — open in replay, where reading them back is the point.
    fetch('/present/coach?session=' + encodeURIComponent(replaySessionId))
      .then(function(r) { return r.ok ? r.json() : { suggestions: [] }; })
      .then(function(data) { setCoachHistory(data.suggestions || [], true); })
      .catch(function() { /* replay still works without it */ });

    // Load transcript
    fetch('/present/transcript?session=' + encodeURIComponent(replaySessionId))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (data.segments) {
          sessionStartTime = data.startedAt || (data.segments.length > 0 ? data.segments[0].timestamp : null);
          data.segments.forEach(function(seg) { addSegment(seg); });
          // Scroll transcript to bottom for replay (delay for DOM render)
          setTimeout(function() { transcriptFeed.scrollTop = transcriptFeed.scrollHeight; if (params.get('segment')) jumpToTurn(params.get('segment')); }, 100);
          sessionTimerEl.textContent = segments.length > 0 ? formatDuration(
            (segments[segments.length-1].timestamp || 0) - (sessionStartTime || 0)
          ) : '';
        }
      });

    layout.className = 'layout three-col';
    statsBar.className = 'stats-bar visible';
    connectSSE();
  } else {
    // Live mode
    updateUI();
    connectWS();

  }
})();
