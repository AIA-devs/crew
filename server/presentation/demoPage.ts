import type { ElementHandle, Page } from "@playwright/test";

type Point = { x: number; y: number };
export type DemoElement = ElementHandle<Element>;

export async function atPoint(page: Page, point: Point): Promise<DemoElement | null> {
  const handle = await page.evaluateHandle(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    const label = hit?.closest("label");
    return hit?.closest("button, a, input, textarea, select, [role=button], [role=link], [role=tab]") ?? label?.control ?? hit;
  }, point);
  const el = handle.asElement();
  if (!el) await handle.dispose();
  return el;
}

type Check = { point?: Point; focused?: boolean; value?: string };

export function checkControl(el: Element, { point, focused, value }: Check) {
  const hit = point && document.elementFromPoint(point.x, point.y);
  if (!el.isConnected || el.ownerDocument !== document || (focused && document.activeElement !== el) ||
      (point && (!hit || (!el.contains(hit) && hit.closest("label")?.control !== el)))) return null;
  const target = hit ?? el;
  if (target.closest('iframe, frame, object, embed, [contenteditable], [inert], [aria-disabled=true], :disabled') ||
      target.shadowRoot || el.matches(":disabled")) return null;
  const link = target.closest("a[href], area[href]");
  if (link) {
    const url = new URL(link.getAttribute("href")!, document.baseURI);
    if (url.protocol !== "http:" || url.origin !== location.origin || url.username || url.password ||
        link.hasAttribute("download") || !["", "_self"].includes((link.getAttribute("target") ?? "").toLowerCase())) return null;
  }
  const control = target.closest("input,textarea") ?? target.closest("label")?.control ?? el;
  const input = control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement;
  const editable = input && (control instanceof HTMLTextAreaElement || ["text", "search", "number"].includes(control.type));
  if (input) {
    if (!editable && !["checkbox", "radio", "button", "submit", "reset", "range"].includes(control.type)) return null;
    const referenced = ["aria-labelledby", "aria-describedby"].flatMap(key =>
      (control.getAttribute(key) ?? "").split(/\s+/).map(id => document.getElementById(id)));
    const names = [...referenced, ...Array.from(control.labels ?? [])].flatMap(label => label ?
      [label, ...label.querySelectorAll("[aria-label],[alt],[title]")].flatMap(node => [
        node.textContent, node.getAttribute("aria-label"), node.getAttribute("alt"), node.getAttribute("title"),
      ]) : []);
    const hint = [control.name, control.id, control.placeholder, control.title, control.getAttribute("aria-label"), ...names]
      .join(" ").normalize("NFKC").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
    if (editable && (control.readOnly || !["", "on", "off"].includes(control.autocomplete) ||
        /pass\s*(word|code|phrase)|secret|token|credential|api\s*key|user\s*name|e\s*mail|one\s*time|\b(pin|otp|cvc|cvv|card|login)\b|пароль|секрет|токен|код подтверждения/i.test(hint))) return null;
  }
  if (focused || value !== undefined) {
    if (!editable || control !== el || !el.getClientRects().length) return null;
    const rect = el.getBoundingClientRect();
    if (document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== el) return null;
  }
  const rules = editable ? {
    maxLength: control.maxLength < 0 ? 256 : Math.min(control.maxLength, 256),
    numeric: control.type === "number",
  } : undefined;
  if (value !== undefined && editable && rules) {
    if (value.length > rules.maxLength) return { refusal: "length" as const, rules };
    if (rules.numeric) {
      const probe = document.createElement("input");
      probe.type = "number";
      probe.value = value;
      if (probe.value !== value) return { refusal: "number" as const, rules };
    }
    const prototype = control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const named = target.closest("button, a, [role=button], [role=link], [role=tab], [role=option]");
  const label = input ? control.labels?.[0]?.innerText || control.getAttribute("aria-label") || control.placeholder :
    named?.getAttribute("aria-label") || (named instanceof HTMLElement ? named.innerText : "");
  return { editable, rules, label: label && label.length <= 256 ? label.replace(/\s+/g, " ").trim() : "" };
}

export function visibleView() {
  const items: string[] = [];
  const nodes = document.querySelectorAll<HTMLElement>("h1,h2,h3,[role=heading],button,a,label,[role=button],[role=link],[role=tab],[role=option],[role=status],input,textarea");
  for (const el of nodes) {
    if (items.length >= 30) break;
    if (el.closest('[hidden],[aria-hidden=true],[contenteditable],output') || el.matches("input[type=password],input[type=file]")) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth ||
        getComputedStyle(el).visibility !== "visible") continue;
    const hit = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, rect.x + rect.width / 2)),
      Math.max(0, Math.min(innerHeight - 1, rect.y + rect.height / 2)));
    if (!hit || !el.contains(hit)) continue;
    const name = el.getAttribute("aria-label") || (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      ? el.labels?.[0]?.innerText || el.placeholder : el.innerText);
    if (!name?.trim() || name.length > 256) continue;
    const selected = el.matches(':checked,[aria-current]:not([aria-current=false]),[aria-pressed=true],[aria-selected=true],[aria-checked=true]');
    const item = name.replace(/\s+/g, " ").trim() + (selected ? " (selected)" : "");
    if (!items.includes(item)) items.push(item);
  }
  return { scrollY: Math.round(scrollY), visible: items };
}
