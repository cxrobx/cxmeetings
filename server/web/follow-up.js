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
    if (!res.ok) throw new Error('Request failed');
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
    const proof = el('div', null, 'fu-proof');
    proof.hidden = true;
    const last = item.evidence.at(-1);
    meta.append(
      button(
        stamp(last.at) + ' ↗',
        () => {
          proof.hidden = !proof.hidden;
          if (!proof.hidden) {
            jump(last.id);
            log('source');
          }
        },
        'fu-time',
      ),
    );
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
  function tracker() {
    if (editing && editing.pin) panel.append(editor(editing));
    const all = board.items;
    const active = all.filter((i) => !i.hidden && !i.resolved);
    if (board.meeting.state === 'ended') {
      panel.append(
        el('h2', 'Review before you follow up'),
        el('p', 'Check the wording, owners and dates. Drafts stay here until you choose File in chat.'),
      );
    }
    for (const kind of Object.keys(labels)) {
      const group = active.filter((i) => i.kind === kind);
      if (!group.length) continue;
      panel.append(el('h3', labels[kind] + ' · ' + group.length));
      for (const item of group) panel.append(row(item));
    }
    if (!active.length)
      panel.append(el('p', 'No open items detected. Highlight a transcript passage and choose Track to add one.'));
    const others = all.filter((i) => i.hidden || i.resolved);
    if (others.length) {
      panel.append(
        button((showHidden ? 'Hide' : 'Show') + ' resolved and hidden · ' + others.length, () => {
          showHidden = !showHidden;
          paint();
        }),
      );
      if (showHidden) for (const item of others) panel.append(row(item));
    }
  }
  function historyView() {
    panel.append(
      el('h2', 'Previous conversations'),
      el(
        'p',
        'Private to this view. Earlier commitments may have changed. Check the source before relying on them.',
      ),
    );
    if (refs == null) return panel.append(el('p', 'Checking local records…'));
    if (!refs) panel.append(el('p', 'Could not read local history.'));
    else if (!refs.length)
      panel.append(el('p', 'No confident matches. Use full attendee names when preparing a meeting.'));
    else {
      const topics = new Map();
      for (const r of refs)
        if (r.source === 'CXNotes' && r.topic) {
          topics.set(r.topic, (topics.get(r.topic) || 0) + 1);
        }
      for (const [topic, count] of topics) {
        if (count < 2) continue;
        const group = el('article', null, 'fu-row');
        group.append(el('h3', 'Related wording in ' + count + ' prior calls'), el('strong', topic));
        for (const r of refs.filter((r) => r.topic === topic)) {
          group.append(
            button(r.detail + ' ↘', () => {
              const node = panel.querySelector('[data-ref="' + refs.indexOf(r) + '"]');
              node.querySelector('details').open = true;
              node.scrollIntoView({ block: 'center' });
            }),
          );
        }
        panel.append(group);
      }
    }
    for (const ref of refs || []) {
      const node = el('article', null, 'fu-row');
      node.dataset.ref = String(refs.indexOf(ref));
      node.append(el('h3', ref.source + ' · ' + ref.detail), el('strong', ref.title));
      if (ref.topic) node.append(el('p', 'Related now · ' + ref.topic, 'fu-gap'));
      const proof = el('details');
      proof.append(el('summary', 'View source'), el('blockquote', ref.quote));
      proof.ontoggle = () => {
        if (proof.open) log('source', 'reference');
      };
      node.append(proof);
      if (ref.link) {
        const a = el('a', 'Open original ↗');
        a.href = ref.link;
        a.target = '_blank';
        a.rel = 'noopener';
        node.append(a);
      }
      node.append(
        button('Attach to chat', () => {
          attach({ kind: 'quote', label: ref.source + ' · ' + ref.title, text: ref.detail + '\n' + ref.quote });
          log('attach', 'reference');
        }),
      );
      panel.append(node);
    }
    panel.append(
      button('Refresh sources', () => {
        refs = null;
        open('history');
      }),
    );
  }
  function compose() {
    const lines = ['Hi everyone,', '', 'Thanks for your time. Here’s my understanding of where we landed.'];
    for (const kind of ['decision', 'commitment', 'question']) {
      const group = board.items.filter((i) => i.kind === kind && !i.hidden && !i.resolved);
      if (!group.length) continue;
      lines.push('', { decision: 'Decisions', commitment: 'Next steps', question: 'Still to confirm' }[kind]);
      for (const i of group) {
        const who = i.owner === 'You' ? 'Me' : i.owner;
        lines.push('• ' + [who, i.text, i.due].filter(Boolean).join(' — '));
      }
    }
    lines.push('', 'Please let me know if I missed anything.', '', 'Thanks!');
    return lines.join('\n');
  }
  function emailView() {
    panel.append(
      el('h2', 'Follow-up email'),
      el('p', 'Only visible, open items are included. Review before copying. Nothing is sent.'),
    );
    const area = el('textarea', null, 'fu-email');
    area.setAttribute('aria-label', 'Follow-up email');
    area.maxLength = 16000;
    area.value = email ?? board.email ?? compose();
    area.oninput = () => {
      email = area.value;
    };
    panel.append(
      area,
      button(
        'Copy email',
        async () => {
          try {
            await navigator.clipboard.writeText(area.value);
            log('copy');
            toast('Email copied');
          } catch {
            area.focus();
            area.select();
            toast('Press ⌘C to copy the selected email.');
          }
        },
        'fu-primary',
      ),
      button('Save draft', async () => {
        const value = area.value;
        await request('email', { text: value });
        board.email = value;
        toast('Draft saved in this meeting');
      }),
      button('Rebuild from items', () => {
        if (area.value !== compose() && !window.confirm('Replace this draft with the current meeting items?'))
          return;
        email = compose();
        area.value = email;
      }),
    );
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
      b.setAttribute('aria-expanded', String(tab === name));
      bar.append(b);
    }
    if (missing) bar.append(el('span', missing + ' need' + (missing === 1 ? 's' : '') + ' details', 'fu-gap'));
    panel.hidden = !tab;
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
    return !!editing || (email != null && email !== board?.email);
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
    board = refs = editing = email = null;
    tab = review ? 'items' : null;
    showHidden = false;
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
      answers.textContent = 'First look · ' + msg.preview;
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
