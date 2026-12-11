import { api, bt } from './api.js';
import { openCropper } from './crop.js';
import { h, btn, toast, setAvatar, showModal, closeModal } from './ui.js';
import { clearSavedPick } from './history.js';
import { describeTc, ensureLiveClassifier, getSettings, saveSettings } from './settings.js';
import { $, st } from './state.js';

// lobby / onboarding
export function fillLobby() {
  if (st.profile) $('in-name').value = st.profile.name;
  setAvatar($('avatar-preview'), { name: $('in-name').value || '?', avatar: st.pending?.dataUrl ?? st.profile?.avatar });
}

export function renderPeers() {
  const list = $('peer-list');
  const source = st.settings.bleMode ? st.bt.peers : st.peers;
  list.replaceChildren();
  if (st.selected && st.selected !== ALONE && !source.some((p) => p.id === st.selected)) st.selected = null;
  const alone = h('li', {
    class: 'peer alone', role: 'option', tabindex: '0', 'aria-selected': String(st.selected === ALONE),
    onclick: () => { st.selected = ALONE; renderPeers(); },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); st.selected = ALONE; renderPeers(); } },
  }, h('div', { class: 'avatar md alone-avatar', text: '♞' }), h('span', { class: 'pn', text: 'Play Alone' }), h('span', { class: 'os', text: 'Same device or Bot' }));
  list.append(alone);
  for (const p of source) {
  const av = h('div', { class: 'avatar md' });
  setAvatar(av, p);
  const li = h('li', {
    class: 'peer', role: 'option', tabindex: '0', 'aria-selected': String(p.id === st.selected),
    onclick: () => { st.selected = p.id; renderPeers(); },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); st.selected = p.id; renderPeers(); } },
  }, av, h('span', { class: 'pn', text: p.name }), p.in_game && h('span', { class: 'os ingame', text: 'In game' }), p.locked && h('span', { class: 'os locked', text: 'PIN' }), h('span', { class: 'os', text: p.os }));
  list.append(li);
  }
  $('peer-empty').hidden = source.length > 0;
}

export const ALONE = '__alone__';

export async function saveProfile() {
  const prof = await api.saveProfile($('in-name').value, st.pending?.png ?? null, st.pending?.thumb ?? null);
  st.profile = prof;
  st.pending = null;
  $('in-name').value = prof.name;
  fillLobby();
  return prof;
}

export async function onConfirm() {
  try {
  await saveProfile();
  if (!st.selected) { toast('Saved. Pick a player from the list to start a game.'); return; }
  $('settings').open = false;
  if (st.selected === ALONE) { openPlayAlone(); return; }
  if (st.settings.bleMode) { await challengeOverBle(); return; }
  const target = st.peers.find((p) => p.id === st.selected);
  if (target && warnVersion(target)) return;
  if (target && target.in_game) { askSpectate(target); return; }
  const pin = target && target.locked ? await askPin(target.name) : undefined;
  if (pin === null) return; // cancelled
  await ensureLiveClassifier();
  await api.challenge(st.selected, getSettings(), pin);
  clearSavedPick();
  } catch (e) { toast(e); }
}

// bt Mode (bluetooth RFCOMM instead of LAN, android)
export function renderBle() {
  const on = st.settings.bleMode;
  $('chk-bt').checked = on;
  $('bt-tools').hidden = !on;
  $('ip-box').hidden = on;
  $('peers-title').textContent = on ? 'Nearby ChesLan players (Bluetooth)' : 'Players on your network';
  $('peer-empty').textContent = !on ? 'Looking for other ChesLan players on this Wi-Fi/LAN'
    : st.bt.scanning ? 'Looking for devices that have ChesLan open…'
    : 'No ChesLan devices found. Open ChesLan with Bluetooth Mode on there, ask them to tap "Make me visible", then tap Scan.';
  $('btn-bt-scan').textContent = st.bt.scanning ? 'Stop' : 'Scan';
  renderPeers();
}

export async function setBleMode(on) {
  if (on && !(await bt.available())) { toast('Bluetooth Mode needs a device with Bluetooth.'); on = false; }
  st.settings.bleMode = on;
  saveSettings();
  st.selected = null;
  if (on) bt.requestPermissions(); // answer arrives as a 'permission' event -> startBle()
  else { bt.stopScan(); bt.stopServer(); st.bt.scanning = false; st.bt.peers = []; }
  renderBle();
}

export async function startBle() {
  try {
    await bt.startServer(await api.getGamePort()); // incoming Bluetooth links get handed to the normal game listener
    st.bt.peers = [];
    await bt.scan();
  } catch (e) { toast(e); }
  renderBle();
}

export function upsertBlePeer(d) {
  const name = (d.name || '').trim().slice(0, 32) || d.address;
  const peer = { id: d.address, name, os: d.known ? 'ChesLan' : 'Bluetooth', avatar: null, in_game: false, known: !!d.known };
  const i = st.bt.peers.findIndex((p) => p.id === d.address);
  if (i >= 0) st.bt.peers[i] = peer; else st.bt.peers.push(peer);
  st.bt.peers.sort((a, b) => Number(b.known) - Number(a.known) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  renderPeers();
}

window.cheslanBtEvent = (raw) => { // called by BtBridge.kt
  let e;
  try { e = JSON.parse(raw); } catch { return; }
  switch (e.type) {
    case 'permission':
      if (e.granted && st.settings.bleMode) void startBle();
      else if (!e.granted && st.settings.bleMode) { toast('Bluetooth permission / Bluetooth itself is off, so bt Mode was turned off.'); setBleMode(false); }
      break;
    case 'device': upsertBlePeer(e); break;
    case 'scan': st.bt.scanning = !!e.running; renderBle(); break;
    case 'discoverable': toast(e.granted ? 'Visible to nearby devices for 5 minutes.' : 'You did not allow visibility.'); break;
    case 'error': toast(e.message); break;
    default: break;
  }
};

export async function challengeOverBle() {
  const dev = st.bt.peers.find((p) => p.id === st.selected);
  if (!dev) { toast('That device is gone from the list. Scan again.'); return; }
  await ensureLiveClassifier();
  const port = bt.connect(dev.id); // local port of the bridge to that device (BtBridge.kt)
  if (!port) { toast('Could not open a Bluetooth link.'); return; }
  await api.challengeBridge(port, dev.name, getSettings());
  clearSavedPick();
}

export async function initBle() {
  const toggle = document.querySelector('.bt-toggle');
  const supported = await bt.available();
  if (!supported) { // now on win+linux+Android
    if (toggle) toggle.hidden = true;
    st.settings.bleMode = false;
    renderBle();
    return;
  }
  $('chk-bt').addEventListener('change', (e) => setBleMode(e.target.checked));
  $('btn-bt-scan').addEventListener('click', () => { if (st.bt.scanning) bt.stopScan(); else { st.bt.peers = []; renderPeers(); bt.scan(); } });
  $('btn-bt-visible').addEventListener('click', () => bt.makeDiscoverable());
  if (st.settings.bleMode) bt.requestPermissions();
  renderBle();
}

export function askSpectate(peer) {
  showModal('spectate-ask', () => [
  h('h2', { text: 'In a game' }),
  playerRow(peer),
  h('p', { class: 'sub', text: 'This person is in a game. Want to spectate?' }),
  h('div', { class: 'btn-grid' },
    btn('No', () => closeModal('spectate-ask')),
    btn('Yes', async () => {
    closeModal('spectate-ask');
    try { await ensureLiveClassifier(); await spectateWithPin(peer); } catch (e) { toast(e); }
    }, 'btn primary')),
  ], { backdropClose: true });
}

export async function onPickFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const res = await openCropper(f);
  if (res) { st.pending = res; fillLobby(); } else toast('Could not use that image.');
}

export async function onConnectIp() {
  try {
  await saveProfile();
  await ensureLiveClassifier();
  await api.challengeIp($('in-ip').value, getSettings()); // a PIN room asks for its PIN through the "pin-required" event
  clearSavedPick();
  } catch (e) { toast(e); }
}

// dialogs driven by phase
export function playerRow(p) {
  const av = h('div', { class: 'avatar md' });
  setAvatar(av, p);
  return h('div', { class: 'who' }, av, h('div', {}, h('strong', { text: p.name }), h('div', { class: 'muted', text: p.os })));
}

export function colorLineForIncoming(pref) {
  if (pref === 'white') return 'You play Black';
  if (pref === 'black') return 'You play White';
  return 'colors are random';
}

export function syncPhaseDialogs(ph) {
  if (ph.phase === 'incoming' && ph.peer) {
  const tcText = ph.settings ? describeTc(ph.settings.initial_ms, ph.settings.bonus_ms) : '';
  const colText = ph.settings ? colorLineForIncoming(ph.settings.color) : '';
  showModal('challenge-in', () => [
    h('h2', { text: 'Challenge!' }),
    playerRow(ph.peer),
    h('p', { class: 'sub', text: 'wants to play a game of chess.' }),
    ph.settings && h('p', { class: 'muted', text: `${tcText}  ${colText}` }),
    h('div', { class: 'btn-grid' },
    btn('Decline', () => api.respondChallenge(false).catch(toast)),
    btn('Accept', async () => { try { await ensureLiveClassifier(); await api.respondChallenge(true); } catch (e) { toast(e); } }, 'btn primary')),
  ]);
  } else closeModal('challenge-in');

  if (ph.phase === 'outgoing' && ph.peer) {
  showModal('challenge-out', () => [
    h('h2', { text: 'Waiting' }),
    playerRow(ph.peer),
    h('p', { class: 'sub', text: 'Waiting for them to accept your challenge.' }),
    btn('Cancel', () => api.cancelChallenge().catch(toast)),
  ]);
  } else closeModal('challenge-out');
}

// own IP (for connect by IP)
export async function refreshMyIp() {
  let text = 'Unavailable';
  try {
    const ips = await api.getLocalIps();
    if (Array.isArray(ips) && ips.length) text = ips.join(', ');
  } catch { /* keep "Unavailable" */ }
  $('my-ip').textContent = `Your IP: ${text}`;
}

// protocol version + room PIN prompts
export const versionText = (theirs, mine) => (theirs > mine
  ? 'Opponent has a newer protocol version. Please update ChesLan'
  : 'Opponent has an older protocol version. Please tell them to update ChesLan');

function showVersionWarning(text) {
  showModal('version-warning', () => [
    h('h2', { text: 'Different ChesLan version' }),
    h('p', { class: 'sub', text }),
    btn('OK', () => closeModal('version-warning'), 'btn primary'),
  ], { backdropClose: true });
}

// true = versions differ, the warning is up and the request should not be sent
export function warnVersion(peer) {
  const mine = st.profile && st.profile.proto;
  if (!peer || !peer.proto || !mine || peer.proto === mine) return false;
  showVersionWarning(versionText(peer.proto, mine));
  return true;
}

export function onVersionMismatch({ theirs, mine }) {
  closeModal('challenge-out');
  showVersionWarning(versionText(theirs, mine));
}

export function askPin(name, retry = false) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; closeModal('pin-prompt'); resolve(v); };
    const input = h('input', { type: 'password', maxlength: '16', autocomplete: 'off', spellcheck: 'false', placeholder: 'PIN' });
    const go = () => { const v = input.value.trim(); if (v) finish(v); else toast('Type the PIN first.'); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    showModal('pin-prompt', () => [
      h('h2', { text: 'Room PIN' }),
      h('p', { class: 'sub', text: retry ? 'That PIN was wrong. Try again.' : `${name || 'This player'} protects their room with a PIN.` }),
      input,
      h('div', { class: 'btn-grid' }, btn('Cancel', () => finish(null)), btn('Continue', go, 'btn primary')),
    ], { onClose: () => finish(null) });
    setTimeout(() => input.focus(), 50);
  });
}

async function spectateWithPin(peer) {
  try {
    await api.spectate(peer.id);
  } catch (e) {
    if (String(e) !== 'PIN_REQUIRED') throw e;
    let retry = false;
    for (;;) {
      const pin = await askPin(peer.name, retry);
      if (pin === null) return;
      try { await api.spectate(peer.id, pin); return; } catch (e2) {
        if (String(e2) !== 'Wrong PIN.') throw e2;
        retry = true;
      }
    }
  }
}

// the host asked for a PIN while we connect (connect by IP / Bluetooth): answer on the same link
export async function onPinRequired() {
  const ph = await api.getPhase();
  const pin = await askPin(ph && ph.peer ? ph.peer.name : '');
  if (pin === null) { await api.cancelChallenge().catch(() => {}); return; }
  try { await api.submitPin(pin); } catch (e) { toast(e); }
}

export function onPinBad() {
  closeModal('challenge-out');
  toast('Wrong PIN.');
}

// Play Alone
export const BOT_LEVELS = [
  { id: 'easy', name: 'Easy', sub: 'Beginner', color: '#35c9e8' },
  { id: 'normal', name: 'Normal', sub: 'Plays casually', color: '#5fd35f' },
  { id: 'hard', name: 'Hard', sub: 'Club player', color: '#f2b233' },
  { id: 'harder', name: 'Harder', sub: 'Strong amateur', color: '#ef7d2d' },
  { id: 'insane', name: 'Insane', sub: 'Grandmaster', color: '#e24d9a' },
  { id: 'demon', name: 'Demon', sub: 'Full strength', color: '#d1332e' },
];

export function openPlayAlone() {
  showModal('play-alone', () => [
    h('h2', { text: 'Play Alone' }),
    h('div', { class: 'alone-options' },
      h('button', { class: 'btn alone-opt', type: 'button', onclick: () => startAlone('local') },
        h('strong', { text: '2 Players' }), h('small', { text: 'Pass the phone around' })),
      h('button', { class: 'btn alone-opt', type: 'button', onclick: openBotLevels },
        h('strong', { text: 'Vs Bot' }), h('small', { text: 'Stockfish, six difficulties' }))),
    btn('Cancel', () => closeModal('play-alone')),
  ], { backdropClose: true });
}

function openBotLevels() {
  showModal('play-alone', () => [
    h('h2', { text: 'Choose difficulty' }),
    h('div', { class: 'bot-levels' }, BOT_LEVELS.map((l) =>
      h('button', { class: 'btn bot-level', type: 'button', style: `--lvl:${l.color}`, onclick: () => startAlone('bot', l.id) },
        h('i', { class: 'lvl-dot', 'aria-hidden': 'true' }), h('strong', { text: l.name }), h('small', { text: l.sub })))),
    btn('Back', openPlayAlone),
  ], { backdropClose: true });
}

async function startAlone(mode, level) {
  closeModal('play-alone');
  try {
    await ensureLiveClassifier();
    await api.startSolo(mode, level, getSettings());
    clearSavedPick();
  } catch (e) { toast(e); }
}