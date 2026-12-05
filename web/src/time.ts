const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

export function clock(iso: string): string {
  const t = parseTime(iso);
  if (t === null) return "";
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function dayKey(iso: string): string {
  const t = parseTime(iso) ?? 0;
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function dayLabel(iso: string, now: number): string {
  const t = parseTime(iso);
  if (t === null) return "";
  const diff = Math.round((startOfDay(now) - startOfDay(t)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  const d = new Date(t);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${sameYear ? "" : `, ${d.getFullYear()}`}`;
}

export function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function relativeShort(iso: string | null | undefined, now: number): string {
  const t = parseTime(iso);
  if (t === null) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  const d = new Date(t);
  return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

export function listTime(iso: string | null | undefined, now: number): string {
  const t = parseTime(iso);
  if (t === null) return "";
  const diff = Math.round((startOfDay(now) - startOfDay(t)) / 86400000);
  if (diff <= 0) return clock(iso as string);
  if (diff === 1) return "Yesterday";
  const d = new Date(t);
  if (diff < 7) return d.toLocaleDateString("en-US", { weekday: "short" });
  return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

export function ageLabel(iso: string | null | undefined, now: number): string {
  const short = relativeShort(iso, now);
  if (!short) return "";
  if (short === "now") return "just now";
  return /\d (min|h)$/.test(short) ? `${short} ago` : `since ${short}`;
}

export function whenShort(iso: string | null | undefined, now: number): string {
  const t = parseTime(iso);
  if (t === null) return "";
  const d = new Date(t);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const diff = Math.round((startOfDay(t) - startOfDay(now)) / 86400000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Tomorrow ${time}`;
  if (diff === -1) return `Yesterday ${time}`;
  if (diff > 1 && diff <= 6) return `${WEEKDAYS[d.getDay()]} ${time}`;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}${sameYear ? "" : `, ${d.getFullYear()}`}, ${time}`;
}

export function untilShort(iso: string | null | undefined, now: number): string {
  const when = whenShort(iso, now);
  if (when.startsWith("Today ")) return when.slice(6);
  return when.replace(/^(Tomorrow|Yesterday) /, (word) => word.toLowerCase());
}

export function resetsShort(iso: string | null | undefined, now: number): string {
  const t = parseTime(iso);
  if (t === null) return "";
  const d = new Date(t);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const diff = Math.round((startOfDay(t) - startOfDay(now)) / 86400000);
  if (diff <= 0) return time;
  if (diff === 1) return `tomorrow ${time}`;
  if (diff <= 6) return `${WEEKDAYS[d.getDay()]} ${time}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
}

export function everyLabel(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !(ms > 0)) return "";
  if (ms < 60000) return `every ${Math.max(1, Math.round(ms / 1000))} s`;
  const min = Math.round(ms / 60000);
  if (min % 1440 === 0) return `every ${min / 1440} d`;
  if (min % 60 === 0) return `every ${min / 60} h`;
  return `every ${min} min`;
}
