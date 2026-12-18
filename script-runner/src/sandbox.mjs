/**
 * One script in QuickJS (WebAssembly). The program sees only what the
 * prelude below puts on its global object: `api.<tool>(args)`,
 * `collect(type, ids)`, `collected(type)`, `log(...)`. Everything crosses
 * the wall as a JSON string — no host object, function or prototype ever
 * reaches the program — and there is no `process`, `require`, `fetch`,
 * timer or file system inside.
 *
 * This is the first wall. The second is the process it runs in (child.mjs,
 * one per run, empty environment) and the container around it, which hold
 * nothing worth reaching (documentation/plans/assistent-skripte.md).
 */

import { getQuickJS, shouldInterruptAfterDeadline } from "quickjs-emscripten";
import { effectiveLimits } from "./limits.mjs";

const FILE = "script.js";

/** Line 1 of the wrapper; the program starts on line 2. */
const HEAD = "(async () => { const __v = await (async () => {\n";
const TAIL = "\n})(); return __v === undefined ? 'null' : JSON.stringify(__v); })()";

const PRELUDE = `
(() => {
  const names = JSON.parse(__tools);
  const call = __call;
  const send = (name, args) => call(name, JSON.stringify(args === undefined ? {} : args)).then((s) => JSON.parse(s));
  const tools = {};
  for (const n of names) tools[n] = (args) => send(n, args);
  Object.freeze(tools);
  const api = new Proxy(tools, {
    get(t, k) {
      if (typeof k !== "string" || k in t) return t[k];
      if (k === "then" || k === "toJSON") return undefined;
      throw new TypeError("api." + k + " is not a read tool here; available: " + names.join(", "));
    },
  });
  const line = (args) => args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" ");
  const logFn = __log;
  const log = (...args) => { logFn(line(args)); };
  globalThis.api = api;
  globalThis.collect = (type, ids) => send("__collect", { type, ids });
  globalThis.collected = (type) => send("__collected", { type });
  globalThis.log = log;
  globalThis.console = Object.freeze({ log, info: log, warn: log, error: log });
  delete globalThis.__call;
  delete globalThis.__log;
  delete globalThis.__tools;
})();
`;

/** The program's line of an error, from QuickJS's stack ("at <anonymous> (script.js:5:7)"). */
function lineOf(stack) {
  const m = new RegExp(`${FILE.replace(".", "\\.")}:(\\d+)`).exec(String(stack ?? ""));
  if (!m) return undefined;
  const line = Number(m[1]) - 1;
  return line >= 1 ? line : undefined;
}

function errorOf(dumped) {
  if (dumped && typeof dumped === "object") {
    const name = typeof dumped.name === "string" ? dumped.name : "Error";
    const message = typeof dumped.message === "string" ? dumped.message : JSON.stringify(dumped);
    return { error: `${name}: ${message}`, line: lineOf(dumped.stack) };
  }
  return { error: String(dumped) };
}

let quickjs;

/**
 * Runs `code` as the body of an async function. `call(name, argsJson)`
 * resolves to a JSON string or rejects with an Error whose message the
 * program sees. Resolves to { ok, value | error, line?, logs, calls }.
 */
export async function runInSandbox(code, { tools, call, limits: asked }) {
  const limits = effectiveLimits(asked);
  const logs = [];
  let logChars = 0;
  let calls = 0;
  const finish = (r) => ({ ...r, logs, calls });
  if (typeof code !== "string" || !code.trim()) return finish({ ok: false, error: "the program is empty" });
  if (code.length > limits.maxCodeChars) return finish({ ok: false, error: `the program is longer than ${limits.maxCodeChars} characters` });
  const names = (Array.isArray(tools) ? tools : []).filter((n) => typeof n === "string" && /^[a-z][a-z0-9_]*$/.test(n)).slice(0, limits.maxTools);

  quickjs ??= await getQuickJS();
  const rt = quickjs.newRuntime();
  rt.setMemoryLimit(limits.memoryBytes);
  rt.setMaxStackSize(512 * 1024);
  const begun = Date.now();
  const deadline = begun + limits.wallMs;
  // Time spent waiting for tools does not count against computeMs: while a
  // call is pending, QuickJS runs nothing. The program cannot stretch
  // either limit; only the app's answers take time it is not charged for.
  let pending = 0;
  let waitedMs = 0;
  let waitSince = 0;
  const computedMs = () => Date.now() - begun - waitedMs - (pending > 0 ? Date.now() - waitSince : 0);
  const wallOut = shouldInterruptAfterDeadline(deadline);
  let overCompute = false;
  rt.setInterruptHandler((runtime) => {
    if (computedMs() > limits.computeMs) {
      overCompute = true;
      return true;
    }
    return wallOut(runtime);
  });
  const waitStarts = () => {
    if (pending++ === 0) waitSince = Date.now();
  };
  const waitEnds = () => {
    if (--pending === 0) waitedMs += Date.now() - waitSince;
  };
  const tooLong = () => overCompute
    ? `the program computed for more than ${Math.round(limits.computeMs / 1000)} s (time waiting for tools not counted); look for a loop that never ends`
    : `the program ran longer than ${Math.round(limits.wallMs / 1000)} s in all`;
  const vm = rt.newContext();
  let disposed = false;
  try {
    const toolsH = vm.newString(JSON.stringify(names));
    vm.setProp(vm.global, "__tools", toolsH);
    toolsH.dispose();
    const logH = vm.newFunction("__log", (h) => {
      const text = vm.getString(h);
      if (logs.length >= limits.maxLogLines || logChars >= limits.maxLogChars) return;
      const kept = text.slice(0, limits.maxLogChars - logChars);
      logChars += kept.length;
      logs.push(kept);
    });
    vm.setProp(vm.global, "__log", logH);
    logH.dispose();
    const callH = vm.newFunction("__call", (nameH, argsH) => {
      const name = vm.getString(nameH);
      const args = vm.getString(argsH);
      const deferred = vm.newPromise();
      deferred.settled.then(() => { if (!disposed) rt.executePendingJobs(); });
      if (++calls > limits.maxCalls) {
        const e = vm.newError(`more than ${limits.maxCalls} tool calls in one run`);
        deferred.reject(e);
        e.dispose();
        return deferred.handle;
      }
      waitStarts();
      Promise.resolve()
        .then(() => call(name, args))
        .finally(waitEnds)
        .then(
          (json) => {
            if (disposed) return;
            const h = vm.newString(typeof json === "string" ? json : "null");
            deferred.resolve(h);
            h.dispose();
          },
          (err) => {
            if (disposed) return;
            const e = vm.newError(err instanceof Error ? err.message : String(err));
            deferred.reject(e);
            e.dispose();
          },
        );
      return deferred.handle;
    });
    vm.setProp(vm.global, "__call", callH);
    callH.dispose();

    const prelude = vm.evalCode(PRELUDE, "prelude.js");
    if (prelude.error) {
      const e = vm.dump(prelude.error);
      prelude.error.dispose();
      return finish({ ok: false, ...errorOf(e) });
    }
    prelude.value.dispose();

    const started = vm.evalCode(HEAD + code + TAIL, FILE);
    if (started.error) {
      const e = vm.dump(started.error);
      started.error.dispose();
      return finish({ ok: false, ...errorOf(e) });
    }
    const settled = vm.resolvePromise(started.value);
    started.value.dispose();
    rt.executePendingJobs();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(0, deadline - Date.now()));
    });
    const out = await Promise.race([settled, timeout]);
    clearTimeout(timer);
    if (out === "timeout") return finish({ ok: false, error: tooLong() });
    if (out.error) {
      const e = vm.dump(out.error);
      out.error.dispose();
      const r = errorOf(e);
      if (/interrupted/.test(r.error)) return finish({ ok: false, error: tooLong() });
      return finish({ ok: false, ...r });
    }
    const value = vm.getString(out.value);
    out.value.dispose();
    if (value.length > limits.maxValueChars) return finish({ ok: false, error: `the returned value is longer than ${limits.maxValueChars} characters as JSON; return counts or ids, not whole rows` });
    return finish({ ok: true, value });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // QuickJS signals an exhausted heap as an exception out of the VM.
    if (/out of memory|memory/i.test(message)) return finish({ ok: false, error: "the program used more memory than allowed" });
    return finish({ ok: false, error: message });
  } finally {
    disposed = true;
    try { vm.dispose(); } catch { /* pending handles of a failed run; the process ends anyway */ }
    try { rt.dispose(); } catch { /* same */ }
  }
}
