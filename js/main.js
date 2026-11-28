import { Board } from './board.js';
import { Engine } from './engine.js';
import { Chess } from './vendor/chess.js';

// Difficulty levels: Stockfish's Skill Level (0-20) plus thinking time per move.
const LEVELS = [
  { name: '1 — Beginner', skill: 0, movetime: 100 },
  { name: '2', skill: 3, movetime: 200 },
  { name: '3 — Casual', skill: 6, movetime: 300 },
  { name: '4', skill: 9, movetime: 500 },
  { name: '5 — Club', skill: 12, movetime: 800 },
  { name: '6', skill: 15, movetime: 1000 },
  { name: '7 — Strong', skill: 18, movetime: 1500 },
  { name: '8 — Maximum', skill: 20, movetime: 2000 },
];
const DEFAULT_LEVEL = 2; // index into LEVELS

const els = {
  status: document.getElementById('status'),
  color: document.getElementById('color'),
  level: document.getElementById('level'),
  newGame: document.getElementById('new-game'),
  undo: document.getElementById('undo'),
  flip: document.getElementById('flip'),
  moves: document.getElementById('moves'),
  copyPgn: document.getElementById('copy-pgn'),
  announcer: document.getElementById('announcer'),
};

// ---- Screen reader announcements ----

const PIECE_WORDS = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** Say `text` through the aria-live region (clearing first so repeats are read). */
function announce(text) {
  els.announcer.textContent = '';
  setTimeout(() => { els.announcer.textContent = text; }, 50);
}

/** Plain-English move, e.g. "knight g1 to f3", "pawn e5 takes pawn en passant on d6". */
function describeMove(m) {
  let text;
  if (m.flags.includes('k')) text = 'castles kingside';
  else if (m.flags.includes('q')) text = 'castles queenside';
  else if (m.flags.includes('e')) text = `pawn ${m.from} takes pawn en passant on ${m.to}`;
  else if (m.captured) text = `${PIECE_WORDS[m.piece]} ${m.from} takes ${PIECE_WORDS[m.captured]} on ${m.to}`;
  else text = `${PIECE_WORDS[m.piece]} ${m.from} to ${m.to}`;
  if (m.promotion) text += `, promotes to ${PIECE_WORDS[m.promotion]}`;
  if (m.san.endsWith('+')) text += ', check';
  return text; // checkmate is covered by the end-of-game message
}

/** What follows a move: the result if the game ended, otherwise whose turn. */
function afterMoveText() {
  const ending = gameOverText();
  if (ending) return ending;
  return game.turn() === playerColor ? 'Your move.' : '';
}

// ---- Settings (remembered per browser when storage is available) ----

const settings = { color: 'w', level: DEFAULT_LEVEL, ...loadSettings() };

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('chess-settings') ?? '{}');
    const out = {};
    if (['w', 'b', 'random'].includes(s.color)) out.color = s.color;
    if (Number.isInteger(s.level) && LEVELS[s.level]) out.level = s.level;
    return out;
  } catch {
    return {};
  }
}

function saveSettings() {
  try {
    localStorage.setItem('chess-settings', JSON.stringify(settings));
  } catch { /* private mode etc.: settings just won't persist */ }
}

LEVELS.forEach((lvl, i) => els.level.add(new Option(lvl.name, String(i))));
els.level.value = String(settings.level);
els.color.value = settings.color;

// ---- Game state ----

const game = new Chess();
let playerColor = 'w';
// Incremented whenever the game changes under a search (new game, undo), so
// a reply from an abandoned search is never applied.
let searchToken = 0;
let engineThinking = false;
let engineError = null;

const board = new Board(document.getElementById('board-wrap'), {
  onMove: handlePlayerMove,
  announce,
});

const engine = new Engine('engine/stockfish-19-lite-single.js');
engine.ready
  .then(() => engine.setSkill(LEVELS[settings.level].skill))
  .catch(err => {
    engineError = err;
    console.error(err);
    sync();
    announce(statusText());
  });

/** Legal moves for the side to move, as a map of from-square -> [to-squares]. */
function legalDests() {
  const dests = new Map();
  for (const m of game.moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    const list = dests.get(m.from);
    if (!list.includes(m.to)) list.push(m.to); // promotions repeat the same to-square
  }
  return dests;
}

/** [from, to] pairs to animate for a move: the piece, plus the rook when castling. */
function slidesFor(move) {
  const slides = [[move.from, move.to]];
  const rank = move.from[1];
  if (move.flags.includes('k')) slides.push([`h${rank}`, `f${rank}`]);
  if (move.flags.includes('q')) slides.push([`a${rank}`, `d${rank}`]);
  return slides;
}

/** Abandon any engine search so its reply is ignored. */
function cancelEngine() {
  searchToken++;
  engineThinking = false;
  engine.stop();
}

/**
 * Start a new game. `fen` (optional) starts from a given position; it is
 * only used for testing via ?fen=... in the URL.
 */
function newGame(fen) {
  cancelEngine();
  board.cancelPromotion();
  game.reset();
  if (fen) {
    try {
      game.load(fen);
    } catch (err) {
      console.warn('Ignoring invalid FEN', err.message);
    }
  }
  playerColor = settings.color === 'random'
    ? (Math.random() < 0.5 ? 'w' : 'b')
    : settings.color;

  const level = LEVELS[settings.level];
  const today = new Date().toISOString().slice(0, 10).replaceAll('-', '.');
  game.setHeader('Event', 'Casual game');
  game.setHeader('Site', location.host || 'Browser');
  game.setHeader('Date', today);
  setPlayerHeaders();
  game.setHeader('Result', '*');

  engine.ready.then(() => {
    engine.setSkill(level.skill);
    engine.newGame();
  }).catch(() => {});

  board.setOrientation(playerColor === 'w' ? 'white' : 'black');
  board.setLastMove(null);
  sync();
  announce(`New game. You play ${playerColor === 'w' ? 'white' : 'black'}. ` +
    (gameOverText() ?? (game.turn() === playerColor ? 'Your move.' : 'Stockfish moves first.')));
  maybeEngineTurn();
}

/** PGN White/Black tags; the engine's shows the current difficulty level. */
function setPlayerHeaders() {
  const sf = `Stockfish (level ${settings.level + 1})`;
  game.setHeader('White', playerColor === 'w' ? 'Player' : sf);
  game.setHeader('Black', playerColor === 'b' ? 'Player' : sf);
}

/** Take back the player's last move, plus the engine's reply if it made one. */
function undo() {
  if (!canUndo()) return;
  cancelEngine();
  board.cancelPromotion();
  // Pop moves until one of the player's own moves has been taken back.
  while (game.history().length) {
    const m = game.undo();
    if (m.color === playerColor) break;
  }
  const last = game.history({ verbose: true }).at(-1);
  board.setLastMove(last?.from, last?.to);
  game.setHeader('Result', '*');
  sync();
  announce('Move taken back. Your move.');
}

function canUndo() {
  return game.history({ verbose: true }).some(m => m.color === playerColor);
}

async function handlePlayerMove(from, to) {
  if (engineThinking || game.turn() !== playerColor) return;

  let promotion;
  const isPromotion = game.moves({ square: from, verbose: true })
    .some(m => m.to === to && m.promotion);
  if (isPromotion) {
    const fenBefore = game.fen();
    promotion = await board.showPromotion(to, game.turn());
    if (!promotion || game.fen() !== fenBefore) {
      // Dismissed, or the game changed meanwhile: put things back.
      if (game.fen() === fenBefore) {
        sync();
        announce('Promotion cancelled.');
      }
      return;
    }
  }

  let move;
  try {
    move = game.move({ from, to, promotion });
  } catch {
    return; // illegal: board stays as it was
  }
  board.setLastMove(move.from, move.to);
  sync();
  announce(`You played ${describeMove(move)}. ${afterMoveText()}`.trim());
  maybeEngineTurn();
}

async function maybeEngineTurn() {
  if (game.isGameOver() || game.turn() === playerColor || engineError) return;
  const token = ++searchToken;
  engineThinking = true;
  sync();
  let best = null;
  try {
    await engine.ready;
    if (token !== searchToken) return;
    best = await engine.bestMove(game.fen(), LEVELS[settings.level].movetime);
  } catch (err) {
    engineError = err;
  }
  if (token !== searchToken) return; // game changed while thinking: stale
  engineThinking = false;

  let move = null;
  if (best) {
    try {
      move = game.move(best);
    } catch {
      console.error('Engine suggested an illegal move', best);
    }
  }
  if (!move) {
    sync();
    return;
  }
  board.setLastMove(move.from, move.to);
  // Block input until the slide finishes so the player sees what moved.
  board.setDests(new Map());
  renderMoves();
  await board.setFen(game.fen(), { animate: slidesFor(move) });
  if (token !== searchToken) return;
  sync();
  announce(`Stockfish played ${describeMove(move)}. ${afterMoveText()}`.trim());
}

// ---- Rendering ----

function sync() {
  board.setFen(game.fen());
  const playerToMove = !engineThinking && game.turn() === playerColor && !game.isGameOver();
  board.setDests(playerToMove ? legalDests() : new Map());
  board.setCheck(game.inCheck() ? game.findPiece({ type: 'k', color: game.turn() })[0] : null);

  const ending = gameOverText();
  els.status.textContent = ending ?? statusText();
  els.status.classList.toggle('game-over', !!ending);
  if (ending) game.setHeader('Result', resultTag());

  els.undo.disabled = !canUndo();
  renderMoves();
}

/** End-of-game message, or null while the game is still going. */
function gameOverText() {
  if (game.isCheckmate()) {
    return game.turn() === playerColor ? 'Checkmate. Stockfish wins.' : 'Checkmate. You win!';
  }
  if (game.isStalemate()) return 'Draw by stalemate.';
  if (game.isInsufficientMaterial()) return 'Draw by insufficient material.';
  if (game.isThreefoldRepetition()) return 'Draw by threefold repetition.';
  if (game.isDrawByFiftyMoves()) return 'Draw by the 50-move rule.';
  if (game.isGameOver()) return 'Draw.'; // any other draw chess.js reports
  return null;
}

function resultTag() {
  if (game.isCheckmate()) return game.turn() === 'w' ? '0-1' : '1-0';
  return game.isGameOver() ? '1/2-1/2' : '*';
}

function statusText() {
  if (engineError) return 'Stockfish could not be loaded. Try reloading the page.';
  if (engineThinking) return 'Stockfish is thinking…';
  if (game.turn() !== playerColor) return 'Stockfish to move.';
  return game.inCheck() ? 'Your move. You are in check.' : 'Your move.';
}

/** Move list in SAN: one row per move number, white then black. */
function renderMoves() {
  const history = game.history({ verbose: true });
  if (history.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No moves yet.';
    els.moves.replaceChildren(li);
    return;
  }

  // The first move's FEN gives the starting move number (games set up from a FEN).
  const [, firstColor, , , , fullmove] = history[0].before.split(' ');
  let number = Number(fullmove) || 1;
  const rows = [];
  let row = null;
  history.forEach((m, i) => {
    if (m.color === 'w' || !row) {
      row = { number, white: null, black: null };
      rows.push(row);
    }
    const cell = { san: m.san, current: i === history.length - 1 };
    if (m.color === 'w') row.white = cell;
    else {
      row.black = cell;
      number++;
    }
    if (i === 0 && firstColor === 'b') row.white = { san: '…' };
  });

  els.moves.replaceChildren(...rows.map(r => {
    const li = document.createElement('li');
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = `${r.number}.`;
    li.append(num, sanCell(r.white), sanCell(r.black));
    return li;
  }));
  els.moves.scrollTop = els.moves.scrollHeight;
}

function sanCell(cell) {
  const span = document.createElement('span');
  if (cell) {
    span.textContent = cell.san;
    if (cell.current) span.className = 'current';
  }
  return span;
}

// ---- Controls ----

els.newGame.addEventListener('click', () => newGame());
els.undo.addEventListener('click', undo);
els.flip.addEventListener('click', () => board.flip());

els.color.addEventListener('change', () => {
  settings.color = els.color.value;
  saveSettings();
  // Takes effect from the next new game.
});

els.level.addEventListener('change', () => {
  settings.level = Number(els.level.value);
  saveSettings();
  setPlayerHeaders();
  // Applies from the engine's next move.
  engine.ready.then(() => engine.setSkill(LEVELS[settings.level].skill)).catch(() => {});
});

els.copyPgn.addEventListener('click', async () => {
  const pgn = game.pgn({ maxWidth: 80 });
  let ok = false;
  try {
    await navigator.clipboard.writeText(pgn);
    ok = true;
  } catch {
    ok = copyWithTextarea(pgn);
  }
  flashButton(els.copyPgn, ok ? 'Copied!' : 'Copy failed');
});

/** Clipboard fallback for browsers or contexts without the async Clipboard API. */
function copyWithTextarea(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* unsupported */ }
  ta.remove();
  return ok;
}

function flashButton(btn, text) {
  const original = btn.dataset.label ?? btn.textContent;
  btn.dataset.label = original;
  btn.textContent = text;
  clearTimeout(btn._flashTimer);
  btn._flashTimer = setTimeout(() => { btn.textContent = original; }, 1500);
}

// ---- Start ----

// ?fen=... starts from a given position (handy for testing special moves).
newGame(new URLSearchParams(location.search).get('fen') ?? undefined);

// Handy while developing: expose these in the console.
Object.assign(window, { board, game, engine, sync, newGame, undo });
