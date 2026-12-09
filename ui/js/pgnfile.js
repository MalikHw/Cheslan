import { api } from './api.js';
import { toast } from './ui.js';

// save a .pgn file: Android bridge (MediaStore) -> Rust command (Downloads folder) -> clipboard as a last resort
export function pgnFileName(white, black, when = new Date()) {
  const clean = (n) => String(n || 'player').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 24);
  const d = new Date(when);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `cheslan-${clean(white)}-vs-${clean(black)}-${date}.pgn`;
}

export async function savePgn(filename, text) {
  try {
    if (window.CheslanFiles && window.CheslanFiles.savePgn) {
      const where = window.CheslanFiles.savePgn(filename, text);
      if (where) { toast(`Saved to ${where}`); return; }
    }
    const path = await api.savePgnFile(filename, text);
    toast(`Saved to ${path}`);
  } catch (e) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Couldn't write the file, so the PGN was copied instead.");
    } catch { toast(`Couldn't save the PGN: ${e && e.message ? e.message : e}`); }
  }
}