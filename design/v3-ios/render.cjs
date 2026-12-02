const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));

(async () => {
  const only = process.argv[2] || '';
  const out = path.join(__dirname, 'out');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 }, deviceScaleFactor: 3 });
  await page.goto('file://' + path.join(__dirname, 'screens.html'));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  for (const s of await page.$$('.screen')) {
    const name = await s.getAttribute('data-name');
    if (only && !name.includes(only)) continue;
    await s.screenshot({ path: path.join(out, `${name}.png`) });
    console.log(name);
  }
  if (!only || only === 'overview') {
    const ov = await browser.newPage({ viewport: { width: 1880, height: 1000 }, deviceScaleFactor: 2 });
    for (const theme of ['light', 'dark']) {
      await ov.goto('file://' + path.join(__dirname, `overview-${theme}.html`));
      await ov.evaluate(() => document.fonts.ready);
      await ov.waitForTimeout(300);
      await ov.screenshot({ path: path.join(out, `overview-${theme}.png`), fullPage: true });
      console.log(`overview-${theme}`);
    }
  }
  await browser.close();
})();
