/**
 * Tags (Schlagwörter) of bookings and documents: the names the user gave,
 * resolved the way people say them, and the list of tags there are.
 *
 * Booking tags and document tags are two sets: a tag on a booking is not a
 * tag on a document. Photos have keywords from the camera or the photo app
 * instead; `list_photos(keyword)` filters on them, nothing writes them.
 */

import { documents, finance } from "~encore/clients";
import { table } from "../format";
import type { ToolContext, ToolSpec } from "../types";

export type TagKind = "transaction" | "document";

/** A tag name as people say it: "Umbuchungen" and "umbuchung" both mean the tag "Umbuchung". */
function tagStem(name: string): string {
  return name.trim().toLocaleLowerCase("de").replace(/(?:en|n|e|s)$/u, "");
}

/** The one known tag a name means — same name, other case, or singular/plural — or every candidate when there are several. */
function matchesOf(name: string, known: string[]): string[] {
  if (known.includes(name)) return [name];
  const lower = name.trim().toLocaleLowerCase("de");
  const byCase = known.filter((k) => k.toLocaleLowerCase("de") === lower);
  if (byCase.length === 1) return byCase;
  return known.filter((k) => tagStem(k) === tagStem(name));
}

/**
 * The user's tag each name means: the same name, else the same name in
 * other case, else the same word in singular or plural. A name that matches
 * no tag, or several, is an error naming the tags there are — a filter on a
 * tag nobody has would silently select nothing, or leave nothing out.
 */
export function resolveTagNames(names: string[], known: string[]): string[] {
  return [...new Set(names.map((name) => {
    const matches = matchesOf(name, known);
    if (matches.length === 1) return matches[0]!;
    const shown = known.slice(0, 60).map((k) => JSON.stringify(k)).join(", ");
    throw new Error(matches.length > 1
      ? `tag ${JSON.stringify(name)} could mean ${matches.map((k) => JSON.stringify(k)).join(" or ")}; name one`
      : `no tag ${JSON.stringify(name)}; the user's tags are ${shown || "none"}${known.length > 60 ? ", …" : ""}`);
  }))];
}

/**
 * Names to put on objects: an existing tag where the name means one
 * ("renovierung" is the tag "Renovierung", not a second one beside it),
 * otherwise the name as given, which makes a new tag. `fresh` lists those.
 */
export function tagNamesToAdd(names: string[], known: string[]): { names: string[]; fresh: string[] } {
  const out: string[] = [];
  const fresh: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const matches = matchesOf(name, known);
    if (matches.length > 1) throw new Error(`tag ${JSON.stringify(name)} could mean ${matches.map((k) => JSON.stringify(k)).join(" or ")}; name one`);
    const tag = matches[0] ?? name;
    if (!matches.length && !fresh.includes(tag)) fresh.push(tag);
    if (!out.includes(tag)) out.push(tag);
  }
  return { names: out, fresh };
}

/** The tags there are of one kind, with how many documents carry each (bookings: no count). */
export async function knownTags(kind: TagKind): Promise<Array<{ name: string; count?: number }>> {
  if (kind === "transaction") {
    const res = (await finance.listTags({ source: "all" })) as unknown as { items: { name: string }[] } | undefined;
    return (res?.items ?? []).map((t) => ({ name: t.name }));
  }
  const res = (await documents.listDocumentTagFacet()) as unknown as { items: { name: string; count: number }[] } | undefined;
  return res?.items ?? [];
}

export async function knownTagNames(kind: TagKind): Promise<string[]> {
  return (await knownTags(kind)).map((t) => t.name);
}

const KINDS: Record<string, { kind: TagKind; label: string; permissions: string[] }> = {
  bookings: { kind: "transaction", label: "booking tags", permissions: ["module.finance", "finance.view"] },
  documents: { kind: "document", label: "document tags", permissions: ["module.documents", "documents.view"] },
};

function mayRead(ctx: ToolContext, permissions: string[]): boolean {
  return permissions.every((p) => ctx.user.permissions.includes(p));
}

export const listTags: ToolSpec = {
  name: "list_tags",
  kind: "read",
  summary: "The user's tags (Schlagwörter): of bookings, of documents (with how many carry each), or both. Booking and document tags are separate sets; photo keywords are list_photos(keyword).",
  // Each set checks its own module below; the tool itself needs only the assistant.
  permissions: ["module.assistant"],
  source: "hand",
  parameters: {
    type: "object",
    properties: {
      of: { type: "string", enum: ["bookings", "documents", "both"], description: "which tags; default both" },
    },
  },
  async run(args, ctx) {
    const of = typeof args.of === "string" && args.of !== "both" ? [args.of] : Object.keys(KINDS);
    const unknown = of.filter((o) => !KINDS[o]);
    if (unknown.length) throw new Error(`of must be bookings, documents or both`);
    const readable = of.filter((o) => mayRead(ctx, KINDS[o]!.permissions));
    if (!readable.length) throw new Error(`the user may not see ${of.map((o) => KINDS[o]!.label).join(" or ")}`);
    const parts: string[] = [];
    let rows = 0;
    for (const o of readable) {
      const { kind, label } = KINDS[o]!;
      const tags = await knownTags(kind);
      rows += tags.length;
      parts.push(`${label}:\n${kind === "document"
        ? table(["tag", "documents"], tags.map((t) => [t.name, t.count]), { cap: 200 })
        : table(["tag"], tags.map((t) => [t.name]), { cap: 200 })}`);
    }
    return {
      text: parts.join("\n\n"),
      digest: `[earlier result of list_tags: ${rows} tags]`,
      rowCount: rows,
    };
  },
};
