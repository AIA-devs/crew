import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export async function testBoard(nameLimit = 256) {
  let saved = "Seed";
  let reads = 0;
  let clicks = 0;
  let clickAt = 0;
  let blocked = 0;
  let lastPoint = { x: 0, y: 0 };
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
        lastPoint = { x: body.x, y: body.y };
        saved = body.text;
      } else reads++;
      res.end(saved);
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: other });
      return res.end();
    }
    if (req.url === "/go") {
      res.writeHead(302, { location: "/details" });
      return res.end();
    }
    if (req.url === "/form" && req.method === "POST") {
      res.writeHead(303, { location: "/go" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/html" });
    if (req.url === "/details") {
      return res.end(`<!doctype html><meta charset="utf-8"><h1>Project details</h1>
        <button style="width:160px;height:60px" onclick="this.hidden=true; document.getElementById('late').hidden=false">Reveal</button>
        <button id="late" hidden onclick="fetch('/value',{method:'POST',body:JSON.stringify({trusted:true,text:'Interrupted'})})">Late save</button>
        <aside style="position:absolute;top:185px;left:610px;width:280px;height:120px;overflow:auto">
          <h3>Changes</h3><div style="height:220px"></div><h3>Earlier changes</h3>
        </aside>
        <h2 style="margin-top:620px">More details</h2><p style="height:600px"></p>`);
    }
    res.end(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:100px;font:32px sans-serif;background:#f2f5f8;color:#101626}
      input,button{padding:10px;font:24px sans-serif}
      h1{font-size:44px;margin:0 0 42px;line-height:58px}
      input{width:280px}
      #details{position:absolute;left:650px;top:118px}
      #sensitive{position:absolute;left:530px;top:390px}
      output{display:block;margin:40px 0}
      body.saved{background:#10a070;color:white}
      body.persisted{background:#315fc2;color:white}
      </style>
      <h1>Project</h1>
      <label>Name <input type="text" maxlength="${nameLimit}"></label> <button>Save</button>
      <a id="details" href="/go">Details</a>
      <output></output><input type="password" aria-label="Secret">
      <input id="sensitive" type="text" autocomplete="one-time-code" aria-label="Code">
      <div role="status"></div>
      <span id="hint">API key</span><input aria-labelledby="hint">
      <form method="post" action="/form"><button>Submit form</button></form>
      <button id="abbr"></button><h2 id="formatted"></h2>
      <label>Quantity<input type="number" value="4"></label>
      <label>Verification<input id="otp_code"></label>
      <label>Billing<input name="cardNumber"></label>
      <span id="alt-hint" aria-label="Passcode"><img alt="Password"></span>
      <input placeholder="External name" aria-labelledby="alt-hint">
      <div role="status" id="echo"></div>
      <div role="status" id="done" style="position:fixed;right:24px;top:24px"></div>
      <script>
      let written=0;
      const field=document.querySelector('input'),result=document.querySelector('output');
      function paint(value){result.textContent=value;document.body.classList.toggle('saved',value!=='Seed')}
      fetch('/value').then(r=>r.text()).then(value=>{
        paint(value);
        if(value!=='Seed')document.body.className='persisted';
      });
      document.querySelector('button').onclick=async e=>{
        const body=JSON.stringify({text:field.value,trusted:e.isTrusted,at:Date.now(),x:e.clientX,y:e.clientY});
        paint(await (await fetch('/value',{method:'POST',body})).text());
        document.querySelector('[role=status]').textContent='Saved '+field.value;
        document.querySelector('#abbr').textContent=field.value.slice(0,3)+'…';
        document.querySelector('#formatted').textContent=field.value.slice(-7).split('').join('-');
        document.querySelector('#done').textContent='Write complete '+(++written);
      };
      document.querySelector('[type=number]').oninput=e=>document.querySelector('#echo').textContent='Quantity changed';
      fetch('${other}').catch(()=>{});fetch('/redirect').catch(()=>{});
      </script>`);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    state: () => ({ saved, reads, clicks, clickAt, blocked, lastPoint }),
    close() {
      for (const listener of [server, trap]) {
        listener.close();
        listener.closeAllConnections();
      }
    },
  };
}
