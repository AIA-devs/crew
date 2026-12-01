import fs from 'node:fs';
import path from 'node:path';
import { STYLES } from './styles.mjs';
import { ROOT, writeAssets } from './assets.mjs';
import { sheet, compare } from './sheets.mjs';

const keys = Object.keys(STYLES);
const rel = p => path.relative(path.join(ROOT, '..'), p);
const jobs = [];
for (const key of keys) {
  writeAssets(key);
  const html = path.join(ROOT, key, 'sheet.html');
  fs.writeFileSync(html, sheet(key, '../../fonts/inter-latin.woff2'));
  jobs.push({ html: rel(html), out: rel(path.join(ROOT, key, 'sheet.png')), width: 1600, height: 900, scale: 1.5 });
}
fs.writeFileSync(path.join(ROOT, 'compare.html'), compare(keys, '../fonts/inter-latin.woff2'));
jobs.push({ html: rel(path.join(ROOT, 'compare.html')), out: rel(path.join(ROOT, 'compare.png')), width: 2000, height: 900, scale: 1.25 });
fs.writeFileSync(path.join(ROOT, 'src', 'jobs.json'), JSON.stringify(jobs, null, 1) + '\n');
console.log(jobs.length, 'render jobs');
