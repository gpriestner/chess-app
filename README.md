# Chess vs Stockfish

Play chess against Stockfish in your browser, with the mouse, touch or the
keyboard. Everything runs client-side: the engine is Stockfish compiled to
WebAssembly, running in a Web Worker. There is no server and no build step.

## Features

- Drag-and-drop or click-to-move, on desktop and touch screens
- Eight difficulty levels (Stockfish Skill Level plus thinking time)
- Play as white, black or a random colour; flip the board
- Undo, move list, copy the game as PGN
- Promotion picker, check highlight, clear end-of-game messages
- Keyboard play and screen-reader announcements

## Running locally

Web Workers and WebAssembly don't work from `file://`, so serve the folder
over HTTP, for example with VS Code's Live Server extension or:

```
python -m http.server
```

Then open http://localhost:8000/.

For testing, `?fen=<FEN>` starts a game from a given position.

## Credits and licences

This project is licensed under the GNU General Public License v3.0; see
[LICENSE](LICENSE).

- **Stockfish.js 19** (lite, single-threaded) by Nathan Rugg / Chess.com,
  based on Stockfish by the Stockfish developers. GPLv3.
  Files in `engine/` are from the `stockfish@19.0.1` npm package.
- **chess.js 1.4.0** by Jeff Hlywa. BSD 2-Clause. File in `js/vendor/`.
- **cburnett piece set** by Colin M.L. Burnett. GPLv2 or later.
  See [pieces/README.md](pieces/README.md). The app icon in `icons/` uses the
  cburnett knight on the board colours (same licence).
