import { api, listen } from './api.js';
import { toast, setAvatar } from './ui.js';
import { saved } from './store.js';
import { cancelPremoves, onBoardDown, onBoardMove, onBoardUp, onMoveKey } from './board.js';
import { clearSavedPick, openHistory, pickSaved, renderSavedPicker } from './history.js';
import { fillLobby, initBle, onConfirm, onConnectIp, onPickFile, onPinBad, onPinRequired, onVersionMismatch, refreshMyIp, renderPeers } from './lobby.js';
import { chatDocked, chatList, initDockChat, openChat, openMenu, openReview, openSpectators, pushChat, refresh, setViewPly, showEndModal, updateBadge, updateClocks } from './session.js';
import { initSettings, openAppSettings, renderSettings } from './settings.js';
import { initSound } from './sound.js';
import { $, st } from './state.js';
import { initUpdater } from './updater.js';
import { showWelcomeOnce } from './welcome.js';

async function init() {
  initSettings();
  initSound();
  $('btn-pick').addEventListener('click', () => $('in-file').click());
  $('in-file').addEventListener('change', onPickFile);
  $('btn-confirm').addEventListener('click', onConfirm);
  $('in-pgn').addEventListener('input', renderSettings);
  $('btn-ip').addEventListener('click', onConnectIp);
  $('ip-box').addEventListener('toggle', () => { if ($('ip-box').open) void refreshMyIp(); });
  void refreshMyIp();
  $('btn-history').addEventListener('click', openHistory);
  $('sel-saved').addEventListener('change', (e) => pickSaved(e.target.value));
  $('btn-saved-del').addEventListener('click', () => { if (st.savedPick) { saved.remove(st.savedPick.id); clearSavedPick(); } });
  $('btn-replay-review').addEventListener('click', openReview);
  $('btn-replay-exit').addEventListener('click', () => api.leaveGame().catch(toast));
  document.addEventListener('keydown', onMoveKey);
  renderSavedPicker();
  $('in-name').addEventListener('input', () => {
  if (!st.pending && !st.profile?.avatar) setAvatar($('avatar-preview'), { name: $('in-name').value || '?', avatar: null });
  });
  $('btn-prev').addEventListener('click', () => setViewPly(st.viewPly - 1));
  $('btn-next').addEventListener('click', () => setViewPly(st.viewPly + 1));
  const title = document.querySelector('.brand h1');
  title.addEventListener('click', openAppSettings);
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAppSettings(); } });
  $('btn-gear').addEventListener('click', openMenu);
  $('btn-spectators').addEventListener('click', openSpectators);
  $('btn-chat').addEventListener('click', openChat);
  initDockChat();
  initBle();
  $('btn-cancel-premoves').addEventListener('click', cancelPremoves);
  $('btn-popup').addEventListener('click', () => { st.popupOpen = true; showEndModal(); $('btn-popup').hidden = true; });

  const board = $('board');
  board.addEventListener('pointerdown', onBoardDown);
  board.addEventListener('pointermove', onBoardMove);
  board.addEventListener('pointerup', onBoardUp);
  board.addEventListener('pointercancel', onBoardUp);
  board.addEventListener('contextmenu', (e) => e.preventDefault());

  setInterval(updateClocks, 100);

  await listen('peers-changed', (p) => { st.peers = p; renderPeers(); });
  await listen('state-changed', () => refresh().catch(console.error));
  await listen('challenge-declined', () => toast('Challenge declined or player unavailable.'));
  await listen('challenge-cancelled', () => toast('Challenge cancelled.'));
  await listen('draw-declined', () => toast('Draw offer declined.'));
  await listen('save-declined', () => toast('Save request declined.'));
  await listen('rematch-declined', () => toast('Rematch declined.'));
  await listen('peer-disconnected', () => toast('Connection lost — trying to reconnect…'));
  await listen('peer-reconnected', () => toast('Reconnected!'));
  await listen('reconnect-failed', () => toast('Could not reconnect.'));
  await listen('net-error', (m) => toast(m));
  await listen('spectator-joined', (name) => toast(`Spectator ${name} came in!`));
  await listen('spectate-ended', () => toast('The game you were watching has ended.'));
  await listen('kicked', () => toast('The host removed you from the game.'));
  await listen('version-mismatch', onVersionMismatch);
  await listen('pin-required', () => void onPinRequired());
  await listen('pin-bad', onPinBad);
  await listen('chat', (p) => {
    const text = typeof p === 'string' ? p : p.text;
    const from = typeof p === 'string' ? null : p.from;
    pushChat(text, false, from);
    if (!chatList && !chatDocked()) {
      st.unread++; updateBadge();
      const who = from || st.session?.opponent?.name;
      const shown = text.length > 160 ? text.slice(0, 157) + '…' : text;
      toast(who ? `${who}: ${shown}` : shown);
    }
  });

  st.profile = await api.getProfile();
  fillLobby();
  st.peers = await api.listPeers();
  renderPeers();
  await refresh();
  initUpdater();
  if (!st.session) showWelcomeOnce();
}


init().catch((e) => { console.error(e); toast('Startup error: ' + (e.message || e)); });