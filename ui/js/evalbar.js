import { evalLabel, evalFraction } from './review.js';
import { h } from './ui.js';
import { isFlipped } from './board.js';
import { $, st } from './state.js';

export function renderEvalBar(s) {
  let el = document.getElementById('eval-bar');
  if (!s || !st.settings.evalBar) { if (el) el.remove(); return; }
  if (!el) {
    el = h('div', { id: 'eval-bar', 'aria-hidden': 'true' }, h('div', { class: 'eb-white' }));
  }
  const board = $('board');
  if (el.parentNode !== board) board.append(el); // renderBoard wipes the board each time
  const cp = st.evals[st.viewPly];
  el.classList.toggle('flip', isFlipped(s));
  el.classList.toggle('pending', cp == null);
  el.firstChild.style.setProperty('--w', `${(evalFraction(cp ?? null) * 100).toFixed(1)}%`);
  el.title = cp == null ? 'Evaluating…' : `Evaluation ${evalLabel(cp)}`;
}