import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { type ClientHttp2Session, connect, constants } from "node:http2";
import type { DeviceEnv } from "../store.ts";

export const APNS_HOSTS: Record<DeviceEnv, string> = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};

export const APNS_MANAGE_HOSTS: Record<DeviceEnv, string> = {
  sandbox: "https://api-manage-broadcast.sandbox.push.apple.com:2195",
  production: "https://api-manage-broadcast.push.apple.com:2196",
};

export const JWT_REFRESH_MS = 40 * 60 * 1000;

export const DEAD_TOKEN_REASONS = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"]);

export type ApnsSettings = { keyFile: string; keyId: string; teamId: string; host: string | null };

export type ApnsRequest = {
  token: string;
  env: DeviceEnv;
  topic: string;
  pushType: "alert" | "voip" | "liveactivity";
  priority: 5 | 10;
  expiration: number;
  collapseId?: string | null;
  payload: object;
};

export type BroadcastRequest = { env: DeviceEnv; bundleId: string; channelId: string; priority: 5 | 10; expiration: number; payload: object };

export type ApnsResult = { status: number | null; reason: string | null; apnsId: string | null };

export type ChannelResult = ApnsResult & { channelId: string | null };

export const CHANNEL_BODY = { "message-storage-policy": 1, "push-type": "LiveActivity" };

export function deadToken(result: ApnsResult): boolean {
  return result.status === 410 || (result.reason !== null && DEAD_TOKEN_REASONS.has(result.reason));
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function signEs256(key: KeyObject, header: object, claims: object): string {
  const data = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" });
  return `${data}.${base64url(signature)}`;
}

export function signJwt(key: KeyObject, keyId: string, teamId: string, iat: number): string {
  return signEs256(key, { alg: "ES256", kid: keyId }, { iss: teamId, iat });
}

export class ApnsClient {
  private readonly settings: ApnsSettings;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly sessions = new Map<string, ClientHttp2Session>();
  private key: KeyObject | null = null;
  private jwt: { token: string; at: number } | null = null;
  private closed = false;

  constructor(settings: ApnsSettings, opts: { now?: () => number; timeoutMs?: number } = {}) {
    this.settings = settings;
    this.now = opts.now ?? (() => Date.now());
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  origin(env: DeviceEnv): string {
    return this.settings.host ?? APNS_HOSTS[env];
  }

  manageOrigin(env: DeviceEnv): string {
    return this.settings.host ?? APNS_MANAGE_HOSTS[env];
  }

  token(): string {
    const now = this.now();
    if (this.jwt && now - this.jwt.at < JWT_REFRESH_MS && now >= this.jwt.at) return this.jwt.token;
    if (!this.key) this.key = createPrivateKey(readFileSync(this.settings.keyFile, "utf8"));
    const token = signJwt(this.key, this.settings.keyId, this.settings.teamId, Math.floor(now / 1000));
    this.jwt = { token, at: now };
    return token;
  }

  forgetToken(): void {
    this.jwt = null;
  }

  private session(origin: string): ClientHttp2Session {
    const existing = this.sessions.get(origin);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const session = connect(origin);
    const drop = () => {
      if (this.sessions.get(origin) === session) this.sessions.delete(origin);
    };
    session.on("error", drop);
    session.on("goaway", drop);
    session.on("close", drop);
    session.unref();
    this.sessions.set(origin, session);
    return session;
  }

  async send(request: ApnsRequest): Promise<ApnsResult> {
    const headers: Record<string, string> = {
      ":method": "POST",
      ":path": `/3/device/${request.token}`,
      "apns-topic": request.topic,
      "apns-push-type": request.pushType,
      "apns-priority": String(request.priority),
      "apns-expiration": String(request.expiration),
      "content-type": "application/json",
    };
    if (request.collapseId) headers["apns-collapse-id"] = request.collapseId;
    const { status, reason, apnsId } = await this.exchange(this.origin(request.env), headers, request.payload);
    return { status, reason, apnsId };
  }

  async broadcast(request: BroadcastRequest): Promise<ApnsResult> {
    const { status, reason, apnsId } = await this.exchange(
      this.origin(request.env),
      {
        ":method": "POST",
        ":path": `/4/broadcasts/apps/${request.bundleId}`,
        "apns-push-type": "liveactivity",
        "apns-channel-id": request.channelId,
        "apns-priority": String(request.priority),
        "apns-expiration": String(request.expiration),
        "content-type": "application/json",
      },
      request.payload,
    );
    return { status, reason, apnsId };
  }

  createChannel(env: DeviceEnv, bundleId: string): Promise<ChannelResult> {
    return this.exchange(this.manageOrigin(env), { ":method": "POST", ":path": `/1/apps/${bundleId}/channels`, "content-type": "application/json" }, CHANNEL_BODY);
  }

  async deleteChannel(env: DeviceEnv, bundleId: string, channelId: string): Promise<ApnsResult> {
    const { status, reason, apnsId } = await this.exchange(this.manageOrigin(env), { ":method": "DELETE", ":path": `/1/apps/${bundleId}/channels`, "apns-channel-id": channelId }, null);
    return { status, reason, apnsId };
  }

  private exchange(origin: string, headers: Record<string, string>, payload: object | null): Promise<ChannelResult> {
    if (this.closed) return Promise.resolve({ status: null, reason: "closed", apnsId: null, channelId: null });
    let authorization: string;
    try {
      authorization = `bearer ${this.token()}`;
    } catch {
      return Promise.resolve({ status: null, reason: "key unreadable", apnsId: null, channelId: null });
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (result: ChannelResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (result.reason === "ExpiredProviderToken" || result.reason === "InvalidProviderToken") this.forgetToken();
        resolve(result);
      };
      const timer = setTimeout(() => {
        finish({ status: null, reason: "timeout", apnsId: null, channelId: null });
        try {
          stream?.close(constants.NGHTTP2_CANCEL);
        } catch {}
      }, this.timeoutMs);
      timer.unref?.();
      let stream: ReturnType<ClientHttp2Session["request"]> | null = null;
      try {
        const session = this.session(origin);
        stream = session.request({ ...headers, authorization }, { endStream: payload === null });
        let status: number | null = null;
        let apnsId: string | null = null;
        let channelId: string | null = null;
        const chunks: Buffer[] = [];
        stream.on("response", (responseHeaders) => {
          status = Number(responseHeaders[":status"] ?? 0) || null;
          const id = responseHeaders["apns-id"] ?? responseHeaders["apns-request-id"];
          apnsId = typeof id === "string" ? id : null;
          const channel = responseHeaders["apns-channel-id"];
          channelId = typeof channel === "string" && channel ? channel : null;
        });
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => {
          let reason: string | null = null;
          const text = Buffer.concat(chunks).toString("utf8");
          if (text) {
            try {
              const parsed = JSON.parse(text) as { reason?: unknown };
              if (typeof parsed.reason === "string") reason = parsed.reason;
            } catch {
              reason = text.slice(0, 100);
            }
          }
          finish({ status, reason, apnsId, channelId });
        });
        stream.on("error", (error: Error) => finish({ status: null, reason: error.message.slice(0, 200), apnsId: null, channelId: null }));
        stream.on("close", () => finish({ status, reason: status === null ? "stream closed" : null, apnsId, channelId }));
        if (payload !== null) stream.end(JSON.stringify(payload));
      } catch (error) {
        finish({ status: null, reason: (error as Error).message.slice(0, 200), apnsId: null, channelId: null });
      }
    });
  }

  close(): void {
    this.closed = true;
    for (const session of this.sessions.values()) {
      try {
        session.close();
      } catch {}
    }
    this.sessions.clear();
  }
}
