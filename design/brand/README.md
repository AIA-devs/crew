# Crew brand: characters and logo

In use: the characters of direction A · Flock, and since 2026-12-23 the logo, the app icon and the colours of [`logo-v2/`](logo-v2/README.md). The logos and icons below are the first round.

Three style directions for the Crew agent characters, the logo and the iPhone app icon. Each direction has the same three agents (HeartBit, RECAPP, RVN), two future ones made with the same recipe (Marketing, Life), the logo and the icon.

| Direction | Idea | Trait per agent |
|---|---|---|
| A · Flock (`a-flock/`) | Round flat birds; Crew is a flock | Crest: pixel heart, REC-light antenna, sail, broadcast fan, sprout |
| B · Orbs (`b-orbs/`) | Glowing spheres with two eyes | Light reflection: pixel heart, play button, sail, sparkle, leaf |
| C · Peek (`c-peek/`) | Eggs peeking out of a cracked shell | Shell: pixel hearts, clapperboard cap, sailor stripes, speckles, sprout |

No accessories (hats, glasses, bow ties) and no blush cheeks on purpose: OpenAI's dots (2026) use shapes with accessories, and Meta's Muse mascot Jolly is a fuzzy egg with rosy cheeks.

## Look at it

- `index.html`: the three directions side by side (`compare.png`).
- `<direction>/index.html`: the full page: lineup, chat list light and dark, avatars at 28/32/40/44 px with the status dot, the call screen with its four states (Auto or one state held), frozen states, logo and icon.
- `<direction>/motion.mp4`: 13 s of the page board with the call cycling idle → listening → thinking → speaking.
- `<direction>/png/board.png` (one sheet), `states.png`, `app-icon-1024.png`.

## Files per direction

- `svg/<agent>.svg`: the character for large sizes (call screen), animated, CSS inside.
- `svg/<agent>-avatar.svg`: the same framed for 28–44 px avatars.
- `svg/logo.svg`, `logo-dark.svg`, `mark.svg`, `app-icon.svg` (1024 px square; iOS rounds the corners).

## Using a character in the app

Inline the SVG (so CSS reaches it) and set the state on its root:

```html
<svg class="crew fl" data-state="idle|listening|thinking|speaking" …>
```

States change with spring transitions, so switching is smooth. For speaking with real audio, add `data-live` and set the CSS variable `--amp` (0…1) every frame from the audio level (an `AnalyserNode` RMS, smoothed: fast attack, slower release). Without `data-live` the speaking state plays a built-in loop. `prefers-reduced-motion` turns the motion off.

## A new agent

Add it to `src/agents.mjs` (colours), give it a trait in the direction's generator (`src/flock.mjs`, `src/orbs.mjs` or `src/ajar.mjs`), then rebuild:

```
node src/build.mjs                       # pages, boards, svg files
node render.cjs '<json jobs>'            # PNGs (see the jobs used in the build notes below)
node film.cjs <dir>/film.html <dir>/motion.mp4 13.2 0.12
```

`render.cjs` takes a JSON list of `{html, out, selector, width, height, scale, freeze}`. `film.cjs` slows the page's animations through Chrome DevTools, records a screencast and resamples it to 60 fps, so the video shows the real smoothness.
