import fs from 'node:fs';
import path from 'node:path';
import { AGENTS, IDS, STYLES, INK, WORD, WORD_W } from './styles.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

export const readBird = (key, id) => {
  const s = fs.readFileSync(path.join(ROOT, key, 'svg', `${id}.svg`), 'utf8');
  const vb = s.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  const inner = s.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  const frame = JSON.parse(fs.readFileSync(path.join(ROOT, key, 'svg', 'frame.json'), 'utf8'))[id];
  return { vb, inner, bb: frame.bbox };
};

const suffix = (inner, sfx) => inner.replace(/id="([^"]+)"/g, `id="$1-${sfx}"`).replace(/url\(#([^)]+)\)/g, `url(#$1-${sfx})`);
const f1 = v => +v.toFixed(1);

export const avatarBox = key => {
  const birds = IDS.map(id => readBird(key, id));
  const H = Math.max(...birds.map(b => b.bb[3] - b.bb[1]));
  const W = Math.max(...birds.map(b => b.bb[2] - b.bb[0]));
  const { k = 0.8, foot = 0.2, cx: cxo = 0 } = STYLES[key].av;
  const a = H * k;
  return birds.map(b => {
    const cx = (b.bb[0] + b.bb[2]) / 2 + cxo * W;
    const bottom = b.bb[3] - H * foot;
    return [f1(cx - a / 2), f1(bottom - a), f1(a)];
  });
};

export const huddle = (key, o = {}) => {
  const st = STYLES[key];
  const b = Object.fromEntries(IDS.map(id => [id, readBird(key, id)]));
  const H = Math.max(...IDS.map(id => b[id].bb[3] - b[id].bb[1]));
  const sc = 1.12;
  const C = b.recapp.bb, wc = (C[2] - C[0]) * sc;
  const ccx = (C[0] + C[2]) / 2, base = C[3];
  const drop = H * 0.04;
  const cLeft = ccx - wc / 2, cRight = ccx + wc / 2;
  const ov = wc * (o.overlap ?? 0.2);
  const place = (id, side) => {
    const B = b[id].bb, w = B[2] - B[0], bcx = (B[0] + B[2]) / 2;
    const target = side < 0 ? cLeft + ov - w / 2 : cRight - ov + w / 2;
    const dx = target - bcx, dyy = base - B[3] - drop;
    const mirror = (st.faces === 'left' && side < 0) || (st.faces === 'right' && side > 0);
    const tf = mirror ? `translate(${f1(dx + 2 * bcx)} ${f1(dyy)}) scale(-1 1)` : `translate(${f1(dx)} ${f1(dyy)})`;
    return { g: `<g transform="${tf}">${suffix(b[id].inner, 'mk' + (o.sfx || ''))}</g>`, box: [B[0] + dx, B[1] + dyy, B[2] + dx, B[3] + dyy] };
  };
  const L = place('heartbit', -1), R = place('rvn', 1);
  const ctf = `translate(${f1(ccx)} ${f1(base)}) scale(${sc}) translate(${f1(-ccx)} ${f1(-base)})`;
  const Cbox = [ccx - wc / 2, base - (C[3] - C[1]) * sc, ccx + wc / 2, base];
  const X0 = Math.min(L.box[0], Cbox[0]), Y0 = Math.min(L.box[1], R.box[1], Cbox[1]);
  const X1 = Math.max(R.box[2], Cbox[2]), Y1 = Math.max(L.box[3], Cbox[3]);
  const pad = (X1 - X0) * 0.02;
  const vb = [f1(X0 - pad), f1(Y0 - pad), f1(X1 - X0 + 2 * pad), f1(Y1 - Y0 + 2 * pad)];
  const body = `${L.g}${R.g}<g transform="${ctf}">${suffix(b.recapp.inner, 'mk' + (o.sfx || ''))}</g>`;
  return { vb, body };
};

export const ICON_BG = {
  default: ['#7B79FF', '#4338CA'],
  glow: ['#2A2470', '#0B0A24'],
};

export const writeAssets = key => {
  const dir = path.join(ROOT, key, 'svg');
  const boxes = avatarBox(key);
  IDS.forEach((id, i) => {
    const b = readBird(key, id);
    fs.writeFileSync(path.join(dir, `${id}-avatar.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${boxes[i].join(' ')} ${boxes[i][2]}" role="img" aria-label="${AGENTS[id].name}">${suffix(b.inner, 'av')}</svg>\n`);
  });
  const m = huddle(key);
  const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${m.vb.join(' ')}" role="img" aria-label="Crew">${m.body}</svg>\n`;
  fs.writeFileSync(path.join(dir, 'mark.svg'), mark);
  const [g0, g1] = ICON_BG[key] || ICON_BG.default;
  const iw = 860, ih = iw * m.vb[3] / m.vb[2];
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="Crew app icon"><defs><linearGradient id="icbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${g0}"/><stop offset="1" stop-color="${g1}"/></linearGradient></defs><rect width="1024" height="1024" fill="url(#icbg)"/><svg x="${f1((1024 - iw) / 2)}" y="${f1(560 - ih / 2)}" width="${iw}" height="${f1(ih)}" viewBox="${m.vb.join(' ')}">${m.body.replace(/-mk"/g, '-ic"').replace(/-mk\)/g, '-ic)')}</svg></svg>\n`;
  fs.writeFileSync(path.join(dir, 'app-icon.svg'), icon);
  for (const theme of ['light', 'dark']) {
    const h = 64, mw = h * m.vb[2] / m.vb[3], gap = 16, ws = 1.05;
    const W = mw + gap + WORD_W * ws;
    const ink = theme === 'dark' ? '#FFFFFF' : INK;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f1(W)} ${h}" role="img" aria-label="Crew"><svg x="0" y="0" width="${f1(mw)}" height="${h}" viewBox="${m.vb.join(' ')}">${m.body}</svg><g transform="translate(${f1(mw + gap)} ${f1(h - 41 * ws - 2)}) scale(${ws})" stroke="${ink}">${WORD}</g></svg>\n`;
    fs.writeFileSync(path.join(dir, theme === 'dark' ? 'logo-dark.svg' : 'logo.svg'), svg);
  }
};
