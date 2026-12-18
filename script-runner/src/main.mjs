import { startServer } from "./server.mjs";

const port = Number(process.env.PORT ?? 7070);
const maxRuns = Number(process.env.SCRIPT_RUNNER_MAX_RUNS ?? 4);
const server = await startServer({ port, maxRuns });
console.log(`script runner listening on ${port}`);
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
