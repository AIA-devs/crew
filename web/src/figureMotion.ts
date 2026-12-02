export type FigureLevels = { mic: number; playback: number; speaking: boolean };

export function runFigureMotion(el: HTMLElement, read: () => FigureLevels): () => void {
  let micShown = 0;
  let amp = 0;
  let heard = false;
  let last = performance.now();
  let raf = 0;
  const tick = (t: number) => {
    const dt = Math.min(64, t - last);
    last = t;
    const now = read();
    const mic = Math.max(0, Math.min(1, now.mic));
    micShown += (mic - micShown) * (1 - Math.exp(-dt / 80));
    let target = 0;
    if (now.speaking) {
      target = now.playback;
      if (target > 0.02) heard = true;
    } else heard = false;
    amp += (target - amp) * (1 - Math.exp(-dt / (target > amp ? 32 : 105)));
    el.style.setProperty("--level", micShown.toFixed(3));
    el.style.setProperty("--amp", amp.toFixed(3));
    const live = now.speaking && heard;
    if ((el.dataset.amp === "live") !== live) el.dataset.amp = live ? "live" : "";
    const figure = el.querySelector(".call-avatar > svg");
    if (figure && figure.hasAttribute("data-live") !== live) {
      if (live) figure.setAttribute("data-live", "");
      else figure.removeAttribute("data-live");
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
