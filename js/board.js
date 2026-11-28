// Board rendering and input. Knows nothing about chess rules: it draws
// whatever piece placement it is given, lets the user pick a move from the
// legal destinations it was told about, and reports that move via onMove.

const FILES = 'abcdefgh';
const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const DRAG_THRESHOLD = 5; // px of movement before a press becomes a drag
const DRAG_SCALE = 1.15;  // dragged piece is drawn slightly enlarged
const SNAP_BACK_MS = 150;
const MOVE_ANIM_MS = 200;

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * Parse the piece-placement field of a FEN into a map like { e1: 'wK', e8: 'bK' }.
 * Only the first field is used; the rest of the FEN is ignored here.
 */
export function parsePlacement(fen) {
  const placement = fen.trim().split(/\s+/)[0];
  const rows = placement.split('/');
  if (rows.length !== 8) throw new Error(`Bad FEN placement: ${placement}`);
  const map = {};
  rows.forEach((row, i) => {
    const rank = 8 - i;
    let file = 0;
    for (const ch of row) {
      if (/[1-8]/.test(ch)) {
        file += Number(ch);
      } else if (/[pnbrqkPNBRQK]/.test(ch)) {
        if (file > 7) throw new Error(`Bad FEN rank: ${row}`);
        const color = ch === ch.toUpperCase() ? 'w' : 'b';
        map[FILES[file] + rank] = color + ch.toUpperCase();
        file++;
      } else {
        throw new Error(`Bad FEN character: ${ch}`);
      }
    }
    if (file !== 8) throw new Error(`Bad FEN rank: ${row}`);
  });
  return map;
}

export class Board {
  /**
   * @param {HTMLElement} wrap  container that will hold the board and coordinates
   * @param {{orientation?: 'white'|'black', pieceBase?: string,
   *          onMove?: (from: string, to: string) => void,
   *          announce?: (text: string) => void}} [opts]
   *   announce: called with short messages for screen readers (e.g. a selection)
   */
  constructor(wrap, opts = {}) {
    this.wrap = wrap;
    this.orientation = opts.orientation === 'black' ? 'black' : 'white';
    this.pieceBase = opts.pieceBase ?? 'pieces/';
    this.onMove = opts.onMove ?? (() => {});
    this.announce = opts.announce ?? (() => {});
    this.focusSquare = null; // the one square in the tab order (roving tabindex)
    this.position = {};
    this.lastMove = null; // { from, to }
    this.squares = {}; // square name -> element
    this.dests = new Map(); // from square -> array of legal target squares
    this.selected = null; // currently selected square, if any
    this.checkSquare = null; // king square to tint red, if in check
    this.promo = null; // open promotion picker: { el, resolve }

    this.boardEl = document.createElement('div');
    this.boardEl.className = 'board';
    this.boardEl.setAttribute('role', 'grid');
    this.boardEl.setAttribute('aria-label', 'Chess board');

    // Keyboard instructions, read when the board gets focus.
    this.helpEl = document.createElement('p');
    this.helpEl.id = `board-help-${Math.random().toString(36).slice(2, 8)}`;
    this.helpEl.className = 'sr-only';
    this.helpEl.textContent = 'Arrow keys move between squares. Enter or Space picks up a piece, ' +
      'then Enter or Space on a highlighted square moves it. Escape cancels.';
    this.boardEl.setAttribute('aria-describedby', this.helpEl.id);

    this.ranksEl = document.createElement('div');
    this.ranksEl.className = 'ranks';
    this.ranksEl.setAttribute('aria-hidden', 'true');

    this.filesEl = document.createElement('div');
    this.filesEl.className = 'files';
    this.filesEl.setAttribute('aria-hidden', 'true');

    wrap.replaceChildren(this.ranksEl, this.boardEl, this.filesEl, this.helpEl);

    this.boardEl.addEventListener('keydown', e => this.#onKeyDown(e));

    // Pointer Events cover mouse, touch and pen with one code path.
    this.pointer = null; // state of the current press, see #onPointerDown
    this.boardEl.addEventListener('pointerdown', e => this.#onPointerDown(e));
    this.boardEl.addEventListener('pointermove', e => this.#onPointerMove(e));
    this.boardEl.addEventListener('pointerup', e => this.#onPointerUp(e));
    this.boardEl.addEventListener('pointercancel', e => this.#onPointerCancel(e));
    this.boardEl.addEventListener('lostpointercapture', e => this.#onPointerCancel(e));
    this.#build();
  }

  /** Squares in display order (top-left to bottom-right) for the current orientation. */
  #displayOrder() {
    const ranks = [8, 7, 6, 5, 4, 3, 2, 1];
    const files = [...FILES];
    if (this.orientation === 'black') { ranks.reverse(); files.reverse(); }
    return { ranks, files };
  }

  #build() {
    const hadFocus = this.boardEl.contains(document.activeElement);
    this.#abortPointer();
    this.cancelPromotion();
    const { ranks, files } = this.#displayOrder();
    this.focusSquare ??= files[0] + ranks[7]; // start at the bottom-left corner
    this.squares = {};
    const rows = [];
    for (const rank of ranks) {
      const row = document.createElement('div');
      row.setAttribute('role', 'row');
      row.style.display = 'contents';
      for (const file of files) {
        const name = file + rank;
        const sq = document.createElement('div');
        const isLight = (FILES.indexOf(file) + rank) % 2 === 1;
        sq.className = `square ${isLight ? 'light' : 'dark'}`;
        sq.dataset.square = name;
        sq.setAttribute('role', 'gridcell');
        sq.tabIndex = name === this.focusSquare ? 0 : -1;
        this.squares[name] = sq;
        row.appendChild(sq);
      }
      rows.push(row);
    }
    this.boardEl.replaceChildren(...rows);

    this.ranksEl.replaceChildren(...ranks.map(r => span(String(r))));
    this.filesEl.replaceChildren(...files.map(f => span(f)));

    this.#renderPieces();
    this.#renderHighlights();
    if (hadFocus) this.squares[this.focusSquare].focus({ preventScroll: true });
  }

  // ---- Keyboard ----

  /** Move the roving focus to `square`; focus it if `focus` is true. */
  #setFocusSquare(square, focus) {
    if (this.focusSquare !== square) {
      if (this.squares[this.focusSquare]) this.squares[this.focusSquare].tabIndex = -1;
      this.focusSquare = square;
      this.squares[square].tabIndex = 0;
    }
    if (focus) this.squares[square].focus({ preventScroll: true });
  }

  #onKeyDown(e) {
    const sq = e.target.closest?.('.square');
    if (!sq || e.altKey || e.ctrlKey || e.metaKey) return;
    const square = sq.dataset.square;
    const { ranks, files } = this.#displayOrder();
    let col = files.indexOf(square[0]);
    let row = ranks.indexOf(Number(square[1]));

    switch (e.key) {
      // Arrows follow the screen, so "up" is always towards the top of the board.
      case 'ArrowUp': row = Math.max(0, row - 1); break;
      case 'ArrowDown': row = Math.min(7, row + 1); break;
      case 'ArrowLeft': col = Math.max(0, col - 1); break;
      case 'ArrowRight': col = Math.min(7, col + 1); break;
      case 'Home': col = 0; break;
      case 'End': col = 7; break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        this.#handleSquareClick(square, { viaKeyboard: true });
        return;
      case 'Escape':
        if (this.selected) {
          e.preventDefault();
          this.#select(null);
          this.announce('Selection cleared.');
        }
        return;
      default:
        return;
    }
    e.preventDefault(); // keep arrow keys from scrolling the page
    this.#setFocusSquare(files[col] + ranks[row], true);
  }

  /**
   * Set the position from a FEN string (only piece placement is used).
   * @param {string} fen
   * @param {{animate?: Array<[string, string]>}} [opts]  pieces to slide,
   *   as [from, to] pairs (e.g. the move, plus the rook when castling)
   * @returns {Promise<void>} resolves when any animation has finished
   */
  setFen(fen, opts = {}) {
    this.#abortPointer(); // the position changed under any drag in progress
    this.cancelPromotion();

    // FLIP: note where the moving pieces are now, render the new position,
    // then slide each piece from its old spot to its new square.
    const slides = [];
    if (opts.animate?.length && !prefersReducedMotion()) {
      for (const [from, to] of opts.animate) {
        const a = this.squares[from]?.getBoundingClientRect();
        const b = this.squares[to]?.getBoundingClientRect();
        if (a && b) slides.push({ to, dx: a.left - b.left, dy: a.top - b.top });
      }
    }

    this.position = parsePlacement(fen);
    this.#renderPieces();
    this.#renderHighlights();

    const anims = [];
    for (const { to, dx, dy } of slides) {
      const img = this.squares[to].querySelector('.piece');
      if (!img?.animate) continue;
      img.classList.add('animating');
      const anim = img.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: MOVE_ANIM_MS, easing: 'ease-in-out' });
      anims.push(anim.finished.catch(() => {}).then(() => img.classList.remove('animating')));
    }
    return Promise.all(anims).then(() => {});
  }

  setOrientation(orientation) {
    this.orientation = orientation === 'black' ? 'black' : 'white';
    this.#build();
  }

  flip() {
    this.setOrientation(this.orientation === 'white' ? 'black' : 'white');
  }

  setLastMove(from, to) {
    this.lastMove = from && to ? { from, to } : null;
    this.#renderHighlights();
  }

  /** Tint a king's square red while it is in check; null clears it. */
  setCheck(square) {
    this.checkSquare = square ?? null;
    this.#renderHighlights();
  }

  /**
   * Show the promotion picker over `square`: queen, rook, bishop, knight in a
   * column running from the promotion square towards the centre of the board.
   * @param {string} square  the promotion square, e.g. 'e8'
   * @param {'w'|'b'} color
   * @returns {Promise<'q'|'r'|'b'|'n'|null>}  null if dismissed
   */
  showPromotion(square, color) {
    this.cancelPromotion();
    this.#abortPointer();
    const { ranks, files } = this.#displayOrder();
    const col = files.indexOf(square[0]);
    const row = ranks.indexOf(Number(square[1]));
    const step = row === 0 ? 1 : -1; // grow downwards from the top edge, else upwards

    const overlay = document.createElement('div');
    overlay.className = 'promo-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Choose a piece to promote to');
    // Keep presses on the picker away from the board's own drag/click handling.
    for (const type of ['pointerdown', 'pointerup', 'pointermove']) {
      overlay.addEventListener(type, e => e.stopPropagation());
    }

    return new Promise(resolve => {
      this.promo = { el: overlay, resolve };
      const choose = piece => {
        if (this.promo?.el !== overlay) return;
        this.#closePromotion();
        resolve(piece);
      };

      ['q', 'r', 'b', 'n'].forEach((piece, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'promo-choice';
        btn.style.left = `${col * 12.5}%`;
        btn.style.top = `${(row + i * step) * 12.5}%`;
        btn.setAttribute('aria-label', `Promote to ${PIECE_NAMES[piece]}`);
        const img = document.createElement('img');
        img.src = `${this.pieceBase}${color}${piece.toUpperCase()}.svg`;
        img.alt = '';
        img.draggable = false;
        btn.appendChild(img);
        btn.addEventListener('click', e => { e.stopPropagation(); choose(piece); });
        overlay.appendChild(btn);
      });

      // Clicking the dimmed board or pressing Escape dismisses the picker.
      overlay.addEventListener('click', () => choose(null));
      overlay.addEventListener('keydown', e => {
        e.stopPropagation(); // not board navigation
        const buttons = [...overlay.querySelectorAll('button')];
        const i = buttons.indexOf(document.activeElement);
        if (e.key === 'Escape') {
          e.preventDefault();
          choose(null);
        } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) && i >= 0) {
          // Arrows cycle through the four choices.
          e.preventDefault();
          const delta = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
          buttons[(i + delta + buttons.length) % buttons.length].focus();
        }
      });

      this.boardEl.appendChild(overlay);
      overlay.querySelector('button').focus({ preventScroll: true });
    });
  }

  /** Close the promotion picker if open; its promise resolves to null. */
  cancelPromotion() {
    const promo = this.promo;
    if (!promo) return;
    this.#closePromotion();
    promo.resolve(null);
  }

  /** Remove the picker; if it had keyboard focus, hand focus back to the board. */
  #closePromotion() {
    const promo = this.promo;
    if (!promo) return;
    this.promo = null;
    const hadFocus = promo.el.contains(document.activeElement);
    promo.el.remove();
    if (hadFocus) this.squares[this.focusSquare]?.focus({ preventScroll: true });
  }

  /**
   * Tell the board which moves the user may make. Pieces on squares that are
   * keys of the map can be selected; an empty map blocks all input.
   * @param {Map<string, string[]>} dests
   */
  setDests(dests) {
    this.dests = dests ?? new Map();
    if (this.pointer && !this.dests.has(this.pointer.from)) this.#abortPointer();
    if (this.selected && !this.dests.has(this.selected)) this.selected = null;
    this.#renderHighlights();
  }

  /** Square name under a viewport point, or null if outside the board. */
  #squareAt(x, y) {
    const r = this.boardEl.getBoundingClientRect();
    const col = Math.floor(((x - r.left) / r.width) * 8);
    const row = Math.floor(((y - r.top) / r.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const { ranks, files } = this.#displayOrder();
    return files[col] + ranks[row];
  }

  // ---- Pointer input: drag and drop, with click-to-move as the fallback ----
  //
  // A press that moves less than DRAG_THRESHOLD px is a click and goes through
  // #handleSquareClick. A press on a movable piece that moves further is a drag.

  #onPointerDown(e) {
    if (this.pointer || !e.isPrimary || e.button !== 0) return;
    const square = this.#squareAt(e.clientX, e.clientY);
    if (!square) return;
    e.preventDefault(); // no text selection, no native image drag
    this.#setFocusSquare(square, false); // keyboard carries on from here

    const wasSelected = this.selected;
    const canDrag = this.dests.has(square);
    // Picking up a movable piece selects it straight away so its targets show.
    if (canDrag && square !== wasSelected) this.#select(square);

    this.pointer = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      downSquare: square,
      wasSelected,
      from: canDrag ? square : null,
      dragging: false,
      floatEl: null,
      over: null,
    };
    try { this.boardEl.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  }

  #onPointerMove(e) {
    const p = this.pointer;
    if (!p || e.pointerId !== p.id) return;
    if (!p.dragging) {
      if (!p.from) return;
      if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) < DRAG_THRESHOLD) return;
      this.#startDrag(p);
    }
    this.#moveFloat(p, e.clientX, e.clientY);
    const over = this.#squareAt(e.clientX, e.clientY);
    const legal = over && this.dests.get(p.from)?.includes(over) ? over : null;
    if (legal !== p.over) {
      if (p.over) this.squares[p.over]?.classList.remove('drag-over');
      if (legal) this.squares[legal].classList.add('drag-over');
      p.over = legal;
    }
  }

  #onPointerUp(e) {
    const p = this.pointer;
    if (!p || e.pointerId !== p.id) return;
    const square = this.#squareAt(e.clientX, e.clientY);

    if (!p.dragging) {
      this.#clearPointer();
      if (square !== p.downSquare) return; // wandered off: ignore
      if (p.from) {
        // Pressed a movable piece (already selected on pointerdown).
        // Pressing the piece that was selected before toggles it off.
        if (p.from === p.wasSelected) this.#select(null);
      } else {
        this.#handleSquareClick(square);
      }
      return;
    }

    const from = p.from;
    if (square && this.dests.get(from)?.includes(square)) {
      this.#clearPointer();
      this.#select(null);
      this.onMove(from, square);
    } else {
      this.#snapBack(p);
    }
  }

  #onPointerCancel(e) {
    const p = this.pointer;
    if (!p || e.pointerId !== p.id) return;
    this.#abortPointer();
  }

  #startDrag(p) {
    p.dragging = true;
    const originPiece = this.squares[p.from].querySelector('.piece');
    const size = this.boardEl.getBoundingClientRect().width / 8;
    const img = document.createElement('img');
    img.className = 'drag-piece';
    img.src = originPiece?.src ?? `${this.pieceBase}${this.position[p.from]}.svg`;
    img.alt = '';
    img.draggable = false;
    // Pieces are 80% of a square; lift the dragged one a little bigger.
    const px = size * 0.8 * DRAG_SCALE;
    img.style.width = img.style.height = `${px}px`;
    document.body.appendChild(img);
    p.floatEl = img;
    p.floatSize = px;
    originPiece?.classList.add('ghost');
    document.body.classList.add('dragging');
  }

  #moveFloat(p, x, y) {
    const half = p.floatSize / 2;
    p.floatEl.style.transform = `translate(${x - half}px, ${y - half}px)`;
  }

  /** Animate the dragged piece back to its origin, then tidy up. */
  #snapBack(p) {
    const float = p.floatEl;
    const target = this.squares[p.from].getBoundingClientRect();
    const half = p.floatSize / 2;
    const to = `translate(${target.left + target.width / 2 - half}px, ${target.top + target.height / 2 - half}px)`;
    // Detach from this.pointer so a new press can start during the animation;
    // the origin piece stays a ghost until the floating piece lands.
    p.floatEl = null;
    p.keepGhost = true;
    this.#clearPointer();
    const ghost = this.squares[p.from].querySelector('.piece');
    const finish = () => { float.remove(); ghost?.classList.remove('ghost'); };
    if (prefersReducedMotion() || !float.animate) { finish(); return; }
    float.animate([{ transform: float.style.transform }, { transform: to }],
      { duration: SNAP_BACK_MS, easing: 'ease-out' }).onfinish = finish;
  }

  /** End the current press without moving anything. */
  #abortPointer() {
    if (!this.pointer) return;
    this.#clearPointer();
  }

  #clearPointer() {
    const p = this.pointer;
    if (!p) return;
    this.pointer = null;
    p.floatEl?.remove();
    if (p.over) this.squares[p.over]?.classList.remove('drag-over');
    if (p.from && !p.keepGhost) this.squares[p.from]?.querySelector('.piece.ghost')?.classList.remove('ghost');
    document.body.classList.remove('dragging');
    try { this.boardEl.releasePointerCapture(p.id); } catch { /* not captured */ }
  }

  #select(square) {
    this.selected = square;
    this.#renderHighlights();
  }

  #handleSquareClick(square, { viaKeyboard = false } = {}) {
    const from = this.selected;
    if (from && square === from) {
      this.#select(null); // clicking the selected piece deselects it
      if (viaKeyboard) this.announce('Selection cleared.');
    } else if (from && this.dests.get(from)?.includes(square)) {
      this.#select(null);
      this.onMove(from, square);
    } else if (this.dests.has(square)) {
      this.#select(square); // select, or switch to another movable piece
      if (viaKeyboard) {
        const targets = this.dests.get(square);
        this.announce(`${this.#describe(square)} selected. ` +
          `${targets.length} legal ${targets.length === 1 ? 'move' : 'moves'}: ${targets.join(', ')}.`);
      }
    } else {
      this.#select(null);
      if (viaKeyboard) {
        this.announce(from ? 'Not a legal move. Selection cleared.'
          : this.position[square] ? `${this.#describe(square)} cannot move.` : `${square} is empty.`);
      }
    }
  }

  /** "e4, white pawn" or just "e4". */
  #describe(square) {
    const piece = this.position[square];
    if (!piece) return square;
    const color = piece[0] === 'w' ? 'white' : 'black';
    return `${square}, ${color} ${PIECE_NAMES[piece[1].toLowerCase()]}`;
  }

  #renderPieces() {
    for (const [name, sq] of Object.entries(this.squares)) {
      const piece = this.position[name];
      const current = sq.querySelector('.piece');
      if (!piece) {
        current?.remove();
        continue;
      }
      if (current?.dataset.piece !== piece) {
        const img = document.createElement('img');
        img.className = 'piece';
        img.src = `${this.pieceBase}${piece}.svg`;
        img.alt = '';
        img.draggable = false;
        img.dataset.piece = piece;
        current ? current.replaceWith(img) : sq.appendChild(img);
      }
    }
  }

  #renderHighlights() {
    const targets = new Set(this.selected ? this.dests.get(this.selected) : []);
    for (const [name, sq] of Object.entries(this.squares)) {
      const isLast = !!this.lastMove && (name === this.lastMove.from || name === this.lastMove.to);
      sq.classList.toggle('last-move', isLast);
      sq.classList.toggle('selected', name === this.selected);
      const isTarget = targets.has(name);
      sq.classList.toggle('dest', isTarget && !this.position[name]);
      sq.classList.toggle('capture', isTarget && !!this.position[name]);
      sq.classList.toggle('movable', this.dests.has(name));
      sq.classList.toggle('check', name === this.checkSquare);

      // Accessible name: square, piece, then any state worth hearing.
      const extras = [];
      if (name === this.selected) extras.push('selected');
      if (isTarget) extras.push(this.position[name] ? 'capture' : 'legal move');
      if (name === this.checkSquare) extras.push('in check');
      if (isLast) extras.push('last move');
      sq.setAttribute('aria-label', [this.#describe(name), ...extras].join(', '));
      sq.setAttribute('aria-selected', String(name === this.selected));
    }
  }
}

function span(text) {
  const s = document.createElement('span');
  s.textContent = text;
  return s;
}
