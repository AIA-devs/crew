import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { chromium, webkit } from "@playwright/test";
import { LocalDemo } from "../server/presentation/localDemo.ts";
import { holdSlot } from "./e2e/slot.ts";
import { waitFor } from "./helpers.ts";

type Packet = Record<string, unknown>;
type Runtime = { crewDemo: { receive(data: Packet): void; freeze(): void; resume(): void; take(): void; release(): void } };
const runtime = new URL("../server/presentation/runtime.html", import.meta.url);

for (const engine of [chromium, webkit]) {
  test(`local ${engine.name()} app uses its DOM, revokes old actions and keeps caller edits private`,
    { skip: engine === webkit && !existsSync(engine.executablePath()) ? "WebKit is not installed" : false }, async t => {
      await holdSlot(20 * 60_000);
      const requests: string[] = [];
      const writes: string[] = [];
      let loads = 0;
      let hold = false;
      let release: (() => void) | undefined;
      let poll = 0;
      const app = createServer(async (req, res) => {
        requests.push(req.url!);
        if (req.url === "/poll") {
          if (++poll === 1) return;
          return res.writeHead(204).end();
        }
        if (req.url === "/save" || req.url === "/form") {
          let text = "";
          for await (const chunk of req) text += chunk;
          writes.push(text);
          if (req.url === "/form") return res.writeHead(303, {location:"/"}).end();
          return res.writeHead(204).end();
        }
        if (req.url?.endsWith(".js")) {
          res.writeHead(200, {"content-type": "text/javascript"});
          if (req.url === "/a.js") return res.end('import {b} from "./b.js"; export const a=()=>b(); export const name="Loop"');
          if (req.url === "/b.js") return res.end('import {name} from "./a.js"; export function b(){return name+" complete"}');
          return res.end('window.parts=(window.parts||0)+1;');
        }
        if (req.url !== "/") return res.writeHead(404).end();
        if (hold) await new Promise<void>(resolve => { release = resolve; });
        res.writeHead(200, {"content-type":"text/html","set-cookie":"sample=should-not-be-copied"});
        res.end(`<!doctype html><meta charset="utf-8"><h1>Page ${++loads}</h1>
          <label>Note <input id="note"></label><button id="save">Save</button>
          <input type="password" aria-label="Password"><h2 id="echo"></h2>
          <span id="poll"></span><span id="module"></span>
          <label>Destination</label><output></output><article>Harbor walk</article>
          <form action="/form" method="post"><input name="trip" aria-label="Trip" value="Park"><button>Send form</button></form>
          <form action="/form" method="post"><input name="start" aria-label="Depart"><input name="end" aria-label="Arrive"></form>
          <form action="/form" method="post" onsubmit="event.preventDefault();this.submit()">
            <input name="tour" value="Bus"><button>Confirm tour</button>
          </form>
          ${Array.from({ length: loads === 1 ? 25 : 1 }, (_,i) => '<script src="/p' + i + '.js"></script>').join("")}
          <script type="module">import {a} from "./a.js"; document.querySelector('#module').textContent=a()+" "+window.parts;</script>
          <script>
            history.replaceState(null, "", "/");
            const field=document.querySelector('#note');
            const echo=document.querySelector('#echo');
            document.querySelector('#save').onclick=async () => {
              const result=await fetch('/save',{method:'POST',body:field.value});
              echo.textContent='Stored '+field.value;
              document.querySelector("output").textContent=field.value;
              document.querySelector('h1').textContent='Saved '+result.status;
            };
            for(const type of ['paste','drop']) field.addEventListener(type, event=>{
              event.preventDefault();
              echo.textContent=(event.clipboardData||event.dataTransfer).getData('text/plain');
            });
            window.startPoll=()=>fetch('/poll').then(r=>document.querySelector('#poll').textContent='Read '+r.status);
            fetch('/login').catch(()=>{});
            fetch('https://outside.invalid/').catch(()=>{});
            field.focus();
            window.anim=field.animate([{opacity:.95},{opacity:1}],{duration:900,iterations:Infinity});
          </script>`);
      });
      app.listen(0,"127.0.0.1");
      await once(app, "listening");
      t.after(() => { release?.(); app.close(); app.closeAllConnections(); });
      const browser = await engine.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: {width:390,height:720}, hasTouch:true });
      const external: string[] = [];
      page.on("request", r => { if (/^https?:/.test(r.url())) external.push(r.url()); });
      const packets: Packet[] = [];
      let queue = Promise.resolve();
      const deliver = (data: Packet) => {
        packets.push(data);
        queue = queue.then(() => page.evaluate(packet => (window as unknown as Runtime).crewDemo.receive(packet), data));
        return true;
      };
      const demo = new LocalDemo("http://127.0.0.1:" + (app.address() as AddressInfo).port, () => {}, deliver, () => true);
      t.after(() => demo.close());
      let ignoreTake = false;
      const incoming: Packet[] = [];
      await page.exposeBinding("postDemo", ({frame}, data: Packet) => {
        assert.equal(frame, page.mainFrame());
        incoming.push(data);
        if (ignoreTake && data.op === "take") return;
        demo.control({...data,epoch:demo.state.epoch});
      });
      await page.addInitScript(() => {
        const scope = window as unknown as {postDemo(data: unknown): void};
        if (parent === window) Object.defineProperty(window,"webkit",{value:{messageHandlers:{crewDemo:{postMessage:scope.postDemo}}}});
      });
      const host = (action: "freeze" | "resume" | "take" | "release") => page.evaluate(action => (window as unknown as Runtime).crewDemo[action](),action);
      const act = (op:string,target?:string,value?:string) => demo.act({op,target,value},()=>true,()=>{});
      const handBack = async () => {
        const before = demo.state.epoch;
        await host("release");
        await waitFor(() => !demo.state.caller && demo.state.epoch > before);
        await queue;
      };
      await Promise.all([demo.open(),page.goto(runtime.href)]);
      const inside = page.frameLocator("iframe");
      const note = inside.getByRole("textbox",{name:"Note"});
      const save = inside.getByRole("button",{name:"Save"});
      await inside.getByText("Loop complete 25").waitFor({timeout:5000});
      assert.equal(await note.evaluate(()=>window.origin),"null");
      assert.equal(demo.state.caller,false);
      await inside.locator('input[type="password"]').tap();
      assert.equal(await inside.locator('input[type="password"]').evaluate(el => el === document.activeElement),false);
      await waitFor(()=>demo.state.caller);
      await handBack();
      await act("fill","Note","Blue");
      assert.equal(await note.inputValue(),"Blue");
      await assert.rejects(act("fill","Password","blocked"), {status:409});
      await note.tap();
      await waitFor(()=>demo.state.caller);
      await note.fill("Caller text");
      await save.tap();
      await inside.getByText("Saved 204").waitFor();
      assert.deepEqual(writes,["Caller text"]);
      const observed = await act("inspect");
      assert.match(observed, /Destination.*Result displayed \(value hidden\).*Harbor walk/);
      assert.doesNotMatch(observed, /Caller text/);
      await note.fill("42");
      await save.tap();
      await inside.getByText("Stored 42").waitFor();
      await note.fill("427");
      assert.doesNotMatch(await act("inspect"), /42/);
      await note.fill("58");
      await note.fill("589");
      await note.evaluate(() => { document.querySelector("#echo")!.textContent = "Stored 58"; });
      assert.doesNotMatch(await act("inspect"), /58/);
      await note.fill("Caller text");
      for (const type of ["drop","paste"]) {
        await note.evaluate((el,key)=>{
          const event=new Event(key,{bubbles:true,cancelable:true});
          Object.defineProperty(event,key==="drop"?"dataTransfer":"clipboardData",{value:{getData:()=> "Confidential"}});
          el.dispatchEvent(event);
        },type);
        await inside.getByText("Confidential").waitFor();
        assert.doesNotMatch(await act("inspect"), /Confidential|Caller text/);
      }
      await handBack();
      const navigateDuringPreview = (method: "pushState" | "replaceState") => note.evaluate((_, method) => {
        const observer = new MutationObserver(() => {
          if (!document.querySelector('body > span[aria-hidden="true"]')) return;
          observer.disconnect();
          history[method](null, "", "/" + method);
          document.body.dataset.moved = method;
        });
        observer.observe(document.body, { childList: true });
      }, method);
      await navigateDuringPreview("pushState");
      await assert.rejects(act("click","Save"),{status:409});
      assert.equal(await inside.locator("body").getAttribute("data-moved"),"pushState");
      assert.deepEqual(writes,["Caller text","42"]);
      await navigateDuringPreview("replaceState");
      await assert.rejects(act("fill","Note","stale"),{status:409});
      assert.equal(await inside.locator("body").getAttribute("data-moved"),"replaceState");
      assert.equal(await note.inputValue(),"Caller text");
      ignoreTake = true;
      const takes = incoming.filter(p=>p.op==="take").length;
      await host("take");
      await waitFor(()=>incoming.filter(p=>p.op==="take").length > takes);
      await note.evaluate(()=> { void (window as unknown as {startPoll():void}).startPoll(); });
      await waitFor(()=>poll === 1);
      await host("freeze");
      demo.pause(true,true);
      assert.equal(await note.evaluate(()=> (window as any).anim.playState),"paused");
      ignoreTake = false;
      demo.pause(false,true);
      await host("resume");
      await inside.getByText("Read 204").waitFor({timeout:10000});
      assert.ok(incoming.filter(p=>p.op==="edited").length >= 2);
      assert.equal(await note.evaluate(()=> (window as any).anim.playState),"running");
      assert.equal(await note.inputValue(),"Caller text");
      await act("fill","Note","After resume");
      await note.evaluate(()=>history.replaceState(null,"","/"));
      await act("inspect");
      await act("reload");
      assert.match(await act("inspect"),/Page 2/);
      hold=true;
      const slow = assert.rejects(act("reload"), {status:409});
      const done = await waitFor(()=>release);
      await note.tap();
      await note.fill("Still here");
      await slow;
      done();
      await waitFor(()=>loads===3);
      await page.waitForTimeout(300);
      assert.equal(await note.inputValue(),"Still here");
      await handBack();
      release = undefined;
      const token = packets.findLast(packet => packet.op === "bind")!.token;
      const control = (op: string) => page.evaluate(packet => (window as unknown as Runtime).crewDemo.receive(packet),
        {op,n:9002,action:"reload",token,epoch:demo.state.epoch});
      await control("run");
      const resume = await waitFor<() => void>(()=>release);
      await control("cancel");
      resume();
      await waitFor(()=>loads===4);
      await page.waitForTimeout(300);
      assert.equal(await note.inputValue(),"Still here");
      release = undefined;
      const obsolete = assert.rejects(act("reload"), {status:409});
      const next = await waitFor<() => void>(()=>release);
      await note.evaluate(()=>history.pushState(null,"","/different"));
      await obsolete;
      next();
      await waitFor(()=>loads===5);
      await page.waitForTimeout(300);
      assert.equal(await note.inputValue(),"Still here");
      assert.equal(requests.includes("/login"),false);
      hold = false;
      await act("click","Send form");
      assert.match(await act("inspect"), /Page 6/);
      await inside.getByRole("textbox",{name:"Trip"}).fill("Bay");
      await inside.getByRole("button",{name:"Send form"}).tap();
      await inside.getByText("Page 7").waitFor({timeout:5000});
      await inside.getByRole("textbox",{name:"Depart"}).press("Enter");
      await inside.getByRole("button",{name:"Confirm tour"}).tap();
      await inside.getByText("Page 8").waitFor({timeout:5000});
      assert.deepEqual(external,[]);
      assert.deepEqual(writes,["Caller text","42","trip=Park","trip=Bay","tour=Bus"]);
    });

  test(`local ${engine.name()} holds autosave until handback and distinguishes safe controls from typed echoes`,
    { skip: engine === webkit && !existsSync(engine.executablePath()) ? "WebKit is not installed" : false }, async t => {
      await holdSlot(20 * 60_000);
      const writes: string[] = [];
      const app = createServer(async (req, res) => {
        if (req.url === "/save") {
          let text = "";
          for await (const chunk of req) text += chunk;
          writes.push(text);
          return res.writeHead(204).end();
        }
        res.writeHead(200, {"content-type":"text/html"});
        if (req.url === "/masked") return res.end("<h1>Finished</h1>");
        if (req.url === "/details") return res.end(`<h1>Overview</h1><h2>Stored Ada</h2>
          <button type="button">Ada</button><script>document.querySelector('button').onclick=()=>location.assign('/masked')</script>`);
        res.end(`<!doctype html>
          <label>Name <input></label><button>Save</button><a href="/details">Details</a>
          <button id="echo">Empty</button><h2></h2><output></output>
          <script>
            const nameField = document.querySelector("input");
            const result = document.querySelector("output");
            let save, controller;
            nameField.oninput = () => {
              const text = nameField.value;
              document.querySelector("#echo").textContent = text;
              document.querySelector("h2").textContent = "Stored " + text;
              save = () => {
                controller = new AbortController();
                result.textContent = "Saving";
                fetch("/save", {method:"POST",body:text,signal:controller.signal}).then(
                  response => result.textContent = "Sent " + response.status,
                  error => result.textContent = error.name === "AbortError" ? "Aborted" : "Discarded");
              };
            };
            nameField.addEventListener("flush", () => save());
            nameField.addEventListener("abort-save", () => controller.abort());
          </script>`);
      });
      app.listen(0,"127.0.0.1");
      await once(app,"listening");
      t.after(() => { app.close(); app.closeAllConnections(); });
      const browser = await engine.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: {width:390,height:720}, hasTouch:true });
      let viewerEpoch = 1;
      let ack: Packet | undefined;
      const outgoing: Packet[] = [];
      let queue = Promise.resolve();
      const receive = (packet: Packet) => page.evaluate(p => (window as unknown as Runtime).crewDemo.receive(p), packet);
      const deliver = (packet: Packet) => {
        queue = queue.then(() => {
          viewerEpoch = Number(packet.epoch);
          return receive(packet);
        });
      };
      const demo = new LocalDemo("http://127.0.0.1:" + (app.address() as AddressInfo).port, () => {}, data => {
        if (data.op === "state" && data.caller === false) ack = data;
        else deliver(data);
        return true;
      }, () => true);
      t.after(() => demo.close());
      await page.exposeBinding("postDemo", ({frame}, data: Packet) => {
        assert.equal(frame,page.mainFrame());
        outgoing.push(data);
        demo.control({...data,epoch:viewerEpoch});
      });
      await page.addInitScript(() => {
        if (parent !== window) return;
        const scope = window as unknown as Runtime & {postDemo(data: unknown): void; saves: number; canceled: number; revoke: boolean; hold: boolean; forward(): void};
        scope.saves = 0;
        scope.canceled = 0;
        Object.defineProperty(window,"webkit",{value:{messageHandlers:{crewDemo:{postMessage:scope.postDemo}}}});
        addEventListener("message", event => {
          if (event.data?.boot) event.ports[0].addEventListener("message", message => {
            if (message.data?.op === "abort") message.stopImmediatePropagation();
            if (message.data?.op === "confirm" && !message.data.pending) scope.canceled++;
            if (message.data?.op === "fetch" && message.data.request.path === "/save") {
              if (scope.hold) {
                message.stopImmediatePropagation();
                scope.forward = () => {
                  scope.hold = false;
                  event.ports[0].dispatchEvent(new MessageEvent("message",{data:message.data}));
                };
              }
              scope.saves++;
              if (scope.revoke) scope.crewDemo.freeze();
            }
          });
        });
      });
      const host = (action: "freeze" | "resume" | "release") => page.evaluate(a => (window as unknown as Runtime).crewDemo[a](),action);
      const inspect = async () => JSON.parse((await demo.act({op:"inspect"},()=>true,()=>{})).split("instructions): ")[1]);
      await Promise.all([demo.open(),page.goto(runtime.href)]);
      const inside = page.frameLocator("iframe");
      const field = inside.getByRole("textbox",{name:"Name"});
      const posts = () => outgoing.filter(p => p.op === "request" && (p.request as Packet).method === "POST");
      const flushDuringRelease = async (count: number) => {
        ack = undefined;
        const before = posts().length;
        await waitFor(()=>demo.state.caller);
        await host("release");
        const reply = await waitFor<Packet>(()=>ack);
        assert.equal(viewerEpoch + 1, demo.state.epoch);
        await field.dispatchEvent("flush");
        await page.waitForFunction(count => (window as unknown as {saves:number}).saves === count, count);
        assert.equal(posts().length,before);
        return reply;
      };
      const reconnect = async () => {
        demo.pause(true,true);
        demo.pause(false,true);
        viewerEpoch = demo.state.epoch;
        await host("resume");
        await inside.getByText("Discarded").waitFor({timeout:8000});
      };
      await field.tap();
      await field.pressSequentially("Ada");
      const view = await inspect();
      assert.equal(view.lastCallerClick,"Name");
      assert.deepEqual(view.visible,["Name","Save","Details"]);
      const confirmed = await flushDuringRelease(1);
      await receive({...confirmed,token:"stale"});
      await receive({...confirmed,epoch:viewerEpoch});
      assert.equal(posts().length,0);
      deliver(confirmed);
      await queue;
      await receive(confirmed);
      await inside.getByText("Sent 204").waitFor();
      assert.equal(posts().length,1);
      assert.deepEqual(writes,["Ada"]);
      await inside.locator("#echo").tap();
      await waitFor(()=>demo.state.caller);
      assert.equal((await inspect()).lastCallerClick,undefined);
      await field.fill("Canceled");
      const canceled = await flushDuringRelease(2);
      await field.dispatchEvent("abort-save");
      deliver(canceled);
      await queue;
      await page.waitForFunction(()=> (window as unknown as {canceled:number}).canceled === 1);
      await inside.getByText("Aborted").waitFor();
      assert.equal(posts().length,1);
      await field.tap();
      await field.fill("Queued");
      await page.evaluate(()=> { (window as unknown as {hold:boolean}).hold = true; });
      const late = await flushDuringRelease(3);
      await field.dispatchEvent("abort-save");
      await inside.getByText("Aborted").waitFor();
      deliver(late);
      await queue;
      await page.evaluate(()=> (window as unknown as {forward():void}).forward());
      await page.waitForFunction(()=> (window as unknown as {canceled:number}).canceled === 2);
      assert.equal(posts().length,1);
      await field.tap();
      await field.fill("Revoked");
      const revoked = await flushDuringRelease(5);
      await host("freeze");
      await reconnect();
      await receive(revoked);
      await page.evaluate(()=> { (window as unknown as {revoke:boolean}).revoke = true; });
      await field.dispatchEvent("flush");
      await page.waitForFunction(()=> (window as unknown as {saves:number}).saves === 6);
      await reconnect();
      await page.evaluate(() => {
        const scope = window as unknown as { revoke: boolean; hold: boolean };
        scope.revoke = false;
        scope.hold = true;
      });
      await field.tap();
      await waitFor(() => demo.state.caller);
      ack = undefined;
      await host("release");
      await waitFor(() => ack);
      await field.evaluate(el => {
        const save = (body: string) => fetch("/save", { method:"POST", body }).then(r => r.status, () => 0);
        const first = save("Late message");
        const read = Request.prototype.text;
        let unblock!: () => void;
        const gate = new Promise<void>(resolve => { unblock = resolve; });
        Request.prototype.text = async function() {
          Request.prototype.text = read;
          await gate;
          return read.call(this);
        };
        const second = save("Late body");
        el.addEventListener("unblock", () => unblock(), { once:true });
        void Promise.all([first,second]).then(status => el.setAttribute("data-writes", status.join(",")));
      });
      await page.waitForFunction(() => (window as unknown as { saves:number }).saves === 7);
      const loaded = () => outgoing.filter(p => p.op === "loaded").length;
      const before = loaded();
      await host("freeze");
      await reconnect();
      await waitFor(() => loaded() > before);
      await inside.locator("html:not([inert])").waitFor({state:"attached"});
      await page.evaluate(() => (window as unknown as { forward():void }).forward());
      await field.dispatchEvent("unblock");
      await inside.locator("[data-writes]").waitFor({timeout:8000});
      assert.equal(await field.getAttribute("data-writes"),"0,0");
      assert.deepEqual(writes,["Ada"]);
      const status = await field.evaluate(async () => (await fetch("/save", { method:"POST", body:"Fresh" })).status);
      assert.equal(status,204);
      await field.tap();
      await field.fill("");
      await field.pressSequentially("Ada");
      await inside.getByRole("link",{name:"Details"}).tap();
      await inside.getByText("Overview").waitFor();
      await waitFor(()=>demo.context().includes("Overview"));
      const details = await inspect();
      assert.equal(details.lastCallerClick,"Details");
      assert.deepEqual(details.visible,["Overview"]);
      await inside.getByRole("button",{name:"Ada"}).tap();
      await inside.getByText("Finished").waitFor();
      await waitFor(()=>demo.context().includes("Finished"));
      assert.equal((await inspect()).lastCallerClick,undefined);
      assert.equal(posts().length,2);
      assert.deepEqual(writes,["Ada","Fresh"]);
    });
}
