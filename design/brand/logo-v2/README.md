# Crew logo

The logo is the name itself: four letters cut to fit into one block. It is direction 6 of the six drawn in this round (`overview.png` shows all of them) and is used in the web app, the iPhone app and the Mac app since 2026-12-23. The birds stay the agents' faces; only the logo, the app icon and the colours changed.

## Files (`6-letters/`)

- `logo.svg`, `logo-dark.svg`: the name in one line, coal `#17171C` for light and lime `#C9F24E` for dark backgrounds.
- `mark.svg`, `mark-dark.svg`: the two-by-two block, where the line is too wide: the web's narrow panel, the launch screen.
- `app-icon.svg` (1024 px square; iOS rounds the corners) and `app-icon-small.svg`: wider cuts and a smaller margin for 32 px and less.

Every SVG is filled paths only: no strokes, masks, gradients or fonts.

## In the apps

`node --no-warnings scripts/brand-assets.ts` writes everything the apps show from these files: `web/src/brand/art/` (logo, mark, favicon, home screen icon), and in `ios/App/Assets.xcassets` the app icon (iPhone light, dark and tinted; Mac 16 to 512 pt), `Brand/crew-logo` and `Brand/launch-mark`. `ios/App/AppIcon.icon` is the same iPhone icon in Apple's layered format, with flat letters: iOS 26 uses it.

## Rebuild

- `src/build.py` draws the letters and writes `6-letters/`. It needs Python with `fonttools` and `skia-pathops`.
- `src/title_font.py <Unbounded[wght].ttf> <out.ttf> <out.woff2>` cuts the heading font of the apps out of Unbounded from Google Fonts: one weight, 650, Latin and Cyrillic. It also needs `brotli`. The results are `ios/App/Fonts/Unbounded-Title.ttf` and `web/src/fonts/unbounded-title.woff2`; the font is under the SIL Open Font License, and its text lies next to both files.
