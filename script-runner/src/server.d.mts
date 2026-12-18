import type { Server } from "node:net";
export function startServer(opts?: { port?: number; host?: string; maxRuns?: number; heapMb?: number }): Promise<Server>;
