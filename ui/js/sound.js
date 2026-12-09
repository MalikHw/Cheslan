import { $, st } from './state.js';

const FILES = { move: 'Move', capture: 'Capture', check: 'Confirmation', low: 'LowTime', end: 'GenericNotify' };
const cache = {};
let ext = null;

const format = () => {
  if (!ext) ext = document.createElement('audio').canPlayType('audio/mpeg') ? 'mp3' : 'ogg';
  return ext;
};

export function playSound(name) {
  if (st.muted || !FILES[name]) return;
  try {
    let a = cache[name];
    if (!a) { a = new Audio(`assets/sounds/${FILES[name]}.${format()}`); a.preload = 'auto'; cache[name] = a; }
    a.currentTime = 0;
    void a.play().catch(() => { /* autoplay rules or no audio device: stay quiet */ });
  } catch { /* ignore */ }
}

export function soundForMove(prev, next) {
  if (next.check_sq != null) return 'check';
  if (prev && next.pieces.length < prev.pieces.length) return 'capture';
  return 'move';
}

export function renderMute() {
  const b = $('btn-mute');
  b.classList.toggle('on', st.muted);
  b.setAttribute('aria-pressed', String(st.muted));
  b.title = st.muted ? 'Sound is off (tap to unmute)' : 'Mute sounds';
}

export function initSound() {
  try { st.muted = localStorage.getItem('cheslan.muted') === '1'; } catch { /* ignore */ }
  $('btn-mute').addEventListener('click', () => {
    st.muted = !st.muted;
    try { localStorage.setItem('cheslan.muted', st.muted ? '1' : '0'); } catch {}
    renderMute();
    if (!st.muted) playSound('move');
  });
  renderMute();
}