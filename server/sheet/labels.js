const gridRouting = (() => {
  const routed = new WeakMap();
  const slot = n => ({ x: 180 + (n - 1) % 3 * 420, y: 125 + Math.floor((n - 1) / 3) * 250 });

  function endpoints(group, path) {
    const from = Number(group.getAttribute("data-from")), to = Number(group.getAttribute("data-to"));
    const inside = group.closest("g[data-inside]");
    if (inside) {
      if (![1, 2].includes(from) || to !== from + 1) return;
      const child = n => Number(inside.querySelector('g[data-slot="' + n + '"]')?.getAttribute("data-cx"));
      const a = child(from), b = child(to);
      if (a < b && [180, 600, 1020].includes(a) && [600, 1020].includes(b)) {
        return { a: { x: a, y: 1025 }, b: { x: b, y: 1025 }, straight: true };
      }
      return;
    }
    const valid = n => Number.isInteger(n) && n >= 1 && n <= 9;
    if (valid(from) && valid(to) && from !== to) {
      return { a: slot(from), b: slot(to), straight: group.getAttribute("data-flow") === "1" };
    }
    const old = /^M(\d{1,4}) (\d{1,4})(?:L|Q\d{1,4} \d{1,4} )(\d{1,4}) (\d{1,4})$/.exec(path.getAttribute("d"));
    if (!old) return;
    const nearest = (x, y) => Math.round((x - 180) / 420) + 3 * Math.round((y - 125) / 250) + 1;
    const u = nearest(old[1], old[2]), v = nearest(old[3], old[4]);
    if (!valid(u) || !valid(v) || u === v) return;
    const a = slot(u), b = slot(v);
    const sx = Math.sign(b.x - a.x), sy = Math.sign(b.y - a.y);
    const inset = sy ? Math.abs(b.x - a.x) === 840 ? 100 : 48 : 145;
    const shift = sy ? 0 : -20 * sx;
    if (Number(old[1]) === a.x + 20 * sy + sx * inset && Number(old[3]) === b.x + 20 * sy - sx * inset &&
        Number(old[2]) === a.y + shift + 68 * sy && Number(old[4]) === b.y + shift - 68 * sy) return { a, b };
  }

  function roundedPath(points) {
    const pair = p => Math.round(p.x * 100) / 100 + " " + Math.round(p.y * 100) / 100;
    let d = "M" + pair(points[0]);
    for (let i = 1; i < points.length - 1; i++) {
      const prev = points[i - 1], corner = points[i], next = points[i + 1];
      const incoming = Math.hypot(corner.x - prev.x, corner.y - prev.y);
      const outgoing = Math.hypot(next.x - corner.x, next.y - corner.y);
      const r = Math.min(28, incoming / 2, outgoing / 2, i === points.length - 2 ? Math.max(0, outgoing - 26) : Infinity);
      const offset = (p, t) => ({ x: corner.x + Math.sign(p.x - corner.x) * t, y: corner.y + Math.sign(p.y - corner.y) * t });
      const handle = r * (1 - 0.5523);
      d += "L" + pair(offset(prev, r)) + "C" + pair(offset(prev, handle)) + " " + pair(offset(next, handle)) + " " + pair(offset(next, r));
    }
    return d + "L" + pair(points.at(-1));
  }

  function candidates({ a, b, straight }, paired) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const sx = Math.sign(dx), sy = Math.sign(dy);
    const pt = (x, y) => ({ x, y });
    const options = [];
    if ((!dy && (Math.abs(dx) === 420 || straight)) || (!dx && Math.abs(dy) === 250)) {
      for (const k of paired ? [-24, 24, -48, 48] : [0, -38, 38]) {
        options.push([pt(a.x + 160 * sx - sy * k, a.y + 87 * sy + sx * k), pt(b.x - 160 * sx - sy * k, b.y - 87 * sy + sx * k)]);
      }
    } else if (!dy || !dx) {
      for (const sign of [-1, 1]) {
        const x = a.x - 210 * sy * sign, y = a.y + 154 * sx * sign;
        const start = pt(a.x + 80 * sx - 160 * sy * sign, a.y + 32 * sy + 87 * sx * sign);
        const end = pt(b.x - 80 * sx - 160 * sy * sign, b.y - 32 * sy + 87 * sx * sign);
        options.push(dx ? [start, pt(start.x, y), pt(end.x, y), end] : [start, pt(x, start.y), pt(x, end.y), end]);
      }
    } else {
      const x = a.x + sx * 210 - (paired ? sy * 17 : 0), y = a.y + sy * 125;
      const h1 = pt(a.x + sx * 160, a.y + (paired ? sx * 22 : sy * 33));
      const h2 = pt(b.x - sx * 160, b.y + (paired ? sx * 22 : -sy * 33));
      const v1 = pt(a.x + sx * 82, a.y + sy * 87), v2 = pt(b.x - sx * 82, b.y - sy * 87);
      if (Math.abs(dx) === 420) options.push([h1, pt(x, h1.y), pt(x, h2.y), h2]);
      if (Math.abs(dy) === 250 && !paired) options.push([v1, pt(v1.x, y), pt(v2.x, y), v2]);
      if (paired && Math.abs(dx) === 840 && Math.abs(dy) === 250) {
        const far = b.x - sx * 210 - sy * 17;
        const lane = y + sx * 18;
        options.push([h1, pt(x, h1.y), pt(x, lane), pt(far, lane), pt(far, h2.y), h2]);
      }
      if (!options.length) {
        options.push([h1, pt(x, h1.y), pt(x, b.y - sy * 125), pt(v2.x, b.y - sy * 125), v2]);
        options.push([v1, pt(v1.x, y), pt(b.x - sx * 210, y), pt(b.x - sx * 210, h2.y), h2]);
      }
    }
    return options;
  }

  function segments(points) {
    return points.slice(1).map((b, i) => {
      const a = points[i];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, w: Math.abs(a.x - b.x) / 2, h: Math.abs(a.y - b.y) / 2 };
    });
  }

  function choose(edge, others, paired) {
    let best = Infinity, route;
    for (const points of candidates(edge, paired)) {
      const parts = segments(points);
      let score = 0;
      for (const a of parts) {
        for (const b of others) {
          const dx = Math.abs(a.x - b.x) - a.w - b.w, dy = Math.abs(a.y - b.y) - a.h - b.h;
          if (dx < 12 && dy < 12) score += (a.w && b.w) || (a.h && b.h) ? 30 : 1;
        }
      }
      if (score < best) { best = score; route = { points, parts }; }
    }
    return route;
  }

  function caption(edge, obstacles, tracks) {
    const { a, b, route, w, h } = edge;
    let best = Infinity, position;
    const consider = (x, y, cost) => {
      if (cost >= best) return;
      for (const box of obstacles) {
        if (Math.abs(box.x - x) < w + box.w && Math.abs(box.y - y) < h + box.h) cost += 5000;
      }
      if (cost >= best) return;
      let own = Infinity, other = Infinity;
      for (const part of tracks) {
        const distance = Math.max(Math.abs(x - part.x) - w - part.w, Math.abs(y - part.y) - h - part.h);
        if (route.parts.includes(part)) own = Math.min(own, distance);
        else other = Math.min(other, distance);
      }
      if (Math.min(own, other) < 9) cost += 2000;
      cost += own + Math.max(0, own + 18 - other) * 3;
      if (cost < best) { best = cost; position = { x: Math.round(x), y: Math.round(y), w, h }; }
    };
    for (const s of route.parts) {
      if (route.parts.length > 1 && s.w + s.h < 35) continue;
      const bias = Math.abs(s.x - (a.x + b.x) / 2) / 4 + Math.abs(s.y - (a.y + b.y) / 2) / 4;
      for (const side of [-1, 1]) {
        if (s.w) {
          const adjacent = route.parts.length === 1;
          const open = adjacent && obstacles.some(box => box.open && box.x === Math.min(a.x, b.x) && box.y === a.y);
          const preferred = adjacent && s.y !== a.y ? Math.sign(s.y - a.y) : -1;
          const offset = open && w >= 49 ? 3 : 0;
          for (const gap of [42, 52, 94, 119]) consider(s.x + offset, s.y + side * gap, bias + (side === preferred ? 0 : 8));
          if (s.w > 140) {
            consider(s.x + side * (s.w + w + 20), s.y, bias + 40);
            for (const k of [-1, 1]) consider(s.x + k * 210, s.y + side * 48, bias + 30);
          }
        } else {
          const dy = 10 * Math.sign(b.y - a.y);
          const shifts = s.h > 125 ? [dy, 0, -dy, -125, 125] : [dy, 0, -dy];
          for (const shift of shifts) consider(s.x + side * (w + 21), s.y + shift, bias + (side === (s.x > 800 ? -1 : 1) ? 0 : 5) + Math.abs(shift - dy));
        }
      }
    }
    return position;
  }

  function tree(state) {
    const groups = Array.from(state.group.children);
    const cards = new Map(), links = [];
    for (const group of groups) {
      if (group === state.panel) continue;
      const key = /^node ([1-9])$/.exec(group.getAttribute("data-object"));
      if (key && group.classList.contains("rv-node")) {
        cards.set(Number(key[1]), { group, children: [], rank: 0 });
      } else if (group.classList.contains("rv-edge")) {
        const path = group.querySelector("path[data-link]");
        const edge = path && endpoints(group,path);
        if (!edge) return;
        links.push({ ...edge, path, group });
      } else return;
    }
    if (cards.size < 2 || links.length !== cards.size - 1 || (cards.size === 2 && !links[0].straight)) return;
    const keyOf = p => 1 + (p.x-180)/420 + 3*(p.y-125)/250;
    for (const link of links) {
      const from = cards.get(keyOf(link.a)), to = cards.get(keyOf(link.b));
      if (!from || !to || to.parent) return;
      to.parent = from;
      from.children.push(to);
      link.from = from;
      link.to = to;
    }
    const order = Array.from(cards.values()).filter(card => !card.parent);
    if (order.length !== 1) return;
    let depth = 0, leaves = 0;
    for (const node of order) {
      if (!node.children.length) leaves++;
      for (const child of node.children) {
        child.rank = node.rank+1;
        depth = Math.max(depth,child.rank);
        order.push(child);
      }
    }
    if (order.length !== cards.size || depth > 3 || leaves > 3) return;
    const down = tallFigure.matches;
    let step = 0;
    const main = down ? 266 : 540, cross = down ? 372 : 218;
    function place(node) {
      const children = node.children.map(place);
      const mid = children.length ? (children[0]+children.at(-1))/2 : (step++-(leaves-1)/2)*cross;
      const distance = (node.rank-depth/2)*main;
      node.x = 600 + (down ? mid : distance);
      node.y = 375 + (down ? distance : mid);
      const dx = node.x - Number(node.group.getAttribute("data-cx"));
      const dy = node.y - Number(node.group.getAttribute("data-cy"));
      node.group.setAttribute("transform",`translate(${dx} ${dy})`);
      return mid;
    }
    place(order[0]);
    if (smallFigure.matches && state.panel) {
      const owner = order.find(node => node.group === state.owner);
      if (owner) state.drill = {x:owner.x, y:owner.y, transform:owner.group.getAttribute("transform")};
    }
    for (const {from,to,group,path} of links) {
      const spread = from.children.indexOf(to) - (from.children.length-1)/2;
      const a = down ? {x:from.x+spread*90,y:from.y+83} : {x:from.x+156,y:from.y+spread*62};
      const b = down ? {x:to.x,y:to.y-85} : {x:to.x-158,y:to.y};
      const points = [a];
      if (down && a.x !== b.x) points.push({x:a.x,y:a.y+30},{x:b.x,y:a.y+30});
      if (!down && a.y !== b.y) points.push({x:a.x+42,y:a.y},{x:a.x+42,y:b.y});
      points.push(b);
      path.setAttribute("d",roundedPath(points));
      path.removeAttribute("data-link");
      const label = group.querySelector("text[data-caption]");
      if (!label) continue;
      const x = down ? b.x + (b.x > 600 ? -1 : 1)*26 : (points.at(-2).x+b.x)/2;
      const y = down ? b.y - (points.length > 2 ? 33 : 46) : b.y - 42;
      attrs(label,{x,y,"font-size":smallFigure.matches ? 41 : down ? 33 : 36, "data-fit":down ? 148 : 170,
        "text-anchor": down ? b.x > 600 ? "end" : "start" : "middle"});
    }
    state.tree = {down,compact:smallFigure.matches};
  }

  function arrange() {
    const edges = [], boxes = [], tracks = [];
    for (const state of layers.values()) {
      const links = state.group.querySelectorAll('g.rv-edge[data-object^="link "] > path[data-link]');
      if (links.length > 16) continue;
      for (const path of links) {
        const group = path.parentNode;
        const cached = routed.get(path);
        if (!cached && (state.parts || (path.getAttribute("d") || "").length > 96)) continue;
        const endpointsOf = cached || endpoints(group, path);
        if (!endpointsOf) continue;
        const { a, b, straight, route } = endpointsOf;
        const el = edges.length < 16 ? group.querySelector(":scope > text[data-caption]") : null;
        const box = el?.getBBox();
        edges.push({ state, a, b, straight, route, path, el, fresh: !cached, w: box && box.width / 2 + 6, h: box && box.height / 2 + 5 });
        if (route && edges.length <= 16) tracks.push(...route.parts);
      }
      if (boxes.length > 80) continue;
      for (const item of state.group.querySelectorAll("g.rv-node, rect.box, text")) {
        if (item.closest("g.rv-edge, g[data-inside]")) continue;
        if (item.matches("g.rv-node")) {
          const body = item.querySelector(":scope > .rv-body");
          if (!body) continue;
          const r = body.getBBox();
          boxes.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width / 2, h: r.height / 2, open: item.hasAttribute("data-opens") });
        } else if (!item.closest("g.rv-node")) {
          const r = item.getBBox();
          boxes.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width / 2, h: r.height / 2 });
        }
        if (boxes.length > 80) break;
      }
    }
    const span = e => Math.abs(e.a.x - e.b.x) + Math.abs(e.a.y - e.b.y);
    const crowded = edges.length > 16 || boxes.length > 80;
    edges.sort((a, b) => span(a) - span(b));
    for (const edge of edges) {
      if (edge.route) continue;
      const paired = !crowded && edges.some(({ a, b }) => a.x === edge.b.x && a.y === edge.b.y && b.x === edge.a.x && b.y === edge.a.y);
      edge.route = choose(edge, crowded ? [] : tracks, paired);
      if (!crowded) tracks.push(...edge.route.parts);
      routed.set(edge.path, { a: edge.a, b: edge.b, route: edge.route });
    }
    const placements = [];
    for (const edge of edges) {
      if (crowded || !edge.el) continue;
      const pos = caption(edge, boxes, tracks);
      if (pos) {
        placements.push({ ...edge, ...pos });
        boxes.push(pos);
      }
    }
    for (const { path, route, fresh } of edges) if (fresh) path.setAttribute("d", roundedPath(route.points));
    for (const { el, x, y, state } of placements) {
      if (el.getAttribute("x") === String(x) && el.getAttribute("y") === String(y)) continue;
      state.moved = true;
      el.setAttribute("x", x);
      el.setAttribute("y", y);
    }
  }
  return {tree, arrange};
})();

function placeGridLabels() {
  if (!root.querySelector("g.rv-edge > path[data-link]")) return;
  try { gridRouting.arrange(); } catch {}
}
