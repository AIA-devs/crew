import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ecP256Key, fingerprint, KeyError, normalizeP8 } from "../server/push/keys.ts";

const USAGE = "usage: node --no-warnings scripts/install-apple-key.ts <apns|asc> <keyId> <secretFile> [--force]";

function fail(message: string): never {
  console.error(`install-apple-key: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const force = args.includes("--force");
const [kind, rawKeyId, secretFile, ...extra] = args.filter((arg) => arg !== "--force");
if (!kind || !rawKeyId || !secretFile || extra.length > 0) fail(USAGE);
if (kind !== "apns" && kind !== "asc") fail(`the kind must be apns or asc, not ${kind}`);
const keyId = rawKeyId.trim().toUpperCase();
if (!/^[A-Z0-9]{10}$/.test(keyId)) fail(`the key id must be 10 letters and digits, not ${rawKeyId}`);

let pasted: string;
try {
  pasted = readFileSync(secretFile, "utf8");
} catch {
  fail(`cannot read ${secretFile}`);
}

let pem: string;
let print: string;
try {
  pem = normalizeP8(pasted);
  print = fingerprint(ecP256Key(pem));
} catch (error) {
  fail(error instanceof KeyError ? error.message : "the key cannot be read");
}

const dir = join(homedir(), ".config", "crew", "keys");
const target = join(dir, `${kind}-AuthKey_${keyId}.p8`);
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);

if (existsSync(target)) {
  let existing: string | null = null;
  try {
    existing = fingerprint(ecP256Key(normalizeP8(readFileSync(target, "utf8"))));
  } catch {}
  if (existing === print) {
    chmodSync(target, 0o600);
    console.log(`already installed: ${target}`);
    console.log(`public key ${print}`);
    process.exit(0);
  }
  if (!force) fail(`${target} already holds a different key${existing ? ` (public key ${existing})` : ""}; add --force to replace it`);
}

const temp = join(dir, `.${kind}-AuthKey_${keyId}.${process.pid}.tmp`);
try {
  writeFileSync(temp, pem, { mode: 0o600, flag: "wx" });
  chmodSync(temp, 0o600);
  renameSync(temp, target);
} catch (error) {
  rmSync(temp, { force: true });
  fail(`cannot write ${target}: ${(error as NodeJS.ErrnoException).code ?? "error"}`);
}
console.log(`installed: ${target}`);
console.log(`public key ${print}`);
