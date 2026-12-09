export const $ = (id) => document.getElementById(id);
export const PIECE_DIR = 'assets/pieces/'; // files: white|black + pawn|knight|bishop|rook|queen|king + .svg
export const pieceSrc = (color, kind) => `${PIECE_DIR}${color}${kind}.svg`;
export const PROMO_CHAR = { queen: 'q', rook: 'r', bishop: 'b', knight: 'n' };
export const sqName = (sq) => 'abcdefgh'[sq & 7] + ((sq >> 3) + 1);
export const MAX_CHAT = 500;
export const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const st = {
  profile: null,
  peers: [],
  selected: null,
  pending: null, // cropped avatar {png, thumb, dataUrl} not yet saved
  session: null,
  sel: null, // selected square on board
  drag: null, // active drag {from, ghost, moved, wasSel, last:{x,y}}
  anim: null, // animation hint for the next render
  premoveQueue: [],
  annot: { arrows: [], squares: [] }, // arrows / square highlights
  arrowDraft: null,
  hold: null,
  bt: { scanning: false, peers: [] },
  lowBuzzed: false,
  moveClasses: [],
  classifiedPly: 0,
  classifying: false,
  rewindRoutes: null,
  liveClassifier: null,
  classifierReady: null,
  classifierLoaded: false,
  classifierGame: null,
  chat: [],
  unread: 0,
  endShownFor: 0,
  popupOpen: false,
  clockSnap: null,
  viewPly: 0,
  checkAnimSq: null,
  connectionWasLost: false,
  recordedFor: 0, // game_no already written to history / saved games
  savedPick: null, // "Saved For Later" entry chosen in the lobby settings
  savedPrev: null, // type/colour/PGN to restore once it is cleared
  savedPgnPrev: '',
  moveText: '', // keyboard move entry buffer
  moveBad: false,
  evals: [], // Stockfish eval per position (cp, White's view). index = ply
  evalGame: 0, // game_no the evals belong to
  evalBusy: false,
  botEngine: null, // Stockfish playing the opponent in Play Alone > Bot
  botBusy: false,
  botThinking: false,
  boardFlip: false, // manual flip (same-device games)
  muted: false,
  endSoundFor: 0,
  replayEntry: null, // history entry being replayed (its saved evals feed the eval bar)
  recordedId: null, // history id of the game just recorded
  discSnap: null, // reconnect countdown {t0, elapsed, grace}
  settings: { type: '3+2', initial: 10, bonus: 0, color: 'random', boardTheme: 'classic', moveStyle: 'both', classifications: 'none', autoQueen: false, bleMode: false, evalBar: false, roomPin: '' },
};


// vibration (Android)
export const IS_ANDROID = /Android/i.test(navigator.userAgent);
export function buzz(pattern) {
  if (!IS_ANDROID || !navigator.vibrate) return;
  try { navigator.vibrate(pattern); } catch { /* ignore */ }
}