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

## Rebuild

```
node src/flock.mjs      # svg files for the three families
node src/build.mjs      # avatars, marks, icons, logos, sheet.html, compare.html, src/jobs.json
cd .. && node render.cjs "$(cat birds-v2/src/jobs.json)"
```

## Recraft exploration

`recraft/` holds the raw Recraft v4.1 vector generations (15 generations, all 60 credits): other bird styles and a polished redraw of Flock. None of them was chosen; the hand-made vector won.
