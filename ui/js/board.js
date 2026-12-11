import { api } from './api.js';
import { h, btn, toast, showModal, closeModal } from './ui.js';
import { resolveMove } from './moveinput.js';
import { renderEvalBar } from './evalbar.js';
import { positionAt, refresh, renderGame, setSession } from './session.js';
import { $, PROMO_CHAR, buzz, pieceSrc, reducedMotion, sqName, st } from './state.js';

export const MOVE_CLASS_META = {
  blunder: { label: 'Blunder' },
  miss: { label: 'Miss' },
  mistake: { label: 'Mistake' },
  inaccuracy: { label: 'Inaccuracy' },
  book: { label: 'Book' },
  excellent: { label: 'Excellent' },
  best: { label: 'Best' },
  good: { label: 'Good' },
  great: { label: 'Great' },
  brilliant: { label: 'Brilliant' },
  forced: { label: 'Forced' },
  checkmate: { label: 'Checkmate' },
};


export const ANNOT_COLORS = { green: '#15a02b', red: '#d9382b', blue: '#2f7de1', yellow: '#e0b21a' };
export const SVGNS = 'http://www.w3.org/2000/svg';
export const annotColor = (e) => (e.shiftKey ? 'red' : e.ctrlKey || e.metaKey ? 'blue' : e.altKey ? 'yellow' : 'green');
export const emptyAnnot = () => ({ arrows: [], squares: [] });

export function svgEl(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export function arrowOverlay(flip, arrows, draft) {
  const svg = svgEl('svg', { class: 'board-overlay', viewBox: '0 0 8 8', 'aria-hidden': 'true' });
  if (draft && draft.touch) {
    const p = gridPos(draft.from, flip);
    const c = ANNOT_COLORS[draft.color] || ANNOT_COLORS.green;
    if (draft.to === draft.from) svg.append(svgEl('rect', { x: p.col, y: p.row, width: 1, height: 1, fill: c, opacity: 0.5 }));
    else svg.append(svgEl('circle', { cx: p.col + 0.5, cy: p.row + 0.5, r: 0.46, fill: 'none', stroke: c, 'stroke-width': 0.06, opacity: 0.8 }));
  }
  for (const a of arrows) {
    const f = gridPos(a.from, flip), t = gridPos(a.to, flip);
    const x1 = f.col + 0.5, y1 = f.row + 0.5, x2 = t.col + 0.5, y2 = t.row + 0.5;
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (!len) continue;
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
    const tipX = x2 - ux * 0.1, tipY = y2 - uy * 0.1;
    const baseX = tipX - ux * 0.4, baseY = tipY - uy * 0.4;
    const color = ANNOT_COLORS[a.color] || ANNOT_COLORS.green;
    const g = svgEl('g', { opacity: '0.8', fill: color, stroke: color });
    g.append(svgEl('line', { x1: x1 + ux * 0.12, y1: y1 + uy * 0.12, x2: baseX + ux * 0.05, y2: baseY + uy * 0.05, 'stroke-width': 0.16, 'stroke-linecap': 'round' }));
    g.append(svgEl('polygon', { points: `${tipX},${tipY} ${baseX - uy * 0.22},${baseY + ux * 0.22} ${baseX + uy * 0.22},${baseY - ux * 0.22}`, 'stroke-width': 0.02, 'stroke-linejoin': 'round' }));
    svg.append(g);
  }
  return svg;
}

export function overlayArrows() {
  const list = [...st.annot.arrows];
  const d = st.arrowDraft;
  if (d && d.to !== d.from) list.push({ from: d.from, to: d.to, color: d.color });
  return list;
}

export function refreshOverlay() {
  const s = st.session;
  if (!s) return;
  const el = $('board');
  const next = arrowOverlay(isFlipped(s), overlayArrows(), st.arrowDraft);
  const old = el.querySelector('.board-overlay');
  if (old) old.replaceWith(next); else el.append(next);
}

export function redrawBoard() { if (st.session) renderBoard(positionAt(st.session)); }

export function startAnnot(e) {
  const s = st.session;
  if (!s) return;
  const sq = squareAtPoint(e.clientX, e.clientY);
  if (sq == null) return;
  st.arrowDraft = { from: sq, to: sq, color: annotColor(e), pointerId: e.pointerId };
  try { $('board').setPointerCapture(e.pointerId); } catch { /* ignore */ }
}

export function finishAnnot(e, cancelled) {
  const d = st.arrowDraft;
  st.arrowDraft = null;
  try { $('board').releasePointerCapture(d.pointerId); } catch { /* ignore */ }
  if (cancelled) { refreshOverlay(); return; }
  const to = squareAtPoint(e.clientX, e.clientY) ?? d.to;
  if (to === d.from) {
    if (!d.touch && st.premoveQueue.length) { cancelPremoves(); return; } // right-click still cancels queued premoves
    const i = st.annot.squares.findIndex((x) => x.sq === to);
    if (i >= 0 && st.annot.squares[i].color === d.color) st.annot.squares.splice(i, 1);
    else if (i >= 0) st.annot.squares[i].color = d.color;
    else st.annot.squares.push({ sq: to, color: d.color });
  } else {
    const i = st.annot.arrows.findIndex((x) => x.from === d.from && x.to === to);
    if (i >= 0 && st.annot.arrows[i].color === d.color) st.annot.arrows.splice(i, 1);
    else if (i >= 0) st.annot.arrows[i].color = d.color;
    else st.annot.arrows.push({ from: d.from, to, color: d.color });
  }
  redrawBoard();
}

// touch: hold a tile = highlight, hold + slide = arrow (mobile)
export const HOLD_MS = 400; // how long a finger has to rest on a tile
export const HOLD_SLOP = 10;  // px of finger jitter tolerated while resting
export const hasAnnot = () => st.annot.arrows.length > 0 || st.annot.squares.length > 0;

export function armHold(e) {
  cancelHold();
  if (e.pointerType === 'mouse' || !e.isPrimary || !st.session) return;
  const sq = squareAtPoint(e.clientX, e.clientY);
  if (sq == null) return;
  try { $('board').setPointerCapture(e.pointerId); } catch { /* ignore */ }
  st.hold = { id: e.pointerId, sq, x: e.clientX, y: e.clientY, timer: setTimeout(fireHold, HOLD_MS) };
}

export function cancelHold() {
  if (st.hold) { clearTimeout(st.hold.timer); st.hold = null; }
}

export function fireHold() {
  const hd = st.hold;
  st.hold = null;
  if (!hd || st.arrowDraft || !st.session) return;
  if (st.drag) { // the same touch had started lifting a piece: put it back, this is an annotation now
    st.drag.ghost.remove();
    st.drag = null;
    st.sel = null;
  }
  st.arrowDraft = { from: hd.sq, to: hd.sq, color: 'green', pointerId: hd.id, touch: true };
  buzz(20);
  redrawBoard();
}

export function pieceAt(s, sq) { return s.pieces.find((p) => p.sq === sq); }
// opponent plays white => flip pieces AND coordinates. Two players on one phone can flip by hand (menu)
export const isFlipped = (s) => (s.my_color === 'black') !== (s.mode === 'local' && st.boardFlip);
// who is moving with this device: in same-device games whoever is on turn
export const actingColor = (s) => (s.mode === 'local' ? s.turn : s.my_color);
export const gridPos = (sq, flip) => ({ col: flip ? 7 - (sq & 7) : sq & 7, row: flip ? sq >> 3 : 7 - (sq >> 3) });

export function renderBoard(s) {
  const flip = isFlipped(s);
  const el = $('board');
  el.replaceChildren();
  const premoveView = st.premoveQueue.length && s.connected && !s.end && s.check_sq == null && st.viewPly === s.ply
  ? premovePosition(s)
  : s.pieces;
  const pm = new Map(s.pieces.map((p) => [p.sq, p])); // real pieces never move for premoves
  const ghosts = new Map(premoveView.filter((p) => p.origin !== p.sq).map((p) => [p.sq, p]));
  const targets = new Set();
  if (st.sel != null && !canQueuePremove(s)) { // premove ghosts may go anywhere, so no target dots
  const moves = s.legal.filter((m) => m.from === st.sel);
  for (const m of moves) targets.add(m.to);
  }
  const mated = s.end && s.end.kind === 'checkmate';
  const moveClass = st.viewPly > 0 ? st.moveClasses[st.viewPly - 1] : null;
  const meta = moveClass && MOVE_CLASS_META[moveClass];
  const annotatedMove = s.move_history[st.viewPly - 1];
  const mover = annotatedMove && pm.get(annotatedMove[1]);
  const cm = st.settings.classifications;
  const selectedSide = !!mover && cm !== 'none' && (cm === 'both'
    || (cm === 'you' && mover.color === s.my_color)
    || (cm === 'opponent' && mover.color !== s.my_color));
  let badgeSq = null;
  if (selectedSide && meta) {
    if (moveClass === 'checkmate') {
      const king = s.pieces.find((p) => p.kind === 'king' && p.color !== mover.color);
      badgeSq = king ? king.sq : null;
    } else badgeSq = annotatedMove[1];
  }
  for (let r = 0; r < 8; r++) {
  for (let c = 0; c < 8; c++) {
    const file = flip ? 7 - c : c;
    const rank = flip ? r : 7 - r;
    const sq = rank * 8 + file;
    const cls = ['sq', (file + rank) % 2 === 0 ? 'dark' : 'light'];
    if (s.last_move && (sq === s.last_move[0] || sq === s.last_move[1])) cls.push('last');
    if (sq === st.sel) cls.push('sel');
    if (sq === s.check_sq) cls.push(mated ? 'mate' : 'check'); // mate: solid red, no flicker
    if (st.premoveQueue.some((m) => m.from === sq || m.to === sq)) cls.push('premove');
    if (targets.has(sq)) cls.push(pm.has(sq) ? 'cap' : 'dot');
    const d = h('div', { class: cls.join(' '), role: 'gridcell', 'data-sq': sq });
    const hl = st.annot.squares.find((x) => x.sq === sq);
    if (hl) d.append(h('div', { class: `hl hl-${hl.color}` }));
    if (c === 0) d.append(h('span', { class: 'coord rank', text: String(rank + 1) }));
    if (r === 7) d.append(h('span', { class: 'coord file', text: 'abcdefgh'[file] }));
    const p = pm.get(sq);
    if (p) {
    const pieceClass = ['piece'];
    if (st.drag && st.drag.from === sq && !ghosts.has(sq)) pieceClass.push('lifted');
    if (sq === st.checkAnimSq && p.kind === 'king') pieceClass.push('check-anim');
    const piece = h('img', { class: pieceClass.join(' '), src: pieceSrc(p.color, p.kind), alt: `${p.color} ${p.kind}`, draggable: 'false' });
    d.append(piece);
    if (badgeSq == sq) d.append(h('img', { class: 'move-class-badge', src: `assets/moves/${moveClass}.svg`, alt: meta.label, title: meta.label, draggable: 'false' }));
    }
    const g = ghosts.get(sq);
    if (g) d.append(h('img', { class: 'piece ghost' + (st.drag && st.drag.from === sq ? ' lifted' : ''), src: pieceSrc(g.color, g.kind), alt: `ghost ${g.color} ${g.kind}`, draggable: 'false' }));
    el.append(d);
  }
  }
  el.append(arrowOverlay(flip, overlayArrows()));
  if (st.anim) runMoveAnimation(el, st.anim.virtual ? { ...s, pieces: premoveView } : s, flip, st.anim);
  if (st.rewindRoutes) {
  for (const route of st.rewindRoutes) slidePiece(el, flip, route.from, route.to, null, 220);
  }
  renderEvalBar(s);
}

// smooth piece movement (FLIP)
export function slidePiece(el, flip, toSq, fromSq, fromPoint, ms) {
  const img = el.querySelector(`[data-sq="${toSq}"] .piece`);
  if (!img) return;
  const size = el.clientWidth / 8;
  const t = gridPos(toSq, flip);
  let dx, dy;
  if (fromPoint) {
  const rect = el.getBoundingClientRect();
  dx = fromPoint.x - (rect.left + (t.col + 0.5) * size);
  dy = fromPoint.y - (rect.top + (t.row + 0.5) * size);
  } else {
  const f = gridPos(fromSq, flip);
  dx = (f.col - t.col) * size;
  dy = (f.row - t.row) * size;
  }
  img.classList.add('moving');
  img.style.transition = 'none';
  img.style.transform = `translate(${dx}px, ${dy}px)`;
  void img.offsetWidth; // commit start position
  img.style.transition = `transform ${ms}ms cubic-bezier(.22,.8,.3,1)`;
  img.style.transform = 'translate(0, 0)';
  const done = () => { img.classList.remove('moving'); img.style.transition = ''; img.style.transform = ''; };
  img.addEventListener('transitionend', done, { once: true });
  setTimeout(done, ms + 80);
}

export function runMoveAnimation(el, s, flip, { prev, hint, move, reverse }) {
  if (reducedMotion()) return;
  const [from, to] = move || s.last_move || [];
  if (from == null || to == null) return;
  const moved = pieceAt(s, to);
  if (!moved) return;
  if (reverse) {
  const restored = s.pieces.find((p) => p.color !== moved.color && !prev.pieces.some((old) => old.sq === p.sq && old.color === p.color && old.kind === p.kind));
  if (restored) {
    const restoredImg = el.querySelector(`[data-sq="${restored.sq}"] .piece`);
    if (restoredImg) {
    restoredImg.style.transition = 'none';
    restoredImg.style.opacity = '0';
    restoredImg.style.transform = 'scale(.75)';
    void restoredImg.offsetWidth;
    restoredImg.style.transition = 'opacity 220ms ease-out, transform 220ms ease-out';
    requestAnimationFrame(() => {
      restoredImg.style.opacity = '1';
      restoredImg.style.transform = 'scale(1)';
    });
    setTimeout(() => { restoredImg.style.transition = ''; restoredImg.style.opacity = ''; restoredImg.style.transform = ''; }, 300);
    }
  }
  } else {
  // fade out a captured piece (including en passant)
  let capSq = null;
  const before = prev.pieces.find((p) => p.sq === to);
  if (before && before.color !== moved.color) capSq = to;
  else if (!before && moved.kind === 'pawn' && (from & 7) !== (to & 7)) capSq = (from & ~7) | (to & 7);
  const cap = capSq != null ? prev.pieces.find((p) => p.sq === capSq && p.color !== moved.color) : null;
  if (cap) {
    const holder = el.querySelector(`[data-sq="${capSq}"]`);
    if (holder) {
    const ghost = h('img', { class: 'captured-fade', src: pieceSrc(cap.color, cap.kind), alt: '', draggable: 'false' });
    holder.prepend(ghost);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      ghost.style.opacity = '0';
      ghost.style.transform = 'scale(1.25)';
    }));
    setTimeout(() => ghost.remove(), 300);
    }
  }
  }
  const dropped = hint && hint.point;
  slidePiece(el, flip, to, from, dropped ? hint.point : null, dropped ? 130 : 230);
  // castling: slide the rook too
  if (moved.kind === 'king' && Math.abs((from & 7) - (to & 7)) === 2) {
  const rank0 = from & ~7;
  const kingSide = (to & 7) === 6;
  slidePiece(el, flip, rank0 | (kingSide ? 5 : 3), rank0 | (kingSide ? 7 : 0), null, 230);
  }
}

// input: click-to-move + drag-to-place
export function canPlay(s) { return s && !s.spectator && !s.end && s.connected && st.viewPly === s.ply && (s.turn === s.my_color || s.mode === 'local'); }
export function canQueuePremove(s) {
  return s && !s.spectator && !s.end && s.mode !== 'local' && s.connected && st.viewPly === s.ply && s.turn !== s.my_color && s.check_sq == null;
}

export function premovePosition(s) {
  const pieces = new Map(s.pieces.map((p) => [p.sq, { ...p, origin: p.sq }]));
  for (const move of st.premoveQueue) {
  const piece = pieces.get(move.from);
  if (!piece || piece.color !== s.my_color) break;
  pieces.delete(move.from);
  pieces.delete(move.to);
  if (piece.kind === 'king' && Math.abs((move.from & 7) - (move.to & 7)) === 2) {
    const rank = move.from & ~7;
    const kingSide = (move.to & 7) === 6;
    const rookFrom = rank | (kingSide ? 7 : 0);
    const rook = pieces.get(rookFrom);
    if (rook) {
    pieces.delete(rookFrom);
    rook.sq = rank | (kingSide ? 5 : 3);
    pieces.set(rook.sq, rook);
    }
  }
  if (move.promo) piece.kind = move.promo;
  piece.sq = move.to;
  pieces.set(move.to, piece);
  }
  return [...pieces.values()];
}

export function premoveRoutes() {
  return []; // ghosts: real pieces never move, so nothing needs to slide back
}

/** Ghost premoves may go to ANY square; legality is checked when the move is actually played (illegal => all premoves cancel). */
export function premoveTargets(s, from) {
  const piece = premovePosition(s).find((p) => p.sq === from);
  if (!piece || piece.color !== s.my_color) return [];
  const moves = [];
  for (let to = 0; to < 64; to++) if (to !== from) moves.push({ from, to });
  return moves;
}

export function cancelPremoves() {
  if (!st.premoveQueue.length && st.sel == null) return;
  st.rewindRoutes = st.session && premoveRoutes(st.session);
  st.premoveQueue = [];
  st.sel = null;
  renderGame();
  st.rewindRoutes = null;
}

export function queuePremove(from, to) {
  const s = st.session;
  if (!canQueuePremove(s)) return;
  const before = premovePosition(s);
  const piece = before.find((p) => p.sq === from);
  const promoRank = piece && piece.kind === 'pawn' && (to >> 3) === (piece.color === 'white' ? 7 : 0);
  const move = { from, to, promo: promoRank ? 'queen' : null };
  st.premoveQueue.push(move);
  st.sel = null;
  renderGame();
}

export async function playQueuedPremove(s) {
  if (!st.premoveQueue.length) return;
  const queued = st.premoveQueue[0];
  const targets = s.legal.filter((m) => m.from === queued.from && m.to === queued.to && (!queued.promo || m.promo === queued.promo));
  if (!targets.length) {
  cancelPremoves();
  return;
  }
  await playMove(queued.from, queued.to, targets, null, true);
}

export function squareAtPoint(x, y) {
  const s = st.session;
  const r = $('board').getBoundingClientRect();
  if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) return null;
  const col = Math.floor(((x - r.left) / r.width) * 8), row = Math.floor(((y - r.top) / r.height) * 8);
  const flip = isFlipped(s);
  const file = flip ? 7 - col : col, rank = flip ? row : 7 - row;
  return rank * 8 + file;
}

export function startBoardDrag(e, s, sq, p) {
  const size = $('board').clientWidth / 8;
  const ghost = h('img', { class: 'drag-ghost', src: pieceSrc(p.color, p.kind), alt: '', draggable: 'false', style: `width:${size}px;height:${size}px;left:${e.clientX}px;top:${e.clientY}px` });
  document.body.append(ghost);
  try { $('board').setPointerCapture(e.pointerId); } catch { /* ignore */ }
  st.drag = { from: sq, ghost, moved: false, wasSel: st.sel === sq, start: { x: e.clientX, y: e.clientY }, last: { x: e.clientX, y: e.clientY } };
  st.sel = sq;
  renderBoard(s);
}

export function onBoardDown(e) {
  if (e.pointerType === 'mouse' && e.button === 2) { e.preventDefault(); startAnnot(e); return; }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  armHold(e);
  if (e.pointerType === 'mouse' && hasAnnot()) { 
    st.annot = emptyAnnot();
    queueMicrotask(redrawBoard);
  }
  const s = st.session;
  if ((!canPlay(s) && !canQueuePremove(s)) || st.drag) return;
  const cell = e.target.closest('.sq');
  if (!cell) return;
  const sq = Number(cell.dataset.sq);
  const clickMoves = st.settings.moveStyle !== 'drag';
  const dragMoves = st.settings.moveStyle !== 'click';
  if (canQueuePremove(s)) {
  const projected = premovePosition(s);
  const ownHere = projected.find((p) => p.sq === sq && p.color === s.my_color);
  if (clickMoves && st.sel != null && sq !== st.sel && !ownHere) {
    e.preventDefault();
    cancelHold();
    queuePremove(st.sel, sq);
    return;
  }
  const piece = projected.find((p) => p.sq === sq);
  if (piece && piece.color === actingColor(s)) {
    if (clickMoves) {
    st.sel = sq;
    if (!dragMoves) { renderBoard(s); return; }
    }
    if (dragMoves) { e.preventDefault(); startBoardDrag(e, s, sq, piece); return; }
  }
  if (clickMoves) st.sel = piece && piece.color === actingColor(s) ? sq : null;
  else st.sel = null;
  renderBoard(s);
  return;
  }
  // second tap on a highlighted target => move (click-to-move)
  if (clickMoves && st.sel != null) {
  const t = s.legal.filter((m) => m.from === st.sel && m.to === sq);
  if (t.length) { e.preventDefault(); cancelHold(); playMove(st.sel, sq, t, null); return; }
  }
  const p = pieceAt(s, sq);
  if (p && p.color === actingColor(s) && s.legal.some((m) => m.from === sq)) {
  if (dragMoves) { e.preventDefault(); startBoardDrag(e, s, sq, p); }
  else { st.sel = sq; renderBoard(s); }
  } else {
  st.sel = null;
  renderBoard(s);
  }
}

export function onBoardMove(e) {
  if (st.hold && st.hold.id === e.pointerId && Math.hypot(e.clientX - st.hold.x, e.clientY - st.hold.y) > HOLD_SLOP) cancelHold();
  if (st.arrowDraft) {
  const sq = squareAtPoint(e.clientX, e.clientY);
  if (sq != null && sq !== st.arrowDraft.to) { st.arrowDraft.to = sq; refreshOverlay(); }
  return;
  }
  const d = st.drag;
  if (!d) return;
  d.last = { x: e.clientX, y: e.clientY };
  if (!d.moved && Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) > 5) d.moved = true;
  d.ghost.style.left = e.clientX + 'px';
  d.ghost.style.top = e.clientY + 'px';
}

export function onBoardUp(e) {
  cancelHold();
  if (st.arrowDraft) { finishAnnot(e, e.type === 'pointercancel'); return; }
  if (e.pointerType !== 'mouse' && hasAnnot()) {
    st.annot = emptyAnnot();
    if (!st.drag) redrawBoard();
  }
  const d = st.drag;
  if (!d) return;
  st.drag = null;
  d.ghost.remove();
  try { $('board').releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  const s = st.session;
  if (!s) return;
  if (d.moved) {
  const to = squareAtPoint(e.clientX, e.clientY);
  if (to != null && to !== d.from && canQueuePremove(s)) {
    if (premoveTargets(s, d.from).some((m) => m.to === to)) { queuePremove(d.from, to); return; }
  } else {
    const t = to != null && to !== d.from ? s.legal.filter((m) => m.from === d.from && m.to === to) : [];
    if (t.length) { playMove(d.from, to, t, { point: { x: e.clientX, y: e.clientY } }); return; }
  }
  if (st.settings.moveStyle === 'drag') st.sel = null;
  } else if (d.wasSel) {
  st.sel = null; // tapped an already-selected piece: deselect
  } else if (st.settings.moveStyle === 'drag') {
  st.sel = null;
  }
  renderBoard(s);
}

export async function playMove(from, to, targets, hint, premove = false) {
  const s = st.session;
  let promo = '';
  if (targets.some((m) => m.promo)) {
  if (premove || st.settings.autoQueen) promo = 'q';
  else {
    const choice = await askPromotion(actingColor(s));
    if (!choice) { st.sel = null; renderBoard(s); return; }
    promo = PROMO_CHAR[choice];
    if (hint) hint = null;
  }
  }
  try {
  st.sel = null;
  const next = await api.makeMove(sqName(from) + sqName(to) + promo);
  if (premove) st.premoveQueue.shift();
  setSession(next, hint);
  } catch (e) {
  if (premove) cancelPremoves();
  toast(e);
  await refresh();
  }
}

export function askPromotion(color) {
  return new Promise((resolve) => {
  let done = false;
  const pick = (k) => { if (done) return; done = true; closeModal('promo'); resolve(k); };
  showModal('promo', () => [
    h('h2', { text: 'Promote to…' }),
    h('div', { class: 'promo-row' }, ['queen', 'rook', 'bishop', 'knight'].map((k) =>
    h('button', { type: 'button', 'aria-label': k, onclick: () => pick(k) }, h('img', { src: pieceSrc(color, k), alt: k })))),
    btn('Cancel', () => pick(null)),
  ]);
  });
}

// keyboard move entry ("e4", "Nf3", "nxd7", "O-O", "e7e8q" + Enter)
export const MOVE_CHAR = /^[a-hxXoObBnNrRqQkK0-8=+#-]$/;

export function setMoveText(v, bad = false) {
  st.moveText = v;
  st.moveBad = bad;
  const box = $('move-entry');
  $('move-entry-text').textContent = v;
  box.hidden = !v;
  box.classList.remove('bad');
  if (bad) { void box.offsetWidth; box.classList.add('bad'); }
}

export async function submitTypedMove() {
  const s = st.session;
  const text = st.moveText;
  if (!s || !text) return;
  const bad = (msg) => { setMoveText(text, true); toast(msg); };
  if (s.end) return bad('The game is over.');
  if (!s.connected) return bad('Opponent is disconnected.');
  if (st.viewPly !== s.ply) return bad('Go to the latest move first.');
  if (s.turn !== actingColor(s)) return bad("It's not your turn.");
  const r = resolveMove(s.legal, (sq) => (pieceAt(s, sq) || {}).kind, text);
  if (r.error) return bad(r.error);
  setMoveText('');
  await playMove(r.from, r.to, r.targets, null);
}

export function onMoveKey(e) {
  const s = st.session;
  if (!s || s.spectator || $('screen-game').hidden) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
  if ($('modal-root').childElementCount) return; // dialogs own the keyboard
  if (e.key === 'Enter') { if (st.moveText) { e.preventDefault(); void submitTypedMove(); } return; }
  if (e.key === 'Escape') { if (st.moveText) { e.preventDefault(); setMoveText(''); } return; }
  if (e.key === 'Backspace') { if (st.moveText) { e.preventDefault(); setMoveText(st.moveText.slice(0, -1)); } return; }
  if (e.key.length === 1 && MOVE_CHAR.test(e.key) && st.moveText.length < 12) { e.preventDefault(); setMoveText(st.moveText + e.key); }
}