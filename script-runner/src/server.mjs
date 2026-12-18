/**
 * The runner's side of the wire: newline-delimited JSON over TCP, one
 * connection per run, opened by the app. The app sends `run`; the runner
 * forwards the program's `call`s and the app answers each with a `result`;
 * the runner ends with `done`. The runner never opens a connection itself
 * and holds nothing to authenticate with: it can only ask the app, on a run
 * the app started, for what the app's own checks allow.
 *
 * Every run gets a fresh child process (child.mjs) with an empty
 * environment and a heap limit, killed at the deadline or when the app
 * hangs up.
 */

import net from "node:net";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { effectiveLimits, CEILING } from "./limits.mjs";

const CHILD = fileURLToPath(new URL("./child.mjs", import.meta.url));
/** Grace after the run's own deadline before the child is killed from outside. */
const KILL_GRACE_MS = 3000;

/** Reads newline-delimited JSON; a line over `max` bytes ends the connection. */
function lines(socket, max, onMessage, onTooLong) {
  let buf = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      onMessage(msg);
    }
    if (Buffer.byteLength(buf) > max) {
      buf = "";
      onTooLong();
    }
  });
}

export function startServer({ port = 7070, host = "0.0.0.0", maxRuns = 4, heapMb = 160 } = {}) {
  let running = 0;
  const server = net.createServer((socket) => {
    let child = null;
    let finished = false;
    let killTimer;
    const write = (msg) => { if (!socket.destroyed) socket.write(`${JSON.stringify(msg)}\n`); };
    const end = (msg) => {
      if (finished) return;
      finished = true;
      clearTimeout(killTimer);
      if (child) { running--; child.kill("SIGKILL"); child = null; }
      write(msg);
      socket.end();
    };
    socket.on("error", () => {});
    socket.on("close", () => {
      // The app hung up (cancelled turn, its own deadline): the run dies with it.
      if (child) { running--; child.kill("SIGKILL"); child = null; }
      finished = true;
      clearTimeout(killTimer);
    });
    lines(socket, CEILING.maxLineBytes, (msg) => {
      if (finished) return;
      if (msg?.type === "run" && !child) {
        if (running >= maxRuns) return end({ type: "done", ok: false, error: "the script runner is busy; try again in a moment", logs: [], calls: 0 });
        const limits = effectiveLimits(msg.limits);
        running++;
        child = fork(CHILD, [], {
          env: {},
          execArgv: [`--max-old-space-size=${heapMb}`, "--disallow-code-generation-from-strings"],
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          serialization: "json",
        });
        child.on("message", (m) => {
          if (m?.type === "call") write({ type: "call", id: m.id, tool: String(m.tool), args: String(m.args) });
          else if (m?.type === "done") end({ type: "done", ok: !!m.ok, value: m.value, error: m.error, line: m.line, logs: m.logs ?? [], calls: m.calls ?? 0 });
        });
        child.on("exit", (code, signal) => {
          if (!finished) end({ type: "done", ok: false, error: signal ? "the program was stopped (memory or time limit)" : `the program ended unexpectedly (${code})`, logs: [], calls: 0 });
        });
        killTimer = setTimeout(() => end({ type: "done", ok: false, error: `the program ran longer than ${Math.round(limits.wallMs / 1000)} s`, logs: [], calls: 0 }), limits.wallMs + KILL_GRACE_MS);
        child.send({ type: "run", code: String(msg.code ?? ""), tools: Array.isArray(msg.tools) ? msg.tools.map(String) : [], limits });
        return;
      }
      if (msg?.type === "result" && child) {
        child.send({ type: "result", id: Number(msg.id), ok: !!msg.ok, value: typeof msg.value === "string" ? msg.value : undefined, error: typeof msg.error === "string" ? msg.error : undefined });
      }
    }, () => end({ type: "done", ok: false, error: "a message to the runner was too long", logs: [], calls: 0 }));
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve(server));
  });
}
