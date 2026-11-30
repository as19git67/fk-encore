/**
 * Names, not ids (Haus › Anlagen, stage 6). A voice client says "the water
 * softener", not 17. The rule lives in `lib/tool-kit.ts`, shared with the
 * assistant: a reference resolves when it is an id of a visible object, or
 * when exactly one visible object answers to it; several give the
 * candidates back as an error and nothing is written.
 */

export { ToolInputError as McpToolError, resolveNamed, type Named } from "../lib/tool-kit";
