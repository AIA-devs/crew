import { WebSocket } from "ws";

export class PresentationStream {
  private readonly delayed = new Map<string, NodeJS.Timeout>();

  clear(key: string) {
    clearTimeout(this.delayed.get(key));
    this.delayed.delete(key);
  }

  send(key: string, socket: WebSocket, frame: object, valid: () => boolean, wrap: (frame: object) => object = value => value): boolean {
    if ("t" in frame && frame.t === "call.demo") {
      if (socket.readyState !== WebSocket.OPEN || !valid()) return false;
      const data = "data" in frame ? frame.data as Record<string, unknown> : undefined;
      if (socket.bufferedAmount > 6 * 1024 * 1024 && data?.op === "response") {
        const { n, token, epoch } = data;
        frame = { ...frame, data: { op: "denied", n, token, epoch } };
      }
      socket.send(JSON.stringify(wrap(frame)));
      return true;
    }
    this.clear(key);
    if (socket.readyState !== WebSocket.OPEN || !valid()) return false;
    if ("demo" in frame && !(frame.demo as { local?: boolean })?.local && "event" in frame && frame.event === "update" && socket.bufferedAmount > 192 * 1024) {
      const job = setTimeout(() => this.send(key, socket, frame, valid, wrap), 60);
      job.unref();
      this.delayed.set(key, job);
      return true;
    }
    socket.send(JSON.stringify(wrap(frame)));
    return true;
  }
}
