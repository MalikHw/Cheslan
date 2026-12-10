import { sacrificeAlongPv } from './fen.js';

// stockfish wasm single threaded
const ENGINE_URL = 'vendor/stockfish/stockfish-19-lite-single.js';
const DEPTH = 12;
const MOVETIME_MS = 2500; // safety cap per position (slow phones)
const MATE = 10000;

// engine score -> centipawns from the side to move's view. Mate scores sit just under +-10000 (closer = faster mate)
const encodeScore = (kind, v) => (kind === 'cp' ? v : v > 0 ? MATE - v : -(MATE + v));

export class Engine {
  constructor(url = ENGINE_URL) {
    this.w = new Worker(url);
    this.subs = new Set();
    this.error = null;
    this.multipv = 1;
    this.queue = Promise.resolve(); // searches share one worker: run them one at a time
    this.w.onmessage = (e) => { const line = typeof e.data === 'string' ? e.data : String(e.data); for (const f of [...this.subs]) f(line); };
    this.w.onerror = (e) => {
      this.error = new Error(e.message || 'Stockfish worker failed to load.');
      for (const f of [...this.subs]) f('');
    };
  }
  send(c) { this.w.postMessage(c); }
  waitFor(pred) {
    return new Promise((res, rej) => {
      if (this.error) { rej(this.error); return; }
      const f = (l) => {
        if (this.error) { this.subs.delete(f); rej(this.error); }
        else if (pred(l)) { this.subs.delete(f); res(l); }
      };
      this.subs.add(f);
    });
  }
  async init() {
    this.send('uci'); await this.waitFor((l) => l === 'uciok');
    this.send('isready'); await this.waitFor((l) => l === 'readyok');
  }
  option(name, value) { this.send(`setoption name ${name} value ${value}`); }
  newGame() { this.send('ucinewgame'); }

  search(fen, go, multipv = 1) {
    const run = () => this._search(fen, go, multipv);
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
  async _search(fen, go, multipv) {
    if (this.multipv !== multipv) { this.option('MultiPV', multipv); this.multipv = multipv; }
    const lines = new Map();
    const track = (l) => {
      if (!l.startsWith('info') || !l.includes(' score ') || / (lower|upper)bound/.test(l)) return;
      const sc = /score (cp|mate) (-?\d+)/.exec(l);
      if (!sc) return;
      const rank = Number((/ multipv (\d+)/.exec(l) || [])[1] || 1);
      const pv = ((/ pv (.*)$/.exec(l) || [])[1] || '').trim().split(/\s+/).filter(Boolean);
      lines.set(rank, { score: encodeScore(sc[1], parseInt(sc[2], 10)), mate: sc[1] === 'mate' ? parseInt(sc[2], 10) : null, pv });
    };
    this.subs.add(track);
    this.send('position fen ' + fen);
    this.send(go);
    const bm = await this.waitFor((l) => l.startsWith('bestmove'));
    this.subs.delete(track);
    const best = (bm.split(/\s+/)[1] || '').trim();
    return { best, lines: [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v) };
  }

  // white's pov: { whiteCp, mate, best, pv, alt } (alt = the 2nd best line, when asked for)
  async analyse(fen, depth = DEPTH, movetimeMs = MOVETIME_MS, multipv = 2) {
    const { best, lines } = await this.search(fen, `go depth ${depth} movetime ${movetimeMs}`, multipv);
    const sign = fen.split(' ')[1] === 'w' ? 1 : -1;
    const top = lines[0] || { score: 0, mate: null, pv: [] };
    const alt = lines[1] ? { whiteCp: lines[1].score * sign } : null;
    return { whiteCp: top.score * sign, mate: top.mate == null ? null : top.mate * sign, best, pv: top.pv, alt };
  }
  terminate() { this.w.terminate(); }
}

export const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-MATE, Math.min(MATE, cp)))) - 1);
const moveAccuracy = (loss) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));

export const isMateScore = (cp) => Math.abs(cp) >= MATE - 500;
export function evalLabel(cp) {
  if (cp == null) return '';
  if (isMateScore(cp)) {
    const n = MATE - Math.abs(cp);
    return n === 0 ? (cp > 0 ? '1-0' : '0-1') : `M${n}`;
  }
  const v = Math.abs(cp) / 100;
  return (cp > 0 ? '+' : cp < 0 ? '-' : '') + v.toFixed(1);
}
export const evalFraction = (cp) => (cp == null ? 0.5 : winPct(cp) / 100);
export const CLASSES = ['checkmate', 'forced', 'brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'miss', 'mistake', 'blunder'];
const clampCp = (cp) => Math.max(-1000, Math.min(1000, cp));

export function classify({ loss, isBest, wpBefore, wpAfter, cpBefore, cpAfter, sacrifice, altWp, book, prevBad, mate, forced }) {
  if (forced) return 'forced'; // the only legal move
  if (mate) return 'checkmate'; // the move that delivered mate
  const swing = clampCp(cpBefore) - clampCp(cpAfter);
  if (sacrifice >= 2 && (isBest || loss < 2) && wpAfter >= 45 && wpBefore < 92) return 'brilliant';
  if (isBest && altWp != null && wpBefore - altWp >= 15 && wpBefore < 90 && wpAfter >= wpBefore - 2) return 'great';

  const decided = wpBefore >= 90 && wpAfter >= 75; // still totally winning: shuffling the win isn't a real error
  if (prevBad && wpBefore >= 55 && loss >= 10 && swing >= 70) return 'miss'; // failed to punish the opponent's error
  if (loss >= 20 && swing >= 150 && !decided) return 'blunder';
  if (loss >= 10 && swing >= 70 && !decided) return 'mistake';
  if (loss >= 5 && swing >= 25) return 'inaccuracy';
  if (book) return 'book';
  if (isBest || loss <= 0.5) return 'best';
  if (loss < 2) return 'excellent';
  return 'good';
}

function judge(ply, before, after, prevBad) {
  const sign = ply.mover === 'white' ? 1 : -1;
  const cpBefore = before.whiteCp * sign;
  const cpAfter = ply.after_state === 'mate' ? MATE : ply.after_state === 'draw' ? 0 : after.whiteCp * sign;
  const wpBefore = winPct(cpBefore), wpAfter = winPct(cpAfter);
  const loss = Math.max(0, wpBefore - wpAfter);
  return {
    loss, wpBefore, wpAfter, cpBefore, cpAfter,
    isBest: ply.uci === before.best,
    sacrifice: ply.after_state === 'none' ? sacrificeAlongPv(ply.fen_before, ply.uci, after.pv, ply.mover) : 0,
    altWp: before.alt ? winPct(before.alt.whiteCp * sign) : null,
    book: ply.book,
    prevBad,
    mate: ply.after_state === 'mate',
    forced: ply.legal_count === 1,
  };
}
const isBad = (cls) => cls === 'mistake' || cls === 'blunder';

export function createLiveClassifier() {
  const engine = new Engine();
  const ready = engine.init();
  const cache = new Map();
  let previousFen = null;
  let prevBad = false;
  const analyse = async (fen) => {
    if (!cache.has(fen)) cache.set(fen, engine.analyse(fen, 10, 450));
    try { return await cache.get(fen); } catch (e) { cache.delete(fen); throw e; }
  };
  return {
    ready,
    reset() { previousFen = null; prevBad = false; },
    async evalFen(fen) { await ready; return analyse(fen); },
    async classify(ply) {
      await ready;
      const before = await analyse(ply.fen_before);
      const after = await analyse(ply.fen_after);
      const result = classify(judge(ply, before, after, previousFen === ply.fen_before ? prevBad : false));
      prevBad = isBad(result);
      previousFen = ply.fen_after;
      return result;
    },
    terminate() { engine.terminate(); },
  };
}

export async function analysePositions(fens, onProgress, token) {
  const eng = new Engine();
  try {
    await eng.init();
    const out = [];
    for (let i = 0; i < fens.length; i++) {
      if (token && token.cancelled) return null;
      out.push((await eng.analyse(fens[i], 10, 400, 1)).whiteCp);
      if (onProgress) onProgress(i + 1, fens.length);
    }
    return out;
  } finally {
    eng.terminate();
  }
}
export async function runReview(plies, onProgress, token) {
  const eng = new Engine();
  try {
    await eng.init();
    const n = plies.length;
    const evals = [];
    for (let i = 0; i < n; i++) {
      if (token.cancelled) return null;
      evals.push(await eng.analyse(plies[i].fen_before));
      onProgress(i + 1, n);
    }
    const res = {};
    for (const c of ['white', 'black']) res[c] = { counts: Object.fromEntries(CLASSES.map((k) => [k, 0])), accSum: 0, moves: 0 };
    let prevBad = false;
    for (let i = 0; i < n; i++) {
      const p = plies[i];
      const after = i + 1 < n ? evals[i + 1] : (p.after_state === 'none' ? await eng.analyse(p.fen_after) : null);
      const j = judge(p, evals[i], after, prevBad);
      const cls = classify(j);
      prevBad = isBad(cls);
      const r = res[p.mover];
      r.counts[cls]++; r.accSum += moveAccuracy(j.loss); r.moves++;
    }
    for (const c of ['white', 'black']) {
      res[c].accuracy = res[c].moves ? Math.round((res[c].accSum / res[c].moves) * 10) / 10 : null;
      delete res[c].accSum;
    }
    return res;
  } finally {
    eng.terminate();
  }
}