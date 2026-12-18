import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:net";
import { startServer } from "../../script-runner/src/server.mjs";
import { tcpRunner, runnerAddress, type ScriptCallHandler, type ScriptRunner } from "./runner-client";

let server: Server;
let runner: ScriptRunner;

beforeAll(async () => {
  server = await startServer({ port: 0, host: "127.0.0.1" });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  runner = tcpRunner({ host: "127.0.0.1", port: address.port });
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const rows: ScriptCallHandler = async (tool, args) => ({ tool, args, rows: [{ id: 1 }, { id: 2 }], ids: [1, 2], total: 2 });

describe("the script runner", () => {
  it("runs a program that calls tools, logs and returns a value", async () => {
    const seen: Array<[string, Record<string, unknown>]> = [];
    const out = await runner({
      code: "const a = await api.list_albums({ q: 'x' }); log('albums', a.total); let n = 0; for (const id of a.ids) { await api.list_photos({ album_ids: [id] }); n++; } return { n };",
      tools: ["list_albums", "list_photos"],
      handler: async (tool, args) => { seen.push([tool, args]); return rows(tool, args); },
    });
    expect(out).toMatchObject({ ok: true, value: JSON.stringify({ n: 2 }), logs: ["albums 2"], calls: 3 });
    expect(seen).toEqual([["list_albums", { q: "x" }], ["list_photos", { album_ids: [1] }], ["list_photos", { album_ids: [2] }]]);
  });

  it("finds nothing of the host inside: no process, require, fetch, timers or the bridge's own functions", async () => {
    const out = await runner({
      code: `return {
        process: typeof process, require: typeof require, fetch: typeof fetch, timer: typeof setTimeout,
        call: typeof __call, log: typeof __log, ctor: (() => { try { return typeof this.constructor.constructor("return process")(); } catch (e) { return "blocked"; } })(),
        proto: (() => { try { return typeof Object.getPrototypeOf(api).constructor.constructor("return globalThis.process")(); } catch (e) { return "blocked"; } })(),
      };`,
      tools: ["list_albums"],
      handler: rows,
    });
    expect(out.ok).toBe(true);
    const value = JSON.parse((out as { value: string }).value);
    expect(value).toMatchObject({ process: "undefined", require: "undefined", fetch: "undefined", timer: "undefined", call: "undefined", log: "undefined" });
    expect(["undefined", "blocked"]).toContain(value.ctor);
    expect(["undefined", "blocked"]).toContain(value.proto);
  });

  it("names the line of an error and a tool that is not offered", async () => {
    const out = await runner({ code: "const a = 1;\nawait api.delete_everything({});\nreturn a;", tools: ["list_albums"], handler: rows });
    expect(out.ok).toBe(false);
    expect(out).toMatchObject({ line: 2 });
    expect((out as { error: string }).error).toContain("delete_everything is not a read tool");
  });

  it("hands a tool's refusal to the program, which may catch it", async () => {
    const out = await runner({
      code: "try { await api.list_albums({}); } catch (e) { return 'caught: ' + e.message; }",
      tools: ["list_albums"],
      handler: async () => { throw new Error("no access"); },
    });
    expect(out).toMatchObject({ ok: true, value: JSON.stringify("caught: no access") });
  });

  it("stops an endless loop at the deadline", async () => {
    const started = Date.now();
    const out = await runner({ code: "while (true) {}", tools: [], handler: rows, limits: { wallMs: 1000 } });
    expect(out.ok).toBe(false);
    expect((out as { error: string }).error).toMatch(/longer than/);
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it("stops an endless loop at the compute limit long before the wall time", async () => {
    const started = Date.now();
    const out = await runner({ code: "while (true) {}", tools: [], handler: rows, limits: { wallMs: 60_000, computeMs: 800 } });
    expect(out.ok).toBe(false);
    expect((out as { error: string }).error).toMatch(/computed for more than 1 s \(time waiting for tools not counted\)/);
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it("does not charge the time a tool takes to answer against the compute limit", async () => {
    const slow: ScriptCallHandler = async () => {
      await new Promise((r) => setTimeout(r, 400));
      return { rows: [], total: 0 };
    };
    const code = "let n = 0; for (let i = 0; i < 4; i++) { await api.list_albums({}); n++; } return n;";
    const out = await runner({ code, tools: ["list_albums"], handler: slow, limits: { wallMs: 20_000, computeMs: 1000 } });
    // 1.6 s of waiting, far under a second of computing.
    expect(out).toMatchObject({ ok: true, value: "4", calls: 4 });
  });

  it("stops a program that eats memory", async () => {
    const out = await runner({ code: "const a = []; for (;;) a.push('x'.repeat(100000) + a.length);", tools: [], handler: rows, limits: { wallMs: 20_000 } });
    expect(out.ok).toBe(false);
  }, 30_000);

  it("refuses calls past the app's budget, whatever the runner allows", async () => {
    let answered = 0;
    const out = await runner({
      code: "let ok = 0, refused = 0; for (let i = 0; i < 5; i++) { try { await api.list_albums({}); ok++; } catch { refused++; } } return { ok, refused };",
      tools: ["list_albums"],
      handler: async (tool, args) => { answered++; return rows(tool, args); },
      limits: { maxCalls: 3 },
    });
    expect(out).toMatchObject({ ok: true, value: JSON.stringify({ ok: 3, refused: 2 }) });
    expect(answered).toBe(3);
  });

  it("ends the run when the turn is cancelled", async () => {
    const controller = new AbortController();
    const pending = runner({
      code: "await api.list_albums({}); while (true) {}",
      tools: ["list_albums"],
      handler: async (tool, args) => { setTimeout(() => controller.abort(), 50); return rows(tool, args); },
      signal: controller.signal,
      limits: { wallMs: 30_000 },
    });
    const out = await pending;
    expect(out).toMatchObject({ ok: false, error: "the turn was cancelled" });
  });

  it("says when no runner answers", async () => {
    const out = await tcpRunner({ host: "127.0.0.1", port: 1 })({ code: "return 1", tools: [], handler: rows });
    expect(out.ok).toBe(false);
    expect((out as { error: string }).error).toContain("not reachable");
  });

  it("reads its address from SCRIPT_RUNNER_ADDR and takes nothing else", () => {
    expect(runnerAddress({ SCRIPT_RUNNER_ADDR: "script_runner:7070" })).toEqual({ host: "script_runner", port: 7070 });
    expect(runnerAddress({})).toBeNull();
    expect(runnerAddress({ SCRIPT_RUNNER_ADDR: "http://evil/" })).toBeNull();
  });
});
