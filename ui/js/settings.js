import { api } from './api.js';
import { createLiveClassifier } from './review.js';
import { h, btn, toast, showModal, closeModal } from './ui.js';
import { classifyPendingMoves, fillEvals, renderGame } from './session.js';
import { $, st } from './state.js';

// game settings (time control + color)
export const TYPE_LABEL = { '1+0': 'Bullet 1', '1+1': 'Bullet 1+1', '2+1': 'Bullet 2+1', '3+0': 'Blitz 3', '3+2': 'Blitz 3+2', '5+0': 'Blitz 5', '10+0': 'Rapid 10', '10+5': 'Rapid 10+5', '15+10': 'Rapid 15+10' };
export const COLOR_LABEL = { white: 'White', black: 'Black', random: 'Random' };
export const BOARD_THEMES = {
  classic: { name: 'Classic', light: '#e6dcc3', dark: '#4f7a7d' },
  forest: { name: 'Forest', light: '#eeeed2', dark: '#769656' },
  ocean: { name: 'Ocean', light: '#dee3e6', dark: '#506d8a' },
  plum: { name: 'Plum', light: '#f0d9e8', dark: '#8b5a83' },
  slate: { name: 'Slate', light: '#c9d1d9', dark: '#596b7a' },
  walnut: { name: 'Walnut', light: '#f0d9b5', dark: '#b58863' },
  midnight: { name: 'Midnight', light: '#9aa5b8', dark: '#2f3b52' },
  sunset: { name: 'Sunset', light: '#fbe3c8', dark: '#d9776a' },
  mint: { name: 'Mint', light: '#e3f1ea', dark: '#5fa48a' },
  latte: { name: 'Catppuccin Latte', light: '#eff1f5', dark: '#7287fd' },
  frappe: { name: 'Catppuccin Frapp', light: '#c6d0f5', dark: '#626880' },
  macchiato: { name: 'Catppuccin Macchiato', light: '#cad3f5', dark: '#5b6078' },
  mocha: { name: 'Catppuccin Mocha', light: '#bac2de', dark: '#45475a' },
};


export function loadSettings() {
  try {
    Object.assign(st.settings, JSON.parse(localStorage.getItem('cheslan.settings') || '{}'));
    if (!BOARD_THEMES[st.settings.boardTheme]) st.settings.boardTheme = 'classic';
    if (!['drag', 'click', 'both'].includes(st.settings.moveStyle)) st.settings.moveStyle = 'both';
    if (!['none', 'you', 'opponent', 'both'].includes(st.settings.classifications)) st.settings.classifications = 'none';
    if (typeof st.settings.autoQueen !== 'boolean') st.settings.autoQueen = false;
    if (typeof st.settings.bleMode !== 'boolean') st.settings.bleMode = false;
    if (typeof st.settings.evalBar !== 'boolean') st.settings.evalBar = false;
    if (typeof st.settings.roomPin !== 'string') st.settings.roomPin = '';
  } catch {} // ignore
}
export function saveSettings() {
  const out = st.savedPick ? { ...st.settings, ...st.savedPrev } : st.settings;
  try { localStorage.setItem('cheslan.settings', JSON.stringify(out)); } catch { /* ignore */ }
}

export function applyPreferences() {
  const theme = BOARD_THEMES[st.settings.boardTheme] || BOARD_THEMES.classic;
  document.documentElement.style.setProperty('--sq-light', theme.light);
  document.documentElement.style.setProperty('--sq-dark', theme.dark);
  $('app').dataset.moveStyle = st.settings.moveStyle;
  saveSettings();
  if (wantsEngine()) void ensureLiveClassifier().catch((e) => console.error('Stockfish initialization failed:', e));
  if (st.session) { renderGame(); void classifyPendingMoves(); void fillEvals(); }
}

// stockfish is only loaded when classifications or the eval bar are on (default both off)
const wantsEngine = () => st.settings.classifications !== 'none' || st.settings.evalBar;

export function ensureLiveClassifier() {
  if (!st.liveClassifier && !wantsEngine()) return Promise.resolve();
  if (!st.liveClassifier) {
    st.liveClassifier = createLiveClassifier();
    st.classifierReady = st.liveClassifier.ready.then(() => {
      st.classifierLoaded = true;
      void classifyPendingMoves();
      void fillEvals();
    });
  }
  return st.classifierReady;
}

export function setPreference(key, value) {
  st.settings[key] = value;
  applyPreferences();
}

export function getSettings() {
  const { type, initial, bonus, color } = st.settings;
  let i = 0, b = 0;
  if (type === 'custom') { i = initial * 60000; b = bonus * 1000; }
  else if (type !== 'none') { const [m, s] = type.split('+').map(Number); i = m * 60000; b = s * 1000; }
  const pgn = ($('in-pgn') && $('in-pgn').value.trim()) || null;
  return { initial_ms: i, bonus_ms: b, color, pgn };
}

export function describeTc(initialMs, bonusMs) {
  if (!initialMs) return 'No timer';
  const m = initialMs / 60000;
  return bonusMs ? `${m} + ${bonusMs / 1000}` : `${m} min`;
}

export function renderSettings() {
  const { type, initial, bonus, color } = st.settings;
  $('sel-type').value = type;
  $('custom-box').hidden = type !== 'custom';
  $('rng-init').value = initial; $('lbl-init').textContent = initial;
  $('rng-bonus').value = bonus; $('lbl-bonus').textContent = bonus;
  for (const b of document.querySelectorAll('.color-opt')) b.setAttribute('aria-checked', String(b.dataset.color === color));
  let label;
  if (type === 'none') label = 'No timer';
  else if (type === 'custom') label = `Custom ${describeTc(initial * 60000, bonus * 1000)}`;
  else label = TYPE_LABEL[type] || type;
  const hasPgn = $('in-pgn') && $('in-pgn').value.trim();
  $('settings-summary').textContent = `${label} · ${COLOR_LABEL[color]}${hasPgn ? ' · PGN' : ''}`;
}

export function initSettings() {
  loadSettings();
  $('sel-type').addEventListener('change', (e) => { st.settings.type = e.target.value; saveSettings(); renderSettings(); });
  $('rng-init').addEventListener('input', (e) => { st.settings.initial = +e.target.value; saveSettings(); renderSettings(); });
  $('rng-bonus').addEventListener('input', (e) => { st.settings.bonus = +e.target.value; saveSettings(); renderSettings(); });
  for (const b of document.querySelectorAll('.color-opt')) b.addEventListener('click', () => { st.settings.color = b.dataset.color; saveSettings(); renderSettings(); });
  document.addEventListener('pointerdown', (e) => { const d = $('settings'); if (d.open && !d.contains(e.target)) d.open = false; });
  applyPreferences();
  void ensureLiveClassifier().catch((e) => console.error('Stockfish initialization failed:', e));
  void pushRoomPin(false);
  renderSettings();
 }

export function openAppSettings() {
  const build = () => [
    h('header', { class: 'settings-modal-header' },
      h('h2', { text: 'Settings' }),
      btn('Close', () => closeModal('preferences'))),
    h('div', { class: 'field' }, h('span', { text: 'Board theme' }),
      h('div', { class: 'theme-options', role: 'radiogroup', 'aria-label': 'Board theme' },
      Object.entries(BOARD_THEMES).map(([id, theme]) =>
        h('button', {
        class: 'theme-option',
        type: 'button',
        role: 'radio',
        'aria-checked': String(st.settings.boardTheme === id),
        onclick: () => { setPreference('boardTheme', id); showModal('preferences', build); },
         },
        h('span', { class: 'theme-preview' },
        h('i', { style: `background:${theme.light}` }),
        h('i', { style: `background:${theme.dark}` })),
        h('span', { text: theme.name })))),
     ),
    h('div', { class: 'field' }, h('span', { text: 'Moving type' }),
      preferenceOptions('moveStyle', [['drag', 'Drag'], ['click', 'Click'], ['both', 'Both']], build)),
    h('div', { class: 'field' }, h('span', { text: 'Auto promote to queen' }),
      preferenceOptions('autoQueen', [[false, 'Off'], [true, 'On']], build),
      h('small', { class: 'muted', text: 'Skips the promotion popup and always promotes to a queen.' })),
    h('div', { class: 'field' }, h('span', { text: 'Move classifications' }),
      preferenceOptions('classifications', [['none', 'None'], ['you', 'You'], ['opponent', 'Opponent'], ['both', 'Both']], build),
      h('small', { class: 'muted', text: st.settings.classifications === 'none' ? 'Move analysis is off.' : st.classifierLoaded ? 'Stockfish is ready for move analysis.' : 'Stockfish loads in the background before a game starts.' })),
    h('div', { class: 'field' }, h('span', { text: 'Eval bar' }),
      preferenceOptions('evalBar', [[false, 'Off'], [true, 'On']], build),
      h('small', { class: 'muted', text: 'A Stockfish evaluation bar next to the board. The evaluation is saved with the game in your history.' })),
    pinField(build),
  ];
  showModal('preferences', build, { cardClass: 'preferences-modal', backdropClose: true });
}

export function preferenceOptions(key, options, build) {
  return h('div', { class: 'preference-options', role: 'radiogroup' },
    options.map(([value, label]) => h('button', {
      class: 'btn',
      type: 'button',
      role: 'radio',
      'aria-checked': String(st.settings[key] === value),
      onclick: () => { setPreference(key, value); showModal('preferences', build); },
    }, label)));
}


// room PIN (off by default)
export const PIN_MIN = 4, PIN_MAX = 16;

export async function pushRoomPin(announce = true) {
  try {
    const on = await api.setRoomPin(st.settings.roomPin || null);
    if (announce) toast(on ? 'Room PIN is on. Opponents need it to challenge or watch you.' : 'Room PIN is off.');
  } catch (e) {
    st.settings.roomPin = '';
    saveSettings();
    if (announce) toast(e.message || String(e));
  }
}

function pinField(build) {
  const input = h('input', { type: 'password', maxlength: String(PIN_MAX), autocomplete: 'off', spellcheck: 'false', placeholder: `${PIN_MIN}-${PIN_MAX} characters`, value: st.settings.roomPin });
  const on = !!st.settings.roomPin;
  return h('div', { class: 'field' }, h('span', { text: 'Room PIN' }),
    h('div', { class: 'pin-row' }, input,
      btn(on ? 'Update' : 'Set', async () => {
        const v = input.value.trim();
        if (v.length < PIN_MIN || v.length > PIN_MAX) { toast(`The PIN needs ${PIN_MIN}-${PIN_MAX} characters.`); return; }
        st.settings.roomPin = v; saveSettings(); await pushRoomPin(); showModal('preferences', build);
      }),
      on ? btn('Remove', async () => { st.settings.roomPin = ''; saveSettings(); await pushRoomPin(); showModal('preferences', build); }) : null),
    h('small', { class: 'muted', text: on ? 'On: players need this PIN to challenge or watch you, and the game is encrypted with it. Share it only with people you want to play.' : 'Off: anyone on your network can challenge you. Set a PIN to require it (and encrypt the game). A short PIN keeps strangers out, a longer one also resists snooping.' }));
}