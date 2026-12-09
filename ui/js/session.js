import { api } from './api.js';
import { runReview, CLASSES, evalLabel } from './review.js';
import { h, btn, toast, setAvatar, showModal, closeModal, isOpen, closeAllExcept, holdButton } from './ui.js';
import { history } from './store.js';
import { emptyAnnot, isFlipped, playQueuedPremove, premoveRoutes, renderBoard, setMoveText } from './board.js';
import { maybeBotDraw, maybeBotMove, stopBot } from './bot.js';
import { renderEvalBar } from './evalbar.js';
import { recordEnd, renderSavedPicker, replayLine } from './history.js';
import { syncPhaseDialogs } from './lobby.js';
import { pgnFileName, savePgn } from './pgnfile.js';
import { playSound, soundForMove } from './sound.js';
import { $, MAX_CHAT, buzz, pieceSrc, st } from './state.js';

// screens
export function showScreen(name) {
  $('screen-lobby').hidden = name !== 'lobby';
  $('screen-game').hidden = name !== 'game';
  $('app').classList.toggle('game-layout', name === 'game');
  $('btn-history').hidden = name !== 'lobby';
  if (name === 'lobby') $('btn-spectators').hidden = true;
}


// refresh / session
export function setSession(next, hint) {
  const prev = st.session;
  st.session = next;
  const newGame = !prev || prev.game_no !== next.game_no;
  if (!next.spectator) {
  if (newGame) st.lowBuzzed = false;
  const inCheckNow = next.check_sq != null && next.turn === next.my_color && !next.end;
  if (inCheckNow && (newGame || !prev || prev.ply !== next.ply)) buzz([90, 60, 90]);
  if (next.end && (newGame || !prev || !prev.end)) buzz([250, 80, 250]);
  }
  if (newGame || !prev || prev.ply !== next.ply) st.annot = emptyAnnot();
  const rewind = st.premoveQueue.length && prev && !newGame
  && (next.end || !next.connected || next.check_sq != null);
  st.rewindRoutes = rewind ? premoveRoutes(prev) : null;
  if (newGame || next.end || !next.connected || next.check_sq != null) st.premoveQueue = [];
  if (newGame) {
  st.moveClasses = [];
  st.classifiedPly = 0;
  st.classifierGame = next.game_no;
  if (st.liveClassifier) st.liveClassifier.reset();
  }
  if (newGame) {
    st.evals = next.replay && st.replayEntry && Array.isArray(st.replayEntry.evals) ? st.replayEntry.evals.slice() : [];
    st.evalGame = next.game_no;
    st.recordedId = null;
    st.boardFlip = false;
    if (next.mode !== 'bot') stopBot();
  }
  st.discSnap = !next.connected && next.mode === 'online' && !next.spectator && !next.replay && !next.end
    ? { t0: performance.now(), elapsed: next.reconnect.elapsed_ms, grace: next.reconnect.grace_ms } : null;
  if (!next.replay) {
    if (prev && !newGame && next.ply > prev.ply) playSound(soundForMove(prev, next));
    if (next.end && st.endSoundFor !== next.game_no) { st.endSoundFor = next.game_no; playSound('end'); }
  }
  if (!prev || prev.game_no !== next.game_no) st.viewPly = next.ply;
  else if (st.viewPly === prev.ply) st.viewPly = next.ply;
  st.viewPly = Math.min(st.viewPly, next.ply);
  if (!prev || prev.ply !== next.ply || prev.game_no !== next.game_no) st.sel = null;
  st.checkAnimSq = prev && prev.game_no === next.game_no && next.ply > prev.ply ? next.check_sq : null;
  st.anim = prev && prev.game_no === next.game_no && next.ply === prev.ply + 1 ? { prev, hint: hint || null } : null;
  renderGame();
  st.anim = null;
  st.rewindRoutes = null;
  if (prev && !newGame && prev.turn !== next.my_color && next.turn === next.my_color && !next.end && next.check_sq == null) {
  void playQueuedPremove(next);
  }
  void classifyPendingMoves();
  void fillEvals();
  void maybeBotMove();
  void maybeBotDraw();
}

export async function classifyPendingMoves() {
  if (st.classifying || !st.session || !st.classifierLoaded || st.settings.classifications === 'none') return;
  st.classifying = true;
  let failed = false;
  try {
  while (st.session && st.classifiedPly < st.session.ply) {
    const gameNo = st.session.game_no;
    const plies = await api.getReviewInput();
    if (!st.session || st.session.game_no !== gameNo || st.classifierGame !== gameNo) return;
    const index = st.classifiedPly;
    if (index >= plies.length) return;
    const result = await st.liveClassifier.classify(plies[index]);
    if (!st.session || st.session.game_no !== gameNo || st.classifierGame !== gameNo) return;
    st.moveClasses[index] = result;
    st.classifiedPly = index + 1;
    renderGame();
  }
  } catch (e) {
  failed = true;
  console.error('Move classification failed:', e);
  } finally {
  st.classifying = false;
  if (!failed && st.session && st.classifierLoaded && st.settings.classifications !== 'none' && st.classifiedPly < st.session.ply) void classifyPendingMoves();
  }
}

export async function refresh() {
  const ph = await api.getPhase();
  if (ph.phase === 'playing' || ph.phase === 'spectating' || ph.phase === 'replay') {
  const s = await api.getSession();
  showScreen('game');
  closeModal('history');
  if (s) setSession(s);
  } else {
  if (st.session) { st.session = null; st.chat = []; st.unread = 0; st.sel = null; st.drag = null; st.premoveQueue = []; st.endShownFor = 0; st.popupOpen = false; st.viewPly = 0; st.connectionWasLost = false; st.clockSnap = null; st.recordedFor = 0; st.replayEntry = null; st.evals = []; st.evalGame = 0; st.recordedId = null; st.endSoundFor = 0; st.discSnap = null; st.boardFlip = false; stopBot(); renderEvalBar(null); setMoveText(''); $('app').classList.remove('replay-layout'); updateBadge(); $('dock-chat-list').replaceChildren(); }
  showScreen('lobby');
  $('subtitle').textContent = 'by MalikHw47';
  $('subtitle').removeAttribute('title');
  closeAllExcept(['challenge-in', 'challenge-out', 'crop', 'history']);
  renderSavedPicker();
  }
  syncPhaseDialogs(ph);
}

// clocks
export function fmtClock(ms) {
  ms = Math.max(0, ms);
  if (ms < 10000) return `0:${(ms / 1000).toFixed(1).padStart(4, '0')}`;
  const t = Math.floor(ms / 1000), hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
}

export function syncClockSnap(s) {
  st.clockSnap = s.clock ? { t0: performance.now(), white: s.clock.white_ms, black: s.clock.black_ms, running: s.clock.running } : null;
  updateClocks();
}

export function updateClocks() {
  const s = st.session, snap = st.clockSnap;
  tickBanner();
  const bars = [[$('bar-opp'), s && topColor(s)], [$('bar-me'), s && (topColor(s) === 'white' ? 'black' : 'white')]];
  for (const [bar, color] of bars) {
  const el = bar.querySelector('[data-role=clock]');
  if (!s || !snap) { el.hidden = true; continue; }
  const active = snap.running === color;
  const ms = snap[color] - (active ? performance.now() - snap.t0 : 0);
  el.hidden = false;
  el.textContent = fmtClock(ms);
  el.classList.toggle('active', active);
  el.classList.toggle('low', ms < 10000);
  el.classList.toggle('warn', ms >= 10000 && ms < 30000);
  if (!s.spectator && !s.end && s.mode !== 'local' && color === s.my_color) {
    if (active && ms > 0 && ms < 10000) { if (!st.lowBuzzed) { st.lowBuzzed = true; buzz([150, 80, 150]); playSound('low'); } }
    else if (ms >= 10000) st.lowBuzzed = false;
  }
  }
}

// game rendering
export function fillPlayer(bar, player, caps, active) {
  setAvatar(bar.querySelector('[data-role=avatar]'), player);
  bar.querySelector('[data-role=name]').textContent = player.name;
  bar.querySelector('[data-role=os]').textContent = player.os;
  const c = bar.querySelector('[data-role=captured]');
  c.replaceChildren(...caps.map((p) => h('img', { src: pieceSrc(p.color, p.kind), alt: p.kind, draggable: 'false' })));
  bar.classList.toggle('turn', active);
}

export function renderBanner(s) {
  const el = $('net-banner');
  if (s.replay) {
    el.hidden = false;
    el.classList.add('info');
    el.textContent = `Replay · ${replayLine(s.end, s.my_color)}`;
    return;
  }
  if (s.connected || s.mode !== 'online') { el.hidden = true; return; }
  el.hidden = false;
  el.classList.toggle('info', s.reconnect.state === 'trying');
  if (s.spectator || s.end) { el.textContent = s.opp_left ? 'Opponent left the game.' : 'Opponent disconnected.'; return; }
  // visible countdown + claim-win button (kept fresh by tickBanner)
  el.replaceChildren(h('span', { 'data-disc-text': '' }), claimButton());
  tickBanner();
}

function claimButton() {
  return btn('Claim win', async () => { try { await api.claimWin(); } catch (e) { toast(e); } }, 'btn primary claim-btn', { 'data-claim': '', hidden: true });
}

const discLeft = () => (st.discSnap ? st.discSnap.grace - (st.discSnap.elapsed + performance.now() - st.discSnap.t0) : 0);

function discText(s, left) {
  let base;
  if (s.opp_left) base = 'Opponent left the game.';
  else if (s.reconnect.state === 'trying') base = `Connection lost, reconnecting (attempt ${Math.max(1, s.reconnect.attempt)}/${s.reconnect.max}).`;
  else if (s.reconnect.state === 'gave_up') base = `Couldn't reconnect after ${s.reconnect.max} attempts.`;
  else base = 'Opponent disconnected.';
  if (s.opp_left || left <= 0) return `${base} You can claim the win.`;
  const secs = Math.ceil(left / 1000);
  return `${base} You can claim the win in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}.`;
}

// run from the clock timer: counts down until the opponent can be declared gone
export function tickBanner() {
  const s = st.session;
  if (!s || s.connected || s.spectator || s.replay || s.mode !== 'online' || s.end) return;
  const left = discLeft();
  const ready = s.opp_left || left <= 0;
  for (const el of document.querySelectorAll('[data-disc-text]')) el.textContent = discText(s, left);
  for (const b of document.querySelectorAll('[data-claim]')) b.hidden = !ready;
 }

export function renderGame() {
  const s = st.session;
  if (!s) return;
  const view = positionAt(s);
  const sub = $('subtitle');
  if (s.opening) { sub.textContent = s.opening.name; sub.title = s.opening.eco ? `ECO ${s.opening.eco}` : ''; }
  else { sub.textContent = 'by MalikHw47'; sub.removeAttribute('title'); }

  const showTurn = st.viewPly < s.ply || !s.end;
  // same-device games can flip the board: then the seats swap too
  const swap = topColor(s) === s.my_color;
  const [top, bottom] = swap ? [s.me, s.opponent] : [s.opponent, s.me];
  const [topCaps, bottomCaps] = swap ? [s.captured_by_me, s.captured_by_opp] : [s.captured_by_opp, s.captured_by_me];
  fillPlayer($('bar-opp'), top, topCaps, showTurn && view.turn === topColor(s));
  fillPlayer($('bar-me'), bottom, bottomCaps, showTurn && view.turn !== topColor(s));
  if (st.botThinking && s.mode === 'bot') $('bar-opp').querySelector('[data-role=os]').textContent = 'thinking…';
  $('btn-spectators').hidden = !(s.mode === 'online' && !s.replay);
  $('spec-count').textContent = String(s.spectators.length);
  if (isOpen('spectators')) renderSpectatorsModal();
  $('app').classList.toggle('solo', s.mode !== 'online');
  syncClockSnap(s);
  renderBanner(s);
  renderBoard(view);
  st.checkAnimSq = null;
  $('app').classList.toggle('replay-layout', !!s.replay);
  $('btn-chat').hidden = !!s.replay || s.mode !== 'online';
  $('btn-replay-review').hidden = !s.replay;
  $('btn-replay-exit').hidden = !s.replay;

  if (s.replay) {
  st.popupOpen = false;
  closeModal('end');
   } else if (s.end) {
  if (st.endShownFor !== s.game_no) { st.endShownFor = s.game_no; st.popupOpen = true; }
  st.connectionWasLost = false;
  if (!s.spectator && st.recordedFor !== s.game_no) { st.recordedFor = s.game_no; void recordEnd(s); }
    } else if (!s.connected) {
  if (!st.connectionWasLost) st.popupOpen = true;
  st.connectionWasLost = true;
     } else {
  st.connectionWasLost = false;
  st.popupOpen = false;
  closeModal('end');
      }
  const showEnd = !s.replay && (s.end || !s.connected);
  $('btn-popup').hidden = !(showEnd && !st.popupOpen);
  if (showEnd && st.popupOpen && !isOpen('review')) showEndModal(); else closeModal('end');
  $('btn-prev').disabled = st.viewPly === 0;
  $('btn-next').disabled = st.viewPly === s.ply;
  $('btn-cancel-premoves').hidden = st.premoveQueue.length === 0;
  const moveLabel = st.viewPly === 0 ? 'Start' : `${Math.floor((st.viewPly - 1) / 2) + 1}${st.viewPly % 2 ? '.' : '...'} ${s.history[st.viewPly - 1]}`;
  const ev = st.settings.evalBar && st.evals[st.viewPly] != null ? ` · ${evalLabel(st.evals[st.viewPly])}` : '';
  $('history-label').textContent = `${moveLabel} (${st.viewPly}/${s.ply})${ev}`;

  if (s.draw_in && !s.end) {
  showModal('draw-in', () => [
    h('h2', { text: 'Draw offered' }),
    h('p', { class: 'sub', text: `${s.opponent.name} offers a draw.` }),
    h('div', { class: 'btn-grid' },
    btn('Decline', () => api.respondDraw(false).catch(toast)),
    btn('Accept', () => api.respondDraw(true).catch(toast), 'btn primary')),
   ]);
   } else closeModal('draw-in');

  if (s.save_in && !s.end) {
  showModal('save-in', () => [
    h('h2', { text: 'Save for later?' }),
    h('p', { class: 'sub', text: `${s.opponent.name} wants to save this game and continue it later.` }),
    h('div', { class: 'btn-grid' },
    btn('Decline', () => api.respondSave(false).catch(toast)),
    btn('Accept', () => api.respondSave(true).catch(toast), 'btn primary')),
   ]);
   } else closeModal('save-in');

  if (s.rematch_in && s.end) {
  showModal('rematch-in', () => [
    h('h2', { text: 'Rematch?' }),
    h('p', { class: 'sub', text: `${s.opponent.name} wants a rematch (colors swap).` }),
    h('div', { class: 'btn-grid' },
    btn('Decline', () => api.respondRematch(false).catch(toast)),
    btn('Accept', () => api.respondRematch(true).catch(toast), 'btn primary')),
   ]);
   } else closeModal('rematch-in');
 }

export function positionAt(s) {
  if (st.viewPly === s.ply) return s;
  const [placement, turn] = s.position_history[st.viewPly].split(' ');
  const pieces = [];
  const kinds = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  const ranks = placement.split('/');
  for (let row = 0; row < ranks.length; row++) {
  let file = 0;
  for (const token of ranks[row]) {
    if (/\d/.test(token)) file += Number(token);
    else {
    pieces.push({ sq: (7 - row) * 8 + file, color: token === token.toUpperCase() ? 'white' : 'black', kind: kinds[token.toLowerCase()] });
    file++;
     }
   }
   }
  return {
  ...s,
  pieces,
  turn: turn === 'w' ? 'white' : 'black',
  legal: [],
  check_sq: null,
  last_move: st.viewPly ? s.move_history[st.viewPly - 1] : null,
  end: null,
   };
 }

export function setViewPly(ply) {
  const s = st.session;
  if (!s) return;
  const prevPly = st.viewPly;
  const prev = positionAt(s);
  st.viewPly = Math.max(0, Math.min(s.ply, ply));
  st.sel = null;
  const view = positionAt(s);
  if (Math.abs(st.viewPly - prevPly) === 1) {
  const [from, to] = s.move_history[Math.min(prevPly, st.viewPly)] || [];
  if (from != null && to != null) {
    st.anim = { prev, move: prevPly < st.viewPly ? [from, to] : [to, from], reverse: prevPly > st.viewPly };
   } else st.anim = null;
   } else st.anim = null;
  st.checkAnimSq = view.check_sq;
  renderGame();
  st.anim = null;
  st.checkAnimSq = null;
 }


// end-of-game modal
export function endText(s) {
  const e = s.end;
  if (!e && !s.connected) return ['Connection Lost', 'Connection to the other player was lost.'];
  if (e && e.kind === 'saved') return ['Game saved', 'Continue it from Game settings then Saved For Later!'];
  if (s.spectator || s.mode === 'local') {
  const nameOf = (c) => (c === 'white' ? s.me.name : s.opponent.name);
  const winner = e.winner ? nameOf(e.winner) : '';
  const loser = e.winner ? nameOf(e.winner === 'white' ? 'black' : 'white') : '';
  switch (e.kind) {
    case 'checkmate': return [`${winner} wins`, 'Checkmate.'];
    case 'resigned': return [`${winner} wins`, `${loser} resigned.`];
    case 'timeout': return [`${winner} wins`, `${loser} ran out of time.`];
    case 'abandoned': return [`${winner} wins`, `${loser} left the game.`];
    case 'stalemate': return ['Draw', 'Stalemate.'];
    case 'draw_agreed': return ['Draw', 'Draw by agreement.'];
    case 'fifty_move': return ['Draw', 'Fifty-move rule.'];
    case 'threefold': return ['Draw', 'Threefold repetition.'];
    default: return ['Draw', 'Insufficient material.'];
   }
   }
  const won = e.winner === s.my_color;
  switch (e.kind) {
  case 'checkmate': return won ? ['GGs checkmate', 'You delivered checkmate.'] : ['GGs you lost', 'Checkmate.'];
  case 'stalemate': return ['GGs stalemate', 'No legal moves, but not in check.'];
  case 'resigned': return won ? ['GGs you won', `${s.opponent.name} resigned.`] : ['GGs you lost', 'You resigned.'];
  case 'timeout': return won ? ['GGs you won', `${s.opponent.name} ran out of time.`] : ['GGs you lost', 'You ran out of time.'];
  case 'abandoned': return ['GGs you won', `${s.opponent.name} left the game.`];
  case 'draw_agreed': return ['GGs draw', 'Draw by agreement.'];
  case 'fifty_move': return ['GGs draw', 'Fifty-move rule.'];
  case 'threefold': return ['GGs draw', 'Threefold repetition.'];
  default: return ['GGs draw', 'Insufficient material.'];
   }
 }

export function showEndModal() {
  showModal('end', () => {
  const s = st.session;
  if (!s || (!s.end && s.connected)) return [];
  const [title, sub] = endText(s);
  const solo = s.mode !== 'online';
  const rm = s.spectator || (s.end && s.end.kind === 'saved') || (!s.end && !s.connected) ? null : s.rematch_out ? btn('Waiting…', null, 'btn', { disabled: true })
    : btn(s.connected ? 'Rematch' : 'Opponent offline', () => api.requestRematch().then(() => { if (!solo) toast('Rematch request sent.'); }).catch(toast), 'btn primary', { disabled: !s.connected });
  const dropped = !s.end && !s.connected && !s.spectator && s.mode === 'online';
  return [
    h('h2', { text: title }),
    dropped ? h('p', { class: 'sub', 'data-disc-text': '' }) : h('p', { class: 'sub', text: sub }),
    dropped ? claimButton() : null,
    h('div', { class: 'btn-grid' },
    rm,
    btn('Main screen', () => api.leaveGame().catch(toast)),
    btn('Game review', openReview),
    btn('Keep board', () => { st.popupOpen = false; closeModal('end'); $('btn-popup').hidden = false; })),
   ];
   });
  tickBanner();
 }

// game review
export const ROW_LABELS = { checkmate: 'Checkmate', forced: 'Forced', brilliant: 'Brilliant', great: 'Great', best: 'Best', excellent: 'Excellent', good: 'Good', book: 'Book', inaccuracy: 'Inaccuracy', miss: 'Miss', mistake: 'Mistake', blunder: 'Blunder' };
export const ROW_ORDER = ['forced', 'blunder', 'miss', 'mistake', 'inaccuracy', 'good', 'excellent', 'best', 'great', 'brilliant', 'book'];

export async function openReview() {
  const s = st.session;
  closeModal('end');
  st.popupOpen = false;
  if (!s.replay) $('btn-popup').hidden = false;
  const token = { cancelled: false };
  const bar = h('div', {});
  const label = h('p', { class: 'sub', text: 'Starting Stockfish 19 Lite…' });
  const body = h('div', {}, label, h('div', { class: 'progress' }, bar));
  const close = () => { token.cancelled = true; closeModal('review'); };
  showModal('review', () => [h('h2', { text: 'Game review' }), body, btn('Close', close)], { onClose: () => { token.cancelled = true; } });
  try {
  const plies = await api.getReviewInput();
  if (!plies.length) { label.textContent = 'No moves to review.'; return; }
  const res = await runReview(plies, (d, n) => { bar.style.width = `${Math.round((d / n) * 100)}%`; label.textContent = `Analysing position ${d} of ${n}…`; }, token);
  if (!res) return;
  const mine = res[s.my_color], theirs = res[s.my_color === 'white' ? 'black' : 'white'];
  // Opponent on the left, local player ALWAYS on the right.
  const table = h('table', { class: 'review-table' },
    h('thead', {}, h('tr', {}, h('th', { text: '' }), h('th', { text: s.opponent.name }), h('th', { class: 'me', text: s.spectator && !s.replay ? s.me.name : `${s.me.name} (you)` }))),
    h('tbody', {},
    h('tr', {}, h('td', { text: 'Accuracy' }), h('td', { class: 'num', text: theirs.accuracy == null ? '–' : `${theirs.accuracy}%` }), h('td', { class: 'num', text: mine.accuracy == null ? '–' : `${mine.accuracy}%` })),
    ROW_ORDER.filter((k) => CLASSES.includes(k) && (k !== 'forced' || theirs.counts[k] || mine.counts[k])).map((k) =>
      h('tr', {},
      h('td', {}, h('span', { class: 'dot-label' }, h('img', { src: `assets/moves/${k}.svg`, alt: '', 'aria-hidden': 'true', draggable: 'false' }), ROW_LABELS[k])),
      h('td', { class: 'num', text: String(theirs.counts[k]) }),
      h('td', { class: 'num', text: String(mine.counts[k]) })))));
  body.replaceChildren(h('div', { style: 'overflow:auto' }, table));
   } catch (e) {
  label.textContent = 'Review failed: ' + (e && e.message ? e.message : e);
    }
 }

// menu / chat
export function openMenu() {
  const s = st.session;
  if (!s) return;
  if (s.replay) {
  showModal('menu', () => [
    h('h2', { text: 'Replay' }),
    h('div', { class: 'btn-col' },
    btn('Game review', () => { closeModal('menu'); openReview(); }),
    btn('Copy PGN', async () => { closeModal('menu'); await copyPgn(); }),
    btn('Save .pgn', async () => { closeModal('menu'); await savePgnNow(); }),
    btn('Exit to main menu', () => { closeModal('menu'); api.leaveGame().catch(toast); }, 'btn danger'),
    btn('Close', () => closeModal('menu'))),
   ], { backdropClose: true });
  return;
   }
  if (s.spectator) {
  showModal('menu', () => [
    h('h2', { text: 'Spectating' }),
    h('div', { class: 'btn-col' },
    btn('Exit to main menu', () => { closeModal('menu'); api.leaveGame().catch(toast); }, 'btn danger'),
    btn('Copy PGN', async () => { closeModal('menu'); await copyPgn(); }),
    btn('Save .pgn', async () => { closeModal('menu'); await savePgnNow(); }),
    btn('Close', () => closeModal('menu'))),
   ], { backdropClose: true });
  return;
   }
  const live = !s.end && s.connected && st.viewPly === s.ply;
  const abandon = s.ply <= 1;
  showModal('menu', () => [
  h('h2', { text: 'Game' }),
  h('div', { class: 'btn-col' },
    btn(s.draw_out ? 'Draw offered…' : 'Offer draw', async () => { closeModal('menu'); try { await api.offerDraw(); toast('Draw offered.'); } catch (e) { toast(e); } }, 'btn', { disabled: !live || s.draw_out }),
    s.mode === 'local' ? btn('Flip board', () => { closeModal('menu'); st.boardFlip = !st.boardFlip; renderGame(); }) : null,
    s.mode !== 'online' ? null : btn(s.save_out ? 'Save requested…' : 'Save for later', async () => {
      closeModal('menu');
      if (!s.peer_save) { toast('Your opponent needs to update ChesLan to use Save for later.'); return; }
      try { await api.requestSave(); toast('Save request sent.'); } catch (e) { toast(e); }
     }, 'btn', { disabled: !live || s.save_out || s.ply < 1 }),
    holdButton(abandon ? 'Abandon Game' : 'Resign', {
      disabled: !live,
      hint: abandon ? 'Hold to confirm abandoning' : 'Hold to confirm resignation',
      onComplete: async () => { closeModal('menu'); buzz(80); try { await api.resign(); } catch (e) { toast(e); } },
     }),
    btn('Copy PGN', async () => { closeModal('menu'); await copyPgn(); }),
    btn('Save .pgn', async () => { closeModal('menu'); await savePgnNow(); }),
    btn('Close', () => closeModal('menu'))),
   ], { backdropClose: true });
 }

export async function savePgnNow() {
  try {
    const s = st.session;
    const pgn = await api.getPgn();
    const [white, black] = s.my_color === 'white' ? [s.me.name, s.opponent.name] : [s.opponent.name, s.me.name];
    await savePgn(pgnFileName(white, black, st.replayEntry ? st.replayEntry.t : Date.now()), pgn);
   } catch (e) { toast('Could not save PGN: ' + (e.message || e)); }
 }

export async function copyPgn() {
  try {
  const pgn = await api.getPgn();
  try { await navigator.clipboard.writeText(pgn); }
  catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = pgn; document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    if (!ok) throw new Error('clipboard unavailable');
   }
  toast('PGN copied.');
   } catch (e) { toast('Could not copy PGN: ' + (e.message || e)); }
 }

export const EMOJI_UNIT = '(?:\\p{Regional_Indicator}{2}|[#*0-9]\\uFE0F?\\u20E3|\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?(?:\\u200D\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?)*)';
export const EMOJI_ONLY = new RegExp(`^${EMOJI_UNIT}{1,4}$`, 'u');
export const isEmojiOnly = (t) => EMOJI_ONLY.test(t.replace(/\s+/gu, ''));

export function addBubble(list, text, mine, from) {
  const cls = 'bubble' + (mine ? ' me' : '') + (isEmojiOnly(text) ? ' emoji' : '');
  const el = h('div', { class: cls }); // text nodes only, never HTML
  if (from && !mine) el.append(h('span', { class: 'bubble-from', text: from }));
  el.append(document.createTextNode(text));
  list.append(el);
  list.scrollTop = list.scrollHeight;
}

export let chatList = null;
export const chatDocked = () => { const d = $('chat-dock'); return !!d && getComputedStyle(d).display !== 'none'; };

// records one message and shows it everywhere (popup list + docked panel)
export function pushChat(text, mine, from) {
  st.chat.push({ text, mine, from });
  for (const list of [chatList, $('dock-chat-list')]) if (list) addBubble(list, text, mine, from);
}

export async function sendChatFrom(input) {
  const text = input.value.slice(0, MAX_CHAT);
  if (!text.trim()) return;
  try { const clean = await api.sendChat(text); pushChat(clean, true, null); input.value = ''; }
  catch (e) { toast(e); }
}

export function initDockChat() {
  const input = $('dock-chat-input');
  $('dock-chat-send').addEventListener('click', () => sendChatFrom(input));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendChatFrom(input); } });
  const sync = () => {
    if (!chatDocked()) return;
    closeModal('chat');
    st.unread = 0;
    updateBadge();
    const l = $('dock-chat-list');
    l.scrollTop = l.scrollHeight;
  };
  window.addEventListener('resize', sync);
}
export function openChat() {
  if (chatDocked()) { $('dock-chat-input').focus(); return; }
  st.unread = 0;
  updateBadge();
  const input = h('input', { type: 'text', maxlength: MAX_CHAT, placeholder: 'Message…', autocomplete: 'off', 'aria-label': 'Message' });
  const list = h('div', { class: 'chat-list' });
  chatList = list;
  for (const m of st.chat) addBubble(list, m.text, m.mine, m.from);
  const send = () => sendChatFrom(input);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
  showModal('chat', () => [
  h('header', {}, h('strong', { text: 'Chat' }), btn('Close', () => closeModal('chat'))),
  list,
  h('div', { class: 'chat-input' }, input, btn('Send', send, 'btn primary')),
  ], { cardClass: 'chat', onClose: () => { chatList = null; } });
  setTimeout(() => { list.scrollTop = list.scrollHeight; input.focus(); }, 0);
}

export function updateBadge() {
  const b = $('chat-badge');
  b.hidden = st.unread === 0;
  b.textContent = String(Math.min(st.unread, 99));
}


// the side shown at the top of the board
export const topColor = (s) => (isFlipped(s) ? 'white' : 'black');

// spectators
export function renderSpectatorsModal() {
  showModal('spectators', buildSpectators, { cardClass: 'spectators-modal', backdropClose: true });
}

function buildSpectators() {
  const s = st.session;
  const list = s ? s.spectators : [];
  return [
    h('header', { class: 'settings-modal-header' },
      h('h2', { text: `Spectators (${list.length})` }),
      btn('Close', () => closeModal('spectators'))),
    list.length
      ? h('ul', { class: 'spec-list' }, list.map((sp) => h('li', { class: 'spec-row' },
        h('span', { class: 'spec-name', text: sp.name }),
        sp.locked ? h('small', { class: 'muted', text: 'chat locked' }) : null,
        sp.mine ? btn(sp.locked ? 'Unlock chat' : 'Lock chat', () => api.lockSpectatorChat(sp.id, !sp.locked).catch(toast), 'btn') : null,
        sp.mine ? btn('Kick', () => api.kickSpectator(sp.id).catch(toast), 'btn danger') : null)))
      : h('p', { class: 'muted', text: 'Nobody is watching right now.' }),
    s && s.spectators.some((sp) => !sp.mine) && !s.spectator
      ? h('small', { class: 'muted', text: 'Only the spectators connected to you can be locked or kicked.' }) : null,
  ];
}

export function openSpectators() {
  if (st.session) renderSpectatorsModal();
}

// Stockfish evals (eval bar + saved with the game)
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export async function fillEvals() {
  const s = st.session;
  if (!s || !st.settings.evalBar || st.evalBusy || !st.classifierLoaded || !st.liveClassifier) return;
  if (st.evals.length > s.ply) return finishEvals();
  st.evalBusy = true;
  const gameNo = s.game_no;
  let failed = false;
  try {
    const plies = await api.getReviewInput();
    const fens = [plies.length ? plies[0].fen_before : START_FEN, ...plies.map((p) => p.fen_after)];
    while (st.session && st.session.game_no === gameNo && st.evalGame === gameNo && st.evals.length < fens.length) {
      const index = st.evals.length;
      const res = await st.liveClassifier.evalFen(fens[index]);
      if (!st.session || st.session.game_no !== gameNo || st.evals.length !== index) return;
      st.evals[index] = res.whiteCp;
      renderEvalBar(positionAt(st.session));
      if (st.viewPly === index) renderGame();
    }
  } catch (e) {
    failed = true;
    console.error('Eval failed:', e);
  } finally {
    st.evalBusy = false;
    if (!failed && st.session && st.settings.evalBar && st.evals.length <= st.session.ply) void fillEvals();
    else if (!failed) finishEvals();
  }
}

// every position has an eval: store them with the game (history entry, or the replayed one that had none)
function finishEvals() {
  const s = st.session;
  if (!s || !st.settings.evalBar || st.evals.length <= s.ply) return;
  const id = s.replay ? (st.replayEntry && !st.replayEntry.evals ? st.replayEntry.id : null) : (s.end ? st.recordedId : null);
  if (!id) return;
  history.update(id, { evals: st.evals.slice() });
  if (s.replay && st.replayEntry) st.replayEntry.evals = st.evals.slice();
}