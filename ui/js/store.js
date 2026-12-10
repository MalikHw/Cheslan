// Local game history + "Saved for later" games (localStorage, newest first)
const MAX_ENTRIES = 100;
const HISTORY_KEY = 'cheslan.history';
const SAVED_KEY = 'cheslan.saved';

function read(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v.filter((e) => e && typeof e.pgn === 'string' && e.opp && typeof e.opp.name === 'string') : [];
  } catch { return []; }
}
function write(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list.slice(0, MAX_ENTRIES))); return true; } catch { return false; }
}
function store(key) {
  return {
    list: () => read(key),
    add(entry) { const l = read(key); l.unshift(entry); return write(key, l); },
    update(id, patch) { const l = read(key); const e = l.find((x) => x.id === id); if (!e) return false; Object.assign(e, patch); return write(key, l); },
    remove(id) { return write(key, read(key).filter((e) => e.id !== id)); },
    clear: () => write(key, []),
  };
}

export const history = store(HISTORY_KEY);
export const saved = store(SAVED_KEY);
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);