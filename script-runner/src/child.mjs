/**
 * One run in a process of its own, started by server.mjs with an empty
 * environment. It talks only to its parent over IPC: a `run` comes in,
 * `call`s go out and their `result`s come back, `done` ends it. A run that
 * breaks out of QuickJS lands here: a process that holds no secrets, can
 * reach only the app's internal network, and is killed at the deadline.
 */

import { runInSandbox } from "./sandbox.mjs";

let next = 1;
const pending = new Map();
let started = false;

function send(msg) {
  return new Promise((resolve) => process.send(msg, () => resolve()));
}

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "result") {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(typeof msg.value === "string" ? msg.value : "null");
    else p.reject(new Error(typeof msg.error === "string" ? msg.error : "the tool failed"));
    return;
  }
  if (msg.type !== "run" || started) return;
  started = true;
  const out = await runInSandbox(msg.code, {
    tools: msg.tools,
    limits: msg.limits,
    call: (tool, args) => new Promise((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      process.send({ type: "call", id, tool, args });
    }),
  });
  await send({ type: "done", ...out });
  process.exit(0);
});
