// The live list and For later are two views of the same action. Keep each
// update in place, including streaming text and an approval from the shelf.
window.createSuggestionView = function createSuggestionView({ jump, send, toast, log, logCard, results }) {
  const shelf = document.getElementById('laterIdeas');
  const saved = document.getElementById('laterCards');
  const labels = { urgent: 'Needed now', suggested: 'Suggested', ambient: 'For later' };
  new MutationObserver(() => {
    const count = saved.childElementCount;
    shelf.hidden = count === 0;
    if (!count) shelf.open = false;
    shelf.querySelector('summary span').textContent = 'For later · ' + count;
  }).observe(saved, { childList: true });
  shelf.ontoggle = () => {
    if (shelf.open) log('open', 'ambient');
  };

  function explain(card, action) {
    const { level, why, segmentId } = action.attention;
    card.dataset.attention = level;
    const note = document.createElement('div');
    note.className = 'attention-note';
    const rank = document.createElement('strong');
    rank.textContent = labels[level];
    note.append(rank, document.createTextNode(why));
    if (segmentId) {
      const source = document.createElement('button');
      source.textContent = 'Go to transcript';
      source.onclick = () => {
        jump(segmentId);
        logCard('source', card);
      };
      note.append(source);
    }
    card.prepend(note);
    if (level === 'ambient' || action.pendingApproval) return;
    const later = document.createElement('button');
    later.className = 'btn btn-ghost';
    later.textContent = 'Later';
    later.onclick = () => {
      if (send({ type: 'action.later', actionId: action.id })) logCard('later', card);
      else toast('Reconnect to save this idea.', { error: true });
    };
    const buttons = card.querySelector('.card-cta');
    buttons.insertBefore(later, buttons.lastElementChild);
  }

  function mount(card, existing, action, replay) {
    if (!replay && action.state === 'suggested' && action.attention) explain(card, action);
    const parent = card.dataset.attention === 'ambient' ? saved : results;
    if (existing?.parentNode === parent) existing.replaceWith(card);
    else {
      existing?.remove();
      if (replay) parent.append(card);
      else parent.prepend(card);
    }
  }
  return { mount, reset: () => saved.replaceChildren() };
};
