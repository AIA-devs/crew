import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".wasm", ".onnx", ".map", ".txt", ".webmanifest"]);
const MIN_BYTES = 1024;
const CACHE_FROM_BYTES = 1_000_000;
const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const CACHE = new URL("../node_modules/.cache/crew-precompress/", import.meta.url).pathname;

export function vadAssetNames(info: { names?: string[]; name?: string }): string {
  const name = info.names?.[0] ?? info.name ?? "";
  return /\.(onnx|wasm)$/.test(name) ? "vad/[name]-[hash][extname]" : "assets/[name]-[hash][extname]";
}

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await files(path)));
    else if (COMPRESSIBLE.has(extname(entry.name).toLowerCase())) out.push(path);
  }
  return out;
}

async function writeAtomic(path: string, data: Buffer): Promise<void> {
  const temp = `${path}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temp, data);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

async function cached(key: string, size: number, make: () => Promise<Buffer>): Promise<Buffer> {
  if (size < CACHE_FROM_BYTES) return make();
  const file = join(CACHE, key);
  try {
    return await readFile(file);
  } catch {
    const made = await make();
    await mkdir(CACHE, { recursive: true });
    await writeAtomic(file, made);
    return made;
  }
}

async function compress(path: string): Promise<void> {
  if ((await stat(path)).size < MIN_BYTES) return;
  const source = await readFile(path);
  const quality = source.length > 1_000_000 ? 9 : 11;
  const digest = createHash("sha256").update(source).digest("hex");
  const [br, gz] = await Promise.all([
    cached(`${digest}.q${quality}.br`, source.length, () => brotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: source.length } })),
    cached(`${digest}.gz`, source.length, () => gzipAsync(source, { level: 9 })),
  ]);
  if (br.length < source.length * 0.95) await writeAtomic(`${path}.br`, br);
  if (gz.length < source.length * 0.95) await writeAtomic(`${path}.gz`, gz);
}

export async function precompressDir(dir: string): Promise<void> {
  await Promise.all((await files(dir)).map(compress));
}

export function precompress(): Plugin {
  let outDir = "";
  return {
    name: "crew-precompress",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      await precompressDir(outDir);
    },
  };
}

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  plugins: [react(), precompress()],
  build: { outDir: "dist", emptyOutDir: true, rollupOptions: { output: { assetFileNames: vadAssetNames } } },
  worker: { format: "es", rollupOptions: { output: { assetFileNames: vadAssetNames } } },
  server: {
    port: 5183,
    proxy: { "/demo.html": "http://127.0.0.1:4831", "/sheet.html": "http://127.0.0.1:4831", "/ws": { target: "ws://127.0.0.1:4831", ws: true }, "/api": "http://127.0.0.1:4831" }
  }
});
