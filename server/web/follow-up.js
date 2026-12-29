// Private, local workspace. The only way to share a reference with the model
// is to attach it explicitly and send a chat turn.
window.createFollowUp = function createFollowUp({ jump, attach, draft, toast }) {
  const root = document.getElementById('followUp');
  const bar = root.querySelector('.fu-bar');
  const panel = root.querySelector('.fu-panel');
  const answers = document.querySelector('#coachDock .fu-preview');
  const labels = { commitment: 'Commitments', decision: 'Decisions', question: 'Questions to check' };
  let key,
    board,
    tab,
    refs,
    editing,
    showHidden,
    email,
    timer,
    sequence = 0;
  let accounts,
    fillAccount,
    busy,
    notice,
    question,
    emailDirty = false;
  let gapsOnly = false,
    source = '';
  // Static strokes only. Titles, excerpts and recipient data use textContent.
  const paths = {
    items: 'M3 6l2 2 4-5M12 6h9M3 13l2 2 4-5M12 13h9M4 20h3m5 0h9',
    history: 'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l4 2',
    email: 'M3 4h18v16H3zM3 5l9 8 9-8M3 19l6-8m12 8-6-8',
    commitment: 'M20 12v8H4V4h12M9 11l3 3 9-10',
    decision: 'M12 2l10 10-10 10L2 12zM8 12l3 3 5-6',
    question: 'M4 3h16v15h-9l-6 4v-4H4zM9 8a3 3 0 1 1 4 3l-1 1m0 3h.01',
    owner: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 6 0 0 1 16 0',
    due: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4',
    time: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-8v6',
    refresh: 'M21 3v6h-6M3 21v-6h6M4 9a9 9 0 0 1 17 0M3 15a9 9 0 0 0 17 0',
    link: 'M9 14l6-6M9 8l4-4a5 5 0 0 1 7 7l-4 4M15 16l-4 4a5 5 0 0 1-7-7l4-4',
    clip: 'M20 11l-9 9a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
    CXNotes: 'M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3',
    Onyx: 'M3 8l5-5h8l5 5-9 13zM3 8h18M9 8l3 13 3-13',
  };
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    const alias = { CXMail: 'email', CXMeetings: 'time', CXTasks: 'commitment' };
    path.setAttribute('d', paths[alias[name] || name] || paths.history);
    svg.append(path);
    return svg;
  }
  const seen = new Set();
  function el(tag, text, cls) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function button(text, fn, cls) {
    const b = el('button', text, cls);
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
      } catch {
        toast('Could not finish that. Check the connection and try again.', { error: true });
      } finally {
        b.disabled = false;
      }
    };
    return b;
  }
  async function request(op, data) {
    const session = key;
    const res = await fetch(
      '/present/follow-up/' + op + '?session=' + encodeURIComponent(session),
      data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {},
    );
    if (!res.ok) {
      const error = new Error('Request failed');
      error.status = res.status;
      error.publicMessage = (await res.json().catch(() => ({}))).error;
      throw error;
    }
    const value = res.status === 204 ? null : await res.json();
    if (key !== session) throw new Error('Meeting changed');
    return value;
  }
  function log(verb, surface = 'follow-up', id) {
    if (key) request('event', { verb, surface, id }).catch(() => {});
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting || document.hidden || !e.target.isConnected || !key) continue;
        const id = e.target.id.slice(7),
          surface = e.target.dataset.attention || 'result';
        const token = surface + ':' + id;
        if (!seen.has(token)) {
          seen.add(token);
          log('seen', surface, id);
        }
        observer.unobserve(e.target);
      }
    },
    { threshold: 0.1 },
  );
  function watch(card, action) {
    if (action.streaming) return;
    observer.observe(card);
  }
  function stamp(at) {
    const secs = Math.max(0, Math.floor((at - board.meeting.startedAt) / 1000));
    return Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
  }
  function open(name) {
    if (tab === 'email' && !busy) notice = '';
    if (tab === 'email' && !emailDirty && !busy) email = null;
    tab = name;
    editing = null;
    if (name) log(name === 'history' ? 'history' : 'open');
    paint();
    if (name === 'history' && !refs) loadHistory();
  }
  async function loadHistory() {
    const session = key;
    try {
      refs = (await request('history', {})).refs;
    } catch {
      if (key === session) refs = false;
    }
    if (key === session && tab === 'history') paint();
  }
  async function save(item, fields) {
    const { id, text, kind, owner, due, resolved, hidden } = item;
    const updated = await request(item.pin ? 'pin' : 'edit', {
      id,
      text,
      kind,
      owner,
      due,
      resolved,
      hidden,
      ...fields,
      changed: Object.keys(fields).filter((name) => item[name] !== fields[name]),
      ...item.pin,
    });
    sequence++;
    board = updated;
    refs = null;
    editing = null;
    if (fields.resolved) log('resolve');
    paint();
  }
  function editor(item) {
    const box = el('div', null, 'fu-edit');
    const fields = {};
    for (const [name, label, limit] of [
      ['kind', 'Type'],
      ['text', 'Description', 500],
      ['owner', 'Owner', 80],
      ['due', 'Due', 80],
    ]) {
      const control = el(name === 'kind' ? 'select' : name === 'text' ? 'textarea' : 'input');
      if (name === 'kind') for (const v of Object.keys(labels)) control.add(new Option(labels[v], v));
      else control.maxLength = limit;
      if (name === 'due') {
        control.placeholder = 'YYYY-MM-DD for a task date';
        control.title = 'Use YYYY-MM-DD for a calendar date. Relative dates stay in the task notes.';
      }
      control.value = item[name];
      const wrapper = el('label', label);
      wrapper.append(control);
      box.append(wrapper);
      fields[name] = control;
    }
    box.append(
      button(
        'Save',
        () => {
          if (!fields.text.value.trim()) return fields.text.focus();
          return save(item, Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value.trim()])));
        },
        'fu-primary',
      ),
      button('Cancel', () => {
        editing = null;
        paint();
      }),
    );
    return box;
  }
  function row(item) {
    if (editing === item.id) return editor(item);
    const node = el('article', null, 'fu-row');
    const h = el('div', null, 'fu-line');
    const done = button(item.resolved ? '✓' : '', () => save(item, { resolved: !item.resolved }), 'fu-check');
    done.setAttribute('aria-label', item.resolved ? 'Reopen' : 'Mark resolved');
    done.setAttribute('aria-pressed', String(item.resolved));
    h.append(done, el('strong', item.text));
    node.append(h);
    const meta = el('div', null, 'fu-meta');
    if (item.kind === 'commitment') {
      meta.append(
        el('span', item.owner || 'Needs owner', item.owner ? '' : 'fu-gap'),
        el('span', item.due || 'Needs date', item.due ? '' : 'fu-gap'),
      );
    }
    if (item.kind === 'commitment') {
      meta.children[0].prepend(icon('owner'));
      meta.children[1].prepend(icon('due'));
    }
    const proof = el('div', null, 'fu-proof');
    proof.hidden = true;
    const last = item.evidence.at(-1);
    meta.append(
      button(
        stamp(last.at),
        () => {
          proof.hidden = !proof.hidden;
          time.setAttribute('aria-expanded', String(!proof.hidden));
          if (!proof.hidden) {
            jump(last.id);
            log('source');
          }
        },
        'fu-time',
      ),
    );
    const time = meta.querySelector('.fu-time');
    time.prepend(icon('time'));
    time.setAttribute('aria-expanded', 'false');
    time.title = 'View transcript evidence';
    for (const e of item.evidence) {
      const q = el('div');
      q.append(
        button(stamp(e.at), () => jump(e.id)),
        document.createTextNode(' “' + e.quote + '”'),
      );
      proof.append(q);
    }
    if (item.hidden) meta.append(button('Restore', () => save(item, { hidden: false })));
    else {
      meta.append(
        button('Edit', () => {
          editing = item.id;
          paint();
          panel.querySelector('textarea')?.focus();
        }),
        button('Hide', () => save(item, { hidden: true })),
      );
      if (item.kind === 'commitment' && !item.resolved) {
        const title = item.draft?.ref || (item.draft ? 'View draft' : '+ Draft task');
        meta.append(
          button(
            title,
            async () => {
              const data = await request('draft', { id: item.id });
              draft(data);
              log('draft');
              await load();
            },
            'fu-task',
          ),
        );
      }
    }
    node.append(meta, proof);
    return node;
  }
  function heading(name, title, subtitle, action) {
    const head = el('header', null, 'fu-heading');
    const copy = el('div');
    copy.append(el('h2', title), el('p', subtitle));
    head.append(icon(name), copy);
    if (action) head.append(action);
    panel.append(head);
  }
  function tracker() {
    const all = board.items;
    const active = all.filter((i) => !i.hidden && !i.resolved);
    const done = all.filter((i) => !i.hidden && i.resolved).length;
    const gaps = active.filter((i) => i.kind === 'commitment' && (!i.owner || !i.due));
    if (!gaps.length) gapsOnly = false;
    const progress = el('div', null, 'fu-progress');
    const meter = el('progress');
    meter.max = Math.max(1, done + active.length);
    meter.value = done;
    meter.setAttribute('aria-label', 'Resolved items');
    const tally = el('div');
    tally.append(
      el('strong', String(done)),
      document.createTextNode(' / ' + (active.length + done) + ' resolved'),
    );
    progress.append(tally, meter);
    heading(
      'items',
      board.meeting.state === 'ended' ? 'Review before you follow up' : 'Meeting follow-up',
      'Select a timestamp to check the original wording.',
      active.length + done ? progress : null,
    );
    if (editing?.pin) panel.append(editor(editing));
    const grid = el('div', null, 'fu-board');
    const aside = el('div', null, 'fu-aside');
    for (const kind of Object.keys(labels)) {
      const group = active.filter((i) => i.kind === kind);
      if (!group.length) continue;
      const section = el('section', null, 'fu-section fu-' + kind);
      const title = el('h3', labels[kind]);
      title.prepend(icon(kind));
      title.append(el('span', String(group.length)));
      if (kind === 'commitment' && gaps.length) {
        const filter = button(
          gapsOnly ? 'Show all' : gaps.length + ' to check',
          () => {
            gapsOnly = !gapsOnly;
            paint();
          },
          'fu-filter-gap',
        );
        filter.setAttribute('aria-pressed', String(gapsOnly));
        title.append(filter);
      }
      section.append(title);
      for (const item of kind === 'commitment' && gapsOnly ? gaps : group) section.append(row(item));
      (kind === 'commitment' ? grid : aside).append(section);
    }
    if (aside.childElementCount) grid.append(aside);
    panel.append(grid);
    if (!active.length)
      panel.append(
        el('p', 'No open items. Highlight a transcript passage and choose Track to add one.', 'fu-empty'),
      );
    const others = all.filter((i) => i.hidden || i.resolved);
    if (others.length) {
      const toggle = button(
        (showHidden ? 'Hide' : 'Show') + ' resolved and hidden · ' + others.length,
        () => {
          showHidden = !showHidden;
          paint();
        },
        'fu-archive',
      );
      toggle.setAttribute('aria-expanded', String(!!showHidden));
      panel.append(toggle);
      if (showHidden) for (const item of others) panel.append(row(item));
    }
  }

  function historyView() {
    const refreshButton = button('Refresh sources', () => {
      refs = null;
      source = '';
      open('history');
    });
    refreshButton.prepend(icon('refresh'));
    heading(
      'history',
      'Previous conversations',
      'Local records only. Attach an excerpt to include it in chat.',
      refreshButton,
    );
    if (refs == null) {
      refreshButton.disabled = true;
      return panel.append(el('p', 'Checking local records…', 'fu-empty'));
    }
    if (!refs?.length)
      return panel.append(
        el(
          'p',
          refs ? 'No confident matches. Try full attendee names.' : 'Could not read local history.',
          'fu-empty',
        ),
      );

    const sources = [...new Set(refs.map((r) => r.source))];
    if (!sources.includes(source)) source = '';
    if (sources.length > 1) {
      const filters = el('div', null, 'fu-sources');
      for (const name of ['', ...sources]) {
        const count = name ? refs.filter((r) => r.source === name).length : refs.length;
        const filter = button(name || 'All', () => {
          source = name;
          paint();
          panel.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
        });
        filter.append(el('span', String(count)));
        filter.setAttribute('aria-pressed', String(source === name));
        filters.append(filter);
      }
      panel.append(filters);
    }
    const visible = refs.filter((r) => !source || r.source === source);
    const topics = new Set(visible.filter((r) => r.source === 'CXNotes' && r.topic).map((r) => r.topic));
    for (const topic of topics) {
      const calls = visible.filter((r) => r.topic === topic && r.source === 'CXNotes');
      if (calls.length < 2) continue;
      const group = el('article', null, 'fu-row fu-pattern');
      const label = el('h3', 'Related wording in ' + calls.length + ' prior calls');
      label.prepend(icon('link'));
      group.append(label, el('strong', topic));
      for (const r of calls) {
        group.append(
          button(r.detail + ' ↘', () => {
            const node = panel.querySelector('[data-ref="' + refs.indexOf(r) + '"]');
            node.querySelector('details').open = true;
            node.scrollIntoView({ block: 'center' });
            node.querySelector('summary').focus({ preventScroll: true });
          }),
        );
      }
      panel.append(group);
    }
    const stream = el('div', null, 'fu-stream');
    panel.append(stream);
    for (const ref of visible) {
      const node = el('article', null, 'fu-row');
      node.dataset.ref = String(refs.indexOf(ref));
      node.dataset.source = ref.source;
      const title = el('h3', ref.source);
      title.prepend(icon(ref.source));
      title.append(el('span', ref.detail));
      node.append(title, el('strong', ref.title));
      if (ref.topic) node.append(el('p', 'Related now · ' + ref.topic, 'fu-related'));
      const proof = el('details');
      proof.append(el('summary', 'View source'), el('blockquote', ref.quote));
      proof.ontoggle = () => {
        if (proof.open) log('source', 'reference');
      };
      const add = button(
        'Attach to chat',
        () => {
          attach({ kind: 'quote', label: ref.source + ' · ' + ref.title, text: ref.detail + '\n' + ref.quote });
          log('attach', 'reference');
        },
        'fu-attach',
      );
      add.prepend(icon('clip'));
      node.append(proof, add);
      if (ref.link) {
        const a = el('a', 'Open original ↗');
        a.href = ref.link;
        a.target = '_blank';
        a.rel = 'noopener';
        node.append(a);
      }
      stream.append(node);
    }
  }
  function compose() {
    const lines = ['Hi everyone,', '', 'Thanks for your time. Here’s my understanding of where we landed.'];
    for (const kind of ['decision', 'commitment', 'question']) {
      const group = board.items.filter((i) => i.kind === kind && !i.hidden && !i.resolved);
      if (!group.length) continue;
      lines.push('', { decision: 'Decisions', commitment: 'Next steps', question: 'Still to confirm' }[kind]);
      for (const i of group) {
        const who = i.owner === 'You' ? 'I' : i.owner;
        const task =
          kind === 'commitment' && who
            ? who + ' will ' + i.text.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())
            : i.text;
        const due = i.due && (/^(by|on|before|after) /i.test(i.due) ? i.due : 'by ' + i.due);
        lines.push('• ' + (due ? task.replace(/\.$/, '') + ' ' + due : task));
      }
    }
    lines.push('', 'Please let me know if I missed anything.');
    return lines.join('\n');
  }
  function initialEmail() {
    return {
      account: '',
      to: '',
      subject: ('Follow-up' + (board.meeting.title ? ' · ' + board.meeting.title : ''))
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 240),
      ...board.envelope,
      text: board.email ?? compose(),
      receipt: board.mailReceipt,
      rev: board.emailRev,
    };
  }
  // Every save names this page and counts, so the server can tell a late one
  // from a newer one and never lets it land on edits made on the iPhone.
  const editorId = Math.random().toString(36).slice(2);
  let saves = 0;
  async function loadAccounts() {
    const session = key;
    try {
      accounts = (await request('mail-accounts', {})).accounts;
    } catch {
      if (key !== session) return;
      accounts = [];
    }
    // Never replace the editor while someone is typing.
    if (tab === 'email') fillAccount?.();
  }

  // The Mac app's web view never shows confirm(), so the page asks.
  function ask(text, yes, no) {
    return new Promise((answer) => {
      const pick = (choice) => {
        question = null;
        if (tab === 'email') paint();
        answer(choice);
      };
      question = { text, choices: [button(yes, () => pick(true)), button(no, () => pick(false))] };
      if (tab === 'email') paint();
    });
  }

  function emailView() {
    email ??= initialEmail();
    const receipt = email.receipt;
    const mail = el('div', null, 'fu-letter');
    const state = el('span', '', 'fu-status');
    state.setAttribute('role', 'status');
    heading('email', 'Follow-up email', 'Drafts only. Review and send in CXMail.', state);
    panel.append(mail);
    const from = el('select');
    const to = el('input');
    const subject = el('input');
    const area = el('textarea', null, 'fu-email');
    area.setAttribute('aria-label', 'Follow-up email');
    subject.placeholder = 'Add a subject';
    to.placeholder = 'Add addresses separated by commas, or leave blank';
    to.autocapitalize = 'none';
    to.spellcheck = false;
    for (const [control, label, field, limit] of [
      [from, 'From', 'account'],
      [to, 'To', 'to', 2000],
      [subject, 'Subject', 'subject', 240],
      [area, '', 'text', 16000],
    ]) {
      if (limit) control.maxLength = limit;
      control.value = email[field];
      control.oninput = () => {
        email[field] = control.value;
        emailDirty = true;
        notice = '';
        update();
      };
      if (label) {
        control.setAttribute('aria-label', label);
        const line = el('label', label, 'fu-field');
        line.append(control);
        mail.append(line);
      } else mail.append(area);
    }
    const message = el('p', null, 'fu-message');
    message.setAttribute('role', 'status');
    const tools = el('div', null, 'fu-tools');
    const copy = button('Copy email', async () => {
      try {
        await navigator.clipboard.writeText(area.value);
        log('copy');
        toast('Email copied');
      } catch {
        area.focus();
        area.select();
        toast('Press ⌘C to copy the selected email.');
      }
    });
    const rebuild = button('Rebuild from items', async () => {
      const session = key;
      if (
        area.value !== compose() &&
        !(await ask('Replace this draft with the current meeting items?', 'Replace it', 'Keep it'))
      )
        return;
      if (key !== session || !email) return;
      email.text = compose();
      emailDirty = true;
      notice = '';
      if (tab === 'email') paint();
    });
    const saveHere = button('Save locally', () => perform('email'));
    saveHere.title = 'Save only in this meeting';
    rebuild.prepend(icon('refresh'));
    const saveMail = button(
      receipt ? 'Update CXMail draft' : 'Create draft in CXMail',
      () => perform('mail-save'),
      'fu-primary',
    );
    saveMail.prepend(icon('email'));
    const openMail = button('Open in CXMail ↗', () => perform('mail-open'), 'fu-open');
    const retry = button('Reload accounts', async () => {
      await loadAccounts();
    });
    tools.append(rebuild, copy, saveHere, retry, saveMail, openMail);
    mail.append(tools);
    panel.append(message);
    if (question) {
      const choices = el('div', null, 'fu-tools');
      choices.append(...question.choices);
      panel.append(choices);
    }
    function update() {
      const linked = !!receipt;
      const ready = accounts?.some((a) => a.id === email.account);
      state.textContent = question
        ? 'Your choice'
        : busy
          ? busy === 'mail-open'
            ? 'Opening…'
            : 'Saving…'
          : emailDirty
            ? 'Unsaved changes'
            : linked && board.mailChanges
              ? 'Local edits'
              : linked
                ? 'Saved in CXMail'
                : board.email != null
                  ? 'Saved locally'
                  : 'Local draft';
      const held = !!busy || !!question;
      for (const field of [to, subject, area, saveHere, rebuild]) field.disabled = held;
      from.disabled = held || linked || !accounts?.length;
      state.dataset.linked = String(linked && !emailDirty && !board.mailChanges && !busy);
      saveMail.disabled = held || !ready || !email.subject.trim() || !email.text.trim();
      openMail.hidden = !linked;
      openMail.disabled = held;
      retry.hidden = !accounts || !!accounts.length;
      const saved = linked && !emailDirty && !board.mailChanges && !board.mailPending;
      saveMail.hidden = saved;
      openMail.className = saved ? 'fu-open fu-primary' : 'fu-open';
      message.textContent =
        question?.text ||
        notice ||
        (board.mailPending
          ? 'Previous save unconfirmed. Check Drafts in CXMail before retrying.'
          : !accounts
            ? 'Loading CXMail accounts…'
            : !accounts.length
              ? 'No active CXMail accounts available. You can still save in this meeting.'
              : linked
                ? 'Updates use the same draft. Changes saved in CXMail are protected.'
                : 'Only the fields above go to CXMail. No transcript or history is attached.');
    }
    async function perform(op) {
      if (busy || question) return;
      if (op === 'mail-open' && window.cxDuo && receipt) {
        if (!(await window.cxDuo.openDraft(receipt.id))) toast('Check Drafts in CXMail.');
        return;
      }
      const session = key;
      const checked = op === 'mail-save' && !!board.mailPending;
      if (
        checked &&
        !(await ask(
          'Check Drafts in CXMail first. If the last save succeeded, retrying could create a duplicate.',
          'Save again',
          'Cancel',
        ))
      )
        return;
      if (key !== session || !email) return;
      busy = op;
      notice = '';
      if (checked && tab === 'email') paint();
      else update();
      const { text, account, subject, to } = email;
      const fields = { account, subject, to };
      try {
        const result = await request(
          op,
          op === 'mail-open'
            ? {}
            : { text, ...fields, id: receipt?.id, uid: receipt?.uid, checked, rev: email.rev, by: editorId, seq: ++saves },
        );
        if (op === 'mail-open') return;
        sequence++;
        board.email = text;
        board.envelope = fields;
        email.rev = board.emailRev = result.rev;
        emailDirty = false;
        if (op === 'mail-save') {
          email.receipt = board.mailReceipt = result.receipt;
          board.mailPending = board.mailChanges = false;
          notice = 'Saved to CXMail Drafts. Nothing was sent.';
        } else {
          board.mailChanges = result?.mailChanges;
          notice = board.mailChanges ? 'Saved locally. Update the CXMail draft when ready.' : '';
          toast('Draft saved in this meeting');
        }
      } catch (err) {
        if (key !== session) return;
        if (err.status === 412) return void (await settle(session));
        notice = err.publicMessage || 'Connection lost. Check the draft before retrying.';
        if (op === 'mail-save' && (!err.status || err.status >= 500)) board.mailPending = true;
      } finally {
        if (key === session) {
          busy = null;
          if (tab === 'email') paint();
        }
      }
    }
    // Someone saved this email elsewhere since it was opened here.
    async function settle(session) {
      notice = 'This email was changed on another device. Try again.';
      const next = await request('board').catch(() => null);
      if (!next || key !== session) return;
      sequence++;
      board = next;
      const mine = await ask('This email was changed on another device.', 'Keep mine', 'Load the other one');
      if (key !== session) return;
      if (mine) {
        Object.assign(email, { rev: next.emailRev, receipt: next.mailReceipt });
        emailDirty = true;
      } else {
        email = null;
        emailDirty = false;
      }
      notice = mine ? 'Your version is still here. Save it to replace the other one.' : '';
    }
    fillAccount = () => {
      const selected = receipt?.account || email.account;
      from.replaceChildren(new Option(accounts ? 'Choose an account' : 'Loading accounts…', ''));
      for (const a of accounts || []) from.append(new Option(a.email, a.id));
      from.value = selected || (accounts?.length === 1 ? accounts[0].id : '');
      if (from.selectedIndex < 0) {
        from.options[0].text = 'Account unavailable';
        from.selectedIndex = 0;
      }
      if (from.value || !selected) email.account = from.value;
      update();
    };
    fillAccount();
    if (!accounts) loadAccounts();
  }
  function paint() {
    if (!key || !board) return;
    const active = board.items.filter((i) => !i.hidden && !i.resolved);
    bar.replaceChildren();
    const missing = active.filter((i) => i.kind === 'commitment' && (!i.owner || !i.due)).length;
    for (const [name, label] of [
      ['items', 'Follow-up · ' + active.length],
      ['history', 'History'],
      ['email', 'Email draft'],
    ]) {
      const b = button(label, () => open(tab === name ? null : name));
      b.prepend(icon(name));
      b.setAttribute('aria-expanded', String(tab === name));
      bar.append(b);
    }
    if (missing && tab !== 'items')
      bar.append(el('span', missing + ' need' + (missing === 1 ? 's' : '') + ' details', 'fu-gap'));
    panel.hidden = !tab;
    panel.dataset.tab = tab || '';
    panel.replaceChildren();
    if (tab === 'items') tracker();
    if (tab === 'history') historyView();
    if (tab === 'email') emailView();
  }
  async function load() {
    if (!key) return;
    const ticket = ++sequence;
    try {
      const next = await request('board');
      if (ticket !== sequence) return;
      const changed = !board || JSON.stringify(board) !== JSON.stringify(next);
      board = next;
      if (changed && tab !== 'history') refs = null;
      if (changed && !editing && tab !== 'email' && tab !== 'history') paint();
    } catch {
      if (ticket === sequence && !board) bar.replaceChildren(button('Reload follow-up', load));
    }
  }
  function refresh() {
    if (!key || timer) return;
    timer = setTimeout(() => {
      timer = null;
      load();
    }, 1400);
  }
  function hasUnsavedChanges() {
    return !!editing || emailDirty || !!busy;
  }
  function sync(session, review) {
    if (key === session) {
      if (review && !tab && !hasUnsavedChanges()) open('items');
      return;
    }
    key = session;
    sequence++;
    clearTimeout(timer);
    timer = null;
    board = refs = editing = email = accounts = fillAccount = busy = notice = question = null;
    emailDirty = false;
    tab = review ? 'items' : null;
    source = '';
    showHidden = gapsOnly = false;
    seen.clear();
    root.hidden = !key;
    panel.hidden = answers.hidden = true;
    panel.replaceChildren();
    bar.replaceChildren();
    if (key) {
      load();
      if (review) log('review');
    }
  }
  function preview(msg) {
    if (msg.phase === 'started' && msg.preview) {
      answers.dataset.kind = msg.kind;
      const label = el('strong', 'First look');
      label.prepend(icon('time'));
      answers.replaceChildren(label, el('span', msg.preview));
      answers.hidden = false;
    } else if (answers.dataset.kind === msg.kind) answers.hidden = true;
  }
  function pin(turn, quote) {
    if (!key || !board || !turn) return;
    open('items');
    editing = {
      pin: { turn, quote },
      kind: 'commitment',
      text: quote,
      owner: '',
      due: '',
      hidden: false,
      resolved: false,
    };
    paint();
    panel.querySelector('textarea').focus();
    root.scrollIntoView({ block: 'center' });
  }
  return { sync, refresh, log, preview, watch, pin, hasUnsavedChanges };
};
