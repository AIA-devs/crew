import { takeFiles } from "./attachments.ts";

type TextField = HTMLTextAreaElement | HTMLInputElement;

const NOT_TEXT = ["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"];
const PLAIN_TEXT = ["text", "search", "url", "tel", "email"];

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

function composer(): TextField | null {
  for (const el of document.querySelectorAll<TextField>("textarea.composer-input, input.call-text-input")) {
    if (el.disabled || el.closest("[inert]") || el.getClientRects().length === 0) continue;
    return el;
  }
  return null;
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

export function watchPaste(): void {
  window.addEventListener(
    "keydown",
    (e) => {
      if (!(e.metaKey || e.ctrlKey) || (e.code !== "KeyV" && e.key.toLowerCase() !== "v")) return;
      if (isEditable(document.activeElement)) return;
      const el = composer();
      if (el) focusEnd(el);
    },
    true
  );
  window.addEventListener(
    "paste",
    (e) => {
      if (e.defaultPrevented) return;
      const text = (e.clipboardData?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
      if (!text) {
        const files = pastedFiles(e.clipboardData);
        if (files.length > 0 && composer() && takeFiles(files)) e.preventDefault();
        return;
      }
      const active = document.activeElement;
      let field = textField(e.target) ?? textField(active);
      if (field && (field.readOnly || field.disabled)) return;
      if (!field) {
        if (isEditable(e.target) || isEditable(active)) return;
        field = composer();
        if (!field) return;
      }
      e.preventDefault();
      if (field !== active) focusEnd(field);
      insert(field, text);
    },
    true
  );
}
