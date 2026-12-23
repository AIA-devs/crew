# Crew logo, second round

Six directions for a new logo, each built on its own idea. None is chosen or used in the apps yet.

| Direction | Idea | Weak side, resemblances |
|---|---|---|
| 1 · Voice (`1-voice/`) | One face, repeated like a sound wave: one speaks, the whole crew answers | At 16 px the face is a wavy edge; layered profiles are known from posters |
| 2 · Crew neck (`2-crewneck/`) | A crew-neck shirt: the whole crew wears the same stripes, the bright one is calling | Does not say "messenger"; may read as a clothing brand |
| 3 · Knot (`3-knot/`) | Two ropes that hold each other: you and the crew | The knot emoji is the logo of Langfuse, an AI developer tool; a reef knot is also in the Scout emblem |
| 4 · Mobile (`4-mobile/`) | A hanging mobile: every piece moves on its own, all hang from one point | The thinnest at 16 px; close to Alexander Calder's work by intent |
| 5 · Flags (`5-flags/`) | The word CREW in ship signal flags: C, R, E, W | A riddle until explained; four squares recall Windows |
| 6 · Letters (`6-letters/`) | The name itself: four letters cut to fit into one block | No story beyond the name; a two-by-two word recalls Robert Indiana's LOVE |

## Look at it

- `overview.png`: all six, with small sizes, the one-colour mark and the wordmark on light and dark.
- `home-screen.png`, `home-screen-light.png`: among ordinary app icons, with today's icon.
- `in-use.png`: Mac Dock, browser tabs at 16 px, notifications at 32 px, and beside the birds.

## Files per direction

- `app-icon.svg` (1024 px square; iOS rounds the corners), `app-icon-small.svg` (redrawn for 32 px and less).
- `mark.svg`, `mark-dark.svg`: the mark in colour for light and dark backgrounds.
- `mark-mono.svg`, `mark-mono-dark.svg`: the mark in one colour.
- `logo.svg`, `logo-dark.svg`: the mark with the wordmark. In direction 6 the wordmark is the logo.

Every SVG is filled paths only: no strokes, masks, gradients or fonts.

## Rebuild

`src/build.py` writes the SVG files, `src/boards.py <folder>` the pages behind the pictures (`../render.cjs` renders them). They need Python with `fonttools` and `skia-pathops`, and `FONTS` pointing to a folder with `fraunces.ttf`, `outfit.ttf`, `jost.ttf`, `archivo.ttf` and `onest.ttf` from Google Fonts. All five are under the SIL Open Font License, which allows their outlines in a logo. The wordmarks of directions 3 and 6 are drawn from scratch.
