export interface SandboxLimits {
  wallMs?: number; memoryBytes?: number; maxCalls?: number; maxCodeChars?: number;
  maxLogLines?: number; maxLogChars?: number; maxValueChars?: number; maxTools?: number; maxLineBytes?: number;
}
export type SandboxResult =
  | { ok: true; value: string; logs: string[]; calls: number }
  | { ok: false; error: string; line?: number; logs: string[]; calls: number };
export function runInSandbox(code: string, opts: {
  tools: string[];
  call: (name: string, argsJson: string) => Promise<string>;
  limits?: SandboxLimits;
}): Promise<SandboxResult>;
