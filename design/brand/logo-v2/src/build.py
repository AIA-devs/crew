import json, sys
from pathlib import Path as File
from marks import *

OUT = File(__file__).resolve().parent.parent
BOX = (0, 0, 1024, 1024)
NIGHT, CORAL, NAVY, CREAM = '#1D1456', '#FF5B3A', '#17206B', '#FBF4E6'
PLUM, PINK, ORANGE = '#241046', '#FFB9D2', '#FF5B2E'
RED, YELLOW, STONE = '#EE4327', '#F7B51D', '#EAE5D9'
COAL, LIME = '#17171C', '#C9F24E'

def tight(layers):
    b = bounds(layers); return b[0], b[1], b[2]-b[0], b[3]-b[1]

word = {
    'voice': text(F+'fraunces.ttf', 'crew', {'wght': 800, 'opsz': 144, 'SOFT': 0, 'WONK': 0}, -20),
    'crewneck': text(F+'outfit.ttf', 'crew', {'wght': 800}, -15),
    'knot': ropeword(INK)[0][0],
    'mobile': text(F+'jost.ttf', 'crew', {'wght': 500}, 0),
    'flags': text(F+'archivo.ttf', 'CREW', {'wght': 800, 'wdth': 125}, 10),
}
small_knot = dict(w=136, gap=30, n=83, m=282, R=846, r=190, s=150)
sets = {
    'voice': dict(
        icon=voice([CORAL, '#A493FF', '#5A46E0', NIGHT], '#FFEBD8'),
        small=voice([CORAL, '#9A88FF', NIGHT], '#FFEBD8', off=0, step=185),
        light=voice_mark([CORAL, '#A493FF', '#5A46E0', NIGHT]),
        dark=voice_mark([CORAL, '#5A46E0', '#A493FF', '#FFEBD8']),
        mono=voice_mono, ratio=.6, gap=.24),
    'crewneck': dict(
        icon=neck(CREAM, NAVY, CORAL, CORAL, 4, 452, 82, 82, 1),
        small=neck(CREAM, NAVY, CORAL, CORAL, 3, 448, 128, 96, 1, 280, 104),
        light=neck_mark(NAVY, CREAM, CORAL, CORAL),
        dark=neck_mark(CREAM, NAVY, CORAL, CORAL),
        mono=neck_mono, ratio=.58, gap=.26),
    'knot': dict(
        icon=knot(PINK, ORANGE, PLUM), small=knot(PINK, ORANGE, PLUM, **small_knot),
        light=knot(PLUM, ORANGE, ends=500), dark=knot(PINK, ORANGE, ends=500),
        mono=lambda c: [(union(*[p for p, _ in knot(c, c, ends=500)]), c)], ratio=.58, gap=.2),
    'mobile': dict(
        icon=mobile(INK, RED, INK, YELLOW, STONE), small=mobile(INK, RED, INK, YELLOW, STONE, w=60),
        light=mobile(INK, RED, INK, YELLOW, top=60), dark=mobile(PAPER, RED, PAPER, YELLOW, top=60),
        mono=lambda c: [(union(*[p for p, _ in mobile(c, c, c, c, top=60)]), c)], ratio=.58, gap=.24),
    'flags': dict(
        icon=[(FULL, WH)] + flags(0, 0, 498, 28), small=[(FULL, WH)] + flags(0, 0, 480, 64),
        light=flags(0, 0, 490, 44), dark=flags(0, 0, 490, 44),
        mono=flags_mono, ratio=.6, gap=.24),
    'letters': dict(
        icon=centered(block(COAL), LIME, 806), small=centered(block(COAL, 440, 60), LIME, 880),
        light=block(COAL), dark=block(LIME), mono=block, ratio=0, gap=0),
}
for i, (name, s) in enumerate(sets.items(), 1):
    dest = OUT / f'{i}-{name}'; dest.mkdir(exist_ok=True)
    save = lambda f, layers, box=None: (dest / f).write_text(svg(layers, box or tight(layers)))
    save('app-icon.svg', s['icon'], BOX); save('app-icon-small.svg', s['small'], BOX)
    save('mark.svg', s['light']); save('mark-dark.svg', s['dark'])
    save('mark-mono.svg', s['mono'](INK)); save('mark-mono-dark.svg', s['mono'](PAPER))
    if name == 'letters':
        save('logo.svg', row(COAL)); save('logo-dark.svg', row(LIME))
    else:
        save('logo.svg', lockup(s['light'], word[name], INK, s['ratio'], s['gap']))
        save('logo-dark.svg', lockup(s['dark'], word[name], PAPER, s['ratio'], s['gap']))
