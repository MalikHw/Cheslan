import { api } from './api.js';
import { h, btn, showModal, closeModal } from './ui.js';

const SEEN_KEY = 'cheslan.welcomeSeen';
const ISSUES_URL = 'https://github.com/MalikHw/Cheslan/issues';
const SITE_URL = 'https://malikhw.me/cheslan'; // mmmmmm

const link = (text, href) => h('a', {
  href, target: '_blank', rel: 'noopener noreferrer', text,
  onclick: (e) => {
    e.preventDefault();
    api.openLink(href).catch(() => window.open(href, '_blank', 'noopener'));
  },
});

function seen() { try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; } }
function markSeen() { try { localStorage.setItem(SEEN_KEY, '1'); } catch {} }

export function showWelcomeOnce() {
  if (seen()) return;
  showModal('welcome', () => [
    h('h2', { text: 'Things You Need To Know' }),
    h('ul', { class: 'welcome-list' },
      h('li', {}, 'This game is still in beta. If you find any problem, feel free to open an issue on ', link('GitHub', ISSUES_URL), '!'),
      h('li', {}, 'READ: For the game settings, click the title of the game on top!'),
      h('li', {}, 'This game needs two devices to play together! Tell them to install ChesLan at ', link('malikhw.me/cheslan', SITE_URL), '.'),
      h('li', {}, 'Make sure both devices are connected to the same Wi-Fi, or have Bluetooth on.'),
      h('li', {}, 'If you are both playing on the same device, click the ', h('strong', { text: 'Play Alone' }), ' button.')),
    btn('Got it!', () => closeModal('welcome'), 'btn primary'),
  ], { onClose: markSeen });
}