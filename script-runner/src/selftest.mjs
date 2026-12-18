/**
 * Start-up check of a built image: a run on a private port that calls a
 * tool, collects, logs, and a run that tries to reach the host. Exits 1 on
 * any surprise. Used by the image workflow before anything is pushed.
 */

import net from "node:net";
import { startServer } from "./server.mjs";

const server = await startServer({ port: 0, host: "127.0.0.1" });
const { port } = server.address();

function run(code) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const msg = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (msg.type === "call") {
          socket.write(`${JSON.stringify({ type: "result", id: msg.id, ok: true, value: JSON.stringify({ rows: [{ id: 1 }, { id: 2 }], ids: [1, 2], total: 2 }) })}\n`);
        } else if (msg.type === "done") {
          socket.end();
          resolve(msg);
        }
      }
    });
    socket.write(`${JSON.stringify({ type: "run", code, tools: ["list_albums"], limits: { wallMs: 10_000 } })}\n`);
  });
}

const fail = (why) => { console.error(`selftest failed: ${why}`); process.exit(1); };

const ok = await run("const r = await api.list_albums({}); log('albums', r.total); return r.ids.length;");
if (!ok.ok || ok.value !== "2" || ok.logs[0] !== "albums 2" || ok.calls !== 1) fail(JSON.stringify(ok));

const escape = await run("return [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof globalThis.__call];");
if (!escape.ok || escape.value !== JSON.stringify(["undefined", "undefined", "undefined", "undefined", "undefined"])) fail(JSON.stringify(escape));

const loop = await run("while (true) {}");
if (loop.ok) fail("an endless loop ended without error");

server.close();
console.log("selftest passed");
process.exit(0);
