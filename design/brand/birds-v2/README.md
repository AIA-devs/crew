# Crew birds v2: Flock, round and triangle

The chosen direction: the original Flock birds (`../a-flock/`) and the same birds with a triangle body. They can be mixed in one flock.

| | Family | Idea |
|---|---|---|
| A | `flock-orig/` | The original round birds from the splash and the icon |
| B | `flock-tri/` | Same parts (crest, eye, two-part beak, wing, tail, feet) on a soft rounded triangle body |
| C | `flock-mix/` | HeartBit round; RECAPP and RVN triangles, like the REC antenna and the sail |

- `compare.png`: the three side by side: family, avatars at 32 and 64 px with the status dot on light and dark, the call-screen size, the app icon.
- `<family>/sheet.png`: the contact sheet: family and mark, avatars and chat list on light and dark, call screen dark and light, app icon, logo light and dark.
- `<family>/svg/`: `<agent>.svg`, `<agent>-avatar.svg` (cropped for a circle; the app adds the tint and the clip), `mark.svg`, `logo.svg`, `logo-dark.svg`, `app-icon.svg`.

The triangle bird keeps the Flock class names (`crest`, `tail`, `body`, `wing`, `beak`, `jaw`, `eye`, `pupil`, `feet`), so the Flock animation can be moved onto it.

## The mix set (in the app)

Andrei picked C. `mix/` is the set for all six agents and is what `web/src/brand/art/` holds:

| Agent | Body | Colour | Crest |
|---|---|---|---|
| HeartBit | round | pink | Pixel heart |
| RECAPP | triangle | teal | Antenna with a REC light |
| RVN | triangle | blue | Sail |
| Yourproblemsuka | round | green | Speech bubble with a voice wave (Telegram chats, dictated by voice) |
| Claude Workers | triangle | violet | Gear (builds Crew itself) |
| Chats | round | orange | Sprout, the crest drawn for the Life agent in `../a-flock/` (his life: conversation and his planning system) |

- `mix/board.png`: the six agents, avatars at 32 and 64 px on light and dark, the call figure, the logo light and dark, the app icon.
- `mix/svg/`: `<id>.svg` (call screen), `<id>-avatar.svg`, `mark.svg`, `logo.svg`, `logo-dark.svg`, `app-icon.svg`; `mix/app-icon.png` is the 180 px home screen icon.
- The SVGs keep the Flock structure and motion (`.fig > .pose > .loop`, `crest`, `eye`, `pupil`, `jaw`, `thinkdots`) under the class `mx`, with `data-shape="round|tri"` moving the pivots for the triangle body, so `data-state` and `--amp` work in the app as before. The speech bubble and the gear have no motion of their own yet; the sprout sways like the Life sprout.

```
node src/mix-board.mjs                       # mix/svg and mix/board.html
cd .. && node render.cjs '[{"html":"birds-v2/mix/board.html","out":"birds-v2/mix/board.png","width":1700,"height":900,"scale":1.5,"freeze":0},{"html":"birds-v2/mix/icon-180.html","out":"birds-v2/mix/app-icon.png","selector":"img","width":180,"height":180,"scale":1,"freeze":0}]'
cp birds-v2/mix/svg/*.svg birds-v2/mix/app-icon.png ../../web/src/brand/art/
```

## Rebuild the comparison

```
node src/flock.mjs      # svg files for the three families
node src/build.mjs      # avatars, marks, icons, logos, sheet.html, compare.html, src/jobs.json
cd .. && node render.cjs "$(cat birds-v2/src/jobs.json)"
```

## Recraft exploration

`recraft/` holds the raw Recraft v4.1 vector generations (15 generations, all 60 credits): other bird styles and a polished redraw of Flock. None of them was chosen; the hand-made vector won.
