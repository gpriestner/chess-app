# Browser chess app with Stockfish

## Goal

A single-page chess app that runs entirely in the browser. The player plays against Stockfish using the mouse (and touch on phones/tablets). It is hosted for free on GitHub Pages as static files, with no server-side code and no API calls per move.

## Decisions already made

- **Engine:** Stockfish.js 19 by Nathan Rugg (npm package `stockfish`, version 19.0.1), using the **lite single-threaded** build: `stockfish-19-lite-single.js` and `stockfish-19-lite-single.wasm` (about 1.8 MB). It is far stronger than any human and can be toned down with the UCI `Skill Level` option (0 to 20).
- **Hosting:** GitHub Pages. Keep the two Stockfish files in the repo (e.g. `/engine/`) so the Web Worker loads from the same origin. This avoids the cross-origin worker workaround needed when loading from a CDN.
- **Rules and move validation:** use `chess.js` (pin an exact version) for legal move generation, check, checkmate, stalemate, castling, en passant, promotion and FEN/PGN. Do not hand-write chess rules.
- **No build step:** plain HTML, CSS and JavaScript (ES modules are fine). No bundler or npm needed on the developer's machine.

## Constraints

- GitHub Pages cannot set COOP/COEP headers, so the multi-threaded Stockfish builds will not work there. Stay on the lite single-threaded build.
- The full Stockfish builds have ~99 MB WASM files, right at GitHub's 100 MB per-file limit. Do not commit them.
- Stockfish is GPLv3. The repo should carry a GPLv3-compatible licence.
- Opening `index.html` via `file://` breaks Web Workers and WASM. For local testing, serve the folder with VS Code Live Server or `python -m http.server`.

## Board styling (already agreed)

- Light squares `#EEDDBB`, dark squares `#B58863`.
- Last-move highlight: light `#F2CE7A`, dark `#D9A24A`.
- Pieces should fill roughly 80% of the square. White pieces are solid white with a dark outline; black pieces are solid dark, so the sides are unmistakable.
- Unicode chess glyphs rendered inconsistently (one renderer shrank them to dots). Prefer an openly licensed **SVG piece set** stored in the repo, checking its licence is compatible with GPLv3. Fall back to glyphs only if needed.
- Rank numbers down the left edge and file letters along the bottom.
- The board must scale responsively and stay square (`aspect-ratio: 1`).

## Mouse and touch interaction plan

Use **Pointer Events** (`pointerdown`, `pointermove`, `pointerup`, `pointercancel`) so mouse, touch and pen share one code path. Set `touch-action: none` on the board so dragging doesn't scroll the page.

### Drag and drop
1. On `pointerdown` over one of the player's own pieces (and only when it's the player's turn), pick the piece up: call `setPointerCapture`, ask chess.js for that piece's legal moves, and show the targets.
2. While dragging, the piece follows the pointer, centred under it and slightly enlarged. Leave a faint ghost on the origin square.
3. Highlight the square currently under the pointer if it's a legal target.
4. On `pointerup` over a legal square, make the move. Over anything else, animate the piece back to its origin (about 150 ms).

### Click to move (must also work)
- Click a piece to select it, then click a target square to move. Clicking the same piece deselects; clicking another of your own pieces switches the selection.
- Drag and click must not conflict: treat a pointer movement under ~5 px as a click.

### Visual feedback
- **Legal moves:** a small dot centred on empty target squares; a ring around the edge of squares holding a capturable piece.
- **Selected square:** subtle tint.
- **Last move:** tint both origin and destination squares (colours above), for both sides.
- **Check:** a red tint on the king's square while in check.
- **Engine thinking:** a quiet indicator (e.g. "Stockfish is thinking…"), and block player input during the engine's turn.
- **Animation:** animate the engine's moves sliding from square to square (~200 ms) so the player can see what moved. Respect `prefers-reduced-motion`.

### Special moves
- **Promotion:** when a pawn reaches the last rank, show a small picker over the promotion square with queen, rook, bishop and knight. Queen first.
- **Castling:** allow dragging the king two squares (the rook moves automatically). Optionally also allow dropping the king on its own rook.
- **En passant:** handled by chess.js; just make sure the captured pawn disappears visually.

### Controls around the board
- New game, with choice of colour (white, black, random).
- Difficulty selector mapped to `Skill Level` and a move time.
- Undo (takes back the engine's reply and the player's move together).
- Flip board.
- Move list in standard algebraic notation, with copy-to-clipboard as PGN.
- Clear end-of-game message: checkmate, stalemate, threefold repetition, insufficient material, 50-move rule.

### Accessibility
- Keyboard play: arrow keys move a focus ring around the board, Enter/Space selects and moves. Visible focus outline.
- Each square has an accessible label (e.g. "e4, white pawn").
- Announce moves (player's and engine's) through an `aria-live` region.

## Engine integration (UCI over a Web Worker)

1. Create the worker from `/engine/stockfish-19-lite-single.js`.
2. Send `uci`, wait for `uciok`; send `isready`, wait for `readyok`.
3. Send `setoption name Skill Level value N` from the difficulty selector.
4. On each engine turn: `ucinewgame` (only at game start), then `position fen <current FEN>`, then `go movetime <ms>`.
5. Parse the `bestmove e2e4` line (long algebraic, with an optional promotion letter like `e7e8q`) and apply it through chess.js.
6. Send `stop` if the player starts a new game or undoes while the engine is thinking, and ignore any stale `bestmove` that arrives afterwards.

## Suggested file layout

```
/index.html
/css/style.css
/js/main.js        (wiring, game flow)
/js/board.js       (rendering, pointer input, highlights, animation)
/js/engine.js      (Web Worker + UCI wrapper with a promise-based API)
/js/vendor/chess.js
/engine/stockfish-19-lite-single.js
/engine/stockfish-19-lite-single.wasm
/pieces/*.svg
/LICENSE
```

## Build order

1. Static board rendered from a FEN string, styled as above.
2. Click-to-move with chess.js validation and legal-move dots (two humans on one board).
3. Drag and drop on top of click-to-move.
4. Stockfish worker and the engine's turn.
5. Promotion picker, check highlight, end-of-game messages.
6. Controls: new game, colour, difficulty, undo, flip, move list.
7. Keyboard play and screen reader announcements.
8. Deploy to GitHub Pages and test on desktop and a phone.

## Testing checklist

- Every special move: both castles for both sides, en passant, promotion to each piece, under-promotion by the engine.
- Illegal drops snap back; dragging an opponent's piece does nothing.
- Undo and new game while the engine is thinking.
- Works on Chrome, Firefox and Safari, plus touch on a phone.
- Served locally via a web server and live on GitHub Pages.
