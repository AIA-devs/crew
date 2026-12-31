import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sheetTemplate } from "../server/sheet/runtime.ts";

export const DRAWING_PAGE = new URL("../ios/App/Call/PresentationSheet.html", import.meta.url);

export function buildDrawingPage(): string {
  const page = sheetTemplate().replaceAll("\r\n", "\n")
    .replace(/<style>[\s\S]*?<\/style>/, style => style.replace(/\s*\n\s*/g, " "))
    .replace(/\n{2,}/g, "\n");
  const script = /<script nonce="__CREW_NONCE__">([\s\S]*?)<\/script>/.exec(page);
  if (!script || !page.includes("<head>")) throw new Error("Missing drawing page markup");
  const hash = createHash("sha256").update(script[1]).digest("base64");
  const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`;
  return page.replace("<head>", `<head>\n<meta http-equiv="Content-Security-Policy" content="${policy}">`).replace(' nonce="__CREW_NONCE__"', "");
}

if (fileURLToPath(import.meta.url) === process.argv[1]) writeFileSync(DRAWING_PAGE, buildDrawingPage());
