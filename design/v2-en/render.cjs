const path = require('path');
const { chromium } = require('/home/orchestrator/projects/claude-workers/node_modules/@playwright/test');
(async () => {
  const [file, outDir, scale] = process.argv.slice(2);
  const browser = await chromium.launch();
  const pageObj = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: Number(scale || 1) });
  await pageObj.goto('file://' + path.resolve(file));
  await pageObj.waitForTimeout(300);
  const screens = await pageObj.$$('.screen');
  let i = 0;
  for (const s of screens) {
    i++;
    const name = (await s.getAttribute('data-name') || '').split('/').pop().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const out = path.join(outDir, `${path.basename(file, '.html')}-${String(i).padStart(2, '0')}-${name}.png`);
    await s.screenshot({ path: out });
    console.log(out);
  }
  await browser.close();
})();
