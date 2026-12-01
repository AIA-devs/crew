type Pcm = { rate: number; channels: number; bits: number; data: Uint8Array };

function readWav(buf: ArrayBuffer): Pcm | null {
  if (buf.byteLength < 44) return null;
  const view = new DataView(buf);
  const tag = (at: number) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let fmt: Omit<Pcm, "data"> | null = null;
  let data: Uint8Array | null = null;
  let at = 12;
  while (at + 8 <= buf.byteLength) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") fmt = { channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    else if (id === "data") data = new Uint8Array(buf, body, Math.min(size, buf.byteLength - body));
    at = body + size + (size % 2);
  }
  return fmt && data ? { ...fmt, data } : null;
}

export function joinWavs(wavs: ArrayBuffer[], gapMs = 400): ArrayBuffer | null {
  if (wavs.length === 1) return wavs[0];
  const parsed = wavs.map(readWav).filter((p): p is Pcm => p !== null);
  if (parsed.length === 0) return null;
  const { rate, channels, bits } = parsed[0];
  const parts = parsed.filter((p) => p.rate === rate && p.channels === channels && p.bits === bits);
  const align = (channels * bits) / 8;
  const gap = Math.round((rate * gapMs) / 1000) * align;
  const total = parts.reduce((n, p) => n + p.data.length, 0) + gap * (parts.length - 1);
  const out = new ArrayBuffer(44 + total);
  const view = new DataView(out);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + total, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * align, true);
  view.setUint16(32, align, true);
  view.setUint16(34, bits, true);
  text(36, "data");
  view.setUint32(40, total, true);
  const bytes = new Uint8Array(out);
  let at = 44;
  parts.forEach((p, i) => {
    if (i > 0) at += gap;
    bytes.set(p.data, at);
    at += p.data.length;
  });
  return out;
}
