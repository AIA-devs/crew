import { takeFiles } from "./attachments.ts";

type TextField = HTMLTextAreaElement | HTMLInputElement;

const NOT_TEXT = ["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"];
const PLAIN_TEXT = ["text", "search", "url", "tel", "email", "password"];

function isEditable(node: EventTarget | null): boolean {
  if (node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) return true;
  if (node instanceof HTMLInputElement) return !NOT_TEXT.includes(node.type);
  return node instanceof HTMLElement && node.isContentEditable;
}

function textField(node: EventTarget | null): TextField | null {
  if (node instanceof HTMLTextAreaElement) return node;
  if (node instanceof HTMLInputElement && PLAIN_TEXT.includes(node.type)) return node;
  return null;
}

function usable(el: TextField): boolean {
  return !el.disabled && !el.closest("[inert]") && el.getClientRects().length > 0;
}

function composer(): TextField | null {
  for (const el of document.querySelectorAll<TextField>("textarea.composer-input, input.call-text-input")) if (usable(el)) return el;
  return null;
}

function chatComposer(): boolean {
  const el = document.querySelector<HTMLTextAreaElement>("textarea.composer-input");
  return !!el && usable(el);
}

function secretFields(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>("input.secret-input")).filter((el) => !el.disabled && !el.closest("[inert]") && el.getClientRects().length > 0);
}

function fallback(): TextField | null {
  const secrets = secretFields();
  if (secrets.length > 0) return secrets.length === 1 ? secrets[0]! : null;
  return composer();
}

function focusEnd(el: TextField): void {
  el.focus();
  el.setSelectionRange(el.value.length, el.value.length);
}

function insert(field: TextField, text: string): void {
  if (document.execCommand("insertText", false, text)) return;
  const start = field.selectionStart ?? field.value.length;
  field.setRangeText(text, start, field.selectionEnd ?? start, "end");
  field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: text }));
}

function pastedFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.files.length > 0) return Array.from(data.files);
  const files: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

function namesOnly(text: string, files: File[]): boolean {
  if (files.length === 0) return false;
  const names = new Set(files.map((file) => file.name).filter(Boolean));
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return (
    lines.length > 0 &&
    lines.every((line) => {
      let plain = line;
      try {
        plain = decodeURI(line);
      } catch {}
      return names.has(plain) || names.has(plain.slice(plain.lastIndexOf("/") + 1));
    })
  );
}

export function watchPaste(): void {
  window.addEventListener(
    "keydown",
    (e) => {
      if (!(e.metaKey || e.ctrlKey) || (e.code !== "KeyV" && e.key.toLowerCase() !== "v")) return;
      if (document.activeElement?.closest("[data-demo]")) return;
      if (isEditable(document.activeElement)) return;
      const el = fallback();
      if (el) focusEnd(el);
    },
    true
  );
  window.addEventListener(
    "paste",
    (e) => {
      if (e.defaultPrevented) return;
      if (document.activeElement?.closest("[data-demo]") || (e.target instanceof Element && e.target.closest("[data-demo]"))) return;
      const text = (e.clipboardData?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
      const files = pastedFiles(e.clipboardData);
      if (!text || namesOnly(text, files)) {
        if (files.length > 0 && chatComposer() && takeFiles(files)) e.preventDefault();
        if (!text || e.defaultPrevented) return;
      }
      const active = document.activeElement;
      let field = textField(e.target) ?? textField(active);
      if (field && (field.readOnly || field.disabled)) return;
      if (!field) {
        if (isEditable(e.target) || isEditable(active)) return;
        field = fallback();
        if (!field) {
          if (secretFields().length > 0) e.preventDefault();
          return;
        }
      }
      e.preventDefault();
      if (field !== active) focusEnd(field);
      insert(field, text);
    },
    true
  );
}
