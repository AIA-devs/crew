import { defineConfig } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { holdSlot, lowerPriority } from "./slot.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const port = Number(process.env.MOCK_PORT ?? 4874);
const globalTimeout = 15 * 60_000;

lowerPriority();
await holdSlot(globalTimeout + 5 * 60_000);

export default defineConfig({
  testDir: ".",
  outputDir: join(root, "test-results", "e2e"),
  globalTimeout,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  workers: 1,
  fullyParallel: false,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] },
    permissions: ["microphone"],
    trace: "retain-on-failure"
  },
  projects: [
    { name: "ui", testMatch: "*.spec.ts", testIgnore: "audio/**" },
    { name: "audio", testDir: join(here, "audio"), testMatch: "*.spec.ts", timeout: 120_000, outputDir: join(root, "test-results", "audio") }
  ],
  webServer: {
    command: `npm run build && node --no-warnings test/e2e/mock-server.ts --port ${port}`,
    cwd: root,
    url: `http://127.0.0.1:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe"
  }
});
