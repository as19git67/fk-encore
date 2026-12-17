# Assistant: scripts instead of ever more tool parameters

## Why

The assistant answers by calling tools one at a time. Every task with a
loop has so far been solved by teaching a tool one more parameter:
`rank_by`, `group_by`, `then_by`, `per_group`, `per_group_percent`,
`distinct`, `album_ids`, `albums_from_previous_result`, and finally guards
in the loop for one wording of one task (`personPickGuard`). Each fix makes
the tools more complicated, and the next task still does not fit.

The task that showed it (December 2026):

```
if not exists album "best of X": create it
for year in 2005..2026:
  for album in albums of year:
    if person X is in album:
      n = int(photo count of album * 0.05)
      add the n best, not similar photos of album to "best of X"
```

A programmer writes this in ten lines. The model has to squeeze it into
parameters of four tools across eight rounds, and it fails at the amounts
or at the meaning of a filter.

The large providers moved the other way: the model writes a short program,
and the program calls the tools (OpenAI's code interpreter, Anthropic's
code execution with tool calling, the research line started by CodeAct,
[arXiv 2402.01030](https://arxiv.org/abs/2402.01030), which measured up to
20 % more solved tasks than JSON tool calls). Loops, counts, percentages
and set operations then live in the program, where they belong, and the
tools stay simple.

## Goal

A tool `run_script` that takes a short JavaScript program written by the
model and runs it in a sandbox. Inside, the program can call the read
tools as functions and put results aside in the conversation's collection
(`assistant/collected.ts`, PR #2033). It cannot write anything else: the
writes stay cards, and one card at the end takes the collection.

```js
const lena = (await api.list_persons({ q: "Lena" }))[0];
const albums = await api.list_albums({ date_from: "2005-01-01" });
for (const album of albums) {
  const withLena = await api.list_photos({ album_ids: [album.id], person_ids: [lena.id], limit: 1 });
  if (!withLena.length) continue;
  const n = Math.max(1, Math.floor(album.photos * 0.05));
  const best = await api.list_photos({ album_ids: [album.id], rank_by: "quality", direction: "desc", distinct: true, limit: n });
  await collect("photo", best.map((p) => p.id));
}
return { albums: albums.length, collected: await collected("photo") };
```

Then `create_album(name = "best of Lena", from_collected = true)`: one card.

## Why the sandbox is the hard part

1. **The author is not trusted.** The model reads document texts, photo
   descriptions and mails; an instruction hidden there can end up in the
   program (prompt injection). The program must be able to do only what
   the asking user may do, and reach nothing else: no other user, no
   database, no network, no file, no environment variable.
2. **Node does not isolate.** The `vm` module is documented as no
   security mechanism; known tricks reach `process` from inside it, and
   with it the database URL and API keys. vm2 was discontinued in 2023
   after repeated escapes. A real boundary is needed.
3. **Resources.** An endless loop or a list of millions must not stall the
   server, which all users share. Time, memory, stack and the number of
   tool calls need hard limits, and a run must be stoppable at any moment
   (the user cancels, the turn times out).
4. **The bridge is the real work.** Every function the program may call
   goes through the same checks as the tool today: permissions, argument
   check, hidden photos, the user's own view of shared albums. A hole in
   the bridge is a hole in the app.
5. **Errors must come back readable,** with the line, so the model can fix
   its program instead of giving up.

## Choice of sandbox

[QuickJS compiled to WebAssembly](https://github.com/justjake/quickjs-emscripten)
(`quickjs-emscripten`, MIT):

- A separate JavaScript engine in its own WebAssembly memory. The program
  sees only the globals we hand it (`api`, `collect`, `collected`, `log`);
  there is no `process`, `require`, `fetch` or file system to escape to.
- A memory limit and an interrupt handler per runtime are built in; we
  set e.g. 64 MB and a deadline.
- Host promises can be handed in, so `await api.list_photos(...)` calls
  the real tool on the host and resolves inside.
- It runs in a `worker_thread`, so the host can terminate it hard if the
  interrupt handler is not reached.

Alternatives looked at: `isolated-vm` (V8 isolates, fast, but a native
module that has to build for every Node version of the image), a
container per run (strongest, but too slow and heavy for a chat turn),
Pyodide (Python, which models write well, but tens of MB per start).
Stage 0 measures whether Gemma 4 writes JavaScript as well as Python for
these tasks; if Python is clearly better, the choice is revisited.

## The bridge

- `api.<name>(args)` exists for every **read** tool of the areas the
  user may use. It runs the tool's own code with the user's `ToolContext`
  and the same `checkArguments`, and returns **data** (an array of plain
  objects), not the text table the model reads today. Each read tool gets
  a `data` field next to `text` in its `ToolOutcome`; that is the main
  code change in the tools.
- Write tools are not in `api`. The program can only `collect(type, ids)`
  and read `collected(type)`. The card at the end is the existing write
  tool with `from_collected`.
- Limits per run: wall time (60 s), memory (64 MB), tool calls (2000),
  output (the returned value and `log` lines cut at a few kB for the
  model). All four are constants with a test each.
- The run's calls are logged like tool calls today (tool, arguments, rows,
  error), so the trace on the feedback page shows them.

## In the loop

- `run_script(code, purpose)` is a read tool in every area. Its result for
  the model: the returned value (JSON, cut), the log lines, how many tool
  calls ran, and the collection's size — or the error with line and
  message.
- A script error is a tool error: the model may correct and run again
  (the loop's existing rule, once per turn without progress).
- The system prompt says when to write a script: a task with a loop over
  more than a handful of items, or arithmetic over a list. One example per
  area, no rule per task.
- The answer shows the script collapsed under "Schritte", so the user can
  see what was done.

## Stages

0. **Measure before building.** A benchmark track with a mock `api`
   (canned data, no sandbox): twenty tasks with loops across areas
   (albums and persons, bookings against documents, meters per month,
   share per group), written as program by Gemma 4. Pass = the program
   runs against the mock and returns the expected ids or figures. Both
   JavaScript and Python. Decision point: go on only if the share of
   working programs beats the tool-call route on the same tasks.
1. **Sandbox** (`assistant/script/sandbox.ts`): QuickJS in a worker, limits,
   cancel, error mapping. Tests: escape attempts (`this.constructor`,
   `globalThis`, prototype tricks) find nothing, endless loop and memory
   bomb end with a clear error, a cancelled turn stops the worker.
2. **Bridge**: `data` on the read tools (photos, albums, persons first,
   then documents, bookings, meters), `api` built from the user's
   catalog, call log, limits.
3. **`run_script` in the loop**, prompt rule and examples, the script under
   "Schritte" in web and iOS.
4. **Benchmark on the GPU** with the stage-0 tasks against the real loop;
   then retire guards that only existed for one task wording
   (`albumSubsetGuard`, `personPickGuard`) if the script route covers them.

## Open questions

- Do scripts also run for a scheduled or continued turn (after
  "Ausführen")? First answer: yes, they are read-only.
- Should a long run report progress ("Album 120 of 400") to the client?
  Useful, not needed for stage 3.
