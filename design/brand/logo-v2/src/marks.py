from geo import *
import os
F = os.environ['FONTS'] + '/'
INK, PAPER = '#14141C', '#FFF8EC'
FULL = rect(0, 0, 1024, 1024)

PTS = [(330,-120),(330,-20),(372,90),(402,210),(396,322),(394,366),(398,392),(410,416),(436,466),(464,518),(490,568),(504,594),(492,612),(466,612),(456,612),(446,613),(436,614),(424,634),(428,650),(446,660),(474,676),(470,700),(444,704),(428,707),(412,710),(396,714),(410,722),(426,730),(440,740),(464,754),(462,782),(440,790),(420,798),(420,814),(428,834),(446,884),(416,928),(362,930),(300,932),(224,928),(200,972),(186,999),(178,1040),(160,1140)]
def face(dx, dy=0):
    q = PTS; s = f'M-1200 -120L{q[0][0]} {q[0][1]}L{q[1][0]} {q[1][1]}'
    for i in range(2, len(q)-1, 3): s += f'C{q[i][0]} {q[i][1]} {q[i+1][0]} {q[i+1][1]} {q[i+2][0]} {q[i+2][1]}'
    return move(P(s + f'L{q[-1][0]} {q[-1][1]}L-1200 1140Z'), dx, dy)
def voice_bands(area, cs, off, step):
    out = []
    for i in reversed(range(len(cs))):
        p = face(off + i*step)
        if i: p = sub(p, face(off + (i-1)*step - 24))
        out.append((inter(area, p), cs[i]))
    return out
def voice(cs, bgc, off=-40, step=130):
    return [(FULL, bgc)] + voice_bands(FULL, cs, off, step)
def voice_mark(cs, step=130, off=-40):
    return voice_bands(circle(440, 530, 540), cs, off, step)
def voice_mono(c, gap=64, band=64, n=2, off=20):
    head = circle(440, 530, 540); r = face(off)
    for i in range(n):
        a = off + gap + i*(gap+band); r = union(r, sub(face(a+band), face(a)))
    return [(inter(head, r), c)]

def neck(C, N, K, O, n, y0, h, g, k, R=300, rw=86):
    o = [(FULL, C)]
    for i in range(n): o.append((inter(FULL, rect(0, y0+i*(h+g), 1024, h)), K if i == k else N))
    return o + [(inter(FULL, circle(512, -30, R+rw)), N), (inter(FULL, circle(512, -30, R)), O)]

def ropes(w, gap, n, m, R, r, s):
    t, a = 512-m, 512-n; D = m-n
    th = math.acos(1 - D/(2*s)); hx = 2*s*math.sin(th); x0, x1 = 512-hx/2, 512+hx/2; my = (a+t)/2
    top = lambda e: f'M{e} {a}H{x0}A{s} {s} 0 0 0 512 {my}A{s} {s} 0 0 1 {x1} {t}H{R-r}A{r} {r} 0 0 1 {R} {t+r}'
    up = top(-500) + f'V{1024-t-r}A{r} {r} 0 0 1 {R-r} {1024-t}H{x1}A{s} {s} 0 0 1 512 {1024-my}A{s} {s} 0 0 0 {x0} {1024-a}H-500'
    seg = f'M{x0} {a}A{s} {s} 0 0 0 512 {my}A{s} {s} 0 0 1 {x1} {t}M{x0} {1024-a}A{s} {s} 0 0 1 512 {1024-my}A{s} {s} 0 0 0 {x1} {1024-t}'
    mir = lambda p: T(p, a=-1, e=1024)
    A, Ag, S, Sg = stroke(up, w), stroke(up, w+2*gap), mir(stroke(seg, w)), mir(stroke(seg, w+2*gap))
    B = union(sub(mir(A), Ag), S)
    A = sub(A, sub(Sg, rect(-600, 0, x0-(-600)-0, 1024), rect(x1, 0, 900, 1024)))
    return A, B
def knot(ca, cb, bgc=None, ends=None, w=124, gap=20, n=72, m=272, R=832, r=178, s=150, ang=-45):
    A, B = ropes(w, gap, n, m, R, r, s)
    if ends: A, B = inter(A, rect(512-ends, 0, 2*ends, 1024)), inter(B, rect(512-ends, 0, 2*ends, 1024))
    A, B = rot(A, ang), rot(B, ang)
    if bgc: return [(FULL, bgc), (inter(FULL, A), ca), (inter(FULL, B), cb)]
    return [(A, ca), (B, cb)]

def mobile(k, a, c, e, bgc=None, w=32, top=-40):
    wires = union(stroke(f'M448 {top}V196', w), stroke('M211 414C211 270 320 196 460 196C620 196 740 290 740 440', w, 'round'), stroke('M584 660C584 520 650 440 740 440C830 440 880 520 880 604', w, 'round'))
    leaf = P('M211 372C388 436 428 672 268 896C92 804 44 536 211 372Z'); ball = circle(584, 746, 142); drop = P('M880 562C982 640 982 796 880 884C778 796 778 640 880 562Z')
    o = [(leaf, a), (ball, c), (drop, e), (wires, k)]
    if bgc: o = [(FULL, bgc)] + [(inter(FULL, p), q) for p, q in o]
    return o

RE, BL, WH, YE = '#EE3E2E', '#2337C6', '#FFF8EC', '#FFC22E'
def flags(x, y, s, g, wh=WH):
    u = s/5; x2, y2 = x+s+g, y+s+g
    cr = sub(rect(x2, y, s, s), union(rect(x2+s*.38, y, s*.24, s), rect(x2, y+s*.38, s, s*.24)))
    o = [(rect(x, y+i*u, s, u), c) for i, c in enumerate([BL, wh, RE, wh, BL])]
    o += [(rect(x2, y, s, s), YE), (cr, RE), (rect(x, y2, s, s/2), BL), (rect(x, y2+s/2, s, s/2), RE)]
    return o + [(rect(x2, y2, s, s), BL), (rect(x2+s*.2, y2+s*.2, s*.6, s*.6), wh), (rect(x2+s*.38, y2+s*.38, s*.24, s*.24), RE)]
def flags_mono(c, s=490, g=44):
    u = s/5; k = s+g; t = 44
    p = union(rect(0, 0, s, u), rect(0, 2*u, s, u), rect(0, 4*u, s, u), sub(rect(k, 0, s, s), rect(k+s*.38, 0, s*.24, s), rect(k, s*.38, s, s*.24)),
              rect(0, k, s, s/2), sub(rect(0, k+s/2-1, s, s/2+1), rect(t, k+s/2, s-2*t, s/2-t)),
              sub(rect(k, k, s, s), rect(k+s*.2, k+s*.2, s*.6, s*.6)), rect(k+s*.38, k+s*.38, s*.24, s*.24))
    return [(p, c)]

def glyphs(S=440, sl=44, rr=130):
    m = S/2; a = m-sl/2; h = sl/2; q = (S-2*sl)/3
    slot = lambda x, y, L: union(rect(x+h, y, L, sl), circle(x+h, y+h, h))
    left = P(f'M{m} 0H{S}V{S}H{m}A{m} {m} 0 0 1 {m} 0Z')
    c = sub(left, slot(178, a, S))
    r = union(P(f'M0 0H{S-rr}A{rr} {rr} 0 0 1 {S} {rr}V{a}H{m+64}A64 64 0 0 0 {m} {a+64}V{S}H0Z'))
    e = P(f'M{m} 0A{m} {m} 0 0 1 {S} {m}V{S}H{m}A{m} {m} 0 0 1 {m} 0Z')
    e = sub(e, rect(170, 128, 116, sl, h), slot(170, 256, S))
    vs = lambda x: union(rect(x, -5, sl, 262), circle(x+h, 257, h))
    w = sub(P(f'M0 0H{S}V{m}A{m} {m} 0 0 1 0 {m}Z'), vs(q), vs(2*q+sl))
    return c, r, e, w
def block(k, S=440, sl=44):
    c, r, e, w = glyphs(S, sl); o = S+sl
    return [(union(c, move(r, o, 0), move(e, 0, o), move(w, o, o)), k)]
def row(k, S=440, sl=44):
    c, r, e, w = glyphs(S, sl, 0); return [(union(c, move(r, S+sl, 0), move(e, 2*S+sl+24, 0), move(w, 3*S+2*sl+24, 0)), k)]
def centered(layers, bgc, h, cx=512, cy=512):
    b = bounds(layers); s = h/(b[3]-b[1]); return [(FULL, bgc)] + tf(layers, s, cx-(b[0]+b[2])/2*s, cy-(b[1]+b[3])/2*s)

def ropeword(k, w=118, g=20):
    R = 190; c0 = stroke(P(f'M{190+R*math.cos(math.radians(42)):.2f} {R-R*math.sin(math.radians(42)):.2f}A{R} {R} 0 1 0 {190+R*math.cos(math.radians(42)):.2f} {R+R*math.sin(math.radians(42)):.2f}'), w)
    stem = stroke(f'M0 {-w/2}V{2*R+w/2}', w); arm = stroke(f'M0 170A170 170 0 0 1 170 0H200', w); r = union(stem, sub(arm, stroke(f'M0 -200V600', w+2*g)))
    a = math.radians(48)
    ring = stroke(f'M{2*R} {R+w/2-0:.2f}V{R}A{R} {R} 0 1 0 {R+R*math.cos(a):.2f} {R+R*math.sin(a):.2f}', w); bar = stroke(f'M0 {R}H{2*R}', w*.8)
    e = union(ring, sub(stroke(f'M{R*.2} {R}H{2*R}', w*.0+88), stroke(f'M{R} {R}m{-R} 0A{R} {R} 0 0 0 {R} {2*R}M0 {R}A{R} {R} 0 0 1 {R} 0', w+2*g)))
    u = 150; mid = stroke(f'M{2*u} {-w/2}V{2*R-u}A{u} {u} 0 0 0 {4*u} {2*R-u}V{-w/2}', w)
    lf = stroke(f'M0 {-w/2}V{2*R-u}A{u} {u} 0 0 0 {2*u} {2*R-u}', w); W = union(mid, sub(lf, stroke(f'M{2*u} {-w}V{2*R-u}A{u} {u} 0 0 0 {4*u} {2*R-u}V{-w/2}', w+2*g)))
    x = 0; out = Path()
    for p, sp in ((c0, 70), (r, 50), (e, 80), (W, 0)):
        b = p.bounds; out = union(out, move(p, x-b[0], 0)); x += b[2]-b[0]+sp
    return [(out, k)]

TILE = smooth(0, 0, 1024)
def neck_mark(C, N, K, O):
    top = [(inter(TILE, p), c) for p, c in neck(C, N, K, O, 3, 470, 94, 94, 1)[1:]]
    inner = smooth(16, 16, 992); body = sub(TILE, *[p for p, _ in top]); ring, hole = top[-2], top[-1]
    top[-2] = (union(sub(ring[0], hole[0]), inter(ring[0], inner)), ring[1])
    return [(union(body, inter(TILE, inner)), C)] + top
def neck_mono(c):
    p = sub(TILE, circle(512, -30, 300), sub(circle(512, -30, 430), circle(512, -30, 386)), *[rect(-9, 470+i*188, 1042, 94) for i in range(3)])
    return [(p, c)]
def lockup(mark, word, color, ratio, gap, dy=0):
    m = fit(mark, 0, 0, 1024); mb = bounds(m); b = word.bounds; k = 1024*ratio/(b[3]-b[1])
    return m + [(T(word, a=k, d=k, e=mb[2]+1024*gap-b[0]*k, f=512-(b[1]+b[3])/2*k+dy), color)]
