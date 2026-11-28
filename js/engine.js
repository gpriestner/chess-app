// Stockfish in a Web Worker, wrapped in a small promise-based UCI API.
//
//   const engine = new Engine('engine/stockfish-19-lite-single.js');
//   await engine.ready;
//   engine.setSkill(5);
//   engine.newGame();
//   const move = await engine.bestMove(fen, 1000); // { from, to, promotion } or null
//   engine.stop(); // pending bestMove() calls resolve to null
//
// Every `go` produces exactly one `bestmove`, even after `stop`, so searches
// are matched to replies in order. A cancelled search's reply is dropped,
// which is how stale moves after New game / Undo are ignored.

export class Engine {
  constructor(url) {
    this.worker = new Worker(url);
    this.listeners = new Set(); // (line) => void, for debugging
    this.searches = []; // [{ resolve, cancelled }] in the order `go` was sent
    this.readyWaiters = [];
    this.uciWaiter = null;
    this.failed = null;

    this.worker.onmessage = e => this.#onLine(String(e.data));
    this.worker.onerror = e => this.#fail(new Error(e.message || 'Stockfish worker failed to load'));

    this.ready = new Promise((resolve, reject) => {
      this.uciWaiter = { resolve, reject };
      this.#send('uci');
    }).then(() => this.isReady());
  }

  #send(cmd) {
    this.worker.postMessage(cmd);
  }

  #onLine(line) {
    for (const fn of this.listeners) fn(line);
    if (line === 'uciok') {
      this.uciWaiter?.resolve();
      this.uciWaiter = null;
    } else if (line === 'readyok') {
      this.readyWaiters.shift()?.resolve();
    } else if (line.startsWith('bestmove')) {
      const search = this.searches.shift();
      if (!search || search.cancelled) return;
      search.resolve(parseBestMove(line));
    }
  }

  #fail(err) {
    this.failed = err;
    this.uciWaiter?.reject(err);
    for (const w of this.readyWaiters.splice(0)) w.reject(err);
    for (const s of this.searches.splice(0)) if (!s.cancelled) s.resolve(null);
  }

  /** Resolves once the engine has processed every command sent so far. */
  isReady() {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
      this.#send('isready');
    });
  }

  /** Skill Level 0 (weakest) to 20 (full strength). */
  setSkill(level) {
    const n = Math.max(0, Math.min(20, Math.round(level)));
    this.#send(`setoption name Skill Level value ${n}`);
  }

  /** Call once at the start of each game. */
  newGame() {
    this.stop();
    this.#send('ucinewgame');
  }

  /**
   * Search the position for `movetime` ms.
   * @returns {Promise<{from: string, to: string, promotion?: string} | null>}
   *   null if the search was stopped or the side to move has no moves.
   */
  bestMove(fen, movetime) {
    if (this.failed) return Promise.resolve(null);
    return new Promise(resolve => {
      this.searches.push({ resolve, cancelled: false });
      this.#send(`position fen ${fen}`);
      this.#send(`go movetime ${Math.max(1, Math.round(movetime))}`);
    });
  }

  /** Abandon any search in progress; its bestMove() resolves to null. */
  stop() {
    const pending = this.searches.filter(s => !s.cancelled);
    if (pending.length === 0) return;
    for (const s of pending) {
      s.cancelled = true;
      s.resolve(null);
    }
    this.#send('stop');
  }

  terminate() {
    this.stop();
    this.worker.terminate();
  }
}

/** "bestmove e7e8q ponder ..." -> { from: 'e7', to: 'e8', promotion: 'q' } */
export function parseBestMove(line) {
  const m = /^bestmove\s+([a-h][1-8])([a-h][1-8])([qrbn])?/.exec(line);
  if (!m) return null; // e.g. "bestmove (none)"
  return { from: m[1], to: m[2], ...(m[3] ? { promotion: m[3] } : {}) };
}
