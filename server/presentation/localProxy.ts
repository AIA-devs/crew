import { request, type IncomingMessage } from "node:http";

export type ProxyRequest = {
  path: string;
  method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: string;
  contentType?: string;
};

export type ProxyResponse = { path: string; status: number; contentType: string; body: string };

const MAX_BODY = 64 * 1024;
const MAX_REPLY = 8 * 1024 * 1024;
const WINDOW_MS = 10000;
const WINDOW_BYTES = 32 * 1024 * 1024;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const WRITES = new Set(["text/plain", "application/json", "application/x-www-form-urlencoded"]);
const TYPES = new Set([
  "text/html", "text/css", "text/javascript", "application/javascript", "text/plain", "application/json",
  "application/manifest+json", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif",
  "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon", "font/woff", "font/woff2", "font/ttf", "font/otf",
]);
const REDIRECT = new Set([301, 302, 303, 307, 308]);

function deny(): never {
  throw new Error("Test app request unavailable.");
}

function mime(raw: string, allowed: Set<string>): string {
  if (raw.length > 128 || /[\r\n]/.test(raw)) deny();
  const match = /^([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:\s*;\s*charset\s*=\s*(?:"utf-?8"|utf-?8))?$/i.exec(raw.trim());
  const type = match?.[1].toLowerCase();
  if (!type || !allowed.has(type)) deny();
  return type;
}

function checkName(input: string, operation = false) {
  const name = input.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase().replace(/[^\p{L}\d]+/gu, " ");
  if (/pass *(word|code|phrase|wd|key)|secret|token|credential|(?:api|access|private|signing) *key|user *name|e *mail|one *time|sign *(in|up|out)|log *(in|on|out)|client *cert|пароль|секрет|токен|войти/.test(name) ||
      /\b(auth|authenticate|authentication|authorization|oauth2?|sso|session|cookie|csrf|xsrf|totp|otp|pwd|pass|mfa|2fa|register|ssh|env|git|npmrc|prototype|proto|constructor)\b/.test(name)) deny();
  if (!operation && (/\b(pin|cvc|cvv|card|payment|billing|iban|ssn|keys?)\b/.test(name) ||
      /(?:cc|card|account) *number|(?:security|verification|auth) *code|(?:credit|debit) *card/.test(name))) deny();
}

function checkField(name: string, value: unknown) {
  if (!name || name.length > 128 || /[%\x00-\x1f]/.test(name)) deny();
  checkName(name);
  if (/^(action|op|t|type|operation|mutation|command)$/i.test(name) && typeof value === "string") checkName(value, true);
}

function checkValue(text: string) {
  if (/\0|\b(?:basic|bearer)\s+\S+|-----BEGIN [\w ]*PRIVATE KEY-----|(?:^|\s)(?:sk-|gh[pousr]_)[a-z\d_-]{12,}|(?:^|\s)[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(text)) deny();
  if (/^(?:[a-z][\w+.-]*:)?[\\/]{2}|^(?:data|javascript|file):/i.test(text.trim())) deny();
  if (/[=:]/.test(text)) {
    for (const part of text.split(/[&;\n]/)) {
      const match = /^([\w .[\]"-]+)[=:]/.exec(part);
      if (match) checkName(match[1]);
    }
  }
}

function checkParams(encoded: string) {
  decodeURIComponent(encoded);
  for (const [name, value] of new URLSearchParams(encoded)) {
    checkField(name, value);
    checkValue(value);
  }
}

function checkJson(value: unknown, depth = 0) {
  if (depth > 16) deny();
  if (typeof value === "string") checkValue(value);
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      checkField(key, child);
      checkJson(child, depth + 1);
    }
  }
}

function decode(input: unknown): ProxyRequest {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !["path", "method", "body", "contentType"].includes(key))) deny();
  const { path, method, body, contentType } = input as ProxyRequest;
  if (!METHODS.has(method) || typeof path !== "string" || !path.startsWith("/") || path.includes("#") ||
      (contentType !== undefined && typeof contentType !== "string") ||
      (body !== undefined && (typeof body !== "string" || body.length > MAX_BODY || Buffer.byteLength(body) > MAX_BODY))) deny();
  const type = contentType ? mime(contentType, WRITES) : "text/plain";
  if (!body) return { path, method };
  if (method === "GET" || method === "HEAD" || /[\0\ud800-\udfff]/u.test(body)) deny();
  if (type === "application/x-www-form-urlencoded") checkParams(body);
  else if (type === "application/json" || /^\s*[\[{]/.test(body)) {
    const data: unknown = JSON.parse(body);
    checkJson(data);
    const encoded = JSON.stringify(data);
    if (Buffer.byteLength(encoded) > MAX_BODY) deny();
    return { path, method, body: encoded, contentType: type };
  } else {
    checkValue(body);
    if (body.includes("=")) checkParams(body);
  }
  return { path, method, body, contentType: type };
}

function resolve(path: string, base: URL, origin: string) {
  if (!path || path.length > 4096 || /[\x00-\x1f\x7f\\]/.test(path) || path.trim() !== path || path.startsWith("//")) deny();
  const url = new URL(path, base);
  if (url.protocol !== "http:" || url.origin !== origin || url.username || url.password || url.pathname.length + url.search.length > 4096) deny();
  const decoded = decodeURIComponent(url.pathname);
  if (/[\x00-\x1f\x7f\\%?#]|\/\/|\/\./.test(decoded) || /%2f/i.test(url.pathname)) deny();
  checkName(decoded);
  checkParams(url.search);
  url.hash = "";
  return url;
}

function open(url: URL, input: ProxyRequest, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const headers: Record<string, string> = { "accept-encoding": "identity" };
    if (input.body !== undefined) {
      headers["content-type"] = input.contentType!;
      headers["content-length"] = String(Buffer.byteLength(input.body));
    }
    const upstream = request({
      hostname: "127.0.0.1", port: url.port, path: url.pathname + url.search,
      method: input.method, agent: false, headers, signal,
    }, resolve);
    upstream.once("error", reject);
    upstream.once("upgrade", (_, socket) => { socket.destroy(); reject(); });
    upstream.end(input.body);
  });
}

export class LocalProxy {
  private readonly origin: string;
  private readonly lifetime = new AbortController();
  private active = 0;
  private readonly recent: number[] = [];
  private remaining = WINDOW_BYTES;
  private reset = 0;

  constructor(origin: string) {
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(origin);
    if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) deny();
    this.origin = origin;
  }

  close() {
    this.lifetime.abort();
  }

  async request(input: unknown): Promise<ProxyResponse> {
    if (this.lifetime.signal.aborted || this.active >= 12) deny();
    this.active++;
    try {
      let spec = decode(input);
      let url = resolve(spec.path, new URL(this.origin), this.origin);
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(8000)]);
      for (let hop = 0; hop <= 4; hop++) {
        const now = Date.now();
        while (this.recent.length && this.recent[0] <= now - WINDOW_MS) this.recent.shift();
        if (this.recent.length >= 120 || signal.aborted) deny();
        this.recent.push(now);
        const response = await open(url, spec, signal);
        try {
          const status = response.statusCode!;
          const headers = response.headers;
          if (status === 401 || status === 407 || headers["www-authenticate"] || headers["proxy-authenticate"] ||
              headers["content-disposition"] || headers["content-encoding"] && headers["content-encoding"] !== "identity") deny();
          if (REDIRECT.has(status)) {
            url = resolve(headers.location ?? "", url, this.origin);
            if ((status === 303 && spec.method !== "HEAD") || ((status === 301 || status === 302) && spec.method === "POST")) {
              spec = { path: url.pathname + url.search, method: "GET" };
            }
            continue;
          }
          if (status < 200 || status >= 600 || (status >= 300 && status < 400) || Number(headers["content-length"]) > MAX_REPLY) deny();
          const contentType = mime(headers["content-type"] ?? "text/plain", TYPES);
          const parts: Buffer[] = [];
          let size = 0;
          for await (const part of response) {
            if (Date.now() >= this.reset) {
              this.reset = Date.now() + WINDOW_MS;
              this.remaining = WINDOW_BYTES;
            }
            size += part.length;
            this.remaining -= part.length;
            if (size > MAX_REPLY || this.remaining < 0 || signal.aborted) deny();
            parts.push(part);
          }
          if (!response.complete || signal.aborted) deny();
          return { path: url.pathname + url.search, status, contentType, body: Buffer.concat(parts, size).toString("base64") };
        } finally {
          response.destroy();
        }
      }
      deny();
    } catch {
      deny();
    } finally {
      this.active--;
    }
  }
}
