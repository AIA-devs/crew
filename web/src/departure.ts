import { serverAnswers } from "./arrival.ts";
import { client } from "./client.ts";
import { sameDocument, type RemoteMove } from "./transfer.ts";

const LEAVE_WAIT_MS = 3000;
const LEAVE_POLL_MS = 100;
const PASS_WAIT_MS = 2000;

export type DepartureHost = {
  still(): boolean;
  playing(): boolean;
  passOn(): string | null;
  stay(hash: string): void;
  miss(server: string): void;
};

function unacked(ids: string[]): boolean {
  return client.getState().outbox.some((o) => ids.includes(o.clientId) && o.ackedAt === null && !o.failed);
}

function depart(url: string, host: DepartureHost): () => void {
  const until = Date.now() + LEAVE_WAIT_MS;
  const away = !sameDocument(url, window.location.href);
  const passed: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const later = () => {
    timer = setTimeout(go, LEAVE_POLL_MS);
  };
  const go = () => {
    timer = null;
    if (!host.still()) return;
    if (host.playing() && Date.now() < until) return later();
    const id = host.passOn();
    if (id) passed.push(id);
    if (away && unacked(passed) && Date.now() < until + PASS_WAIT_MS) return later();
    if (away) window.location.assign(url);
    else host.stay(new URL(url).hash);
  };
  go();
  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
}

export function leaveFor(move: RemoteMove, host: DepartureHost): () => void {
  let stopped = false;
  let stop = () => {};
  void serverAnswers(move.health).then((ok) => {
    if (stopped || !host.still()) return;
    if (ok) stop = depart(move.url, host);
    else host.miss(move.server);
  });
  return () => {
    stopped = true;
    stop();
  };
}
