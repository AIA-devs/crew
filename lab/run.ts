import { Session } from "./lib/driver.ts";
import type { DesignId } from "./lib/designs.ts";
import { s1 } from "./scenarios/s1.ts";
import { s2 } from "./scenarios/s2.ts";
import { s3 } from "./scenarios/s3.ts";
import { e1 } from "./scenarios/e1.ts";
import { k1 } from "./scenarios/k1.ts";

const scenarios = { s1, s2, s3, e1, k1 };

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? null : process.argv[i + 1] ?? null;
}

const design = arg("design") as DesignId | null;
const scenarioId = arg("scenario") as keyof typeof scenarios | null;
if (!design || !scenarioId || !scenarios[scenarioId]) {
  console.error("usage: node --no-warnings lab/run.ts --design A|B|C1|C2|D|F --scenario s1|s2|s3|e1|k1 [--name <run>] [--limit <steps>] [--scale <n>]");
  process.exit(1);
}
const name = arg("name") ?? `${design}-${scenarioId}`;
const limit = arg("limit") ? Number(arg("limit")) : undefined;
const scale = arg("scale") ? Number(arg("scale")) : 1;
const session = new Session(design, scenarios[scenarioId], name, scale);
await session.run(limit);
