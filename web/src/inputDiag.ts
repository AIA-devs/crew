import { client } from "./client.ts";

const KEEP = 40;
const MAX_REPORTS = 20;
const GAP_MS = 10000;
const lines: string[] = [];
let t0 = 0;
let reports = 0;
let lastReport = 0;
let pasteSeq = 0;
let lastPasteSeq = 0;

function describe(node: EventTarget | Element | null): string {
  if (!(node instanceof Element)) return node === window ? "window" : node === document ? "document" : "-";
  const cls = typeof node.className === "string" && node.className ? `.${node.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
  return `${node.tagName.toLowerCase()}${cls}`;
}

function hidden(node: EventTarget | null): boolean {
  if (node instanceof Element && node.closest("[data-demo]")) return true;
  return node instanceof HTMLInputElement && (node.type === "password" || node.classList.contains("secret-input"));
}

function composer(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>("textarea.composer-input");
}

function len(): string {
  const el = composer();
  return el ? String(el.value.length) : "none";
}

function note(text: string): void {
  if (!t0) t0 = performance.now();
  lines.push(`${Math.round(performance.now() - t0)} ${text}`);
  if (lines.length > KEEP) lines.shift();
}

function agentId(): string {
  try {
    return decodeURIComponent(location.hash.replace(/^#\/?/, "").split("/")[0] ?? "");
  } catch {
    return "";
  }
}

function report(event: string): void {
  const now = Date.now();
  if (reports >= MAX_REPORTS || now - lastReport < GAP_MS) return;
  reports += 1;
  lastReport = now;
  const head = `ua=${navigator.userAgent.slice(0, 160)} focus=${document.hasFocus()} vis=${document.visibilityState}`;
  client.diag(agentId(), event, `${head}\n${lines.join("\n")}`);
}

export function watchInput(): void {
  const opts = { capture: true } as const;
  window.addEventListener(
    "keydown",
    (e) => {
      const paste = (e.metaKey || e.ctrlKey) && (e.code === "KeyV" || e.key.toLowerCase() === "v");
      if (!paste && !["Meta", "Alt", "Control"].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) return;
      const masked = hidden(e.target) && !["Meta", "Alt", "Control", "Shift"].includes(e.key);
      note(`keydown key=${masked ? "*" : e.key} code=${masked ? "*" : e.code} m=${+e.metaKey} c=${+e.ctrlKey} a=${+e.altKey} s=${+e.shiftKey} rep=${+e.repeat} trusted=${+e.isTrusted} t=${describe(e.target)} active=${describe(document.activeElement)} len=${len()}`);
      if (!paste) return;
      const seq = ++pasteSeq;
      const before = composer()?.value ?? null;
      setTimeout(() => {
        if (lastPasteSeq >= seq) return;
        note(`no paste event after cmd+v active=${describe(document.activeElement)} len=${len()}`);
        if (composer()?.value === before) report("paste-missing");
      }, 500);
    },
    opts
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key === "Meta" || e.key === "Alt" || ((e.metaKey || e.ctrlKey) && e.code === "KeyV")) note(`keyup key=${e.key} code=${e.code} t=${describe(e.target)}`);
    },
    opts
  );
  let pasteBefore: string | null = null;
  window.addEventListener(
    "paste",
    () => {
      lastPasteSeq = pasteSeq;
      pasteBefore = composer()?.value ?? null;
    },
    opts
  );
  document.addEventListener(
    "paste",
    (e) => {
      const types = e.clipboardData ? Array.from(e.clipboardData.types) : [];
      const size = e.clipboardData?.getData("text/plain").length ?? -1;
      const files = e.clipboardData?.files.length ?? 0;
      const target = e.target;
      const before = pasteBefore;
      const handled = e.defaultPrevented;
      note(`paste t=${describe(target)} active=${describe(document.activeElement)} types=${types.join(",") || "none"} textLen=${hidden(target) ? "*" : size} files=${files} handled=${+handled} len=${len()}`);
      setTimeout(() => {
        const after = composer()?.value ?? null;
        note(`after paste len=${len()}`);
        if (after !== before || target instanceof HTMLInputElement || (files > 0 && (size <= 0 || handled))) return;
        if (handled || size > 0) report("paste-no-text");
        else if (types.includes("text/plain")) report("paste-empty");
      }, 200);
    },
    opts
  );
  for (const type of ["beforeinput", "input"] as const) {
    document.addEventListener(
      type,
      (e) => {
        const ie = e as InputEvent;
        note(`${type} type=${ie.inputType} t=${describe(e.target)} prevented=${+e.defaultPrevented} len=${len()}`);
      },
      opts
    );
  }
  for (const type of ["focusin", "focusout", "compositionstart", "compositionend"] as const) {
    document.addEventListener(type, (e) => note(`${type} t=${describe(e.target)}`), opts);
  }
  window.addEventListener("focus", () => note("window focus"));
  window.addEventListener("blur", () => note("window blur"));
  document.addEventListener("visibilitychange", () => note(`visibility ${document.visibilityState}`));
}
