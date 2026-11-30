/**
 * Names, not ids (Haus › Anlagen, stage 6). A voice client says "the water
 * softener", not 17. A reference resolves when it is an id of a visible
 * object, or when exactly one visible object answers to it; several give
 * the candidates back as an error and nothing is written. The app never
 * guesses: the client asks the user.
 */

/** An error the client should read to the user; nothing was written. */
export class McpToolError extends Error {}

export interface Named {
  id: number;
  name: string;
  /** Other words the object answers to (its location). */
  aliases?: (string | null | undefined)[];
  /** How a candidate is listed, e.g. "Enthärtungsanlage (Keller)". */
  label?: string;
}

function fold(s: string): string {
  return s
    .toLocaleLowerCase("de-DE")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The one object `ref` means among `objects`. Tried in order, the first
 * step with any hit decides: the id, the whole name, the name with its
 * location ("Perlatoren Bad"), then every word of `ref` in name or aliases.
 */
export function resolveNamed<T extends Named>(ref: unknown, objects: T[], kind: string): T {
  if (typeof ref === "number" || (typeof ref === "string" && /^\d+$/.test(ref.trim()))) {
    const id = Number(ref);
    const hit = objects.find((o) => o.id === id);
    if (hit) return hit;
    if (typeof ref === "number") throw new McpToolError(`No ${kind} with id ${id}.`);
  }
  if (typeof ref !== "string" || !ref.trim()) throw new McpToolError(`Say which ${kind}.`);
  const want = fold(ref);
  const steps: ((o: T) => boolean)[] = [
    (o) => fold(o.name) === want,
    (o) => (o.aliases ?? []).some((a) => a && fold(`${o.name} ${a}`) === want),
    (o) => {
      const hay = fold([o.name, ...(o.aliases ?? [])].filter(Boolean).join(" "));
      const words = want.split(" ").filter(Boolean);
      // A word may sit inside a longer one: "Therme" finds "Brennwerttherme".
      return words.length > 0 && words.every((w) => hay.split(" ").some((h) => h.includes(w)));
    },
  ];
  for (const step of steps) {
    const hits = objects.filter(step);
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) {
      const names = hits.slice(0, 8).map((o) => `${o.label ?? o.name} (id ${o.id})`).join("; ");
      throw new McpToolError(
        `“${ref}” fits ${hits.length} ${kind}s: ${names}. Ask the user which one is meant and call again with its id. Nothing was written.`,
      );
    }
  }
  const known = objects.slice(0, 12).map((o) => o.label ?? o.name).join("; ");
  throw new McpToolError(
    objects.length
      ? `No ${kind} answers to “${ref}”. Known: ${known}.`
      : `There is no ${kind} yet.`,
  );
}
