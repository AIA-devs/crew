import fs from 'node:fs';
import path from 'node:path';
import { STYLES } from './styles.mjs';
import { ROOT, writeAssets } from './assets.mjs';
import { sheet, compare } from './sheets.mjs';
import { writeDemo } from './demo.mjs';

const keys = Object.keys(STYLES);
const rel = p => path.relative(path.join(ROOT, '..'), p);
const jobs = [];
writeDemo();
for (const key of keys) {
  if (!STYLES[key].rig) writeAssets(key);
  const html = path.join(ROOT, key, 'sheet.html');
  fs.writeFileSync(html, sheet(key, '../../fonts/inter-latin.woff2'));
  jobs.push({ html: rel(html), out: rel(path.join(ROOT, key, 'sheet.png')), width: 1600, height: 900, scale: 1.5 });
}
fs.writeFileSync(path.join(ROOT, 'compare.html'), compare(keys, '../fonts/inter-latin.woff2', { 'geo-rig': '<em>Recommended · animated</em>' }));
jobs.push({ html: rel(path.join(ROOT, 'compare.html')), out: rel(path.join(ROOT, 'compare.png')), width: 2000, height: 900, scale: 1.25 });
const g = path.join(ROOT, 'geo-rig');
fs.mkdirSync(path.join(g, 'png'), { recursive: true });
jobs.push({ html: rel(path.join(g, 'index.html')), out: rel(path.join(g, 'png', 'board.png')), width: 1300, height: 900, scale: 1.5, wait: 900 });
jobs.push({ html: rel(path.join(g, 'index.html')), out: rel(path.join(g, 'png', 'states.png')), selector: '.states', width: 1300, height: 900, scale: 2, wait: 900 });
fs.writeFileSync(path.join(g, 'icon.html'), '<!doctype html><html><head><meta charset="utf-8"><style>*{margin:0}img{display:block;width:1024px;height:1024px}</style></head><body><img src="svg/app-icon.svg" alt=""></body></html>\n');
jobs.push({ html: rel(path.join(g, 'icon.html')), out: rel(path.join(g, 'png', 'app-icon-1024.png')), selector: 'img', width: 1024, height: 1024, scale: 1 });
fs.writeFileSync(path.join(ROOT, 'src', 'jobs.json'), JSON.stringify(jobs, null, 1) + '\n');
console.log(jobs.length, 'render jobs');
