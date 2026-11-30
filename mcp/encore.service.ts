import { Service } from "encore.dev/service";

// Expose API endpoints.
import "./mcp";
import "./connections";

// The app as a remote MCP server for AI clients (Haus › Anlagen, stage 6;
// documentation/plans/haus-anlagen.md): POST /mcp with a personal access
// token, and Profil › Verbindungen to make tokens and undo their writes.
export default new Service("mcp");
