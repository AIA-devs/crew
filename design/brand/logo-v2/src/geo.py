import math
import pathops
from pathops import Path, PathOp, LineCap, LineJoin
from fontTools.svgLib.path import parse_path
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

Q = 64
def op(a, b, kind):
    return pathops.op(a.transform(Q, 0, 0, Q, 0, 0), b.transform(Q, 0, 0, Q, 0, 0), kind).transform(1/Q, 0, 0, 1/Q, 0, 0)
def P(d):
    p = Path(); parse_path(d, p.getPen(glyphSet=None)); return p
def T(p, a=1, b=0, c=0, d=1, e=0, f=0):
    return p.transform(a, b, c, d, e, f)
def move(p, x, y): return T(p, e=x, f=y)
def scale(p, s, sy=None): return T(p, a=s, d=s if sy is None else sy)
def rot(p, deg, cx=512, cy=512):
    r = math.radians(deg); c, s = math.cos(r), math.sin(r)
    return T(p, c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy)
def stroke(d, w, cap='butt', join='round'):
    p = (P(d) if isinstance(d, str) else d).transform(Q, 0, 0, Q, 0, 0)
    p.stroke(w*Q, {'butt': LineCap.BUTT_CAP, 'round': LineCap.ROUND_CAP, 'square': LineCap.SQUARE_CAP}[cap],
             {'round': LineJoin.ROUND_JOIN, 'miter': LineJoin.MITER_JOIN}[join], 4)
    p.convertConicsToQuads(0.05); p.simplify(); return p.transform(1/Q, 0, 0, 1/Q, 0, 0)
def union(*ps):
    r = Path()
    for p in ps: r = op(r, p, PathOp.UNION)
    return r
def sub(a, *bs):
    for b in bs: a = op(a, b, PathOp.DIFFERENCE)
    return a
def inter(a, b): return op(a, b, PathOp.INTERSECTION)
def rect(x, y, w, h, r=0):
    if not r: return P(f'M{x} {y}H{x+w}V{y+h}H{x}Z')
    return P(f'M{x+r} {y}H{x+w-r}A{r} {r} 0 0 1 {x+w} {y+r}V{y+h-r}A{r} {r} 0 0 1 {x+w-r} {y+h}H{x+r}A{r} {r} 0 0 1 {x} {y+h-r}V{y+r}A{r} {r} 0 0 1 {x+r} {y}Z')
def circle(x, y, r): return P(f'M{x-r} {y}A{r} {r} 0 0 1 {x+r} {y}A{r} {r} 0 0 1 {x-r} {y}Z')
def smooth(x, y, s, k=.225):
    r = s*k; q = [(1.52866, 0), (1.08849, 0, .86841, 0, .66993, .0655), (.63149, .07491), (.37282, .16906, .16906, .37282, .07491, .63149), (0, .86841, 0, 1.08849, 0, 1.52866)]
    turn = [lambda a, b: (x+s-a*r, y+b*r), lambda a, b: (x+s-b*r, y+s-a*r), lambda a, b: (x+a*r, y+s-b*r), lambda a, b: (x+b*r, y+a*r)]
    out = ''
    for t in turn:
        for i, c in enumerate(q):
            pts = [t(c[j], c[j+1]) for j in range(0, len(c), 2)]
            out += ('CL'[len(pts) == 1] if out else 'M') + ' '.join(f'{a:.3f} {b:.3f}' for a, b in pts)
    return P(out + 'Z')
def num(v):
    s = f'{v:.2f}'.rstrip('0').rstrip('.'); return '0' if s in ('-0', '') else s
def d(p):
    out = []; 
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
def fit(layers, x, y, h):
    b = bounds(layers); s = h / (b[3] - b[1]); return tf(layers, s, x - b[0]*s, y - b[1]*s)
def recolor(layers, m): return [(p, m.get(c, c) if isinstance(m, dict) else m) for p, c in layers]
def svg(layers, box, label='Crew'):
    x, y, w, h = box
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{num(x)} {num(y)} {num(w)} {num(h)}" role="img" aria-label="{label}">' + ''.join(f'<path fill="{c}" d="{d(p)}"/>' for p, c in layers) + '</svg>\n'
def text(font, s, axes, track=0, kern=None):
    f = TTFont(font)
    if axes: f = instantiateVariableFont(f, axes)
    gs = f.getGlyphSet(); cm = f.getBestCmap(); x = 0; res = Path()
    for i, ch in enumerate(s):
        g = gs[cm[ord(ch)]]; p = Path(); g.draw(p.getPen(glyphSet=gs)); p.simplify()
        res = union(res, T(p, d=-1, e=x)); x += g.width + track + (kern or {}).get(s[i:i+2], 0)
    return res
