let camera = null, revision = 0, selected = null;
const selection = document.getElementById("crew-selection");
const keyboard = document.getElementById("crew-focus");
const targets = new WeakMap();
const interactive = () => !frozen && Number.isSafeInteger(revision) && revision > 0;

function union(a, b) {
  if (!a || !b) return a || b;
  return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}

function boundsOf(part, origin) {
  if (part.box) {
    const { x, y, width, height } = part.box;
    if (!(width || height) || ![x, y, width, height].every(Number.isFinite)) return null;
    const pad = part.stroke / 2;
    return { left: x - pad, top: y - pad, right: x + width + pad, bottom: y + height + pad };
  }
  const b = part.element.getBoundingClientRect();
  const matrix = part.element.getScreenCTM();
  if (!matrix || !(b.width || b.height)) return null;
  const x = part.stroke * Math.hypot(matrix.a, matrix.c) / 2;
  const y = part.stroke * Math.hypot(matrix.b, matrix.d) / 2;
  const left = (b.left - origin.e - x) / origin.a, right = (b.right - origin.e + x) / origin.a;
  const top = (b.top - origin.f - y) / origin.d, bottom = (b.bottom - origin.f + y) / origin.d;
  if (![left, top, right, bottom].every(Number.isFinite)) return null;
  return { left, top, right, bottom };
}

function measureObjects(state) {
  const origin = state.group.getScreenCTM();
  if (!origin?.a || !origin.d) return;
  state.bounds = null;
  state.panelBounds = null;
  for (const item of state.targets.values()) item.bounds = null;
  for (const part of state.parts) {
    if (!part.rect || part.element.hasAttribute("data-caption")) part.rect = boundsOf(part, origin);
    const rect = part.rect;
    if (state.panel?.contains(part.element)) state.panelBounds = union(state.panelBounds, rect);
    else state.bounds = union(state.bounds, rect);
    if (part.item) part.item.bounds = union(part.item.bounds, rect);
  }
  state.moved = false;
}

function frameDrawing(states, animate) {
  for (const state of states) {
    for (const head of state.heads) {
      const part = state.lines.get(head.line);
      if (!part) continue;
      state.parts.push({ stroke: part.stroke, item: part.item, element: head.path });
      if (part.item) targets.set(head.path, part.item);
    }
    state.moved = true;
  }
  for (const layer of layers.values()) if (layer.moved) measureObjects(layer);
  fitView(animate ? states : null);
}

function shifted(rect, x, y) {
  return { left:rect.left+x, top:rect.top+y, right:rect.right+x, bottom:rect.bottom+y };
}

function targetBounds(item) {
  const layer = layers.get(item.layer);
  if (layer?.large && item.node === layer.owner) return layer.large;
  if (!item.bounds || !layer?.panel?.contains(item.node)) return item.bounds;
  return layer.offset ? shifted(item.bounds,layer.offset.x,layer.offset.y) : null;
}

function fitView(added) {
  const width = stage.clientWidth, height = stage.clientHeight;
  if (!width || !height) return;
  let rect = null, fixed = 0, cap = Infinity, preview;
  for (const layer of layers.values()) {
    let bounds = layer.bounds;
    if (layer.panel) {
      const expanded = !!layer.panelBounds && !!selected && (layer.owner === selected.node || layer.panel.contains(selected.node));
      layer.owner.setAttribute("aria-expanded", String(expanded));
      layer.panel.style.display = expanded ? "" : "none";
      layer.group.classList.toggle("rv-drill", expanded && !!layer.drill);
      if (expanded) preview = layer;
      else layer.offset = null;
      if (layer.drill) {
        const {x,y,transform} = layer.drill;
        const b = targets.get(layer.owner)?.bounds;
        layer.large = null;
        if (expanded && b) {
          const factor = 1.65;
          layer.owner.setAttribute("transform",`translate(${x} ${y}) scale(${factor}) translate(${-x} ${-y}) ${transform}`);
          bounds = layer.large = {left:x+(b.left-x)*factor, right:x+(b.right-x)*factor, top:y+(b.top-y)*factor, bottom:y+(b.bottom-y)*factor};
        } else layer.owner.setAttribute("transform",transform);
      }
    }
    rect = union(rect, bounds);
    cap = Math.min(cap, layer.maxZoom ?? Infinity);
    fixed = Math.max(fixed, layer.fixed);
  }
  if (!rect) { camera = null; return; }
  if (preview) {
    const b = preview.panelBounds;
    const x = (rect.left+rect.right-b.left-b.right)/2, y = rect.bottom+64-b.top;
    preview.offset = {x,y};
    preview.panel.setAttribute("transform",`translate(${x} ${y})`);
    rect = union(rect,shifted(b,x,y));
  }
  const pad = Math.min(Math.min(width, height) * .1, Math.max(8, Math.min(20, Math.min(width, height) * .03)) + fixed / 2);
  const zoomW = (width - 2 * pad) / Math.max(.01, rect.right - rect.left);
  const zoomH = (height - 2 * pad) / Math.max(.01, rect.bottom - rect.top);
  const zoom = Math.min(zoomW, zoomH, cap);
  const cx = (rect.left + rect.right) / 2, cy = (rect.top + rect.bottom) / 2;
  const old = camera;
  if (old && old.width === width && old.height === height &&
      Math.abs(old.zoom / zoom - 1) < .035 &&
      (Math.abs(old.cx - cx) + Math.abs(old.cy - cy)) * old.zoom < pad / 3 &&
      Math.max(old.cx - rect.left, rect.right - old.cx) * old.zoom < width / 2 - pad / 2 &&
      Math.max(old.cy - rect.top, rect.bottom - old.cy) * old.zoom < height / 2 - pad / 2) {
    highlight();
    return;
  }
  camera = { cx, cy, zoom, width, height };
  const w = width / zoom, h = height / zoom;
  for (const oldLayer of root.querySelectorAll(":scope > g[aria-hidden=true]")) oldLayer.remove();
  for (const layer of layers.values()) {
    layer.slide?.cancel();
    layer.pulse?.cancel();
  }
  stage.setAttribute("viewBox", [cx - w / 2, cy - h / 2, w, h].join(" "));
  if (old && added && !calm() && layers.size <= 32 && !selected) {
    const k = old.zoom / zoom;
    const from = `translate(${cx - old.cx * k}px, ${cy - old.cy * k}px) scale(${k})`;
    for (const layer of layers.values()) {
      if (added.includes(layer)) continue;
      layer.group.style.transformBox = "view-box";
      layer.slide = layer.group.animate([{ transformOrigin: "0 0", transform: from },
        { transformOrigin: "0 0", transform: "none" }], { duration: 155, easing: EASE });
    }
  }
  highlight();
}

new ResizeObserver(() => {
  if ([...layers.values()].some(state => state.moved)) frameDrawing([], false);
  else fitView(null);
}).observe(stage);

function setButton(item) {
  const el = item.node;
  if (!interactive()) {
    for (const attr of ["role", "tabindex", "aria-pressed"]) el.removeAttribute(attr);
    return;
  }
  el.setAttribute("role", "button");
  el.setAttribute("tabindex", "0");
  el.setAttribute("aria-label", item.label);
  el.setAttribute("aria-pressed", String(item === selected));
}

function objectsOf(state, seen) {
  state.targets = new Map();
  state.parts = [];
  state.lines = new Map();
  state.fixed = 0;
  const ordinal = state.ordinal ?? new Map();
  if (!state.ordinal) state.group.querySelectorAll("*").forEach((node, i) => ordinal.set(node, i));
  state.ordinal = null;
  const painted = color => color !== "none" && !/(?:^rgba\(.*?,|\/)\s*0\)$/.test(color);
  const visible = new Map();
  function ink(entry) {
    return entry.display !== "none" && entry.visibility === "visible" && Number(entry.opacity) &&
      ((painted(entry.stroke) && entry.strokeOpacity && entry.strokeWidth) || (painted(entry.fill) && entry.fillOpacity));
  }
  function words(node) {
    return Array.from(node.childNodes, part => part.nodeType === Node.TEXT_NODE ? part.data :
      part.localName === "tspan" && ink(seen.get(part)) ? words(part) : "").join("");
  }
  const elements = drawables(state.group);
  for (const element of elements) {
    const entry = seen.get(element);
    if (!ink(entry)) continue;
    if (within(element.parentNode, state.group, node => node.getAttribute("display")?.trim() === "none" || parseFloat(node.getAttribute("opacity")) <= 0)) continue;
    const stroke = painted(entry.stroke) && entry.strokeOpacity > 0 ? entry.strokeWidth : 0;
    const text = element.localName === "text" ? words(element).trim() : "";
    if (SHAPES.has(element.localName) ? !entry.length : !text) continue;
    const part = { element, stroke: entry.fixed ? 0 : stroke, box: entry.box };
    if (entry.fixed) state.fixed = Math.max(state.fixed, stroke);
    state.parts.push(part);
    if (OPEN.has(element.localName)) state.lines.set(element, part);
    if (within(element, state.group, node => node.hasAttribute("data-decoration"))) continue;
    visible.set(element, text);
  }
  for (const element of elements) if (!visible.has(element)) element.setAttribute("pointer-events", "none");
  for (const part of state.parts) {
    const { element } = part;
    if (!visible.has(element)) continue;
    const open = OPEN.has(element.localName) && !/[zZ]\s*(?:$|[mM])/.test(element.getAttribute("d") || "");
    element.setAttribute("pointer-events", open ? "visiblePainted" : "visible");
    let node = element;
    for (let parent = element.parentNode; parent !== state.group; parent = parent.parentNode) {
      if (parent.hasAttribute("data-object")) node = parent;
    }
    const object = ordinal.get(node);
    if (object === undefined) continue;
    let item = state.targets.get(object);
    if (!item) {
      const type = node.getAttribute("data-object") || (node.matches(".arrow, .arrow2") ? "arrow" : node.localName);
      const next = node.nextElementSibling;
      const caption = node.localName === "g" ? Array.from(node.querySelectorAll("text")).find(text => visible.has(text)) :
        node.localName === "text" ? node : next?.localName === "text" && visible.has(next) ? next : null;
      const name = node.getAttribute("aria-label")?.trim() || (node.firstElementChild && node.querySelector(":scope > title")?.textContent.trim()) || visible.get(caption) ||
        node.id || state.id + " " + (object + 1);
      const sub = visible.get(node.querySelector(':scope > text[data-sub="1"]'));
      const label = (name + (sub ? ", " + sub : "") + ", " + type).replace(/\s+/g, " ").trim().slice(0, 240);
      item = { node, layer: state.id, object, label };
      state.targets.set(object, item);
      targets.set(node, item);
      setButton(item);
    }
    part.item = item;
  }
}

function forgetObjects(state) {
  if (selected?.layer === state.id) mark(null);
  state.group.setAttribute("inert", "");
  state.group.setAttribute("aria-hidden", "true");
  for (const item of state.targets?.values() ?? []) item.node.removeAttribute("tabindex");
}

function brackets(x, y, w, h) {
  const a = Math.min(10, w / 3, h / 3);
  return `M${x} ${y+a}v${-a}h${a}M${x+w-a} ${y}h${a}v${a}M${x+w} ${y+h-a}v${a}h${-a}M${x+a} ${y+h}h${-a}v${-a}`;
}

function lineSign(line, x, y, focus) {
  const matrix = line.getScreenCTM(), length = lengthOf(line);
  if (!matrix || !length) return;
  const points = [];
  for (let i=0; i<=48; i++) {
    const p = line.getPointAtLength(i * length / 48).matrixTransform(matrix);
    points.push({ x: p.x - x, y: p.y - y });
  }
  const d = points.map((p,i)=>(i?"L":"M")+p.x+" "+p.y).join("");
  const rail = make("path", { d, fill:"none", stroke:"currentColor", "stroke-width":focus ? 8 : 6, opacity:focus ? .20 : .35, "stroke-linejoin":"round" });
  function bar(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const k = 4 / (Math.hypot(dx,dy) || 1);
    return `M${a.x+dy*k} ${a.y-dx*k}l${-2*dy*k} ${2*dx*k}`;
  }
  return [rail,make("path",{d:bar(points[0],points[1]),stroke:"currentColor","stroke-width":2})];
}

function outline(ring, item, pad) {
  const b = item && targetBounds(item);
  ring.hidden = !b || !camera;
  if (ring.hidden) return;
  const { cx, cy, zoom, width, height } = camera;
  const w = Math.max(12, (b.right - b.left) * zoom + pad), h = Math.max(12, (b.bottom - b.top) * zoom + pad);
  const x = ((b.left + b.right) / 2 - cx) * zoom + (width - w) / 2;
  const y = ((b.top + b.bottom) / 2 - cy) * zoom + (height - h) / 2;
  Object.assign(ring.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
  const node = item.node;
  const line = node.matches(".rv-edge") ? node.querySelector(".rv-line") : node.matches(".arrow, .arrow2") ? node : null;
  const sign = line && OPEN.has(line.localName) && lineSign(line, x, y, ring === keyboard);
  const card = node.classList.contains("rv-node");
  ring.classList.toggle("is-line", !!sign);
  ring.classList.toggle("is-card", card);
  ring.replaceChildren();
  if (sign || (!card && ring === selection && w > 24 && h > 20)) {
    const svg = make("svg", {width:"100%",height:"100%", "aria-hidden":"true"});
    if (sign) svg.append(...sign);
    else svg.append(make("path",{d:brackets(0,0,w,h), fill:"none",stroke:"currentColor","stroke-width":2.5}));
    ring.append(svg);
  }
}

function highlight() {
  const active = interactive() && document.activeElement?.matches(":focus-visible") ? targets.get(document.activeElement) : null;
  outline(keyboard, active, active?.node.classList.contains("rv-node") ? 4 : 10);
  outline(selection, selected, 4);
}

document.addEventListener("focusin", highlight);
document.addEventListener("focusout", () => { keyboard.hidden = true; });

function mark(item) {
  if (item === selected) return;
  const panel = layers.get(selected?.layer)?.panel || layers.get(item?.layer)?.panel;
  selected?.node.setAttribute("aria-pressed", "false");
  selected = item;
  selected?.node.setAttribute("aria-pressed", "true");
  if (panel) fitView(null);
  else highlight();
}

function reconcileSelection(message) {
  if (!interactive() || !Object.hasOwn(message, "selection")) return;
  const value = message.selection;
  mark(value ? layers.get(value.layer)?.targets.get(value.object) ?? null : null);
}

function select(item) {
  if (!interactive() || pending?.kind === "replace") return;
  if (item && layers.get(item.layer)?.targets.get(item.object) !== item) return;
  if (!item && !selected) return;
  const state = layers.get(selected?.layer);
  const back = state?.panel && state.owner === item?.node && state.panel.contains(selected.node);
  const next = item === selected || back ? null : item;
  if (!next && state?.panel?.contains(document.activeElement)) state.owner.focus({ preventScroll:true });
  mark(next);
  const message = { crewSheet: 1, type: "select", rev: revision, layer: selected?.layer ?? null, object: selected?.object ?? null };
  if (framed) window.parent.postMessage(message, "*");
  else window.webkit?.messageHandlers?.crewDrawing?.postMessage(message);
}

function targetOf(element) {
  return targets.get(within(element, root, node => targets.has(node)));
}

function nearby(x, y) {
  if (!camera) return null;
  const { cx, cy, width, height, zoom } = camera;
  const worldX = cx + (x - width / 2) / zoom, worldY = cy + (y - height / 2) / zoom;
  let nearest = null, distance = 12, lines = 0;
  const gap = r => Math.hypot(Math.max(0, r.left - x, x - r.right), Math.max(0, r.top - y, y - r.bottom));
  for (const state of [...layers.values()].reverse()) {
    for (const item of [...state.targets.values()].reverse()) {
      if (state.panel?.style.display === "none" && state.panel.contains(item.node)) continue;
      if (state.drill && state.panel.style.display !== "none" && item.node !== state.owner && !state.panel.contains(item.node)) continue;
      const b = targetBounds(item), near = distance / zoom;
      if (!b || worldX < b.left - near || worldX > b.right + near || worldY < b.top - near || worldY > b.bottom + near) continue;
      const r = item.node.getBoundingClientRect();
      if (x < r.left - distance || x > r.right + distance || y < r.top - distance || y > r.bottom + distance) continue;
      const line = item.node.classList.contains("rv-node") ? null :
        item.node.localName === "g" ? item.node.querySelector("path, line, polyline") : item.node;
      let d = gap(r);
      if (line && OPEN.has(line.localName)) {
        if (++lines > 48) continue;
        const m = line.getScreenCTM(), length = lengthOf(line);
        if (!m || !length) continue;
        const steps = Math.min(32, Math.max(1, Math.ceil(length * Math.hypot(m.a, m.b) / 12)));
        let a = line.getPointAtLength(0).matrixTransform(m);
        const label = item.node.querySelector("text");
        d = label ? gap(label.getBoundingClientRect()) : Infinity;
        for (let i = 1; i <= steps; i++) {
          const b = line.getPointAtLength(length * i / steps).matrixTransform(m);
          const dx = b.x - a.x, dy = b.y - a.y;
          const p = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          d = Math.min(d, Math.hypot(x - a.x - p * dx, y - a.y - p * dy));
          a = b;
        }
      }
      if (d === 0) return item;
      if (d < distance) { nearest = item; distance = d; }
    }
  }
  return nearest;
}

stage.addEventListener("click", event => {
  if (!interactive()) return;
  const item = targetOf(event.target) ?? nearby(event.clientX, event.clientY);
  item?.node.focus({ preventScroll: true });
  select(item);
});
stage.addEventListener("keydown", event => {
  if (event.repeat || !interactive()) return;
  const item = targetOf(event.target);
  if (event.key === "Escape") select(null);
  else if (item && (event.key === "Enter" || event.key === " ")) select(item);
  else return;
  event.preventDefault();
});
