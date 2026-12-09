import { api } from './api.js';
import { h, btn, toast, showModal, closeModal, isOpen } from './ui.js';
import { history, saved, uid } from './store.js';
import { renderPeers } from './lobby.js';
import { pgnFileName, savePgn } from './pgnfile.js';
import { fillEvals } from './session.js';
import { TYPE_LABEL, renderSettings } from './settings.js';
import { $, st } from './state.js';

// game history + saved for later
export const END_LABEL = {
  checkmate: 'Checkmate', resigned: 'Resignation', timeout: 'Timeout', stalemate: 'Stalemate',
  draw_agreed: 'Draw agreed', abandoned: 'Opponent left', fifty_move: 'Fifty-move rule', threefold: 'Repetition', insufficient: 'Insufficient material',
};

export const connLabel = (via) => (via === 'bluetooth' ? 'Bluetooth' : via === 'solo' ? 'Solo' : 'LAN');
export const fmtWhen = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const moveCount = (ply) => Math.ceil(ply / 2);

export function replayLine(end, myColor) {
  if (!end) return 'Unfinished game';
  const res = end.winner ? (end.winner === myColor ? 'You won' : 'You lost') : 'Draw';
  return `${res} · ${END_LABEL[end.kind] || end.kind}`;
}

// the stats line on top of Games History: everything is counted from your side
export function historyStats(list) {
  const out = { mates: 0, wins: 0, resigns: 0, stalemates: 0 };
  for (const e of list) {
    const end = e.end;
    if (!end) continue;
    const won = end.winner === e.my_color;
    if (won) out.wins++;
    if (won && end.kind === 'checkmate') out.mates++;
    if (end.kind === 'resigned' && end.winner && end.winner !== e.my_color) out.resigns++; // you fucking resigned
    if (end.kind === 'stalemate' && (e.ply % 2 === 0 ? 'white' : 'black') !== e.my_color) out.stalemates++;
  }
  return out;
}

export async function recordEnd(s) {
  if (s.mode === 'local') return; // two people on one phone: nobody to attribute wins to
  try {
    const pgn = await api.getPgn();
    const base = { id: uid(), t: Date.now(), pgn, ply: s.ply, my_color: s.my_color, via: s.mode === 'bot' ? 'solo' : s.via, opp: { id: s.opponent.id, name: s.opponent.name, os: s.opponent.os } };
    if (st.settings.evalBar && st.evals.length > 1) base.evals = st.evals.slice(); // saved with the game, fills in further while Stockfish catches up
    if (s.end.kind === 'saved') {
      const tc = { initial_ms: s.clock ? s.clock.initial_ms : 0, bonus_ms: s.clock ? s.clock.bonus_ms : 0 };
      if (saved.add({ ...base, tc })) toast('Game saved. Continue it from Game settings → Saved For Later.');
      else toast('Could not save the game on this device.');
    } else if (history.add({ ...base, end: { kind: s.end.kind, winner: s.end.winner } })) {
      st.recordedId = base.id;
      void fillEvals(); // finish / save the evaluation of the last positions
    } else {
      toast('Could not store this game in your history.');
    }
  } catch (e) { toast('Could not store the game: ' + (e && e.message ? e.message : e)); }
}

export function openHistory() {
  let armed = false, timer = 0;
  const m = showModal('history', () => {
    const list = history.list();
    return [
      h('header', { class: 'settings-modal-header' },
        h('h2', { text: 'Game history' }),
        btn('Close', () => closeModal('history'))),
      list.length ? statsLine(list) : null,
      list.length
        ? h('div', { class: 'hist-list' }, list.map((e) => h('div', { class: 'hist-row' },
          h('button', { class: 'hist-item', type: 'button', onclick: () => openHistoryGame(e) },
            h('strong', { text: `${e.opp.name} · ${e.opp.os} · ${connLabel(e.via)}` }),
            h('small', { class: 'muted', text: `${replayLine(e.end, e.my_color)} · ${moveCount(e.ply)} moves · ${fmtWhen(e.t)}` })),
          btn('Save .pgn', () => savePgn(pgnFileName(...namesOf(e), e.t), e.pgn), 'btn hist-save', { title: 'Save this game as a .pgn file' }))))
        : h('p', { class: 'muted', text: 'No games yet. Finished games show up here.' }),
      list.length ? btn('Save all (.pgn)', () => savePgn('cheslan-history.pgn', list.map((e) => e.pgn.trim()).join('\n\n') + '\n'), 'btn') : null,
      list.length ? btn(armed ? 'Tap again to clear everything' : 'Clear history', () => {
        if (!armed) {
          armed = true;
          clearTimeout(timer);
          timer = setTimeout(() => { armed = false; if (isOpen('history')) m.render(); }, 3000);
        } else { clearTimeout(timer); armed = false; history.clear(); }
        m.render();
      }, armed ? 'btn danger' : 'btn') : null,
    ];
  }, { cardClass: 'history-modal', backdropClose: true, onClose: () => clearTimeout(timer) });
}

// [white, black] player names of a history entry
const namesOf = (e) => {
  const me = (st.profile && st.profile.name) || 'Me';
  return e.my_color === 'white' ? [me, e.opp.name] : [e.opp.name, me];
};

function statsLine(list) {
  const { mates, wins, resigns, stalemates } = historyStats(list);
  return h('p', { class: 'hist-stats', title: 'Counted from your side' },
    [['Mates', mates], ['Wins', wins], ['Resigns', resigns], ['Stalemates', stalemates]].map(([label, n]) =>
      h('span', {}, `${label} `, h('b', { text: String(n) }))));
}

export async function openHistoryGame(e) {
  try { st.replayEntry = e; await api.openReplay(e); closeModal('history'); } catch (err) { st.replayEntry = null; toast(err); }
}

export function renderSavedPicker() {
  const list = saved.list();
  const sel = $('sel-saved');
  sel.replaceChildren(
    h('option', { value: '', text: list.length ? 'None (new game)' : 'Nothing saved yet' }),
    ...list.map((e) => h('option', { value: e.id, text: `vs ${e.opp.name} · ${moveCount(e.ply)} moves · ${fmtWhen(e.t)}` })));
  if (st.savedPick && !list.some((e) => e.id === st.savedPick.id)) clearSavedPick();
  sel.value = st.savedPick ? st.savedPick.id : '';
  sel.disabled = list.length === 0;
  $('btn-saved-del').hidden = !st.savedPick;
}

export function pickSaved(id) {
  const entry = id ? saved.list().find((e) => e.id === id) : null;
  if (!entry) { clearSavedPick(); return; }
  if (!st.savedPick) {
    const { type, initial, bonus, color } = st.settings;
    st.savedPrev = { type, initial, bonus, color };
    st.savedPgnPrev = $('in-pgn').value;
  }
  st.savedPick = entry;
  const { initial_ms: im = 0, bonus_ms: bm = 0 } = entry.tc || {};
  if (!im) st.settings.type = 'none';
  else {
    const key = `${im / 60000}+${bm / 1000}`;
    if (TYPE_LABEL[key]) st.settings.type = key;
    else { st.settings.type = 'custom'; st.settings.initial = Math.max(1, Math.min(120, Math.round(im / 60000))); st.settings.bonus = Math.max(0, Math.min(60, Math.round(bm / 1000))); }
  }
  st.settings.color = entry.my_color === 'black' ? 'black' : 'white';
  $('in-pgn').value = entry.pgn;
  const peer = !st.settings.bleMode && entry.opp.id ? st.peers.find((p) => p.id === entry.opp.id) : null;
  if (peer) { st.selected = peer.id; renderPeers(); }
  renderSettings();
  renderSavedPicker();
}

// puts type / color / PGN back before a saved game was picked
export function clearSavedPick() {
  if (!st.savedPick) return;
  if (st.savedPrev) Object.assign(st.settings, st.savedPrev);
  $('in-pgn').value = st.savedPgnPrev || '';
  st.savedPick = null;
  st.savedPrev = null;
  st.savedPgnPrev = '';
  renderSettings();
  renderSavedPicker();
}