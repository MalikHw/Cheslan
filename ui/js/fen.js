const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

export function parseBoard(fen) {
  const board = new Array(64).fill(null);
  const rows = fen.split(' ')[0].split('/');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r] || '') {
      if (/\d/.test(ch)) f += Number(ch);
      else board[(7 - r) * 8 + f++] = ch;
    }
  }
  return board;
}

const sq = (name) => (name.charCodeAt(0) - 97) + (Number(name[1]) - 1) * 8;

export function applyUci(board, uci) {
  const from = sq(uci.slice(0, 2)), to = sq(uci.slice(2, 4));
  const piece = board[from];
  if (!piece) return;
  const lower = piece.toLowerCase();
  if (lower === 'p' && (from & 7) !== (to & 7) && !board[to]) board[(from & ~7) + (to & 7)] = null; // en passant
  if (lower === 'k' && Math.abs((to & 7) - (from & 7)) === 2) { // castling: bring the rook along
    const rank = from & ~7;
    if (to > from) { board[rank + 5] = board[rank + 7]; board[rank + 7] = null; }
    else { board[rank + 3] = board[rank]; board[rank] = null; }
  }
  board[to] = piece;
  board[from] = null;
  if (uci[4]) board[to] = piece === piece.toUpperCase() ? uci[4].toUpperCase() : uci[4].toLowerCase();
}

// material of `color` minus material of the other side
export function balance(board, color) {
  let d = 0;
  for (const p of board) {
    if (!p) continue;
    const v = VALUE[p.toLowerCase()];
    d += (p === p.toUpperCase()) === (color === 'white') ? v : -v;
  }
  return d;
}

export function sacrificeAlongPv(fenBefore, uci, pvAfter, mover, horizon = 6) {
  const board = parseBoard(fenBefore);
  const start = balance(board, mover);
  applyUci(board, uci);
  const line = (pvAfter || []).slice(0, horizon);
  let upto = line.length >= 2 ? line.length - (line.length % 2) : line.length;
  for (let i = 0; i < upto; i++) applyUci(board, line[i]);
  return start - balance(board, mover);
}