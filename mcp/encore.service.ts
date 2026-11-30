import { Service } from "encore.dev/service";
import { startLocalCron } from "../lib/local-cron";
// Side-effect: registers DB persistence + realtime fan-out hooks for the
// scheduler before startLocalCron() runs.
import "../lib/scheduled-jobs-hooks";

// Expose API endpoints.
import "./mcp";
import "./connections";
// OAuth for hosted clients (stage 7); side-effect: registers the nightly sweep.
import "./oauth";

// Arm the timers of the jobs registered above (lib/local-cron.ts).
startLocalCron();

// The app as a remote MCP server for AI clients (Haus › Anlagen, stages 6
// and 7; documentation/plans/haus-anlagen.md): POST /mcp with a personal
// access token or an OAuth grant, and Profil › Verbindungen to make tokens,
// revoke connections and undo their writes.
export default new Service("mcp");
