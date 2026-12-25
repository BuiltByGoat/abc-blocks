# ABC Block Game

Wooden letter blocks on a quilted playmat, written in Blood and compiled to WebAssembly with a WebGL2 renderer. The whole game is one self-contained page: `dist/index.html`. No CDN, no network requests.

![Stack and Play](preview-stack.png)
![Spell Words](preview-spell.png)

## Play

Open `dist/index.html` in any browser with WebGL2.

- **Stack & Play**: tap a letter in the tray to drop a block, drag to stack or toss, Shake & Tumble, or Clear Mat.
- **Find Letter**: tap the block that matches the big letter.
- **Spell Words**: tap the letters or drag them into their boxes. Twelve words: CAT, DOG, SUN, BUS, HAT, PIG, CAR, FOX, GOAT, STAR, FISH, BEAR.

Block sounds are synthesized by the game. Letters and words are spoken with the browser's own speech voice. When the browser has no voice, or its voice does not start, the game plays a built-in voice instead (a small MP3 clip bank made with Piper, `en_US-amy-medium`). The Sound button turns both off.

## Build

Needs Blood 0.0.19, clang 19, `wasm-ld` and Python 3.

```sh
blood test core --all-reaching
./build.sh                # set BLOOD=/path/to/blood if it is not on PATH
node tests/verify.mjs     # needs Playwright with Chromium
node tests/audio.mjs      # checks the built-in voice plays when the browser has none
```

## Layout

- `core/`: rigid-body physics, game rules, letter shapes, block mesh, sound synthesis and tests.
- `web/`: exports, shaders, drawing, the page and a small JavaScript host.

MIT License.
