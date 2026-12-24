import { existsSync } from "node:fs";
import { connect, createServer } from "node:net";

const [port, target, hold, refused] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4], process.argv[5]];

createServer((client) => {
  const server = connect(target, "127.0.0.1");
  const queue = [];
  let head = Buffer.alloc(0);
  let upgraded = false;
  let sent = 0;
  let isSocket = false;
  const flush = () => {
    if (isSocket && existsSync(hold)) return;
    for (const chunk of queue.splice(0)) {
      sent += chunk.length;
      client.write(chunk);
    }
  };
  server.on("data", (chunk) => {
    if (upgraded) {
      queue.push(chunk);
      flush();
      return;
    }
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    upgraded = true;
    if (isSocket) console.log(head.subarray(0, end).toString().split("\r\n").join(" | "));
    client.write(head.subarray(0, end + 4));
    if (head.length > end + 4) queue.push(head.subarray(end + 4));
    flush();
  });
  client.on("data", (chunk) => {
    const line = chunk.toString("latin1").split("\r\n")[0];
    if (line.startsWith("GET /ws")) {
      isSocket = true;
      console.log(`${existsSync(hold) ? "opened while held" : "opened"}: ${line}`);
    }
    if (refused && line.startsWith(`GET ${refused}`)) {
      console.log(`${existsSync(hold) ? "late" : "refused"}: ${line}`);
      if (existsSync(hold)) setTimeout(() => server.write(chunk), 2500);
      else client.end("HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
      return;
    }
    server.write(chunk);
  });
  const timer = setInterval(flush, 100);
  const close = () => {
    if (client.destroyed && server.destroyed) return;
    clearInterval(timer);
    if (isSocket) console.log(`closed after ${sent} bytes`);
    client.destroy();
    server.destroy();
  };
  for (const socket of [client, server]) {
    socket.on("close", close);
    socket.on("error", close);
  }
}).listen(port, "127.0.0.1", () => console.log(`${port} to ${target}, held while ${hold} exists`));
