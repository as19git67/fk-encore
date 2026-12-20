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
- QuickJS is only the first wall. The plan assumes it can break, so it
  does not run in the server's process (see the next section).

## If the sandbox breaks

A `worker_thread` would share the server's process: its memory, its
environment (database URL, keys) and its file system. An escape from
QuickJS there would be an escape into the server, past every check in the
tools. So the scripts run in a second wall that does not depend on
QuickJS being correct:

- **Own container, `script-runner`**, a small image with Node and
  QuickJS only, next to the app in the compose files. It holds no
  secrets: no database URL, no keys, no app code, no volumes with data.
  `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, its own
  unprivileged user. Its only network is an internal one to the app
  (`internal: true`, no route out); it can reach nothing else.
- **Limits from the kernel, not from the script**: `mem_limit`, `cpus`
  and `pids_limit` on the container (cgroups), and inside it one child
  process per run with its own memory limit, killed with `SIGKILL` by the
  runner at the wall time. A runaway run hits the container's ceiling, not
  the NAS; the app sees a failed run, nothing more.
- **The app holds the keys and trusts nothing from the runner.** The
  runner sends only requests of the form `{ tool, args }`. The app
  checks each one as if the model had written it: read tool of the user's
  areas only, `checkArguments`, the call budget of the run, a size cap on
  the request; then runs the tool as the user. Writes are not on the list.
  A fully broken runner can therefore do exactly what the model can do
  today with tool calls, within the run's budget — no more.
- **The app limits the run from its side too**: a deadline per run and a
  cap on the size of everything it accepts back, independent of what the
  runner reports.
- Optional, if the NAS allows it: `runtime: runsc` (gVisor) for the
  runner container, a third wall between the container and the host
  kernel.

What the app must not do: mount the Docker socket into the app to start a
container per run (that hands the app, and anything that breaks into it,
the whole host), or pass anything but plain JSON across the connection.

Alternatives looked at: `isolated-vm` (V8 isolates, fast, but a native
module that has to build for every Node version of the image), a
a fresh container per run (strongest, but too slow for a chat turn and
needs the Docker socket; the long-running runner container above gives
the same wall without either),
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
- Limits per run: compute time (20 s), wall time (10 min, at most 15),
  memory (64 MB), tool calls (2000), output (the returned value and `log`
  lines cut at a few kB for the model). Each has a test.
- Compute and wall time are two clocks. Compute time is what QuickJS itself
  runs; the time a call waits for the app's tool is not charged to it. A
  runaway loop burns compute time and stops after 20 s. A loop over
  hundreds of albums waits on the app nearly the whole time and may run
  for minutes, up to the wall time (`SCRIPT_RUNNER_MAX_MINUTES`, default
  10, the runner's ceiling 15). The program cannot ask for more of either:
  a program that could extend its own deadline would be the attacker
  setting it. Only the app's answers take time the program is not charged
  for, and the app bounds those by the call budget. The runner holds both
  as a ceiling whatever the app sends, and kills the child after the wall
  time.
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
- A program that writes an id as a number (`person_ids: [41]`,
  `const maxId = 41`, `p.id === 41`) runs only if something the model was
  shown names that number: a tool result, the question, the working set.
  What an earlier program returned does not count, since it may only echo
  its own guess. Otherwise the call comes back unrun, telling the model to
  look the name up inside the program (`guessedIds` in
  `assistant/script/run-script.ts`, `shownText` in `agent.ts`). An id that
  `list_persons` showed before the program is no guess and runs.
- "Albums Lena is in" only chooses the albums: the pick inside an album
  carries no `person_ids` (the owner's rule of 2026-12-15). The example in
  the rules says so, and the benchmark fails a program whose ranking call
  still filters on the person (`forbidAny` on `run_script>list_photos`; the
  calls a program makes go into the trace with their arguments).

## Seeing a program before it runs

A user setting, "Programme vor dem Ausführen zeigen" (`assistant_user_pref`
key `review_scripts`, `GET`/`PUT /assistant/settings`, menu "⋮" on the
assistant page), turns every `run_script` call into a card: the card shows
the purpose and the code. "Ausführen" approves the program and does not run
it in that request (`scriptProposalDefinition`): a run may take minutes,
longer than one HTTP request lives behind a proxy. A program card always
has a continuation (the model's `after_execute`, else
`SCRIPT_CONTINUATION`), so the app asks the assistant to go on; that turn
claims the approved program once (`claimApprovedScript`), runs it first as
if the model had called it (`continues.script` in `runTurn`), inside the
streamed turn, and the model goes on from its result to the write with
`from_collected`. The card then shows what the program did
(`noteScriptRun`). Off by default; the card exists only where a runner is
set up.

Before a program runs or goes on its card, the app reads its calls
(`assistant/script/static-check.ts`). Every `api.<tool>({ … })` with an
object literal is held against that tool's schema by name: an unknown tool,
an unknown argument or an argument missing that another needs
(`dependentRequired`) sends the program back unrun, naming the line. A
program that finds the albums with `person_ids` and then picks inside each
album with the same `person_ids` is sent back once (the person only chooses
the albums). Two slips with one meaning are made whole instead, in the
bridge and in the loop alike (`normalizeArguments`): `album_id` is
`album_ids`, and a share over exactly one album without `group_by` groups
by that album. Why: on 2026-12-20 a program with `album_id` and a share
without `group_by` went on a card, failed on its first call after
"Ausführen", and the second program on the next card kept both slips; the
user approved twice and got nothing.

## State (17.12.2026)

Stages 1–3 are built ahead of stage 0, on request: `script-runner/` (QuickJS
per run in a child process with an empty environment, `--max-old-space-size`,
a kill timer; newline-delimited JSON over TCP, the app opens every
connection), the compose service `script_runner` (read-only, no
capabilities, `no-new-privileges`, memory/CPU/pid limits, only on the
internal network `scripts` with the app, optional gVisor via
`SCRIPT_RUNNER_RUNTIME`), the image workflow with a self-test under the same
restrictions, the app's client (`assistant/script/runner-client.ts`: own
deadline, call budget, message size cap, cancel), the bridge
(`assistant/script/bridge.ts`: read tools of the user's catalog only,
`checkArguments` on every call, `collect` into the chat's collection),
`data` on `list_photos`, `list_albums` and the generated tools, and
`run_script` in the loop with its rules last in the system prompt
(`SCRIPT_RULES`). The benchmark case `script-albums-with-person-best` runs
only where a runner is set up; stage 0's twenty tasks and the GPU run are
still open.

## Stages

0. **Measure before building.** A benchmark track with a mock `api`
   (canned data, no sandbox): twenty tasks with loops across areas
   (albums and persons, bookings against documents, meters per month,
   share per group), written as program by Gemma 4. Pass = the program
   runs against the mock and returns the expected ids or figures. Both
   JavaScript and Python. Decision point: go on only if the share of
   working programs beats the tool-call route on the same tasks.
1. **Sandbox**: the `script-runner` container (QuickJS in a child process
   per run, kernel limits, no secrets, internal network only) and the
   app's side of the connection (`assistant/script/runner-client.ts`:
   checks every request, budget, deadline, cancel, error mapping). Tests:
   escape attempts (`this.constructor`, `globalThis`, prototype tricks)
   find nothing; endless loop and memory bomb end with a clear error; a
   cancelled turn kills the run; a forged request for a write tool, a
   tool outside the user's areas or past the budget is refused by the app.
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
