import json, re, sys
from pathlib import Path as P
from lxml import etree
from svgelements import Path, Matrix

NS = '{http://www.w3.org/2000/svg}'
ROOT = P(__file__).resolve().parent.parent
AGENTS = ['heartbit', 'recapp', 'rvn']

STYLES = {
    'geo': {'src': '06-geo.svg', 'recolor': {'rgb(0,0,0)': {'heartbit': '#9A2C45', 'recapp': '#0B7F8A', 'rvn': '#2235A8'}}},
    'geo-tri': {'src': '09-geo-tri.svg'},
    'geo-dome': {'src': '10-geo-dome.svg', 'cuts': [2072, 3688]},
    'vinyl': {'src': '07-vinyl.svg'},
    'vinyl-tri': {'src': '11-vinyl-tri.svg'},
    'vinyl-chibi': {'src': '12-vinyl-chibi.svg'},
    'glow': {'src': '08-glow.svg'},
    'glow-tri': {'src': '13-glow-tri.svg'},
    'glow-drop': {'src': '14-glow-drop.svg'},
    'flock-hd': {'src': '15-flock-hd.svg', 'band': [0, 850], 'drop': ['rgb(206,206,225)', 'rgb(205,207,219)', 'rgb(93,89,98)']},
    'flock-hd-tri': {'src': '15-flock-hd.svg', 'band': [850, 99999], 'drop': ['rgb(206,206,225)', 'rgb(205,207,219)', 'rgb(93,89,98)']},
}


def bbox(el):
    p = Path(el.get('d'))
    tf = el.get('transform')
    if tf:
        p = p * Matrix(tf)
    return p.bbox()


def clusters(items, n, cuts=None):
    if cuts:
        out = [[] for _ in range(len(cuts) + 1)]
        for it in items:
            cx = (it['bb'][0] + it['bb'][2]) / 2
            out[sum(cx > c for c in cuts)].append(it)
        return out
    order = sorted(items, key=lambda it: it['bb'][0])
    comps = []
    for it in order:
        if comps and it['bb'][0] <= comps[-1]['hi']:
            comps[-1]['hi'] = max(comps[-1]['hi'], it['bb'][2])
            comps[-1]['items'].append(it)
        else:
            comps.append({'lo': it['bb'][0], 'hi': it['bb'][2], 'items': [it]})
    while len(comps) > n:
        k = min(range(len(comps)), key=lambda i: comps[i]['hi'] - comps[i]['lo'])
        if k == 0:
            j = 1
        elif k == len(comps) - 1:
            j = k - 1
        else:
            j = k - 1 if comps[k]['lo'] - comps[k - 1]['hi'] < comps[k + 1]['lo'] - comps[k]['hi'] else k + 1
        a, b = sorted([k, j])
        comps[a] = {'lo': min(comps[a]['lo'], comps[b]['lo']), 'hi': max(comps[a]['hi'], comps[b]['hi']), 'items': comps[a]['items'] + comps[b]['items']}
        del comps[b]
    return [c['items'] for c in comps]


def clean(s):
    s = re.sub(r'\sxmlns(:\w+)?="[^"]*"', '', s)
    return s.replace(' transform="translate(0,0)"', '')


def run(key, cfg):
    tree = etree.parse(str(ROOT / 'recraft' / cfg['src']))
    root = tree.getroot()
    vb = [float(v) for v in root.get('viewBox').split()]
    grads = {g.get('id'): g for g in root.iter(NS + 'linearGradient', NS + 'radialGradient')}
    items = []
    for i, el in enumerate(root.iter(NS + 'path')):
        bb = bbox(el)
        if bb is None:
            continue
        if bb[2] - bb[0] > .9 * vb[2] and bb[3] - bb[1] > .9 * vb[3]:
            continue
        if (bb[2] - bb[0] > .6 * vb[2] and bb[3] - bb[1] < .08 * vb[3]) or (bb[2] - bb[0] > .2 * vb[2] and bb[3] - bb[1] < .03 * vb[3]):
            continue
        if el.get('fill') in cfg.get('drop', []):
            continue
        band = cfg.get('band')
        if band and not band[0] <= (bb[1] + bb[3]) / 2 < band[1]:
            continue
        items.append({'i': i, 'el': el, 'bb': bb})
    groups = clusters(items, 3, cfg.get('cuts'))
    frames = []
    for g in groups:
        x0 = min(it['bb'][0] for it in g); y0 = min(it['bb'][1] for it in g)
        x1 = max(it['bb'][2] for it in g); y1 = max(it['bb'][3] for it in g)
        frames.append((x0, y0, x1, y1))
    side = max(max(f[2] - f[0], f[3] - f[1]) for f in frames) * 1.06
    out = ROOT / key / 'svg'
    out.mkdir(parents=True, exist_ok=True)
    meta = {}
    for agent, g, f in zip(AGENTS, groups, frames):
        g = sorted(g, key=lambda it: it['i'])
        body = []
        used = set()
        for it in g:
            s = clean(etree.tostring(it['el']).decode())
            for src, dst in cfg.get('recolor', {}).items():
                s = s.replace(f'fill="{src}"', f'fill="{dst[agent]}"')
            for gid in re.findall(r'url\(#([^)]+)\)', s):
                used.add(gid)
            body.append(s)
        bk = cfg.get('backing')
        if bk:
            inner = [re.sub(r' fill="[^"]*"', '', b) for b in body if f'fill="{bk["cut"]}"' not in b]
            body.insert(0, f'<g fill="#FFFFFF" stroke="#FFFFFF" stroke-width="{bk["width"]}" stroke-linejoin="round">' + ''.join(inner) + '</g>')
        defs = ''
        if used:
            defs = '<defs>' + ''.join(clean(etree.tostring(grads[gid]).decode()) for gid in sorted(used)) + '</defs>'
        svg = defs + ''.join(body)
        svg = re.sub(r'id="([^"]+)"', lambda m: f'id="{key}-{agent}-{m.group(1)}"', svg)
        svg = re.sub(r'url\(#([^)]+)\)', lambda m: f'url(#{key}-{agent}-{m.group(1)})', svg)
        cx = (f[0] + f[2]) / 2
        vx, vy = cx - side / 2, f[3] + side * .03 - side
        doc = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vx:.1f} {vy:.1f} {side:.1f} {side:.1f}" role="img" aria-label="{agent}">{svg}</svg>\n'
        (out / f'{agent}.svg').write_text(doc)
        meta[agent] = {'viewBox': [round(vx, 1), round(vy, 1), round(side, 1)], 'bbox': [round(v, 1) for v in f], 'paths': len(g)}
    (ROOT / key / 'svg' / 'frame.json').write_text(json.dumps(meta, indent=1) + '\n')
    print(key, json.dumps({a: m['paths'] for a, m in meta.items()}))


for k in (sys.argv[1:] or STYLES):
    run(k, STYLES[k])
