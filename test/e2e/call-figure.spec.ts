import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const page = readFileSync(join(import.meta.dirname, "..", "..", "ios", "App", "Call", "CallFigure.html"), "utf8");

test.use({ viewport: { width: 300, height: 300 } });

test("the iPhone call figure moves like the web one: same bird, phases change without replacing it, the beak follows the voice", async ({ page: tab }) => {
  await tab.setContent(page);
  await tab.evaluate(() => (window as unknown as { crewStage: { set(o: object): void } }).crewStage.set({ agentId: "claude-workers", initials: "CW", phase: "listening", variant: "phone" }));
  await expect(tab.locator(".rings")).toHaveClass("rings rings-phone ph-listening");
  await expect(tab.locator(".call-avatar > svg")).toHaveAttribute("data-state", "listening");
  await expect(tab.locator(".call-avatar > svg")).toHaveAttribute("data-figure", "claude-workers");
  await tab.evaluate(() => ((window as unknown as { first: Element | null }).first = document.querySelector(".call-avatar > svg")));
  for (const phase of ["thinking", "speaking", "listening", "muted", "connecting"]) {
    await tab.evaluate((next) => (window as unknown as { crewStage: { set(o: object): void } }).crewStage.set({ agentId: "claude-workers", initials: "CW", phase: next, variant: "phone" }), phase);
    await expect(tab.locator(".rings")).toHaveClass(`rings rings-phone ph-${phase}`);
    expect(await tab.evaluate(() => document.querySelector(".call-avatar > svg") === (window as unknown as { first: Element | null }).first), `${phase}: the same bird, its pose animates instead of jumping`).toBe(true);
  }
  await tab.evaluate(() => {
    const stage = (window as unknown as { crewStage: { set(o: object): void; levels(m: number, p: number): void } }).crewStage;
    stage.set({ agentId: "claude-workers", initials: "CW", phase: "speaking", variant: "phone" });
    stage.levels(0, 0.8);
  });
  await expect(tab.locator("#stage")).toHaveAttribute("data-amp", "live");
  await expect(tab.locator(".call-avatar > svg")).toHaveAttribute("data-live", "");
  await expect.poll(() => tab.evaluate(() => Number(getComputedStyle(document.getElementById("stage")!).getPropertyValue("--amp")))).toBeGreaterThan(0.5);
  await tab.evaluate(() => (window as unknown as { crewStage: { levels(m: number, p: number): void } }).crewStage.levels(0, 0));
  await expect.poll(() => tab.evaluate(() => Number(getComputedStyle(document.getElementById("stage")!).getPropertyValue("--amp")))).toBeLessThan(0.05);
  await expect(tab.locator("#stage"), "a pause between words keeps the voice-driven mode, as on the web").toHaveAttribute("data-amp", "live");
  await tab.evaluate(() => (window as unknown as { crewStage: { set(o: object): void } }).crewStage.set({ agentId: "claude-workers", initials: "CW", phase: "listening", variant: "phone" }));
  await expect(tab.locator("#stage")).toHaveAttribute("data-amp", "");
  await tab.evaluate(() => (window as unknown as { crewStage: { set(o: object): void } }).crewStage.set({ agentId: "nobody", initials: "NB", phase: "listening", variant: "ring" }));
  await expect(tab.locator(".avatar-placeholder")).toHaveText("NB");
  await expect(tab.locator(".rings")).toHaveClass("rings rings-ring ph-listening");
});
