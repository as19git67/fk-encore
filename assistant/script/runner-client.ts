/**
 * The app's side of the wire to the script runner (script-runner/,
 * documentation/plans/assistent-skripte.md). The app opens one connection
 * per run and never trusts what comes back: every `call` goes through the
 * handler, which checks it as if the model had written it; the app counts
 * the calls, holds its own deadline and caps the size of every message,
 * whatever the runner says about itself.
 */

import net from "node:net";

export interface ScriptLimits {
  /** Wall time of a run, waiting for tools included: the hard end. */
  wallMs: number;
  /** Time the program itself computes, waiting for tools not counted (the runner measures it). */
  computeMs: number;
  /** Tool calls the app answers in one run; past it each call is refused. */
  maxCalls: number;
  /** One message from the runner (a call's arguments, the result). */
  maxMessageBytes: number;
}

/** The runner's own ceiling for the wall time (script-runner/src/limits.mjs). */
const MAX_WALL_MINUTES = 15;

/**
 * Wall time of a run from SCRIPT_RUNNER_MAX_MINUTES (default 10, at most
 * 15). A loop over many albums spends nearly all of it waiting for the
 * app's tools; the program's own computing stays capped by `computeMs`.
 */
export function wallMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const minutes = Number(env.SCRIPT_RUNNER_MAX_MINUTES);
  const m = Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, MAX_WALL_MINUTES) : 10;
  return Math.round(m * 60_000);
}

export const SCRIPT_LIMITS: ScriptLimits = {
  wallMs: wallMsFromEnv(),
  computeMs: 20_000,
  maxCalls: 2000,
  maxMessageBytes: 512 * 1024,
};

export type ScriptOutcome =
  | { ok: true; value: string; logs: string[]; calls: number }
  | { ok: false; error: string; line?: number; logs: string[]; calls: number };

/** Answers one call of the program: the tool's data as JSON, or throws with the message the program sees. */
export type ScriptCallHandler = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

export interface ScriptRun {
  code: string;
  /** The names `api` offers; the handler checks every call again. */
  tools: string[];
  handler: ScriptCallHandler;
  signal?: AbortSignal;
  limits?: Partial<ScriptLimits>;
}

/** Runs a script somewhere; the loop takes one of these (tests pass their own). */
export type ScriptRunner = (run: ScriptRun) => Promise<ScriptOutcome>;

const strings = (v: unknown, max: number, each: number): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, max).map((s) => s.slice(0, each)) : [];

/** "host:port" of the runner, from SCRIPT_RUNNER_ADDR; none = no scripts. */
export function runnerAddress(env: NodeJS.ProcessEnv = process.env): { host: string; port: number } | null {
  const raw = env.SCRIPT_RUNNER_ADDR?.trim();
  if (!raw) return null;
  const m = /^([A-Za-z0-9_.-]+):(\d{1,5})$/.exec(raw);
  if (!m) return null;
  return { host: m[1]!, port: Number(m[2]) };
}

/** A runner over TCP at `host:port`. */
export function tcpRunner(address: { host: string; port: number }): ScriptRunner {
  return (run) => runOverTcp(address, run);
}

/** The runner of this installation, or null when none is configured. */
export function configuredRunner(): ScriptRunner | null {
  const address = runnerAddress();
  return address ? tcpRunner(address) : null;
}

function runOverTcp(address: { host: string; port: number }, run: ScriptRun): Promise<ScriptOutcome> {
  const limits = { ...SCRIPT_LIMITS, ...run.limits };
  return new Promise((resolve) => {
    let calls = 0;
    let settled = false;
    const answered = new Set<number>();
    const socket = net.connect(address.port, address.host);
    const finish = (out: ScriptOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run.signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(out);
    };
    const fail = (error: string) => finish({ ok: false, error, logs: [], calls });
    // The app's own deadline, a little after the runner's, whatever the runner does.
    const timer = setTimeout(() => fail(`the program ran longer than ${Math.round(limits.wallMs / 1000)} s in all`), limits.wallMs + 5000);
    const onAbort = () => fail("the turn was cancelled");
    if (run.signal?.aborted) return onAbort();
    run.signal?.addEventListener("abort", onAbort, { once: true });

    const write = (msg: unknown) => { if (!socket.destroyed) socket.write(`${JSON.stringify(msg)}\n`); };
    // Calls are answered one after another, in the order they came.
    let queue = Promise.resolve();
    const answer = (id: number, tool: string, rawArgs: string) => {
      queue = queue.then(async () => {
        if (settled) return;
        if (++calls > limits.maxCalls) {
          write({ type: "result", id, ok: false, error: `more than ${limits.maxCalls} tool calls in one run` });
          return;
        }
        let args: unknown;
        try { args = JSON.parse(rawArgs); } catch { args = undefined; }
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          write({ type: "result", id, ok: false, error: `${tool}: the arguments must be one object` });
          return;
        }
        try {
          const value = await run.handler(tool, args as Record<string, unknown>);
          write({ type: "result", id, ok: true, value: JSON.stringify(value ?? null) });
        } catch (err) {
          write({ type: "result", id, ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      });
    };

    let buf = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      write({ type: "run", code: run.code, tools: run.tools, limits: { wallMs: limits.wallMs, computeMs: limits.computeMs, maxCalls: limits.maxCalls } });
    });
    socket.on("error", (err) => fail(`the script runner is not reachable (${err.message})`));
    socket.on("close", () => fail("the script runner hung up"));
    socket.on("data", (chunk: string) => {
      buf += chunk;
      if (Buffer.byteLength(buf) > limits.maxMessageBytes) return fail("a message from the script runner was too long");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(line); } catch { return fail("the script runner sent something that is not JSON"); }
        if (msg?.type === "call") {
          const id = Number(msg.id);
          // Each id once; a name the handler checks; arguments as text.
          if (!Number.isInteger(id) || answered.has(id) || typeof msg.tool !== "string" || typeof msg.args !== "string") {
            return fail("the script runner sent a malformed call");
          }
          answered.add(id);
          answer(id, msg.tool, msg.args);
        } else if (msg?.type === "done") {
          const logs = strings(msg.logs, 200, 2000);
          const runnerCalls = Math.min(calls, Number(msg.calls) || 0) || calls;
          if (msg.ok === true && typeof msg.value === "string") return finish({ ok: true, value: msg.value, logs, calls: runnerCalls });
          return finish({
            ok: false,
            error: typeof msg.error === "string" ? msg.error.slice(0, 1000) : "the program failed",
            ...(Number.isInteger(msg.line) ? { line: msg.line as number } : {}),
            logs,
            calls: runnerCalls,
          });
        } else {
          return fail("the script runner sent an unknown message");
        }
      }
    });
  });
}
