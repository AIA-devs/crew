import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node perf-report.mjs <folder with perf-switch.sh output>");
  process.exit(1);
}

const moveLength = 300;

const probes = (file, kind = "switch") => {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("CREWPERF "))
    .map((line) => {
      try {
        return JSON.parse(line.slice("CREWPERF ".length));
      } catch {
        return null;
      }
    })
    .filter((probe) => probe && probe.probe === kind);
};

const clickLines = (file) => {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.match(/^(\S+) clicked \S+ down ([\d.]+) up ([\d.]+)/))
    .filter(Boolean)
    .map((m) => ({ pass: m[1], down: Number(m[2]), up: Number(m[3]) }));
};

const paneLines = (file) => {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.match(/^(\S+) (open|close) (\S+) clicked \S+ down ([\d.]+) up ([\d.]+)/))
    .filter(Boolean)
    .map((m) => ({ tag: m[1], way: m[2], kind: m[3], up: Number(m[5]) }));
};

const labels = [...new Set(readdirSync(dir).map((name) => name.match(/^(?:mac|sim)-([a-z0-9]+)-/)?.[1]).filter(Boolean))].sort((a, b) => (a === "before" ? -1 : b === "before" ? 1 : a.localeCompare(b)));

const groups = [];
const trials = [];
const passNames = { clean: "clicks", busy: "clicks, agents busy", page: "clicks, agent page open", keep: "clicks, one chat kept", keepbusy: "clicks, one chat kept, agents busy", warm: "first click", inspector: "clicks, system inspector open" };
const panes = [];
const scrolls = [];
const paneVariants = { clicks: "page column", inspector: "system inspector", default: "page column", busy: "page column, agents busy", keep: "page column, one chat kept" };
for (const label of labels) {
  const clicks = clickLines(join(dir, `mac-${label}-clicks.txt`));
  const toggles = paneLines(join(dir, `mac-${label}-pane.txt`));
  const logs = readdirSync(dir).filter((name) => name.startsWith(`mac-${label}-`) && name.endsWith(".out.log")).sort();
  for (const name of logs) {
    const tag = name.slice(`mac-${label}-`.length, -".out.log".length);
    if (tag.startsWith("scroll")) {
      const variant = tag.startsWith("scrollplain") ? "SwiftUI Text (before)" : "selectable text views";
      for (const probe of probes(join(dir, name), "scroll")) scrolls.push({ label, variant, ...probe, ...scrollStats(probe) });
      continue;
    }
    const seen = new Set();
    for (const probe of probes(join(dir, name), "pane")) {
      const near = toggles.filter((toggle) => Math.abs(toggle.up - probe.origin) < 0.6).sort((a, b) => Math.abs(a.up - probe.origin) - Math.abs(b.up - probe.origin))[0];
      panes.push({ label, variant: paneVariants[near?.tag ?? tag] ?? near?.tag ?? tag, kind: near?.kind ?? "–", ...probe, ...moveStats(probe) });
    }
    for (const probe of probes(join(dir, name))) {
      const first = !seen.has(probe.agent);
      seen.add(probe.agent);
      if (tag === "cycle") {
        trials.push({ platform: "Mac", pass: "auto, sampled", label, first, delivery: null, ...probe });
        continue;
      }
      if (tag === "full") {
        trials.push({ platform: "Mac", pass: "auto, 600 messages", label, first, delivery: null, ...probe });
        continue;
      }
      const near = clicks.filter((click) => Math.abs(click.up - probe.origin) < 0.6).sort((a, b) => Math.abs(a.up - probe.origin) - Math.abs(b.up - probe.origin))[0];
      const pass = passNames[near?.pass] ?? `clicks (${tag})`;
      trials.push({ platform: "Mac", pass, label, first, delivery: near ? Math.round((probe.origin - near.up) * 10000) / 10 : null, ...probe });
    }
  }
  const passes = [
    ["iPhone sim", "auto", `sim-${label}-clean.out.log`],
    ["iPhone sim", "auto, sampled", `sim-${label}-sampled.out.log`],
    ["iPhone sim", "auto, 600 messages", `sim-${label}-full.out.log`],
  ];
  for (const [platform, pass, file] of passes) {
    const local = new Set();
    for (const probe of probes(join(dir, file))) {
      const first = !local.has(probe.agent);
      local.add(probe.agent);
      trials.push({ platform, pass, label, first, delivery: null, ...probe });
    }
  }
}

function moveStats(probe) {
  if (typeof probe.move !== "number" || !Array.isArray(probe.ticks) || probe.ticks.length < 3) return {};
  const gaps = probe.ticks.slice(1).map((tick, i) => tick - probe.ticks[i]);
  const period = quantile(gaps, 0.5);
  const end = probe.move + moveLength;
  let moveFrames = 0;
  let moveDropped = 0;
  let moveWorst = 0;
  let previous = null;
  for (const tick of probe.ticks) {
    if (previous !== null && tick > probe.move && previous < end) {
      const gap = tick - previous;
      moveWorst = Math.max(moveWorst, gap);
      moveDropped += Math.max(0, Math.round(gap / period) - 1);
    }
    if (tick > probe.move && tick <= end) moveFrames += 1;
    previous = tick;
  }
  const blocked = (from, to) =>
    (probe.pings ?? []).reduce((longest, [sent, latency]) => Math.max(longest, Math.min(sent + latency, to) - Math.max(sent, from)), 0);
  return { moveFrames, moveDropped, moveWorst, period, blockBefore: blocked(0, probe.move), blockMove: blocked(probe.move, end) };
}

function scrollStats(probe) {
  if (!Array.isArray(probe.ticks) || probe.ticks.length < 3) return {};
  const gaps = probe.ticks.slice(1).map((tick, i) => tick - probe.ticks[i]);
  const period = quantile(gaps, 0.5);
  const dropped = gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / period) - 1), 0);
  const blocked = (probe.pings ?? []).reduce((longest, [, latency]) => Math.max(longest, latency), 0);
  return { scrollFrames: probe.ticks.length, scrollDropped: dropped, scrollWorst: Math.max(...gaps), scrollBlocked: blocked };
}

function quantile(values, q) {
  const list = values.filter((value) => typeof value === "number").sort((a, b) => a - b);
  if (list.length === 0) return null;
  const at = Math.min(list.length - 1, Math.max(0, Math.ceil(q * list.length) - 1));
  return list[at];
}
const fmt = (value) => (value === null || value === undefined ? "–" : `${Math.round(value)}`);
const pair = (values) => `${fmt(quantile(values, 0.5))} / ${fmt(quantile(values, 0.9))}`;

const keys = [];
for (const trial of trials) {
  const key = `${trial.platform}|${trial.pass}`;
  if (!keys.includes(key)) keys.push(key);
}

const lines = [];
lines.push("## Chat switch timing");
lines.push("");
lines.push("Milliseconds from the click's mouse-up (or the programmatic switch) to the first frame after the new chat appeared, and main-thread stalls over 25 ms in the 1.5 s after it. Median / p90.");
lines.push("");
lines.push("| Platform | Pass | Build | n | to first frame | first visit | repeat visit | to appear | click to action | stalls total | longest stall | last stall ends | ChatView bodies | bubble bodies | rows ms | markdown ms |");
lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const key of keys) {
  const [platform, pass] = key.split("|");
  for (const label of labels) {
    const list = trials.filter((trial) => trial.platform === platform && trial.pass === pass && trial.label === label);
    if (list.length === 0) continue;
    groups.push({ platform, pass, label, n: list.length, frame: quantile(list.map((t) => t.frame), 0.5), frameP90: quantile(list.map((t) => t.frame), 0.9) });
    lines.push(
      `| ${platform} | ${pass} | ${label} | ${list.length} | ${pair(list.map((t) => t.frame))} | ${pair(list.filter((t) => t.first).map((t) => t.frame))} | ${pair(list.filter((t) => !t.first).map((t) => t.frame))} | ${pair(list.map((t) => t.appear))} | ${pair(list.map((t) => t.action))} | ${pair(list.map((t) => t.busy))} | ${pair(list.map((t) => t.longest))} | ${pair(list.map((t) => t.settled))} | ${fmt(quantile(list.map((t) => t.counts?.rows ?? 0), 0.5))} | ${fmt(quantile(list.map((t) => t.counts?.bubble ?? 0), 0.5))} | ${pair(list.map((t) => t.spent?.rows ?? 0))} | ${pair(list.map((t) => t.spent?.markdown ?? 0))} |`,
    );
  }
}
lines.push("");
const deliveries = trials.map((t) => t.delivery).filter((value) => typeof value === "number");
if (deliveries.length) lines.push(`Mouse-up posted by the driver to the app's touch end: median ${fmt(quantile(deliveries, 0.5))} ms, p90 ${fmt(quantile(deliveries, 0.9))} ms.`);
lines.push("");

if (panes.length) {
  lines.push("## Agent page toggle");
  lines.push("");
  lines.push(`Milliseconds from the click on the agent name to the first frame and to the start of the move, the display-link frames in the ${moveLength} ms move, the frames it dropped and its longest frame, the longest time the main thread was blocked before the move and during it (a ping from another thread every 4 ms), and display-link gaps over 25 ms in the 1.5 s after the click. Plain toggles run alone; sampled ones while sample profiles the app; video and stills toggles while screencapture records. Median / p90.`);
  lines.push("");
  lines.push("| Build | Variant | Toggle | Way | n | to first frame | move starts | frames in move | dropped in move | longest frame in move | main thread blocked before move | main thread blocked in move | gaps total | longest gap |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  const paneKeys = [...new Set(panes.map((p) => `${p.label}|${p.variant}|${p.kind}|${p.agent}`))];
  for (const key of paneKeys) {
    const [label, variant, kind, way] = key.split("|");
    const list = panes.filter((p) => p.label === label && p.variant === variant && p.kind === kind && p.agent === way);
    lines.push(`| ${label} | ${variant} | ${kind} | ${way} | ${list.length} | ${pair(list.map((t) => t.frame))} | ${pair(list.map((t) => t.move))} | ${pair(list.map((t) => t.moveFrames))} | ${pair(list.map((t) => t.moveDropped))} | ${pair(list.map((t) => t.moveWorst))} | ${pair(list.map((t) => t.blockBefore))} | ${pair(list.map((t) => t.blockMove))} | ${pair(list.map((t) => t.busy))} | ${pair(list.map((t) => t.longest))} |`);
  }
  const periods = panes.map((p) => p.period).filter((value) => typeof value === "number");
  if (periods.length) lines.push(`\nDisplay-link frame: median ${quantile(periods, 0.5).toFixed(1)} ms.`);
  lines.push("");
}

if (scrolls.length) {
  lines.push("## Chat scrolling");
  lines.push("");
  lines.push("A chat with about 200 messages scrolled with the wheel: each trial is one burst of 2400 px in 60 events 16 ms apart (about 1 s, up into the history or back down), measured for 3 s from the first event. Display-link frames, frames dropped, the longest frame, the longest wait of a ping from another thread every 4 ms, gaps over 25 ms, bubble bodies built and time in Markdown. The two variants run in the same build, alternating launches. Median / p90.");
  lines.push("");
  lines.push("| Build | Variant | n | frames | dropped | longest frame | main thread blocked | gaps total | longest gap | bubble bodies | markdown ms |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const key of [...new Set(scrolls.map((s) => `${s.label}|${s.variant}`))]) {
    const [label, variant] = key.split("|");
    const list = scrolls.filter((s) => s.label === label && s.variant === variant);
    lines.push(`| ${label} | ${variant} | ${list.length} | ${pair(list.map((t) => t.scrollFrames))} | ${pair(list.map((t) => t.scrollDropped))} | ${pair(list.map((t) => t.scrollWorst))} | ${pair(list.map((t) => t.scrollBlocked))} | ${pair(list.map((t) => t.busy))} | ${pair(list.map((t) => t.longest))} | ${pair(list.map((t) => t.counts?.bubble ?? 0))} | ${pair(list.map((t) => t.spent?.markdown ?? 0))} |`);
  }
  lines.push("");
}

const report = lines.join("\n");
writeFileSync(join(dir, "perf-report.md"), `${report}\n`);
writeFileSync(join(dir, "perf-trials.json"), `${JSON.stringify({ groups, trials, panes, scrolls }, null, 2)}\n`);
console.log(report);
