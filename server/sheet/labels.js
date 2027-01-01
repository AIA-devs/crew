const routeSamples = new WeakMap();

function sampleRoute(path) {
  const cached = routeSamples.get(path);
  if (cached) return cached;
  const length = lengthOf(path);
  if (!length || length > 1700) return null;
  const line = /^M(-?\d+) (-?\d+)L(-?\d+) (-?\d+)$/.exec(path.getAttribute("d"));
  const run = [];
  if (line) {
    const [, x, y, endX, endY] = line.map(Number);
    for (let i = 0; i <= 32; i++) run.push({ x: x + (endX - x) * i / 32, y: y + (endY - y) * i / 32 });
  } else {
    for (let i = 0; i <= 32; i++) run.push(path.getPointAtLength(length * i / 32));
  }
  routeSamples.set(path, run);
  return run;
}

function placeGridLabels() {
  if (!root.querySelector("path[data-link]")) return;
  try {
    adjustCaptions();
  } catch {}
}

function adjustCaptions() {
  const routes = [], labels = [], boxes = [], points = [];
  for (const group of root.children) {
    if (layers.get(group.getAttribute("data-layer"))?.group !== group) continue;
    for (const path of group.querySelectorAll("path[data-link]")) {
      if (routes.length >= 16 || (path.getAttribute("d") || "").length > 96) return;
      routes.push(path);
    }
    for (const el of group.querySelectorAll("rect.box, text")) {
      if (boxes.length + labels.length >= 80) return;
      if (el.hasAttribute("data-caption") && el.localName === "text") labels.push(el);
      else {
        const { x, y, width, height } = el.getBBox();
        boxes.push({ x: x + width / 2, y: y + height / 2, w: width / 2, h: height / 2 });
      }
    }
  }
  if (!labels.length || !routes.length) return;
  for (const path of routes) {
    const run = sampleRoute(path);
    if (!run) continue;
    for (let i = 0; i <= 32; i++) {
      const p = run[i];
      points.push({ path, x: p.x, y: p.y, w: i === 32 ? 16 : 6, h: i === 32 ? 16 : 6 });
    }
  }
  const placements = [];
  for (const el of labels) {
    let path = el.previousElementSibling;
    if (path?.getAttribute("data-crew") === "head") path = path.previousElementSibling;
    const run = routeSamples.get(path);
    if (!run) continue;
    const w = Math.min(190, el.getBBox().width / 2) + 7;
    const h = 33;
    const free = (x, y) => {
      if (x < w + 6 || y < h + 6 || x > 1194 - w || y > 744 - h) return false;
      const hit = box => Math.abs(x - box.x) < w + box.w && Math.abs(y - box.y) < h + box.h;
      return !boxes.some(hit) && !points.some(hit);
    };
    const [ox, oy] = el.getAttribute("data-caption").split(",", 2).map(Number);
    if (!Number.isFinite(ox) || !Number.isFinite(oy)) continue;
    let x = ox, y = oy, best = Infinity;
    const consider = (a, b, cost) => {
      if (cost >= best || !free(a, b)) return;
      let own = Infinity, other = Infinity;
      for (const point of points) {
        const d = Math.max(0, Math.abs(a - point.x) - w, Math.abs(b - point.y) - h);
        if (point.path === path) own = Math.min(own, d);
        else other = Math.min(other, d);
      }
      cost += own + Math.max(0, own + 18 - other) * 3;
      if (cost < best) { x = a; y = b; best = cost; }
    };
    consider(ox, oy, 0);
    if (best > 40) {
      for (const i of [16, 11, 21, 6, 26]) {
        const p = run[i];
        for (const dx of [0, w + 20, -w - 20, 2 * w + 20, -2 * w - 20]) {
          for (const dy of [0, 52, -52, 86, -86]) {
            const a = Math.round(p.x + dx), b = Math.round(p.y + dy);
            consider(a, b, Math.abs(16 - i) + Math.hypot(a - ox, b - oy) / 8);
          }
        }
      }
    }
    boxes.push({ x, y, w, h });
    placements.push({ el, x, y });
  }
  for (const { el, x, y } of placements) {
    if (el.getAttribute("x") === String(x) && el.getAttribute("y") === String(y)) continue;
    const owner = el.closest("#crew-layers > g");
    const state = layers.get(owner?.getAttribute("data-layer"));
    if (state) state.moved = true;
    if (el.getAttribute("x") !== String(x)) el.setAttribute("x", x);
    if (el.getAttribute("y") !== String(y)) el.setAttribute("y", y);
  }
}
