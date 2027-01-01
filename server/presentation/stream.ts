import { WebSocket } from "ws";

export class PresentationStream {
  private readonly delayed = new Map<string, NodeJS.Timeout>();

  clear(key: string) {
    clearTimeout(this.delayed.get(key));
    this.delayed.delete(key);
  }

  send(key: string, socket: WebSocket, frame: object, valid: () => boolean, envelope: object = frame): boolean {
    this.clear(key);
    if (socket.readyState !== WebSocket.OPEN || !valid()) return false;
    if ("demo" in frame && "event" in frame && frame.event === "update" && socket.bufferedAmount > 192 * 1024) {
      const job = setTimeout(() => this.send(key, socket, frame, valid, envelope), 60);
      job.unref();
      this.delayed.set(key, job);
      return true;
    }
    socket.send(JSON.stringify(envelope));
    return true;
  }
}
