import type { Config } from "../config.ts";
import { readLimited } from "../directory.ts";
import { UserError } from "../errors.ts";
import { PEER_HEADER, type PeerChecker } from "../peerKey.ts";
import { VisualLibrary } from "./library.ts";

export const VISUAL_PATH = "/api/visuals";

export class Catalog {
  readonly local: VisualLibrary;
  private readonly config: Config;
  private readonly peer: PeerChecker | null;
  private readonly fetcher: typeof fetch;
  private readonly pending = new Map<string, Promise<string>>();

  constructor(config: Config, peer: PeerChecker | null, fetcher = fetch) {
    this.config = config;
    this.peer = peer;
    this.fetcher = fetcher;
    this.local = new VisualLibrary(config.home);
  }

  pull(name: unknown): Promise<string> {
    const server = this.config.environments.find((entry) => entry.name === name);
    if (!server || !this.peer || !this.config.environmentName || server.name === this.config.environmentName) throw new UserError("Choose a configured, authenticated peer.", 403);
    const existing = this.pending.get(server.name);
    if (existing) return existing;
    const run = this.importFrom(server, this.peer).finally(() => this.pending.delete(server.name));
    this.pending.set(server.name, run);
    return run;
  }

  private async importFrom(server: { name: string; url: string }, peer: PeerChecker): Promise<string> {
    try {
      const signature = peer.sign("GET", VISUAL_PATH, server.name, "");
      const response = await this.fetcher(server.url + VISUAL_PATH, {
        headers: { [PEER_HEADER]: signature },
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error();
      }
      const raw = await readLimited(response, 144 * 1024);
      if (peer.verify(response.headers.get(PEER_HEADER) ?? undefined, "RESPONSE", VISUAL_PATH, signature, raw) !== "ok") throw new Error();
      const items = JSON.parse(raw);
      if (!Array.isArray(items) || items.length > 128) throw new Error();
      return this.local.importDefinitions(items).join("\n") || "No saved visuals.";
    } catch {
      throw new UserError("Could not import verified visuals from that peer.", 502);
    }
  }
}
