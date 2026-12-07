const PIECE_KIND = { n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const PROMO_KIND = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };

const COORD_RE = /^([a-h][1-8])-?([a-h][1-8])=?([qrbn])?$/;
const CASTLE_RE = /^[oO0]-?[oO0](-?[oO0])?$/;
const PAWN_RE = /^([a-h])?([1-8])?[x:-]?([a-h][1-8])=?([QRBNqrbn])?$/;
const PIECE_RE = /^([NBRQKnbrqk])([a-h])?([1-8])?[x:-]?([a-h][1-8])=?([QRBNqrbn])?$/;

const fileOf = (c) => c.charCodeAt(0) - 97;
const square = (name) => fileOf(name[0]) + (Number(name[1]) - 1) * 8;

// moves that share one from/to pair (promotion variants) -> a result, an ambiguity error, or null when empty 
function toResult(moves) {
  const pairs = new Set(moves.map((m) => m.from * 64 + m.to));
  if (pairs.size === 0) return null;
  if (pairs.size > 1) return { error: 'Ambiguous move: add the file or rank (e.g. Nbd2).' };
  return { from: moves[0].from, to: moves[0].to, targets: moves };
 }

function parse(legal, kindAt, text) {
  let m = COORD_RE.exec(text);
  if (m) {
    const from = square(m[1]), to = square(m[2]);
    return toResult(legal.filter((x) => x.from === from && x.to === to && (!m[3] || x.promo === PROMO_KIND[m[3]])));
   }

  m = CASTLE_RE.exec(text);
  if (m) {
    const toFile = m[1] ? 2 : 6; // a third "o" = queenside
    return toResult(legal.filter((x) => kindAt(x.from) === 'king' && (x.from & 7) === 4 && (x.to & 7) === toFile && (x.from >> 3) === (x.to >> 3)));
   }

  const find = (kind, fromFile, fromRank, to, promo) => toResult(legal.filter((x) =>
    kindAt(x.from) === kind && x.to === to
    && (fromFile == null || (x.from & 7) === fromFile)
    && (fromRank == null || (x.from >> 3) === fromRank)
    && (kind !== 'pawn' || fromFile != null || (x.from & 7) === (x.to & 7)) // a pawn move without a file = push
    && (!promo || x.promo === PROMO_KIND[promo.toLowerCase()])));

  // a lowercase "b" may be the b-file (bxc3), so the pawn reading goes first (an uppercase "B" is always a bishop)
  if (text[0] !== 'B') {
    const p = PAWN_RE.exec(text);
    if (p) {
      const fromFile = p[1] ? fileOf(p[1]) : null;
      const fromRank = fromFile != null && p[2] ? Number(p[2]) - 1 : null;
      const r = find('pawn', fromFile, fromRank, square(p[3]), p[4]);
      if (r) return r;
     }
   }

  const q = PIECE_RE.exec(text);
  if (q) return find(PIECE_KIND[q[1].toLowerCase()], q[2] ? fileOf(q[2]) : null, q[3] ? Number(q[3]) - 1 : null, square(q[4]), q[5]);
  return null;
 }

// -> { from, to, targets } | { error }
export function resolveMove(legal, kindAt, raw) {
  const text = raw.replace(/[+#!?]+$/, '');
  return parse(legal, kindAt, text) || parse(legal, kindAt, text.toLowerCase()) // caps lock friendly
    || { error: `No legal move "${raw}".` };
 }