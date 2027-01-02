const kindGlyph = {
  service: "M8 1.6 13.6 4.8V11.2L8 14.4 2.4 11.2V4.8ZM10.1 8a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 1 1 4.2 0",
  function: "M10.8 2.4C8.6 1.8 7.6 3 7.3 5L6.1 12.2C5.8 14 4.8 14.6 3.2 14M4.6 6.6H10",
  worker: "M13 8A5 5 0 1 1 11.4 4.4M11.8 1.8 11.6 4.6 8.8 4.4",
  agent: "M8 1.8 9.5 6.5 14.2 8 9.5 9.5 8 14.2 6.5 9.5 1.8 8 6.5 6.5Z",
  client: "M3.6 2.6h8.8q1.8 0 1.8 1.8v7.2q0 1.8-1.8 1.8H3.6q-1.8 0-1.8-1.8V4.4q0-1.8 1.8-1.8ZM1.8 5.8H14.2",
  database: "M2.4 3.2H13.6M2.4 8H13.6M2.4 12.8H13.6M6.2 3.2V12.8",
  cache: "M9.2 1.6 3.8 9H8L6.8 14.4 12.2 7H8Z",
  storage: "M2 5.4V12.6Q2 14 3.4 14H12.6Q14 14 14 12.6V5.4M1.4 2.2H14.6V5.4H1.4ZM6.2 8.4H9.8",
  queue: "M1.6 4.4H4.8V11.6H1.6ZM6.4 4.4H9.6V11.6H6.4ZM11.2 4.4H14.4V11.6H11.2Z",
  file: "M4.6 5.6H11.4M4.6 8.4H11.4M4.6 11.2H9",
  external: "M14.2 8A6.2 6.2 0 1 1 1.8 8 6.2 6.2 0 1 1 14.2 8M1.8 8H14.2M8 1.8C10 4 10 12 8 14.2M8 1.8C6 4 6 12 8 14.2",
  user: "M11 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M2.5 14v-1q0-3 5.5-3t5.5 3v1",
  decision: "M8 14V9Q8 7 6 7H3M8 9Q8 7 10 7H13M5 4 2 7l3 3M11 4l3 3-3 3",
  success: "M14.2 8A6.2 6.2 0 1 1 1.8 8 6.2 6.2 0 1 1 14.2 8M4.8 8.2l2.1 2.1 4.4-4.5",
  error: "M14.2 8A6.2 6.2 0 1 1 1.8 8 6.2 6.2 0 1 1 14.2 8M6 6l4 4M10 6l-4 4",
};

function nodeKind(group, label) {
  const hint = group.getAttribute("data-kind");
  if (hint) return Object.hasOwn(kindGlyph, hint) ? hint : "generic";
  if (/[?？]$/u.test(label)) return "decision";
  for (const [pattern, kind] of [
    [/\b(browser|web|client|mobile|phone|ios|app|ui)\b|браузер|клиент|телефон/i, "client"],
    [/\b(db|database|postgres\w*|mysql|sql\w*|mongo\w*)\b|база|^бд$/i, "database"],
    [/\b(queue|kafka|broker|waitlist)\b|очеред/i, "queue"],
    [/\b(cache|redis)\b|[кК][еэ]ш/i, "cache"],
    [/\b(storage|store|s3|archive|disk|bucket)\b|хранил|архив/i, "storage"],
    [/\b(api|server|service|gateway|backend|proxy|router)\b|сервер|сервис|шлюз/i, "service"],
    [/\b(worker|resizer|job|processor|retry|sync)\b|воркер|обработ|задач/i, "worker"],
    [/\b(user|person|customer|author|editor)\b|пользователь|автор/i, "user"],
    [/\b(file|pdf|document|receipt|report|draft)\b|файл|документ|отчёт/i, "file"],
    [/\b(agent|model|ai|llm)\b|агент|модель/i, "agent"],
    [/\b(external|internet|cloud|cdn)\b|облако/i, "external"],
    [/^(ok|yes|done|success|approved|paid|готово|да)$/i, "success"],
    [/^(fail(ed)?|error|denied|ошибка)$/i, "error"]
  ]) if (pattern.test(label)) return kind;
  return "generic";
}

function attrs(el, values) {
  for (const [key, value] of Object.entries(values)) el.setAttribute(key, value);
  return el;
}

function silhouette(kind, x, y, w, h) {
  const r = x + w, b = y + h, a = Math.min(16, h / 8), p = Math.min(22, w / 6);
  if (["database", "storage", "cache"].includes(kind)) {
    return [`M${x} ${y+a}a${w/2} ${a} 0 0 1 ${w} 0V${b-a}a${w/2} ${a} 0 0 1 ${-w} 0Z`,
      `M${x} ${y+a}a${w/2} ${a} 0 0 0 ${w} 0`];
  }
  if (kind === "queue") {
    return [`M${x+p} ${y}H${r-p}a${p} ${h/2} 0 0 1 0 ${h}H${x+p}a${p} ${h/2} 0 0 1 0 ${-h}Z`,
      `M${r-p} ${y}a${p} ${h/2} 0 0 0 0 ${h}`];
  }
  if (kind === "file") {
    const f = Math.min(w/4, h/4);
    return [`M${x} ${y+10}Q${x} ${y} ${x+10} ${y}H${r-f}L${r} ${y+f}V${b-10}Q${r} ${b} ${r-10} ${b}H${x+10}Q${x} ${b} ${x} ${b-10}Z`,
      `M${r-f} ${y}v${f}h${f}`];
  }
  return [];
}

function rectValues(rect) {
  const values = ["x","y","width","height"].map(key => Number(rect.getAttribute(key)));
  return values.every(v => Number.isFinite(v) && Math.abs(v) <= 1500) && values[2] >= 24 && values[3] >= 20 ? values : null;
}

function legacyTone(group, source) {
  if (!source || group.hasAttribute("data-tone")) return;
  const tone = ["c2","c3","c4","mute"].find(t => source.classList.contains(t));
  if (tone) group.setAttribute("data-tone",tone);
}

function card(group, grid) {
  const rect = group.querySelector(":scope > rect.box");
  const text = group.querySelector(":scope > text.t");
  if (!rect || !text?.hasAttribute("data-fit")) return;
  const box = rectValues(rect);
  if (!box) return;
  const [x,y,w,h] = box;
  if (grid && (w!==272 || h!==110 || !group.querySelector(":scope > rect.soft"))) return;
  legacyTone(group,grid ? rect : group.parentNode);
  const cx = x + w / 2, cy = y + h / 2;
  const width = grid ? 300 : w, height = grid ? 154 : h;
  const kind = nodeKind(group, text.textContent.trim());
  const sub = group.querySelector(":scope > text[data-sub]");
  const left = cx - width/2, top = cy - height/2;
  const [body, detail] = silhouette(kind, left, top, width, height);
  group.classList.add("rv-node");
  attrs(group, {"data-cx":cx, "data-cy":cy});
  group.querySelector(":scope > rect.soft")?.remove();
  if (body) rect.replaceWith(make("path", { class: "rv-body", d: body }), make("path", { class: "rv-detail", d: detail }));
  else attrs(rect, { class: "rv-body", x: left, y: top, width, height, rx: Math.min(25,height/5) });
  const line = Math.min(1, width / 300, height / 154);
  const midX = cx - (kind === "queue" ? Math.min(17,width/14) : 0);
  const midY = cy + (["database","cache","storage"].includes(kind) ? Math.min(10,height/14) : 0);
  const space = width - (kind === "queue" ? 84 : 44) * line;
  const glyph = kindGlyph[kind] ? make("path", { class:"rv-kind", d:kindGlyph[kind] }) : null;
  if (glyph) text.before(glyph);
  const icon = (kind === "queue" ? 40 : 45) * line;
  const room = space - (glyph ? icon + 14 * line : 0);
  const size = line * (sub ? 36 : 37);
  attrs(text, {class:"t rv-label",x:midX,y:midY,"font-size":size,"data-fit":room});
  if (sub) attrs(sub,{class:"t rv-sub", x:midX, y:midY + 25 * line, "font-size":32 * line, "data-fit":room});
  if (group.hasAttribute("data-opens")) {
    const d = "M-8 -8h5v5h-5zM3 -8h5v5H3zM-8 3h5v5h-5zM3 3h5v5H3z";
    group.append(make("circle",{class:"rv-expand",cx:left+width-9,cy:top+10,r:20}),make("path",{class:"rv-dots",d,transform:`translate(${left+width-9} ${top+10})`}));
  }
  return {text,sub,glyph,icon,line,midX,midY,room,space,grid};
}

function arrangeCards(cards) {
  for (const card of cards) {
    card.measured ??= card.text.getComputedTextLength();
    card.subWidth ??= card.sub?.getComputedTextLength() ?? 0;
  }
  for (const {text,sub,glyph,icon,line,midX,midY,room,space,grid,measured:actual,subWidth} of cards) {
    const compact = grid && smallFigure.matches && !sub;
    const size = line * (sub ? 36 : compact ? 46 : 37);
    const natural = actual * (compact ? 46/37 : 1);
    const stack = glyph && !sub && (compact || natural > room * 1.45);
    const labelWidth = stack ? space : room;
    const measured = Math.min(labelWidth, Math.max(natural, subWidth));
    const gap = glyph && !stack ? icon + line * 14 : 0;
    const start = midX - (measured + gap)/2;
    const x = sub ? start + gap : midX + gap / 2;
    const y = midY + (stack ? 27 : sub ? -20 : 0) * line;
    attrs(text, {x,y,"font-size":size});
    text.removeAttribute("data-fit");
    if (natural>labelWidth) attrs(text,{textLength:labelWidth,lengthAdjust:"spacingAndGlyphs"});
    else text.removeAttribute("textLength");
    if (sub) {
      text.classList.add("l");
      sub.classList.add("l");
      attrs(sub,{x});
    }
    if (glyph) {
      const size = compact ? icon * 1.04 : icon;
      const gx = stack ? midX - size / 2 : start;
      const gy = midY - size / 2 - (stack ? 32 * line : 0);
      glyph.setAttribute("transform",`translate(${gx} ${gy}) scale(${size/16})`);
    }
  }
}

const smallFigure = matchMedia("(max-width: 520px)");
const tallFigure = matchMedia("(max-aspect-ratio: 3/2)");
function resizeFigure() {
  flush();
  const tree = layers.size === 1 && layers.values().next().value.tree;
  if (tree) {
    if (tree.down !== tallFigure.matches || tree.compact !== smallFigure.matches) recompose(false);
    return;
  }
  for (const state of layers.values()) if (state.cards) arrangeCards(state.cards);
}
smallFigure.addEventListener("change",resizeFigure);
tallFigure.addEventListener("change",resizeFigure);

function styleTable(group, cells) {
  const head = cells.filter(el => el.getAttribute("data-object").startsWith("column "));
  if (head.length < 2 || head.length > 4 || cells.length % head.length || cells.length <= head.length) return;
  const rules = group.querySelectorAll(":scope > path.line[data-decoration]");
  if (rules.length !== cells.length / head.length - 1) return;
  const values = cells.map(cell => cell.querySelector(":scope > text.t[data-fit]"));
  if (values.some(v=>!v || v.matches("[display],[opacity],[visibility],[fill],[stroke]"))) return;
  const width = Math.min(402, Math.floor(1100 / head.length));
  const left = 600 - width * head.length / 2;
  const rows = cells.length / head.length;
  const background = group.querySelector(":scope > rect.soft[data-decoration]");
  legacyTone(group,background);
  const active = background ? (Number(background.getAttribute("y")) - 45) / 100 : -1;
  background?.remove();
  const align = head.map((_,j)=>values.every((el,i)=>i<head.length || i%head.length!==j || /^(NULL|[-+\d.,% ]+)$/u.test(el.textContent)));
  cells.forEach((cell, i) => {
    const row = Math.floor(i/head.length), col = i%head.length;
    const own = row === active, numeric = align[col];
    const x = left + col * width, y = 40 + row * 100;
    cell.classList.add("rv-cell");
    const text = values[i];
    const shade = row===0 ? "rv-header" : own ? "rv-marked" : "";
    cell.prepend(make("rect", {class: "rv-tile " + shade, x,y,width,height:100}));
    attrs(text, {class:"t rv-value" + (row===0 ? " rv-header" : numeric ? " rv-number" : "") + (own ? " rv-marked" : ""),
      x:x + (numeric ? width - 34 : 34), "text-anchor":numeric ? "end" : "start", "font-size":row===0 ? 41 : 45, "data-fit":width-68});
    if (own && col===0) cell.append(make("path",{class:"rv-bar",d:`M${x+5} ${y+9}v82`}));
  });
  for (const rule of rules) {
    attrs(rule,{class:"rv-rule",opacity:1});
    group.append(rule);
  }
  group.append(make("rect",{class:"rv-rule","data-decoration":"",x:left,y:40,width:width*head.length,height:rows*100,rx:22}));
  return true;
}

const authoredPaint = "[display],[opacity],[visibility],[data-decoration],[fill],[stroke],[fill-opacity],[stroke-opacity],[color]";

function decorate(state) {
  const group = state.group;
  for (const shape of group.querySelectorAll('path.arrow:is([data-object=arrow],[data-object=flow])')) {
    if (shape.closest(authoredPaint)) continue;
    legacyTone(shape,shape.parentNode);
    shape.classList.add("rv-line");
  }
  const objects = group.querySelectorAll("g[data-object]");
  if (!objects.length || objects.length > 48 || state.elements > 300) return [];
  const cards = [], cells = [];
  let strip = false;
  state.ordinal = new Map();
  group.querySelectorAll("*").forEach((el,i)=>state.ordinal.set(el,i));
  for (const el of objects) {
    if (el.closest(authoredPaint) || el.querySelector(authoredPaint)) continue;
    const type = el.getAttribute("data-object");
    if (/^node(?: [1-9])?$/.test(type) || (/^step [1-3] in /.test(type) && el.closest("g[data-inside]"))) {
      const item = card(el, type !== "node");
      if (item) cards.push(item);
    } else if (type.startsWith("link ") || type === "arrow" || type === "flow") {
      const line = el.querySelector(":scope > path.arrow");
      if (!line || (!line.hasAttribute("data-link") && !el.querySelector("text[data-fit]"))) continue;
      legacyTone(el,line.hasAttribute("data-link") ? line : el.parentNode);
      el.classList.add("rv-edge");
      line.classList.add("rv-line");
      const label = el.querySelector(":scope > text");
      if (label) {
        const fit = Number(label.getAttribute("data-fit"));
        attrs(label,{class:"t rv-edge-label","font-size":fit===152 ? 41 : 36,"font-weight":500});
        if (fit===144 && line.hasAttribute("data-link")) label.setAttribute("data-fit",100);
      }
    } else if (/^index \d$/.test(type)) {
      const rect = el.querySelector(":scope > rect.box");
      const box = rect && rectValues(rect);
      if (!box || box[3]!==94 || !el.querySelector(":scope > text.t[data-fit]")) continue;
      strip = true;
      el.classList.add("rv-index");
      const fill = el.querySelector(":scope > rect.soft");
      if (fill) { legacyTone(group,fill); el.setAttribute("data-active","1"); fill.remove(); }
      const [x,y,w,h] = box;
      attrs(rect,{class:"rv-body",rx:18,x:x+3,width:w-6});
      for (const text of el.querySelectorAll("text")) {
        const index = Number(text.getAttribute("y")) < y;
        attrs(text,{class:index?"t rv-index-label":"t rv-slot", "font-size": index?38:51});
      }
    } else if (/^(row |column )/.test(type)) cells.push(el);
    else if (["decision","stack","bar"].includes(type) && el.querySelector(":scope > text[data-fit]")) {
      legacyTone(el,el.parentNode);
      el.classList.add("rv-node");
      el.querySelector(":scope > :is(path.line,rect.soft)")?.setAttribute("class","rv-body");
      el.querySelector("text")?.classList.add("rv-label");
      state.maxZoom = .8;
    }
  }
  const table = cells.length && styleTable(group, cells);
  if (strip || table || cards.length) {
    const tag = group.querySelector(":scope > text.t[data-fit]");
    if (tag) {
      attrs(tag,{class:"t rv-tag","font-size":42});
      if (strip) tag.setAttribute("y", Number(tag.getAttribute("y")) + 16);
    }
  }
  const panel = group.querySelector(":scope > g[data-inside]");
  if (panel?.querySelector(":scope > rect[data-frame]") && panel.querySelector(":scope > text[data-heading]")) {
    const owner = Array.from(objects).find(node => node.classList.contains("rv-node") && node.getAttribute("data-opens") === panel.getAttribute("data-inside"));
    if (owner) {
      state.panel = panel;
      state.owner = owner;
      panel.querySelector("[data-frame]")?.setAttribute("class","rv-panel");
      panel.querySelector("[data-heading]")?.setAttribute("class","t l rv-heading");
    }
  }
  state.cards = cards;
  if (table || strip) state.maxZoom = .64;
  if (cards.length) state.maxZoom = .9 / Math.max(...cards.map(card => card.line));
  return cards;
}
