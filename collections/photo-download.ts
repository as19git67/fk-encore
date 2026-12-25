/**
 * "Herunterladen" for a set of photos that is no collection: the photos of an
 * assistant answer. One ZIP of the stored files, streamed while it is built,
 * so nothing lands on disk and a long list does not wait for the last photo
 * before the first byte goes out. Photos are stored compressed already; the
 * ZIP only stores them.
 *
 * Only photos the caller may see go in (`loadPhotoRows`, the same query as a
 * collection export); one that is gone or not visible is left out.
 */
import fs from "fs";
import JSZip from "jszip";
import { api, APIError } from "encore.dev/api";
import log from "encore.dev/log";
import { caller } from "./collections";
import { loadPhotoRows, photoFile } from "./exporters";
import { contentDisposition } from "./exports";
import { mayUseType } from "./members";
import type { IncomingMessage } from "http";

/** At most this many photos per ZIP; the client says so on its button. */
export const MAX_DOWNLOAD_PHOTOS = 500;

/** The ids in a request body `{ "ids": [...] }`, unique, in their order, at most the cap. */
export function downloadIds(body: unknown): number[] {
  const raw = body && typeof body === "object" ? (body as { ids?: unknown }).ids : undefined;
  if (!Array.isArray(raw)) throw APIError.invalidArgument("ids must be a list of photo ids");
  const out: number[] = [];
  const seen = new Set<number>();
  for (const v of raw) {
    const id = Number(v);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_DOWNLOAD_PHOTOS) break;
  }
  if (!out.length) throw APIError.invalidArgument("no photo ids");
  return out;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw APIError.invalidArgument("request too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw APIError.invalidArgument("body is not JSON");
  }
}

export const downloadPhotos = api.raw(
  { expose: true, method: "POST", path: "/collections/photo-download", auth: true },
  async (req, res) => {
    try {
      const c = caller();
      if (!mayUseType(c, "photo")) throw APIError.permissionDenied("missing permission: photos.view");
      const ids = downloadIds(await readJson(req));
      const rows = await loadPhotoRows(c.userId, ids);
      const zip = new JSZip();
      const taken = new Set<string>();
      let count = 0;
      for (const id of ids) {
        const row = rows.get(id);
        if (!row) continue;
        const file = await photoFile(row, { size: "original", strip_metadata: false }, "", taken);
        if ("reason" in file) continue;
        zip.file(file.name, file.bytes ?? fs.createReadStream(file.source!), { binary: true });
        count++;
      }
      if (!count) throw APIError.notFound("none of the photos could be read");
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Disposition", contentDisposition(`Fotos (${count}).zip`));
      zip
        .generateNodeStream({ type: "nodebuffer", streamFiles: true, compression: "STORE" })
        .on("error", (err) => {
          log.error(err, "photo download failed");
          res.destroy(err);
        })
        .pipe(res);
    } catch (err) {
      const status = err instanceof APIError
        ? ({ not_found: 404, invalid_argument: 400, permission_denied: 403, unauthenticated: 401 } as Record<string, number>)[err.code] ?? 400
        : 500;
      res.statusCode = status;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(err instanceof Error ? err.message : "photo download failed");
    }
  },
);
