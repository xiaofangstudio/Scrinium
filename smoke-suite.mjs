import WebSocket from "ws";
import fs from "node:fs";
const jobs = [
  { port: 9481, name: "Penna", word: "新建文档" },
  { port: 9482, name: "Soroban", word: "新建空白表格" },
  { port: 9483, name: "Lanterna", word: "新建演示" },
];
for (const job of jobs) {
  const list = await (await fetch(`http://127.0.0.1:${job.port}/json/list`)).json();
  const page = list.find((i) => i.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.on("open", r));
  let seq = 0; const pending = new Map();
  ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await sleep(500);
  const clicked = await ev(`(() => { const b=[...document.querySelectorAll("button")].find(x=>x.textContent.includes(${JSON.stringify(job.word)})); if(!b) return false; b.click(); return true; })()`);
  await sleep(3000);
  const state = await ev(`({ title: document.title, url: location.hash, textLen: (document.body.innerText||"").length, canvas: document.querySelectorAll("canvas").length, editable: document.querySelectorAll("[contenteditable=true], textarea").length, overflowX: document.documentElement.scrollWidth > window.innerWidth + 2, head: (document.body.innerText||"").slice(0,60).replace(/\\s+/g," ") })`);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(`D:/20533/deskbox/fangwork/Papyra/Review-suite/${job.name}-edit.png`, Buffer.from(shot.result.data, "base64"));
  console.log(JSON.stringify({ app: job.name, clicked, state }));
  ws.close();
}
process.exit(0);
