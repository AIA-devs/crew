const path = require('path');
const { chromium } = require('/home/orchestrator/projects/claude-workers/node_modules/@playwright/test');

(async () => {
  const jobs = JSON.parse(process.argv[2]);
  const browser = await chromium.launch();
  for (const j of jobs) {
    const page = await browser.newPage({ viewport: { width: j.width || 1600, height: j.height || 1000 }, deviceScaleFactor: j.scale || 2 });
    await page.goto('file://' + path.resolve(j.html) + (j.hash || ''));
    await page.waitForTimeout(j.wait || 400);
    if (j.freeze !== undefined) {
      await page.evaluate(t => {
        window.__freeze && window.__freeze(t);
        document.getAnimations().forEach(a => { a.pause(); a.currentTime = t; });
      }, j.freeze);
      await page.waitForTimeout(80);
    }
    const target = j.selector ? await page.$(j.selector) : null;
    if (target) await target.screenshot({ path: j.out, omitBackground: !!j.transparent });
    else await page.screenshot({ path: j.out, fullPage: true, omitBackground: !!j.transparent });
    console.log(j.out);
    await page.close();
  }
  await browser.close();
})();
