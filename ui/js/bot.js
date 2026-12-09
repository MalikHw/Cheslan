import { api } from './api.js';
import { Engine } from './review.js';
import { toast } from './ui.js';
import { renderGame, setSession } from './session.js';
import { st } from './state.js';

const LEVELS = {
  easy:   { skill: 0,  elo: null, go: 'go depth 1',        multipv: 5, random: true, draw: 150 },
  normal: { skill: 20, elo: 1500, go: 'go movetime 250',   multipv: 1, draw: 50 },
  hard:   { skill: 20, elo: 1900, go: 'go movetime 500',   multipv: 1, draw: 0 },
  harder: { skill: 20, elo: 2300, go: 'go movetime 800',   multipv: 1, draw: -30 },
  insane: { skill: 20, elo: 2800, go: 'go movetime 1200',  multipv: 1, draw: -60 },
  demon:  { skill: 20, elo: null, go: 'go movetime 2500',  multipv: 1, draw: -100 },
}; // holy shit is that a motherfucking geometry dash reference?

async function botEngine(level) {
  if (st.botEngine && st.botEngine.level === level) return st.botEngine.engine;
  stopBot();
  const cfg = LEVELS[level] || LEVELS.normal;
  const engine = new Engine();
  await engine.init();
  engine.option('Skill Level', cfg.skill);
  if (cfg.elo) { engine.option('UCI_LimitStrength', 'true'); engine.option('UCI_Elo', cfg.elo); }
  else engine.option('UCI_LimitStrength', 'false');
  engine.newGame();
  st.botEngine = { level, engine };
  return engine;
}

export function stopBot() {
  if (st.botEngine) { st.botEngine.engine.terminate(); st.botEngine = null; }
  st.botBusy = false;
  st.botThinking = false;
}

const botColorOf = (s) => (s.my_color === 'white' ? 'black' : 'white');

// the bot's turn? think... play through the backend 
export async function maybeBotMove() {
  const s = st.session;
  if (!s || s.mode !== 'bot' || s.end || s.replay || st.botBusy || s.draw_out) return;
  const botColor = botColorOf(s);
  if (s.turn !== botColor) return;
  st.botBusy = true;
  st.botThinking = true;
  renderGame();
  const gameNo = s.game_no, ply = s.ply;
  try {
    const cfg = LEVELS[s.bot_level] || LEVELS.normal;
    const engine = await botEngine(s.bot_level);
    const fen = s.position_history[s.ply];
    let go = cfg.go;
    const left = s.clock ? s.clock[`${botColor}_ms`] : null;
    const m = /movetime (\d+)/.exec(go);
    if (m && left != null) go = `go movetime ${Math.max(50, Math.min(Number(m[1]), Math.floor(left / 25)))}`;
    const started = performance.now();
    const { best, lines } = await engine.search(fen, go, cfg.multipv);
    let uci = best;
    if (cfg.random && lines.length) uci = lines[Math.floor(Math.random() * lines.length)].pv[0] || best; // a beginner picks among the top few at random
    const wait = 350 - (performance.now() - started); // never answer instantly
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const cur = st.session;
    if (!cur || cur.game_no !== gameNo || cur.ply !== ply || cur.end) return;
    if (!uci || uci === '(none)') return;
    const next = await api.botMove(uci);
    setSession(next, null);
  } catch (e) {
    console.error('Bot move failed:', e);
    toast('The bot could not move: ' + (e.message || e));
  } finally {
    st.botBusy = false;
    st.botThinking = false;
    if (st.session) renderGame();
  }
}

// the player offered a draw: Stockfish decides based on its own evaluation *galaxy brain move*
export async function maybeBotDraw() {
  const s = st.session;
  if (!s || s.mode !== 'bot' || !s.draw_out || s.end || st.botBusy) return;
  st.botBusy = true;
  try {
    const cfg = LEVELS[s.bot_level] || LEVELS.normal;
    const engine = await botEngine(s.bot_level);
    const { lines } = await engine.search(s.position_history[s.ply], 'go movetime 300', 1);
    const sideCp = lines[0] ? lines[0].score : 0; // side to move
    const botCp = s.turn === botColorOf(s) ? sideCp : -sideCp;
    const accept = botCp <= -cfg.draw;
    await api.botDrawResponse(accept);
    if (!accept) toast('Stockfish declined the draw.');
  } catch (e) {
    await api.botDrawResponse(false).catch(() => {});
  } finally {
    st.botBusy = false;
    void maybeBotMove();
  }
}