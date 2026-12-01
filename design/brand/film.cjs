const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { chromium } = require('/home/orchestrator/projects/claude-workers/node_modules/@playwright/test');

(async () => {
  const [html, out, secs, rateArg, w, h] = process.argv.slice(2);
  const R = Number(rateArg || 0.2), total = Number(secs || 13.2), W = Number(w || 1600), H = Number(h || 1000);
  const tmp = fs.mkdtempSync(path.join(process.env.FRAMES_DIR || '/tmp', 'crew-film-'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.goto('file://' + path.resolve(html) + '?rate=' + R);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await page.waitForTimeout(600);
  await cdp.send('Animation.setPlaybackRate', { playbackRate: R });
  const frames = [];
  let ts0 = null;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    if (ts0 === null) ts0 = metadata.timestamp;
    frames.push([data, (metadata.timestamp - ts0) * 1000 * R]);
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await page.evaluate(() => window.__restart && window.__restart());
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  await page.waitForTimeout(total * 1000 / R + 300);
  await cdp.send('Page.stopScreencast');
  await browser.close();
  let list = '';
  frames.forEach(([d], i) => fs.writeFileSync(path.join(tmp, `f${String(i).padStart(5, '0')}.jpg`), Buffer.from(d, 'base64')));
  for (let i = 0; i < frames.length - 1; i++) list += `file '${path.join(tmp, `f${String(i).padStart(5, '0')}.jpg`)}'\nduration ${((frames[i + 1][1] - frames[i][1]) / 1000).toFixed(5)}\n`;
  list += `file '${path.join(tmp, `f${String(frames.length - 1).padStart(5, '0')}.jpg`)}'\n`;
  fs.writeFileSync(path.join(tmp, 'list.txt'), list);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(tmp, 'list.txt'), '-t', String(total), '-vf', 'fps=60,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', out]);
  fs.rmSync(tmp, { recursive: true, force: true });
  const gaps = frames.slice(1).map((f, i) => f[1] - frames[i][1]);
  console.log(out, frames.length, 'frames, virtual fps', (frames.length / total).toFixed(0), 'max gap ms', Math.max(...gaps).toFixed(1));
})();
