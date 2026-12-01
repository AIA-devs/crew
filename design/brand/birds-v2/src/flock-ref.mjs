import fs from 'node:fs';
import path from 'node:path';
import { bird } from '../../src/flock.mjs';
import { AGENTS, INK, BEAK } from '../../src/agents.mjs';
import { ROOT } from './assets.mjs';

const IDS = ['heartbit', 'recapp', 'rvn'];

export const tri = id => {
  const a = AGENTS[id];
  const src = bird(id, { bg: false });
  const crest = src.slice(src.indexOf('<g class="crest"'), src.indexOf('\n<path class="tail"'));
  const T = '60,30 22,100 98,100';
  return `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">
<defs><clipPath id="tc-${id}"><polygon points="60,20 12,108 108,108"/></clipPath></defs>
<g stroke="${BEAK}" stroke-width="3.6" stroke-linecap="round" fill="none"><path d="M50 106 v8 M46.5 114 h7"/><path d="M66 106 v8 M62.5 114 h7"/></g>
<g transform="translate(0 -6)">${crest}</g>
<path d="M27 82 L6 72 C 5 81, 7 90, 12 97 L29 93 Z" fill="${a.deep}" stroke="${a.deep}" stroke-width="3" stroke-linejoin="round"/>
<polygon points="${T}" fill="${a.base}" stroke="${a.base}" stroke-width="16" stroke-linejoin="round"/>
<g clip-path="url(#tc-${id})"><ellipse cx="76" cy="98" rx="30" ry="20" fill="${a.soft}"/></g>
<path d="M60 74 C 48 62, 28 70, 20 101 C 36 100, 50 96, 57 89 C 63 84, 63 78, 60 74 Z" fill="${a.deep}"/>
<path d="M88 64 L106 70 L88 72 Z" fill="${BEAK}" stroke="${BEAK}" stroke-width="2.4" stroke-linejoin="round"/><path d="M88 72 L102 72 L88 78 Z" fill="#F08C00" stroke="#F08C00" stroke-width="2.4" stroke-linejoin="round"/>
<circle cx="72" cy="62" r="9.5" fill="#FFFFFF"/><circle cx="74.3" cy="62.5" r="5.5" fill="${INK}"/><circle cx="76.2" cy="60.2" r="1.9" fill="#FFFFFF"/>
</svg>`;
};

const STATIC = '<style>*{animation:none!important;transition:none!important}</style>';
const row = (svgs, y) => svgs.map((s, i) => `<div style="position:absolute;left:${170 + i * 440}px;top:${y}px;width:380px;height:380px">${s.replace('<svg ', '<svg width="380" height="380" ')}</div>`).join('');
const wire = y => `<svg style="position:absolute;left:0;top:${y}px" width="1600" height="40"><path d="M-10 10 Q 800 34 1610 10" fill="none" stroke="#9A9AB0" stroke-width="5" stroke-linecap="round"/></svg>`;

export const writeRef = () => {
  const dir = path.join(ROOT, 'flock-hd');
  fs.mkdirSync(dir, { recursive: true });
  IDS.forEach(id => fs.writeFileSync(path.join(dir, `tri-${id}.svg`), tri(id) + '\n'));
  const html = `<!doctype html><html><head><meta charset="utf-8">${STATIC}<style>body{margin:0;width:1600px;height:900px;background:#E9ECF5;position:relative;overflow:hidden}</style><style>${''}</style></head><body>
${wire(372)}${row(IDS.map(id => bird(id, { bg: false, uid: 'r' })), 30)}
${wire(812)}${row(IDS.map(tri), 470)}
</body></html>`;
  fs.writeFileSync(path.join(dir, 'reference.html'), html);
};

writeRef();

export const writeOrig = () => {
  for (const [key, make, bbox] of [['flock-orig', id => bird(id, { bg: false }).replace(/ data-state="[^"]*"/, ''), [7, 5, 107, 109]], ['flock-tri-hand', tri, [4, 0, 108, 116]]]) {
    const dir = path.join(ROOT, key, 'svg');
    fs.mkdirSync(dir, { recursive: true });
    const meta = {};
    IDS.forEach(id => {
      fs.writeFileSync(path.join(dir, `${id}.svg`), make(id) + '\n');
      meta[id] = { viewBox: [0, 0, 120], bbox, paths: 0 };
    });
    fs.writeFileSync(path.join(dir, 'frame.json'), JSON.stringify(meta, null, 1) + '\n');
  }
};

writeOrig();
