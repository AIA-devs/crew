import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromiumArgs, expectFrame, open, speechWav, trackPage } from "./helpers.ts";

const RATE = 16000;
const shortWord = join(dirname(speechWav), "..", "..", "..", "..", "test-results", "fixtures", "short-word.wav");

function writeShortWord(): void {
  const src = readFileSync(speechWav);
  const dataAt = src.indexOf(Buffer.from("data")) + 8;
  const pcm = src.subarray(dataAt);
  const word = pcm.subarray(Math.round(1.0 * RATE) * 2, Math.round(1.45 * RATE) * 2);
  const body = Buffer.concat([Buffer.alloc(2 * RATE * 2), word, Buffer.alloc(3 * RATE * 2)]);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + body.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(body.length, 40);
  mkdirSync(dirname(shortWord), { recursive: true });
  writeFileSync(shortWord, Buffer.concat([header, body]));
}

writeShortWord();

trackPage(test);

test.use({ viewport: { width: 1280, height: 800 }, launchOptions: { args: [...chromiumArgs, `--use-file-for-fake-audio-capture=${shortWord}`] } });

test("a short word said over the greeting is heard as a normal utterance and stops the greeting", async ({ page, request }) => {
  test.setTimeout(90_000);
  await request.post("/__mock/config", { data: { callReplies: false, greetingMs: 40000 } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("говорю");
  const utter = await expectFrame(request, { t: "call.utterance", mime: "audio/wav" }, 40_000);
  expect(utter.binarySize).toBeGreaterThan(8000);
  await expectFrame(request, { t: "call.bargein", callId: utter.callId as string }, 5_000);
  await expect(dialog.locator(".call-transcript")).toContainText("тестовая фраза");
  await dialog.getByRole("button", { name: "Завершить звонок" }).click();
});
