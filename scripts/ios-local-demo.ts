import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LOCAL_DEMO_SOURCE = new URL("../server/presentation/runtime.html", import.meta.url);
export const LOCAL_DEMO_BUNDLE = new URL("../ios/App/Call/LocalDemo.html", import.meta.url);

if (fileURLToPath(import.meta.url) === process.argv[1]) copyFileSync(LOCAL_DEMO_SOURCE, LOCAL_DEMO_BUNDLE);
