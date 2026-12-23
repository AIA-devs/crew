from pathlib import Path as File
import pathops
from pathops import Path, PathOp
from fontTools.svgLib.path import parse_path

OUT = File(__file__).resolve().parent.parent / '6-letters'
COAL, LIME = '#17171C', '#C9F24E'
Q = 64

def op(a, b, kind):
    return pathops.op(a.transform(Q, 0, 0, Q, 0, 0), b.transform(Q, 0, 0, Q, 0, 0), kind).transform(1/Q, 0, 0, 1/Q, 0, 0)
def P(d):
    p = Path(); parse_path(d, p.getPen(glyphSet=None)); return p
def T(p, a=1, b=0, c=0, d=1, e=0, f=0):
    return p.transform(a, b, c, d, e, f)
def move(p, x, y): return T(p, e=x, f=y)
def union(*ps):
    r = Path()
    for p in ps: r = op(r, p, PathOp.UNION)
    return r
def sub(a, *bs):
    for b in bs: a = op(a, b, PathOp.DIFFERENCE)
    return a
def rect(x, y, w, h, r=0):
    if not r: return P(f'M{x} {y}H{x+w}V{y+h}H{x}Z')
    return P(f'M{x+r} {y}H{x+w-r}A{r} {r} 0 0 1 {x+w} {y+r}V{y+h-r}A{r} {r} 0 0 1 {x+w-r} {y+h}H{x+r}A{r} {r} 0 0 1 {x} {y+h-r}V{y+r}A{r} {r} 0 0 1 {x+r} {y}Z')
def circle(x, y, r): return P(f'M{x-r} {y}A{r} {r} 0 0 1 {x+r} {y}A{r} {r} 0 0 1 {x-r} {y}Z')
def num(v):
    s = f'{v:.2f}'.rstrip('0').rstrip('.'); return '0' if s in ('-0', '') else s
def d(p):
    out = []
    for verb, pts in p.segments:
        q = ' '.join(num(v) for pt in pts for v in pt)
        if verb == 'moveTo': out.append('M' + q)
        elif verb == 'lineTo': out.append('L' + q)
        elif verb == 'curveTo': out.append('C' + q)
        elif verb == 'qCurveTo':
            pts = list(pts)
            for i in range(len(pts) - 1):
                c = pts[i]; e = pts[i+1] if i == len(pts) - 2 else ((pts[i][0]+pts[i+1][0])/2, (pts[i][1]+pts[i+1][1])/2)
                out.append('Q' + ' '.join(map(num, (*c, *e))))
        elif verb in ('closePath', 'endPath'): out.append('Z')
    return ''.join(out)
def bounds(layers):
    b = [l[0].bounds for l in layers]
    return min(x[0] for x in b), min(x[1] for x in b), max(x[2] for x in b), max(x[3] for x in b)
def tf(layers, s, x, y): return [(T(p, a=s, d=s, e=x, f=y), c) for p, c in layers]
def svg(layers, box, label='Crew'):
    x, y, w, h = box
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{num(x)} {num(y)} {num(w)} {num(h)}" role="img" aria-label="{label}">' + ''.join(f'<path fill="{c}" d="{d(p)}"/>' for p, c in layers) + '</svg>\n'

FULL = rect(0, 0, 1024, 1024)
def glyphs(S=440, sl=44):
    m = S/2; h = sl/2; q = (S-2*sl)/3
    slot = lambda x, y, L: union(rect(x+h, y, L, sl), circle(x+h, y+h, h))
    left = f'M{m} 0H{S}V{S}H{m}A{m} {m} 0 0 1 {m} 0Z'
    c = sub(P(left), slot(164, m-h, S))
    r = P(f'M0 0H{S-164}A164 164 0 0 1 {S} 164V202H314A70 70 0 0 0 244 272V{S}H0Z')
    e = sub(P(f'M{m} 0A{m} {m} 0 0 1 {S} {m}V{S}H{m}A{m} {m} 0 0 1 {m} 0Z'), rect(154, 126, 148, sl, h), slot(154, 252, S))
    vs = lambda x: union(rect(x, -5, sl, 267), circle(x+h, 262, h))
    w = sub(P(f'M0 0H{S}V{m}A{m} {m} 0 0 1 0 {m}Z'), vs(q), vs(2*q+sl))
    return c, r, e, w
def block(k, S=440, sl=44):
    c, r, e, w = glyphs(S, sl); o = S+sl
    return [(union(c, move(r, o, 0), move(e, 0, o), move(w, o, o)), k)]
def row(k, S=440, sl=44):
    c, r, e, w = glyphs(S, sl); return [(union(c, move(r, S+44, 0), move(e, 2*S+74, 0), move(w, 3*S+118, 0)), k)]
def centered(layers, bgc, h, cx=512, cy=512):
    b = bounds(layers); s = h/(b[3]-b[1]); return [(FULL, bgc)] + tf(layers, s, cx-(b[0]+b[2])/2*s, cy-(b[1]+b[3])/2*s)

def tight(layers):
    b = bounds(layers); return b[0], b[1], b[2]-b[0], b[3]-b[1]
def save(name, layers, box=None): (OUT / name).write_text(svg(layers, box or tight(layers)))

save('app-icon.svg', centered(block(COAL), LIME, 806), (0, 0, 1024, 1024))
save('app-icon-small.svg', centered(block(COAL, 440, 60), LIME, 880), (0, 0, 1024, 1024))
save('mark.svg', block(COAL)); save('mark-dark.svg', block(LIME))
save('logo.svg', row(COAL)); save('logo-dark.svg', row(LIME))
