import { createHash, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";

export class KeyError extends Error {}

const MARKER = /-----\s*(BEGIN|END)[A-Z ]*-----/g;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function normalizeP8(text: string): string {
  const body = text.replace(MARKER, "").replace(/\s+/g, "");
  if (!body) throw new KeyError("the file holds no key");
  if (!BASE64.test(body) || body.length % 4 !== 0) throw new KeyError("the key is not base64 between BEGIN and END lines");
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

export function ecP256Key(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: pem, format: "pem" });
  } catch {
    throw new KeyError("the key cannot be parsed as a PKCS#8 private key");
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new KeyError("the key is not an EC P-256 private key");
  return key;
}

export function fingerprint(key: KeyObject): string {
  const der = createPublicKey(key).export({ type: "spki", format: "der" });
  return `sha256:${createHash("sha256").update(der).digest("hex").slice(0, 16)}`;
}

export function keyFileProblem(path: string): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return `the key file ${path} cannot be read`;
  }
  try {
    ecP256Key(text);
    return null;
  } catch (error) {
    return `the key file ${path} is not usable: ${error instanceof KeyError ? error.message : "unknown error"}`;
  }
}
