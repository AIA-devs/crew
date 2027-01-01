import * as audio from "./audio/index.ts";
import { client } from "./client.ts";
import { currentServer } from "./environments.ts";
import { toast } from "./toast.ts";
import { ARRIVAL_TIMEOUT_MS, arrivalStart, chatHash, parseCallRoute, type CallRoute, type Server } from "./transfer.ts";

const AUDIO_CHECK_MS = 400;
const TAP_WAIT_MS = 30_000;
const HEALTH_WAIT_MS = 3000;

export type ArrivalHost = {
  idle(): boolean;
  servers(): Server[] | null;
  start(agentId: string, ticket: string): void;
  showTap(agentId: string): void;
  dropTap(): void;
  serverKnown(name: string | null): void;
};

export function serverAnswers(url: string): Promise<boolean> {
  return fetch(url, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(HEALTH_WAIT_MS) }).then(
    () => true,
    () => false
  );
}

type Pending = CallRoute & { checking: boolean; trusted: boolean };

export class Arrival {
  private host: ArrivalHost;
  private route: Pending | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private name: string | null = null;
  private tap: { ticket: string; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(host: ArrivalHost) {
    this.host = host;
  }

  server(): string | null {
    return this.name;
  }

  didNotReach(): string {
    return `The call did not reach ${this.name ?? window.location.host}`;
  }

  take(trusted: boolean): void {
    const route = parseCallRoute(window.location.hash);
    if (!route) return;
    history.replaceState(history.state, "", chatHash(route.agentId));
    this.route = { ...route, checking: false, trusted };
    void currentServer().then((name) => {
      this.name = name;
      this.host.serverKnown(name);
    });
    this.clearTimer();
    this.timer = setTimeout(() => this.miss(), ARRIVAL_TIMEOUT_MS);
    this.tryNow();
  }

  tryNow(): void {
    const a = this.route;
    if (!a || a.checking || !this.host.idle()) return;
    const state = client.getState();
    const servers = this.host.servers();
    if (!state.ready || servers === null) return;
    if (!state.agents.some((x) => x.id === a.agentId)) {
      this.miss();
      return;
    }
    if (!a.trusted && arrivalStart(document.referrer, servers) === "tap") {
      this.holdForTap(a.agentId, a.ticket);
      return;
    }
    this.route = { ...a, checking: true };
    void audio.audioRunning(AUDIO_CHECK_MS).then((running) => {
      if (this.route?.ticket !== a.ticket || !this.host.idle()) return;
      if (!running) {
        this.holdForTap(a.agentId, a.ticket);
        return;
      }
      this.end();
      this.host.start(a.agentId, a.ticket);
    });
  }

  tapped(): string | null {
    const tap = this.tap;
    if (!tap) return null;
    clearTimeout(tap.timer);
    this.tap = null;
    return tap.ticket;
  }

  end(): void {
    this.route = null;
    this.clearTimer();
    if (this.tap) clearTimeout(this.tap.timer);
    this.tap = null;
  }

  private holdForTap(agentId: string, ticket: string): void {
    this.end();
    const timer = setTimeout(() => {
      if (this.tap?.ticket !== ticket) return;
      this.tap = null;
      this.host.dropTap();
      toast(this.didNotReach(), 6000);
    }, TAP_WAIT_MS);
    this.tap = { ticket, timer };
    this.host.showTap(agentId);
  }

  private miss(): void {
    if (!this.route) return;
    this.end();
    toast(this.didNotReach(), 6000);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
