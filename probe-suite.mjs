import WebSocket from "ws";
import fs from "node:fs";

const port = process.argv[2];
const out = process.argv[3];
const probe = process.argv[4] ?? "";

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((i) => i.type === "page");
if (!page) {
  console.log(JSON.stringify({ ok: false, reason: "no page" }));
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let seq = 0;
const pending = new Map();
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((res) => {
    const id = ++seq;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
const ev = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(2200);
const info = await ev(`({
  title: document.title,
  buttons: document.querySelectorAll("button").length,
  textLen: (document.body.innerText || "").length,
  head: (document.body.innerText || "").slice(0, 80).replace(/\\s+/g, " "),
  probe: ${JSON.stringify(probe)} ? Boolean(document.body.innerText.includes(${JSON.stringify(probe)})) : null,
  overflowX: document.documentElement.scrollWidth > window.innerWidth + 2
})`);
const shot = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(out, Buffer.from(shot.result.data, "base64"));
console.log(JSON.stringify({ ok: true, info }));
ws.close();
process.exit(0);
