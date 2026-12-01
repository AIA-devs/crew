export function initials(name: string): string {
  const clean = name.trim();
  if (!clean) return "?";
  const words = clean.split(/[\s\-_·.]+/).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
  const w = words[0];
  if (w.length <= 3 && w === w.toUpperCase()) return w;
  if (w === w.toUpperCase()) return w.slice(0, 2);
  const caps = w.match(/\p{Lu}/gu);
  if (caps && caps.length >= 2) return caps.slice(0, 2).join("");
  return (w[0].toUpperCase() + (w[1] ?? "").toLowerCase()).trim();
}

export function hue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function Avatar({ id, name, size = 40, className }: { id: string; name: string; size?: number; className?: string }) {
  const text = initials(name);
  const scale = text.length > 2 ? 0.3 : 0.38;
  return (
    <span
      className={className ? `avatar ${className}` : "avatar"}
      style={{ width: size, height: size, fontSize: Math.round(size * scale), ["--h" as string]: hue(id) }}
      aria-hidden="true"
    >
      {text}
    </span>
  );
}
