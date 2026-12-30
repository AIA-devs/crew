import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export async function testBoard() {
  let saved = "Seed";
  let reads = 0;
  let clicks = 0;
  let clickAt = 0;
  let blocked = 0;
  const trap = createServer((_req, res) => { blocked++; res.end("should never be reached"); });
  await new Promise<void>((ready) => trap.listen(0, "127.0.0.1", ready));
  const other = `http://127.0.0.1:${(trap.address() as AddressInfo).port}/`;
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    if (req.url === "/value") {
      if (req.method === "POST") {
        let data = "";
        for await (const chunk of req) data += chunk;
        const body = JSON.parse(data);
        if (body.trusted) clicks++;
        clickAt = body.at;
        saved = body.text;
      } else reads++;
      res.end(saved);
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: other });
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:100px;font:32px sans-serif;background:#f2f5f8;color:#101626}
      input,button{padding:10px;font:24px sans-serif}
      output{display:block;margin:40px 0}
      body.saved{background:#10a070;color:white}
      body.persisted{background:#315fc2;color:white}
      </style>
      <h1>Project</h1>
      <label>Name <input type="text"></label> <button>Save</button>
      <output></output><input type="password" aria-label="Secret">
      <script>
      const field=document.querySelector('input'),result=document.querySelector('output');
      function paint(value){result.textContent=value;document.body.classList.toggle('saved',value!=='Seed')}
      fetch('/value').then(r=>r.text()).then(value=>{
        paint(value);
        if(value!=='Seed')document.body.className='persisted';
      });
      document.querySelector('button').onclick=async e=>{
        const body=JSON.stringify({text:field.value,trusted:e.isTrusted,at:Date.now()});
        paint(await (await fetch('/value',{method:'POST',body})).text())
      };
      fetch('${other}').catch(()=>{});fetch('/redirect').catch(()=>{});
      </script>`);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    state: () => ({ saved, reads, clicks, clickAt, blocked }),
    close() {
      for (const listener of [server, trap]) {
        listener.close();
        listener.closeAllConnections();
      }
    },
  };
}
