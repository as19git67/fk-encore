import fs from "fs";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";
import exifr from "exifr";
import { exiftool } from "exiftool-vendored";
import { eq, and, or, sql, inArray, notInArray, ilike, isNull, isNotNull, desc, gt, type SQL } from "drizzle-orm";
import { APIError } from "encore.dev/api";
import { enqueuePhotoScan, enqueuePhotoScanBulkPerUser, enqueuePoiDetectionForMissingMatches, enqueuePoiDetectionForEmptyMatches, DeferJobError } from "./scan-queue";
import { notifyScanQueueChanged } from "./scan-queue-events";
import { notifyUserPhotosScanned } from "./scan-refresh-events";
import { isUnderPressure } from "./event-loop-pressure";
import { ENABLE_LOCAL_FACES, ENABLE_POI_DETECTION, ENABLE_QUALITY, ENABLE_THUMBNAIL_PREWARM, THUMBNAIL_PREWARM_WIDTHS } from "./scan-config";
export { ENABLE_LOCAL_FACES, ENABLE_QUALITY, ENABLE_THUMBNAIL_PREWARM, THUMBNAIL_PREWARM_WIDTHS } from "./scan-config";
import db from "../db/database";
import { compositeFromDetails, isAestheticScore } from "./aesthetic-score";
import { getCompositeWeights } from "./aesthetic-store";
import { realtime, feed, sharedalbum } from "~encore/clients";
import { markUsed, pickRegion } from "../osm-admin/region-router";
import { getGeoClient } from "../osm-admin/geo-client";

/**
 * Fire-and-forget realtime notification. Publisher-side errors must not
 * break album/photo operations, so we swallow them with a warning.
 */
export async function publishAlbumEvent(
  userIds: number[],
  type: string,
  resourceId: number,
  payload: Record<string, unknown> = {},
): Promise<void> {
  if (userIds.length === 0) return;
  try {
    await realtime.publishEvent({
      userIds: userIds.map((id) => String(id)),
      channel: "albums",
      type,
      resourceId: String(resourceId),
      payload,
    });
  } catch (err) {
    console.warn(
      `[photo] realtime publish failed for album=${resourceId} type=${type}: ${(err as Error).message}`,
    );
  }
}

/**
 * Fire-and-forget feed entry. Mirrors `publishAlbumEvent`: best-effort
 * — an outage of the feed service must never break a photo/album
 * operation.
 */
export async function emitFeedItem(
  recipients: number[],
  actorUserId: number,
  kind: "photo_added" | "album_shared" | "photo_favorited" | "photo_commented" | "album_left",
  opts: {
    albumId?: number | null;
    photoId?: number | null;
    payload?: Record<string, unknown>;
  } = {},
): Promise<void> {
  if (recipients.length === 0) return;
  try {
    await feed.emitFeed({
      recipients,
      actorUserId,
      kind,
      albumId: opts.albumId ?? null,
      photoId: opts.photoId ?? null,
      payload: opts.payload ?? {},
    });
  } catch (err) {
    console.warn(
      `[photo] feed emit failed kind=${kind}: ${(err as Error).message}`,
    );
  }
}

// Dynamic import breaks the static async-init cycle between
// photo.service and scan-worker. Both modules become esbuild async-init
// (transitively via db/database.ts top-level await); a static import here
// would deadlock init_scan_worker <-> init_photo_service at boot.
function triggerWorkers(): void {
  import("./scan-worker")
    .then((m) => m.triggerWorkers())
    .catch((err) => console.error("[photo.service] triggerWorkers failed:", err));
}
import { dbFirst, dbAll, dbExec, dbInsertReturning } from '../db/adapter';
import { revertAdoptionForUser, runAdoptionForUser, scheduleAdoption, scheduleAdoptionForPeers } from "./group-review-adoption.service";
import * as contentFeed from "../feed/content-feed.service";
import type { IncomingMessage } from "http";
import { pipeline } from "stream/promises";
import {
  photos,
  albums,
  albumPhotos,
  albumShares,
  albumPublicLinks,
  persons,
  faces,
  userFaceAssignments,
  photoCuration,
  photoGroups,
  photoGroupMembers,
  photoPoiMatches,
  poiReferences,
  photoComments,
  photoScanQueue,
  albumUserSettings,
  photoTransformSuggestions,
  users,
} from "../db/schema";
import type {
  Photo,
  PhotoLinkVisibility,
  PhotoWithCuration,
  CurationStatus,
  Album,
  AlbumWithPhotos,
  AlbumPhotoWithMeta,
  AlbumUserSettings,
  UpdateAlbumUserSettingsRequest,
  ViewConfig,
  ActiveView,
  PhotoCurationStats,
  CreateAlbumRequest,
  UpdateAlbumRequest,
  AddPhotoToAlbumRequest,
  BatchAlbumPhotosRequest,
  ListPhotoAlbumsResponse,
  ShareAlbumRequest,
  GetAlbumSharesResponse,
  GetAlbumShareableUsersResponse,
  RemoveAlbumShareRequest,
  AlbumPublicLink,
  PublicAlbumResponse,
  ListAlbumsResponse,
  ListPhotosResponse,
  ListPhotoIndexResponse,
  PhotoIndexEntry,
  PhotoDetailsBatchResponse,
  DeleteResponse,
  Person,
  ListPersonsResponse,
  PersonDetails,
  MergePersonsRequest,
  PhotoGroup,
  ListGroupsResponse,
  FindGroupsResponse,
  Face,
  FaceBBox,
} from "../db/types";
import { resizeImageInPool, type ImagePoolPriority } from "./image-pool";
import { writeCacheFileAtomically } from "./cache-file";
import { getHeicDecodeCached, setHeicDecodeCached } from "./heic-cache";
import { fetchWithTimeout, ML_RPC_QUICK_TIMEOUT_MS, MlRpcTimeoutError } from "./rpc-timeout";
import { nominatimSearch } from "./place-resolve";
import { computeOrientationVariants, photoOrientation } from "./orientation-variants";
import { accessiblePhotoCondition, accessiblePhotoConditionFor, assertPhotoAccess, coViewerIds } from "./photo-file-access";
import {
  buildPhotoFilterConditions,
  type HiddenMode,
  type PhotoFilterParams,
} from "./photo.filters";
import { repairMojibake } from "./text-encoding";
import { computePhotoTransformSuggestions } from "./photo-transforms.service";
import { isHighConfidenceDuplicateGroup, recommendDuplicatePhoto, selectDeletableDuplicateMembers } from "./duplicate-candidates";
// HEIC decoding moved out of this module — see heic-convert.service.ts.
// `convertHeicToJpeg` is used locally below, so it must be imported (a
// bare `export … from` re-export does NOT create a local binding and
// the local uses would throw `ReferenceError` at runtime). The
// re-export is kept so existing imports of these names from
// `photo.service` (most notably `service.convertHeicToJpeg` in
// photo.ts) keep working.
import { convertHeicToJpeg } from "./heic-convert.service";
import { ocrTextMatches } from "./photo-ocr-search";
import { knownFaceExistsSql, linkVisiblePhotoSql } from "./link-visibility.service";
export { convertHeicToJpeg, isHeicBuffer } from "./heic-convert.service";
import {
  loadGrayImage,
  measureFaceSharpness,
  type FaceSharpnessMeasurement,
  type GrayImage,
} from "./face-sharpness";
import {
  matchDetections,
  measureFaceEyes,
  MIN_EYE_FACE_PIXELS,
  ratioColumns,
  ratiosFromStored,
  type RawFaceLandmarks,
  type StoredFaceLandmarks,
} from "./face-eyes";

console.log("[boot] photo/photo.service.ts: all imports resolved");

// heic-convert is a CJS module without TS types; load via createRequire
const _require = createRequire(import.meta.url);
type HeicConvertFn = (opts: { buffer: ArrayBuffer | Buffer; format: 'JPEG' | 'PNG'; quality: number }) => Promise<ArrayBuffer>;
const heicConvert: HeicConvertFn = _require('heic-convert');

const nowSql = sql`NOW()`
/** COALESCE(taken_at, created_at) – fallback to upload date if no EXIF date available */
const photoDateOrder = sql`COALESCE(${photos.taken_at}, ${photos.created_at})`
/** Raw SQL fragment for use inside subqueries referencing the photos table alias "p" */
const rawCoalesceDate = sql.raw('COALESCE(p.taken_at, p.created_at)')
const rawFalse = sql.raw('false')

export const UPLOAD_DIR = path.resolve(process.env.PHOTO_UPLOAD_DIR || "/mnt/data/photos");
export const THUMBNAIL_DIR = path.resolve(process.env.PHOTO_THUMBNAIL_DIR || "/mnt/data/thumbnails");

/**
 * Resolve the on-disk path for a photo row. Library-linked photos
 * (link-import mode) have `external_path` set and their `filename` is a
 * synthetic key that does not exist under UPLOAD_DIR, so any caller that
 * needs the actual image bytes must go through this helper.
 */
export function getPhotoDiskPath(photo: { filename: string; external_path?: string | null }): string {
  return photo.external_path ? photo.external_path : path.join(UPLOAD_DIR, photo.filename);
}
const INSIGHTFACE_SERVICE_URL = process.env.INSIGHTFACE_SERVICE_URL || "http://localhost:8000";

export const SUPPORTED_MIME_TYPES = new Set([
  "image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp",
  "image/heic", "image/heif", "image/tiff", "image/bmp", "image/svg+xml",
]);

/** File extensions that map to a supported MIME type. Used by the library
 *  scanner to filter directory listings before touching files. */
export const SUPPORTED_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".gif", ".webp",
  ".heic", ".heif", ".tif", ".tiff", ".bmp", ".svg",
]);

export function guessMimeFromExt(ext: string): string | null {
  const e = ext.toLowerCase();
  switch (e) {
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".png": return "image/png";
    case ".gif": return "image/gif";
    case ".webp": return "image/webp";
    case ".heic": return "image/heic";
    case ".heif": return "image/heif";
    case ".tif":
    case ".tiff": return "image/tiff";
    case ".bmp": return "image/bmp";
    case ".svg": return "image/svg+xml";
    default: return null;
  }
}
const EMBEDDING_SERVICE_URL = process.env.EMBEDDING_SERVICE_URL || "http://localhost:8001";
// Must match the validator bounds on TextSearchRequest in
// embedding_service/app/models/schemas.py. Sending k/query outside these
// bounds causes the embedding service to reject the request with 422.
const EMBEDDING_TEXT_SEARCH_MAX_K = 1000;
const EMBEDDING_TEXT_SEARCH_MAX_QUERY_LEN = 500;
const EXIF_WRITE_TIMEOUT_MS = parseInt(process.env.EXIF_WRITE_TIMEOUT_MS || "8000", 10);
// File formats we know exiftool can safely round-trip writes for. HEIC/HEIF
// is included: exiftool writes XMP into the `mdat`/`meta` boxes of an
// ISO-BMFF container without re-encoding the image data, so taken_at,
// description and xmp:Rating survive a write-back unchanged. GIF, WEBP, BMP
// and SVG stay out — exiftool either rejects them outright or can only write
// a subset of tags, which would leave the on-disk metadata in an unclear
// state.
const EXIF_WRITABLE_EXTENSIONS = new Set([".jpg", ".jpeg", ".tif", ".tiff", ".png", ".heic", ".heif"]);

/**
 * Server-wide toggle for syncing user-driven metadata edits (description,
 * date_taken, favourite rating) back into the image file's EXIF/IPTC/XMP
 * tags. Default `true`; set `PHOTO_XMP_WRITE_BACK=false` to keep the file
 * bytes immutable (the DB still records the edit). Useful for libraries
 * stored on read-only mounts or when an external tool owns the truth.
 *
 * Parsing matches the boolean conventions used elsewhere in the codebase:
 * `"false"`, `"0"`, `"no"`, `"off"` (case-insensitive) disable; anything
 * else — including an empty value or an unset variable — keeps writes
 * enabled.
 */
export const XMP_WRITE_BACK_ENABLED: boolean = (() => {
  const raw = (process.env.PHOTO_XMP_WRITE_BACK ?? "").trim().toLowerCase();
  if (raw === "") return true;
  return !["false", "0", "no", "off"].includes(raw);
})();

function getUploadMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".bmp") return "image/bmp";
  return "image/jpeg";
}

// Distance threshold for face matching.
// InsightFace uses cosine similarity (higher is better, 1.0 is identical).
// We convert it to a "distance" if we want, or just use similarity directly.
// The config value is now treated as minimum similarity for a match.
const FACE_SIMILARITY_THRESHOLD = parseFloat(process.env.FACE_DISTANCE_THRESHOLD || "0.45");
// LANDMARK_SERVICE_URL constant retired with the Grounding-DINO
// worker (Epic #383).

// ── AI system user for virtual curation votes ────────────────────────────────
const AI_USER_EMAIL = "ai@system.local";
const AI_FAV_THRESHOLD = parseFloat(process.env.AI_FAV_THRESHOLD || "0.7");
const AI_HIDE_THRESHOLD = parseFloat(process.env.AI_HIDE_THRESHOLD || "0.3");
let _aiUserId: number | null | undefined; // undefined = not yet queried

async function getAiUserId(): Promise<number | null> {
  if (_aiUserId !== undefined) return _aiUserId;
  const row = await dbFirst<{ id: number }>(
    db.select({ id: users.id }).from(users).where(eq(users.email, AI_USER_EMAIL))
  );
  _aiUserId = row?.id ?? null;
  return _aiUserId;
}

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}
/** Temp staging dir for uploads before they are renamed into their final YYYY/YYYY-MM/... slot. */
const UPLOAD_TMP_DIR = path.join(UPLOAD_DIR, "_tmp");
if (!fs.existsSync(UPLOAD_TMP_DIR)) {
  fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
}
if (!fs.existsSync(THUMBNAIL_DIR)) {
  fs.mkdirSync(THUMBNAIL_DIR, { recursive: true });
}

// ---------- Photo storage layout (YYYY/YYYY-MM/YYYY-MM-DD_at_HH.MM.SS_NN.ext) ----------

const pad2 = (n: number) => n.toString().padStart(2, "0");

/**
 * Break a Date into its local Y/M/D/h/m/s components honoring the server's
 * configured timezone (process.env.TZ). Using the default `toLocaleString`
 * locale 'en-CA' gives a stable `YYYY-MM-DD HH:MM:SS` format we can parse.
 */
function localDateParts(d: Date): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  const tz = process.env.TZ || undefined;
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(d).reduce<Record<string, string>>((acc, p) => {
    if (p.type !== "literal") acc[p.type] = p.value;
    return acc;
  }, {});
  // Some runtimes return "24" for midnight hour — normalize to "00".
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/**
 * Normalize an image extension. Falls back to `.jpg` when the source filename
 * has no recognizable extension. Returned value is lowercase and includes the
 * leading dot.
 */
export function normalizeImageExt(originalName: string, mimeType?: string): string {
  const ext = path.extname(originalName).toLowerCase();
  if (ext) return ext;
  const mt = (mimeType || "").toLowerCase().split(";")[0].trim();
  switch (mt) {
    case "image/jpeg":
    case "image/jpg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    case "image/heic":
      return ".heic";
    case "image/heif":
      return ".heif";
    case "image/tiff":
      return ".tiff";
    case "image/bmp":
      return ".bmp";
    case "image/svg+xml":
      return ".svg";
    default:
      return ".jpg";
  }
}

const pad2Num = (n: number) => String(n).padStart(2, "0");

/** The wall-clock digits of a Date from `pickStorageTimestamp` (its UTC fields). */
function wallClockParts(d: Date): ReturnType<typeof localDateParts> {
  return {
    year: String(d.getUTCFullYear()).padStart(4, "0"),
    month: pad2Num(d.getUTCMonth() + 1),
    day: pad2Num(d.getUTCDate()),
    hour: pad2Num(d.getUTCHours()),
    minute: pad2Num(d.getUTCMinutes()),
    second: pad2Num(d.getUTCSeconds()),
  };
}

/**
 * Pick the timestamp used for the storage path: the photo's wall-clock,
 * carried as a Date whose UTC fields are the wall-clock digits (read back with
 * the UTC getters in `reserveStoragePath`).
 *
 * `taken_at` is a wall-clock ("…Z" from the upload paths, "YYYY-MM-DD
 * HH:MM:SS" from the database), so its digits are taken literally — never
 * converted through the server's TZ, which put a photo into a path an hour
 * (two in summer) off its `taken_at`. Without a capture date the upload time
 * is used, as the wall-clock of the server's TZ.
 */
export function pickStorageTimestamp(takenAtIso: string | null | undefined): Date {
  const literal = takenAtIso ? exifWallClock(takenAtIso) : null;
  if (literal) return new Date(literal);
  const p = localDateParts(new Date());
  return new Date(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.000Z`);
}

/**
 * Reserve an output path under `UPLOAD_DIR` following the
 * `YYYY/YYYY-MM/YYYY-MM-DD_at_HH.MM.SS_NN.<ext>` convention. The method
 * atomically creates an empty placeholder file for the returned path using
 * `O_EXCL`, so two concurrent callers cannot reserve the same slot. The caller
 * is responsible for writing the actual contents into `absPath` (or moving a
 * prepared temp file over it with `fs.rename`, which will replace the empty
 * placeholder on the same filesystem).
 *
 * Returns both the filesystem path and the `filename` value to persist in the
 * DB (relative to `UPLOAD_DIR`, forward-slash separated).
 */
export async function reserveStoragePath(
  timestamp: Date,
  ext: string
): Promise<{ absPath: string; relPath: string }> {
  const p = wallClockParts(timestamp);
  const subdir = path.join(`${p.year}`, `${p.year}-${p.month}`);
  const absDir = path.join(UPLOAD_DIR, subdir);
  await fs.promises.mkdir(absDir, { recursive: true });

  const baseStem = `${p.year}-${p.month}-${p.day}_at_${p.hour}.${p.minute}.${p.second}`;
  const normalizedExt = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;

  // Try counters 00..99 first; fall back to a wider range just in case.
  for (let i = 0; i < 10000; i++) {
    const name = `${baseStem}_${pad2(i)}${normalizedExt}`;
    const absPath = path.join(absDir, name);
    try {
      // wx: fail if the file already exists → atomic slot reservation.
      const handle = await fs.promises.open(absPath, "wx");
      await handle.close();
      const relPath = path.posix.join(`${p.year}`, `${p.year}-${p.month}`, name);
      return { absPath, relPath };
    } catch (err: any) {
      if (err?.code === "EEXIST") continue;
      throw err;
    }
  }
  throw new Error("Could not reserve a unique photo filename slot");
}

// ---------- People & Faces ----------

async function callInsightFaceDetect(filePath: string): Promise<{ faces: any[], width: number, height: number }> {
  const formData = new FormData();
  const fileData = await fs.promises.readFile(filePath);
  const blob = new Blob([fileData], { type: getUploadMimeType(filePath) });
  formData.append('file', blob, path.basename(filePath));

  const response = await fetchWithTimeout(`${INSIGHTFACE_SERVICE_URL}/detect`, {
    method: 'POST',
    body: formData,
    queue: "insightface",
  });

  if (!response.ok) {
    throw new Error(`InsightFace service returned ${response.status}: ${await response.text()}`);
  }

  const data = await response.json() as { faces: any[], width: number, height: number };
  return data;
}

// CLIP ViT-B-32 and DINOv2-base both center-crop to 224x224, so anything
// above ~256px carries no signal for embedding. 512 leaves headroom for
// future larger backbones (CLIP-Large@336, DINOv2@518) without round-tripping
// the full original — typical 12 MP JPEGs shrink ~30-100x on upload.
const EMBED_UPLOAD_WIDTH = 512;

async function callEmbeddingServiceUpload(
  photoId: string,
  filePath: string,
  metadata: { timestamp?: string; camera_id?: string; face_ids?: string[] },
  force: boolean = false
): Promise<void> {
  const formData = new FormData();

  const ext = path.extname(filePath).toLowerCase();
  const sourceBuffer = (ext === '.heic' || ext === '.heif')
    ? await convertHeicToJpeg(filePath)
    : await fs.promises.readFile(filePath);
  // Background scan job — yield the reserved pool workers to user-facing serving.
  const fileData = await resizeImage(sourceBuffer, EMBED_UPLOAD_WIDTH, "low");
  const blob = new Blob([fileData], { type: 'image/jpeg' });

  const uploadFilename = path.basename(filePath, path.extname(filePath)) + '.jpg';
  formData.append('file', blob, uploadFilename);
  formData.append('photo_id', photoId);
  formData.append('file_path', filePath);
  if (metadata.timestamp) formData.append('timestamp', metadata.timestamp);
  if (metadata.camera_id) formData.append('camera_id', metadata.camera_id);
  if (metadata.face_ids && metadata.face_ids.length > 0) {
    formData.append('face_ids', metadata.face_ids.join(','));
  }
  if (force) formData.append('force', '1');

  const response = await fetchWithTimeout(`${EMBEDDING_SERVICE_URL}/upload`, {
    method: 'POST',
    body: formData,
    queue: "embedding",
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Embedding service returned ${response.status}: ${errorText}`);
  }
  console.log(`Successfully uploaded photo ${photoId} to embedding service.`);
}

export async function indexPhotoEmbeddings(photoId: number, force: boolean = false): Promise<void> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, photoId))
  );
  if (!photo) return;

  const filePath = getPhotoDiskPath(photo);
  if (!fs.existsSync(filePath)) return;

  // Get face IDs for this photo (global — no user filter needed)
  const photoFaces = await dbAll<{ id: number }>(db.select({ id: faces.id }).from(faces).where(eq(faces.photo_id, photoId)));
  const faceIds = photoFaces.map(f => f.id.toString());

  await callEmbeddingServiceUpload(photoId.toString(), filePath, {
    timestamp: photo.taken_at ?? photo.created_at ?? undefined,
    face_ids: faceIds,
  }, force);
}

/**
 * Compute the auto-crop focus point for a photo based on detected faces.
 * The result is a normalized {x, y} center (0..1) stored on the photo row;
 * when no faces exist the auto_crop is cleared so default centering is used.
 */
export async function computeAndStoreAutoCrop(userId: number, photoId: number): Promise<void> {
  // Collect non-ignored face bboxes (join faces + user_face_assignments)
  const faceRows = await dbAll<{ bbox: string }>(
    db.select({ bbox: faces.bbox })
      .from(faces)
      .innerJoin(userFaceAssignments, and(
        eq(userFaceAssignments.face_id, faces.id),
        eq(userFaceAssignments.user_id, userId),
        eq(userFaceAssignments.ignored, false)
      ))
      .where(eq(faces.photo_id, photoId))
  );

  const faceBboxes = faceRows.map(r => JSON.parse(r.bbox) as { x: number; y: number; width: number; height: number });

  if (faceBboxes.length > 0) {
    // Compute weighted center across all faces (weighted by area)
    let totalWeight = 0;
    let cx = 0;
    let cy = 0;
    for (const b of faceBboxes) {
      const area = b.width * b.height;
      const weight = Math.max(area, 0.001);
      cx += (b.x + b.width / 2) * weight;
      cy += (b.y + b.height / 2) * weight;
      totalWeight += weight;
    }
    cx /= totalWeight;
    cy /= totalWeight;

    await dbExec(
      db.update(photos).set({ auto_crop: { x: Math.round(cx * 1000) / 1000, y: Math.round(cy * 1000) / 1000 } })
        .where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
    );
    return;
  }

  // No faces – clear auto_crop so default centering is used
  await dbExec(
    db.update(photos).set({ auto_crop: null })
      .where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );
}

/**
 * Detect faces in a photo using InsightFace (global, runs once per photo).
 * Stores raw detection results (bbox + embedding) in the `faces` table.
 * If faces already exist for this photo and force is false, detection is skipped.
 */
/** Check whether any faces have been detected for a photo. */
export async function hasFacesForPhoto(photoId: number): Promise<boolean> {
  const row = await dbFirst<{ id: number }>(
    db.select({ id: faces.id }).from(faces).where(eq(faces.photo_id, photoId))
  );
  return row != null;
}

/**
 * Decode a photo into the grayscale plane the per-face sharpness measurement
 * reads (Etappe 2 of documentation/auto-pick-face-relevance.md).
 *
 * Face bboxes are stored normalised against the dimensions the InsightFace
 * service reported. Those are resolution-independent, but *not*
 * rotation-independent: if our decode ended up rotated differently than the
 * detector's, a 90° mismatch would silently measure the wrong region. The
 * aspect-ratio check catches exactly that case — on a mismatch we return
 * `null` and the faces keep `sharpness = NULL` (honestly "unknown") instead of
 * a plausible-looking wrong number.
 *
 * Pass `expected` only when the detector's dimensions are known; the backfill
 * uses `photos.width`/`height`, which the face scan wrote from the same
 * source.
 */
async function loadFaceMeasurementImage(
  source: string | Buffer,
  expected?: { width: number | null; height: number | null },
): Promise<GrayImage | null> {
  const image = await loadGrayImage(source);
  if (!(image.width > 0) || !(image.height > 0)) return null;
  const ew = expected?.width;
  const eh = expected?.height;
  if (ew && eh && ew > 0 && eh > 0) {
    const decoded = image.width / image.height;
    const detected = ew / eh;
    if (Math.abs(decoded - detected) > 0.02 * detected) return null;
  }
  return image;
}

/**
 * Measure sharpness for a set of bboxes against one decoded photo. Returns one
 * entry per input bbox, `null` where the face is too small or the crop failed —
 * a failed measurement must never abort the surrounding scan.
 */
async function measureFaceSharpnessBatch(
  image: GrayImage,
  bboxes: Array<FaceBBox | null>,
): Promise<Array<FaceSharpnessMeasurement | null>> {
  const out: Array<FaceSharpnessMeasurement | null> = [];
  for (const bbox of bboxes) {
    try {
      out.push(await measureFaceSharpness(image, bbox));
    } catch (err) {
      console.warn(`[face-sharpness] crop failed:`, (err as Error).message);
      out.push(null);
    }
  }
  return out;
}

export async function detectPhotoFaces(photoId: number, force: boolean = false): Promise<void> {
  if (!ENABLE_LOCAL_FACES) {
    console.log("Local face indexing is disabled via ENABLE_LOCAL_FACES=false");
    return;
  }

  // Check if faces already exist for this photo (skip detection if not forced)
  if (!force) {
    const existing = await dbFirst<{ id: number }>(
      db.select({ id: faces.id }).from(faces).where(eq(faces.photo_id, photoId)).limit(1)
    );
    if (existing) {
      console.log(`Faces already detected for photo ${photoId}, skipping detection`);
      return;
    }
  }

  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, photoId))
  );
  if (!photo) return;

  const filePath = getPhotoDiskPath(photo);
  if (!fs.existsSync(filePath)) return;

  let processingPath = filePath;
  let tempPath: string | null = null;

  const ext = path.extname(photo.filename).toLowerCase();
  if (ext === ".heic" || ext === ".heif") {
    try {
      tempPath = path.join(UPLOAD_DIR, `temp_${photoId}_${Date.now()}.jpg`);
      const jpegBuffer = await convertHeicToJpeg(filePath);
      await fs.promises.writeFile(tempPath, jpegBuffer);
      processingPath = tempPath;
    } catch (err) {
      console.error(`Error converting HEIC photo ${photoId}:`, err);
      return;
    }
  }

  // If forced, remove old face rows (cascade will clean up user_face_assignments)
  if (force) {
    await dbExec(db.delete(faces).where(eq(faces.photo_id, photoId)));
  }

  try {
    const detectResult = await callInsightFaceDetect(processingPath);
    const facesDetected = detectResult.faces;
    const imgWidth = detectResult.width;
    const imgHeight = detectResult.height;

    console.log(`Detected ${facesDetected.length} faces in photo ${photoId} (size: ${imgWidth}x${imgHeight})`);

    // Persist dimensions on the photo row (post-EXIF-rotation — the
    // processing path runs sharp(...).rotate() upstream). Cheap UPDATE
    // that piggybacks on the face scan so new photos get their
    // orientation tagged without an extra scan-service step.
    if (imgWidth > 0 && imgHeight > 0) {
      await dbExec(
        db.update(photos)
          .set({ width: imgWidth, height: imgHeight })
          .where(eq(photos.id, photoId))
      );
    }

    const bboxes: FaceBBox[] = facesDetected.map((f) => ({
      x: f.bbox[0] / imgWidth,
      y: f.bbox[1] / imgHeight,
      width: (f.bbox[2] - f.bbox[0]) / imgWidth,
      height: (f.bbox[3] - f.bbox[1]) / imgHeight,
    }));

    // Per-face sharpness, measured on the same pixels the detector saw. Doing
    // it here means new photos never need the backfill; the decode is one
    // extra read of a file that is already warm in the page cache.
    let sharpnessPerFace: Array<FaceSharpnessMeasurement | null> = bboxes.map(() => null);
    if (bboxes.length > 0) {
      try {
        const image = await loadFaceMeasurementImage(processingPath, {
          width: imgWidth,
          height: imgHeight,
        });
        if (image) {
          sharpnessPerFace = await measureFaceSharpnessBatch(image, bboxes);
        } else {
          console.warn(
            `[face-sharpness] photo ${photoId}: decoded orientation disagrees with the detector, skipping measurement`,
          );
        }
      } catch (err) {
        console.warn(`[face-sharpness] photo ${photoId} failed:`, (err as Error).message);
      }
    }

    for (let i = 0; i < facesDetected.length; i++) {
      const f = facesDetected[i];
      const eyes = measureFaceEyes(f as RawFaceLandmarks, f.bbox[2] - f.bbox[0], imgWidth, imgHeight);
      await dbInsertReturning<typeof faces.$inferSelect>(
        db.insert(faces)
          .values({
            photo_id: photoId,
            bbox: JSON.stringify(bboxes[i]),
            embedding: JSON.stringify(f.embedding),
            quality: 100,
            sharpness: sharpnessPerFace[i]?.score ?? null,
            sharpness_variance: sharpnessPerFace[i]?.variance ?? null,
            landmarks: eyes.landmarks ? JSON.stringify(eyes.landmarks) : null,
            ...ratioColumns(eyes),
          })
          .returning()
      );
    }
  } catch (err) {
    console.error(`Error detecting faces for photo ${photoId}:`, err);
  } finally {
    if (tempPath && fs.existsSync(tempPath)) {
      try { await fs.promises.unlink(tempPath); } catch (_e) { /* ignore */ }
    }
  }
}

/** Look up the owner of a photo. Returns undefined if the photo doesn't exist. */
export async function getPhotoOwnerId(photoId: number): Promise<number | undefined> {
  const row = await dbFirst<{ user_id: number }>(
    db.select({ user_id: photos.user_id }).from(photos).where(eq(photos.id, photoId))
  );
  return row?.user_id;
}

/**
 * Find all users who have access to a photo:
 *   1. The photo owner
 *   2. Owners of albums that contain the photo
 *   3. Users who have the photo in a shared album
 * Returns unique user IDs.
 */
export async function getUsersWithPhotoAccess(photoId: number): Promise<number[]> {
  const rows = await db.execute<{ user_id: number }>(sql`
    SELECT DISTINCT u.user_id FROM (
      -- Photo owner
      SELECT user_id FROM photos WHERE id = ${photoId}
      UNION
      -- Owners of albums that contain the photo
      SELECT a.user_id
      FROM albums a
      INNER JOIN album_photos ap ON ap.album_id = a.id
      WHERE ap.photo_id = ${photoId}
      UNION
      -- Users with album access (album shared with them and photo is in that album)
      SELECT asr.user_id
      FROM album_shares asr
      INNER JOIN album_photos ap ON ap.album_id = asr.album_id
      WHERE ap.photo_id = ${photoId}
    ) u
  `);
  return rows.rows.map((r) => r.user_id);
}

export async function getAlbumIdsForPhoto(photoId: number): Promise<number[]> {
  const rows = await db.execute<{ album_id: number }>(sql`
    SELECT album_id FROM album_photos WHERE photo_id = ${photoId}
  `);
  return rows.rows.map((r) => r.album_id);
}

/**
 * Enqueue face_assignment for all users who have access to a photo.
 * Called after face_detection completes to ensure every user gets face assignments.
 * `priority` inherits the originating face_detection job's priority so a fresh
 * upload's follow-up fan-out jumps ahead of background work (e.g. shared-album
 * members get face assignments at upload priority too), matching how the
 * quality re-enqueue propagates priority.
 */
export async function enqueueFaceAssignmentForAllUsers(photoId: number, priority = 2): Promise<void> {
  if (!ENABLE_LOCAL_FACES) return;
  const userIds = await getUsersWithPhotoAccess(photoId);
  if (userIds.length === 0) return;
  // Single bulk insert instead of N sequential enqueuePhotoScan() calls.
  // For albums shared with many users this is the difference between
  // one DB round-trip and hundreds.
  await enqueuePhotoScanBulkPerUser(photoId, userIds, "face_assignment", false, priority);
  triggerWorkers();
}

/**
 * Assign detected faces to persons for a specific user (per-user, runs per user per photo).
 * Creates user_face_assignments rows with auto-matched person_id based on cosine similarity.
 * Respects previously ignored faces (by bbox overlap).
 */
export async function assignFacesForUser(userId: number, photoId: number, resetIgnored: boolean = false): Promise<void> {
  if (!ENABLE_LOCAL_FACES) return;

  // Check if face detection is actively running for this photo.
  // Only defer when detection is pending/processing — if it was never enqueued,
  // already done, or failed, proceed gracefully instead of blocking the queue.
  const detectionRunning = await dbFirst<{ id: number }>(
    db.select({ id: photoScanQueue.id }).from(photoScanQueue)
      .where(and(
        eq(photoScanQueue.photo_id, photoId),
        sql`${photoScanQueue.service} = 'face_detection'`,
        inArray(photoScanQueue.status, ["pending", "processing"]),
      ))
  );
  if (detectionRunning) {
    throw new DeferJobError(`face_detection not yet done for photo ${photoId}`);
  }
  // No active detection → proceed. There may still be faces from a previous
  // run, and we'll handle "no faces" gracefully below.

  // Get all detected faces for this photo (global)
  const detectedFaces = await dbAll<typeof faces.$inferSelect>(
    db.select().from(faces).where(eq(faces.photo_id, photoId))
  );
  if (detectedFaces.length === 0) return;

  // Get existing ignored assignments for this user+photo to preserve them
  const ignoredAssignments = resetIgnored ? [] : await dbAll<{
    face_id: number; bbox: string;
  }>(
    db.select({ face_id: userFaceAssignments.face_id, bbox: faces.bbox })
      .from(userFaceAssignments)
      .innerJoin(faces, eq(faces.id, userFaceAssignments.face_id))
      .where(and(
        eq(userFaceAssignments.user_id, userId),
        eq(faces.photo_id, photoId),
        eq(userFaceAssignments.ignored, true)
      ))
  );

  // Remove existing non-ignored assignments for this user+photo
  if (resetIgnored) {
    // Remove ALL assignments for this user+photo
    const photoFaceIds = detectedFaces.map(f => f.id);
    if (photoFaceIds.length > 0) {
      await dbExec(
        db.delete(userFaceAssignments).where(and(
          eq(userFaceAssignments.user_id, userId),
          inArray(userFaceAssignments.face_id, photoFaceIds)
        ))
      );
    }
  } else {
    // Remove only non-ignored assignments
    const photoFaceIds = detectedFaces.map(f => f.id);
    if (photoFaceIds.length > 0) {
      await dbExec(
        db.delete(userFaceAssignments).where(and(
          eq(userFaceAssignments.user_id, userId),
          inArray(userFaceAssignments.face_id, photoFaceIds),
          eq(userFaceAssignments.ignored, false)
        ))
      );
    }
  }

  let coViewers: number[] | null = null;
  for (const face of detectedFaces) {
    const bbox = JSON.parse(face.bbox);

    // Check if this face was ignored by this user (by bbox overlap)
    const isIgnored = ignoredAssignments.some(ia => {
      const iBbox = JSON.parse(ia.bbox);
      return calculateOverlap(bbox, iBbox) > 0.8;
    });
    if (isIgnored) continue;

    // Check if assignment already exists (from a previous run)
    const existingAssignment = await dbFirst<{ face_id: number }>(
      db.select({ face_id: userFaceAssignments.face_id })
        .from(userFaceAssignments)
        .where(and(eq(userFaceAssignments.user_id, userId), eq(userFaceAssignments.face_id, face.id)))
    );
    if (existingAssignment) continue;

    const embedding = JSON.parse(face.embedding as string) as number[];
    const match = await findBestPersonMatch(userId, embedding);

    let personId = match?.personId;
    if (!personId) {
      // Try to inherit the person name from existing assignments by other users
      // (e.g. the photo owner already named this person) — only from people
      // who see the photo the way this user does, so a name somebody gave a
      // face in their own album does not travel to strangers.
      const nameSources = coViewers ?? (coViewers = await coViewerIds(userId, photoId));
      const sourceAssignment = await dbFirst<{ person_name: string }>(
        db.select({ person_name: persons.name })
          .from(userFaceAssignments)
          .innerJoin(persons, eq(persons.id, userFaceAssignments.person_id))
          .where(and(
            eq(userFaceAssignments.face_id, face.id),
            inArray(userFaceAssignments.user_id, nameSources),
            sql`${persons.name} != 'Unbenannt'`,
            eq(userFaceAssignments.ignored, false),
          ))
      );

      const personName = sourceAssignment?.person_name ?? "Unbenannt";

      // If the user already has a person with the same name, reuse it
      // so that faces from the same source person stay grouped.
      if (personName !== "Unbenannt") {
        const existingPerson = await dbFirst<{ id: number }>(
          db.select({ id: persons.id })
            .from(persons)
            .where(and(eq(persons.user_id, userId), eq(persons.name, personName)))
        );
        if (existingPerson) personId = existingPerson.id;
      }

      if (!personId) {
        const newPerson = await dbInsertReturning<typeof persons.$inferSelect>(
          db.insert(persons).values({ user_id: userId, name: personName }).returning()
        );
        personId = newPerson!.id;
      }
    }

    // Insert user_face_assignment
    await dbExec(
      db.insert(userFaceAssignments)
        .values({ user_id: userId, face_id: face.id, person_id: personId })
        .onConflictDoNothing()
    );

    // Update person cover face if needed
    const currentPerson = await dbFirst<typeof persons.$inferSelect>(
      db.select().from(persons).where(eq(persons.id, personId))
    );
    let needsCoverUpdate = false;
    if (currentPerson) {
      if (!currentPerson.cover_face_id) {
        needsCoverUpdate = true;
      } else {
        const coverFaceExists = await dbFirst<{ id: number }>(
          db.select({ id: faces.id }).from(faces).where(eq(faces.id, currentPerson.cover_face_id))
        );
        if (!coverFaceExists) needsCoverUpdate = true;
      }
    }

    if (needsCoverUpdate) {
      await dbExec(db.update(persons).set({
        cover_face_id: face.id,
        updated_at: new Date().toISOString(),
      }).where(eq(persons.id, personId)));
    } else {
      await dbExec(db.update(persons).set({
        updated_at: new Date().toISOString(),
      }).where(eq(persons.id, personId)));
    }
  }

  // Recompute auto-crop focus point after face assignment changes
  try {
    await computeAndStoreAutoCrop(userId, photoId);
  } catch (err) {
    console.error(`Error computing auto-crop for photo ${photoId}:`, err);
  }

  // Recompute the AI transformation-suggestion payload (global per photo).
  // Failures here are non-fatal — the suggestion is purely advisory and the
  // editor still works without it.
  try {
    await computePhotoTransformSuggestions(photoId);
  } catch (err) {
    console.error(`Error computing transform suggestions for photo ${photoId}:`, err);
  }
}

/**
 * Legacy wrapper: detect faces + assign for owner. Used by scan-worker for backward compat.
 */
export async function indexPhotoFaces(userId: number, photoId: number, force: boolean = false): Promise<void> {
  await detectPhotoFaces(photoId, force);
  await assignFacesForUser(userId, photoId, force);
}

export interface ExifMetadata {
  takenAt: string | null;
  latitude: number | null;
  longitude: number | null;
  description: string | null;
  /** IPTC Keywords / XMP dc:subject — candidate tags. */
  keywords: string[];
  /** XMP xmp:Rating (0–5). >= 4 is treated as favourite on import. */
  rating: number | null;
  /** IPTC By-line / XMP dc:creator — creator/photographer name. */
  author: string | null;
  /** IPTC Headline. */
  headline: string | null;
  /** XMP dc:title (language-alternative resolved to x-default). */
  title: string | null;
  /** IPTC Copyright / EXIF Copyright. */
  copyright: string | null;
  /** IPTC Credit. */
  credit: string | null;
  /** IPTC City. */
  city: string | null;
  /** IPTC Province-State. */
  state: string | null;
  /** IPTC Country-PrimaryLocationName. */
  country: string | null;
  /**
   * XMP `xmp:Rating` — integer 1..5 for a star rating, or `null` when the tag is
   * absent. `-1` (rejected) and `0` (unrated) are normalised to `null` so they
   * are indistinguishable from a missing tag downstream.
   */
  rating: number | null;
}

// ---------------------------------------------------------------------------
// Mac Roman → Latin-1 mojibake repair
// ---------------------------------------------------------------------------
// IPTC metadata written by older Mac software was encoded in Mac Roman.
// When exifr reads such files without an explicit charset marker it may
// decode the raw bytes as Mac Roman, producing garbled Unicode. The bytes
// 0x80-0xFF mean completely different things in Mac Roman vs ISO-8859-1, so
// e.g. the Latin-1 byte 0xE4 (ä) is decoded as Mac Roman ‰ (U+2030).
//
// Fix: map each character back to its Mac Roman byte value, then re-read
// that byte as Latin-1 (ISO-8859-1).

/** Mac Roman bytes 0x80-0xFF mapped to their Unicode code points. */
const MAC_ROMAN_HIGH: readonly number[] = [
  // 0x80-0x87
  0x00C4, 0x00C5, 0x00C7, 0x00C9, 0x00D1, 0x00D6, 0x00DC, 0x00E1,
  // 0x88-0x8F
  0x00E0, 0x00E2, 0x00E4, 0x00E3, 0x00E5, 0x00E7, 0x00E9, 0x00E8,
  // 0x90-0x97
  0x00EA, 0x00EB, 0x00ED, 0x00EC, 0x00EE, 0x00EF, 0x00F1, 0x00F3,
  // 0x98-0x9F
  0x00F2, 0x00F4, 0x00F6, 0x00F5, 0x00FA, 0x00F9, 0x00FB, 0x00FC,
  // 0xA0-0xA7
  0x2020, 0x00B0, 0x00A2, 0x00A3, 0x00A7, 0x2022, 0x00B6, 0x00DF,
  // 0xA8-0xAF
  0x00AE, 0x00A9, 0x2122, 0x00B4, 0x00A8, 0x2260, 0x00C6, 0x00D8,
  // 0xB0-0xB7
  0x221E, 0x00B1, 0x2264, 0x2265, 0x00A5, 0x00B5, 0x2202, 0x03A3,
  // 0xB8-0xBF
  0x03A0, 0x03C0, 0x222B, 0x00AA, 0x00BA, 0x03A9, 0x00E6, 0x00F8,
  // 0xC0-0xC7
  0x00BF, 0x00A1, 0x00AC, 0x221A, 0x0192, 0x2248, 0x2206, 0x00AB,
  // 0xC8-0xCF
  0x00BB, 0x2026, 0x00A0, 0x00C0, 0x00C3, 0x00D5, 0x0152, 0x0153,
  // 0xD0-0xD7
  0x2013, 0x2014, 0x201C, 0x201D, 0x2018, 0x2019, 0x00F7, 0x25CA,
  // 0xD8-0xDF
  0x00FF, 0x0178, 0x2044, 0x20AC, 0x2039, 0x203A, 0xFB01, 0xFB02,
  // 0xE0-0xE7
  0x2021, 0x00B7, 0x201A, 0x201E, 0x2030, 0x00C2, 0x00CA, 0x00C1,
  // 0xE8-0xEF
  0x00CB, 0x00C8, 0x00CD, 0x00CE, 0x00CF, 0x00CC, 0x00D3, 0x00D4,
  // 0xF0-0xF7
  0xF8FF, 0x00D2, 0x00DA, 0x00DB, 0x00D9, 0x0131, 0x02C6, 0x02DC,
  // 0xF8-0xFF
  0x00AF, 0x02D8, 0x02D9, 0x02DA, 0x00B8, 0x02DD, 0x02DB, 0x02C7,
];

/** Reverse map: Unicode code point → Mac Roman byte (0x80-0xFF). */
const UNICODE_TO_MAC_ROMAN_BYTE = new Map<number, number>(
  MAC_ROMAN_HIGH.map((cp, i) => [cp, i + 0x80])
);

/**
 * Characters whose presence strongly suggests Mac Roman mojibake.
 * These are Mac Roman upper-half symbols that are unlikely in plain-text
 * photo descriptions (modifier letters, math symbols, typographic ligatures).
 */
const MOJIBAKE_INDICATORS = new Set<number>([
  0x2030, // ‰  (Mac Roman 0xE4 → Latin-1 ä)
  0x02C6, // ˆ  (Mac Roman 0xF6 → Latin-1 ö)
  0x00B8, // ¸  (Mac Roman 0xFC → Latin-1 ü)
  0x2039, // ‹  (Mac Roman 0xDC → Latin-1 Ü)
  0x203A, // ›  (Mac Roman 0xDD → Latin-1 Ý … rarely useful)
  0x02D9, // ˙  (Mac Roman 0xFA → Latin-1 ú)
  0x02DA, // ˚  (Mac Roman 0xFB → Latin-1 û)
  0x02D8, // ˘  (Mac Roman 0xF9 → Latin-1 ù)
  0x02DD, // ˝  (Mac Roman 0xFD → Latin-1 ý)
  0x02DB, // ˛  (Mac Roman 0xFE → Latin-1 þ)
  0x02C7, // ˇ  (Mac Roman 0xFF → Latin-1 ÿ)
  0x0192, // ƒ  (Mac Roman 0xC4 → Latin-1 Ä)
  0x25CA, // ◊  (Mac Roman 0xD7 → Latin-1 ×)
  0xFB01, // fi (Mac Roman 0xDE → Latin-1 Þ)
  0xFB02, // fl (Mac Roman 0xDF → Latin-1 ß)
  0x0178, // Ÿ  (Mac Roman 0xD9 → Latin-1 Ù)
]);

/**
 * Re-decode a string that was incorrectly decoded as Mac Roman when the
 * underlying bytes were actually ISO-8859-1/Latin-1.
 *
 * Only applied when mojibake indicators are detected; otherwise the original
 * string is returned unchanged to avoid corrupting legitimately encoded text.
 */
export function fixMacRomanMojibake(s: string): string {
  // Quick check: is there any indicator character?
  let hasMojibake = false;
  for (let i = 0; i < s.length; i++) {
    if (MOJIBAKE_INDICATORS.has(s.codePointAt(i)!)) { hasMojibake = true; break; }
  }
  if (!hasMojibake) return s;

  // Re-map each character: look up its Mac Roman byte, then treat that byte
  // as a Latin-1 code point.
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i)!;
    const macByte = UNICODE_TO_MAC_ROMAN_BYTE.get(cp);
    // macByte is a value in 0x80-0xFF; in Latin-1 that byte is the code point directly.
    out.push(macByte !== undefined ? String.fromCodePoint(macByte) : s[i]);
  }
  return out.join("");
}

/**
 * Reduce an EXIF/XMP date to the photo's wall-clock as a "Z"-suffixed ISO
 * string — the form `taken_at` is stored in. Independent of the server's TZ:
 *
 *  - exifr revives "YYYY:MM:DD HH:MM:SS" into a Date built with the *local*
 *    setters, so the local getters give the EXIF digits back unchanged.
 *  - A string (XMP "2026-12-10T15:00:00+01:00", or an EXIF value exifr could
 *    not revive) keeps its literal digits; a trailing offset is dropped, as
 *    for X-Captured-At.
 *
 * Exported for unit tests.
 */
export function exifWallClock(value: unknown): string | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const iso =
      `${String(value.getFullYear()).padStart(4, "0")}-${pad2Num(value.getMonth() + 1)}-${pad2Num(value.getDate())}` +
      `T${pad2Num(value.getHours())}:${pad2Num(value.getMinutes())}:${pad2Num(value.getSeconds())}.000Z`;
    return Number.isNaN(new Date(iso).getTime()) ? null : iso;
  }
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{4})[:-](\d{2})[:-](\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  if (y === "0000" || mo === "00" || d === "00") return null;
  const iso = `${y}-${mo}-${d}T${h ?? "00"}:${mi ?? "00"}:${s ?? "00"}.000Z`;
  return Number.isNaN(new Date(iso).getTime()) ? null : iso;
}

/**
 * Parse an IPTC DateCreated (YYYYMMDD or YYYY-MM-DD) + optional TimeCreated
 * (HHMMSS[±HHMM] or HH:MM:SS) into an ISO-8601 string. Returns null when the
 * fields are missing or unparseable.
 *
 * Exported for unit tests.
 */
export function parseIptcDate(date: unknown, time: unknown): string | null {
  if (!date) return null;
  const dateStr = typeof date === "string" ? date : String(date);
  // Accept "YYYYMMDD" or "YYYY-MM-DD" or "YYYY:MM:DD".
  const dateMatch = dateStr.match(/^(\d{4})[:-]?(\d{2})[:-]?(\d{2})/);
  if (!dateMatch) return null;
  const [, yyyy, mm, dd] = dateMatch;
  let hh = "00";
  let mi = "00";
  let ss = "00";
  if (time) {
    const timeStr = typeof time === "string" ? time : String(time);
    // A trailing offset (HHMMSS+0200) is dropped: `taken_at` is the photo's
    // wall-clock, like the EXIF and X-Captured-At paths.
    const timeMatch = timeStr.match(/^(\d{2}):?(\d{2}):?(\d{2})/);
    if (timeMatch) {
      hh = timeMatch[1];
      mi = timeMatch[2];
      ss = timeMatch[3];
    }
  }
  const iso = `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

// Validates a client-supplied capture timestamp (e.g. iOS' PHAsset.creationDate
// forwarded as X-Captured-At) and reduces it to the photo's *local wall-clock*
// time, stored as a "Z"-suffixed ISO-8601 string.
//
// The wall-clock — not the absolute UTC instant — is what we persist, so that
// `taken_at` matches the EXIF DateTimeOriginal path (which carries no zone and
// is likewise treated as wall-clock) and the time the user sees in the iOS
// Photos app. Storing the UTC instant instead shifted every auto-uploaded
// photo by the device's UTC offset (issue #432, point 1: "date taken is
// shifted by two hours, which is the timezone to utc difference").
//
// The iOS client therefore sends an offset-aware ISO-8601 string
// (e.g. `2026-05-20T15:00:00+02:00`); we deliberately keep the literal
// 15:00:00 and discard the offset. A naive string (no offset) is taken as-is.
// Implausible values (before 1900, far in the future) are rejected so a buggy
// client cannot poison the photo timeline.
export function normalizeClientCapturedAt(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  // Extract the literal Y-M-D H:M:S components, ignoring trailing fractional
  // seconds and any UTC offset — discarding the offset is what preserves the
  // wall-clock time.
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    const iso = `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}.000Z`;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return null;
    if (parsed.getUTCFullYear() < 1900) return null;
    // A wall-clock can legitimately run ahead of the server's UTC clock by up
    // to the largest real-world offset (~+14h); 24h leaves comfortable margin.
    if (parsed.getTime() > Date.now() + 24 * 60 * 60 * 1000) return null;
    return iso;
  }

  // Fallback for non-ISO inputs: parse as an absolute instant (legacy
  // behaviour) so an unusual format still yields a sane value.
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getUTCFullYear() < 1900) return null;
  if (d.getTime() > Date.now() + 24 * 60 * 60 * 1000) return null;
  return d.toISOString();
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asString(v: unknown): string | null {
  // Unwrap XMP Language Alternatives — exifr returns dc:title / dc:description
  // as `{ lang: "x-default", value: "..." }` (single) or an array of such
  // objects (multiple locales). Pick x-default, falling back to the first.
  if (Array.isArray(v)) {
    const xDefault = v.find((x) => x && typeof x === "object" && (x as any).lang === "x-default");
    const pick = xDefault ?? v[0];
    return pick && typeof pick === "object" && "value" in pick
      ? asString((pick as { value: unknown }).value)
      : null;
  }
  if (v && typeof v === "object" && "value" in v) {
    return asString((v as { value: unknown }).value);
  }
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (t.length === 0) return null;
  // Repair UTF-8-as-Latin-1 mojibake at the producer boundary. exifr's IPTC
  // parser unconditionally decodes strings with `getLatin1String()` even when
  // the file actually stored UTF-8 bytes (IPTC's `CodedCharacterSet` marker
  // is optional and frequently absent). Applying the repair here means every
  // downstream consumer — recaps, search, UI — sees clean UTF-8 without
  // having to defend itself. The function is a no-op on already-clean text,
  // so XMP/EXIF paths that happen to reach this helper are unaffected.
  return repairMojibake(t);
}

/**
 * Normalise XMP `xmp:Rating` to an integer 1..5. Lightroom etc. write the rating
 * as either a number or a stringified number; `-1` means "rejected" and `0`
 * means "unrated" — both collapse to `null` so callers only see actual stars.
 * Exported for unit tests.
 */
export function parseXmpRating(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim()) : NaN;
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  if (r < 1 || r > 5) return null;
  return r;
}

/**
 * Build the "Rating-N" keyword used to expose a photo's star rating as a tag.
 * The hyphen keeps the label a single whitespace-free token so searches
 * entered as "Rating-3" aren't tokenised into ["Rating", "3"] by the natural
 * query parser. Returns null when `rating` is falsy so callers can just
 * spread it into the keyword array.
 */
export function ratingKeyword(rating: number | null | undefined): string | null {
  if (!rating || rating < 1 || rating > 5) return null;
  return `Rating-${rating}`;
}

/**
 * Append the "Rating-N" keyword derived from `rating` to an existing keyword
 * list. Case-insensitive de-dup keeps re-imports stable and respects any
 * tooling that already wrote an identical tag into the file itself.
 */
export function mergeRatingKeyword(keywords: string[], rating: number | null): string[] {
  const extra = ratingKeyword(rating);
  if (!extra) return keywords;
  const lower = extra.toLowerCase();
  if (keywords.some((k) => k.toLowerCase() === lower)) return keywords;
  return [...keywords, extra];
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v
      .map((x) => (typeof x === "string" ? repairMojibake(x.trim()) : ""))
      .filter((x) => x.length > 0);
  }
  const s = asString(v);
  if (!s) return [];
  // Some encoders store keywords as a single semicolon- or comma-separated string.
  return s
    .split(/[;,]/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

/**
/** Internal result from date-extraction helpers. */
interface DateHit {
  /** Base ISO-8601 date string, midnight UTC when no time was found. */
  iso: string;
  /** True when HH:MM:SS was actually parsed (not synthesised). */
  hasTime: boolean;
  /** Index in the input string where the date match ends. */
  matchEnd: number;
}

/**
 * Try to extract a date (and optional time) from a filename or its containing
 * directory path when EXIF metadata is absent.
 *
 * Resolution order (most → least precise):
 *   1. Full date ± time in basename  (YYYY-MM-DD, YYYYMMDD, "… at HH.MM.SS", …)
 *   2. Year-month in basename        (YYYY-MM / YYYY_MM)
 *   3. 4-digit year in basename      (1940 – current year)
 *   4. Same three patterns on each directory component (innermost first)
 *
 * When no time is embedded, a sequence number found in the remainder of the
 * basename is converted to HH:MM:SS so that photos with ascending filenames
 * also sort ascending within the same day.
 *
 * Returns an ISO-8601 string (UTC) or null when nothing useful is found.
 * Partial dates are anchored to the first of the month / year.
 */
export function extractDateFromFilename(filename: string): string | null {
  const name = path.basename(filename, path.extname(filename));

  const hit = tryFullDate(name) ?? tryYearMonth(name) ?? tryYearOnly(name);
  if (hit) {
    if (hit.hasTime) return hit.iso;
    return applySequence(hit.iso, findSequenceNumber(name.slice(hit.matchEnd)));
  }

  // Walk directory components innermost-first as a last resort.
  // When the date comes from the directory, use the full basename for the sequence.
  const dir = path.dirname(filename);
  if (dir && dir !== ".") {
    for (const part of dir.split(path.sep).filter(Boolean).reverse()) {
      const dirHit = tryFullDate(part) ?? tryYearMonth(part) ?? tryYearOnly(part);
      if (dirHit) {
        if (dirHit.hasTime) return dirHit.iso;
        return applySequence(dirHit.iso, findSequenceNumber(name));
      }
    }
  }

  return null;
}

/** Full date (YYYY-MM-DD or YYYYMMDD) with optional time. */
function tryFullDate(s: string): DateHit | null {
  // ISO-like: YYYY-MM-DD / YYYY_MM_DD / YYYY.MM.DD + optional " at " / T / _ / - + HH:MM:SS
  const isoRe = /(\d{4})[-_.](\d{2})[-_.](\d{2})(?:(?:[-_T ]| at )(\d{2})[-:_.](\d{2})[-:_.](\d{2}))?/;
  const isoMatch = s.match(isoRe);
  if (isoMatch) {
    const [full, y, mo, d, h, mi, sec] = isoMatch;
    if (isPlausibleDate(+y, +mo, +d)) {
      const hasTime = !!(h && mi && sec && isPlausibleTime(+h, +mi, +sec));
      const time = hasTime ? `${h}:${mi}:${sec}` : "00:00:00";
      return {
        iso: new Date(`${y}-${mo}-${d}T${time}.000Z`).toISOString(),
        hasTime,
        matchEnd: isoMatch.index! + full.length,
      };
    }
  }

  // Compact YYYYMMDD optionally followed by _HHMMSS / -HHMMSS / THHMMSS
  const compactRe = /(?<!\d)(\d{4})(\d{2})(\d{2})(?:[-_T](\d{2})(\d{2})(\d{2}))?(?!\d)/;
  const compactMatch = s.match(compactRe);
  if (compactMatch) {
    const [full, y, mo, d, h, mi, sec] = compactMatch;
    if (isPlausibleDate(+y, +mo, +d)) {
      const hasTime = !!(h && mi && sec && isPlausibleTime(+h, +mi, +sec));
      const time = hasTime ? `${h}:${mi}:${sec}` : "00:00:00";
      return {
        iso: new Date(`${y}-${mo}-${d}T${time}.000Z`).toISOString(),
        hasTime,
        matchEnd: compactMatch.index! + full.length,
      };
    }
  }

  return null;
}

/** Year + month only, e.g. "Kinderturnen 2010-11" → 2010-11-01T00:00:00Z */
function tryYearMonth(s: string): DateHit | null {
  // YYYY-MM or YYYY_MM not followed by another separator+digit (would be full date)
  const m = s.match(/(?<!\d)(\d{4})[-_](\d{2})(?![-_.\d])/);
  if (m) {
    const [full, y, mo] = m;
    if (isPlausibleDate(+y, +mo, 1)) {
      return {
        iso: new Date(`${y}-${mo}-01T00:00:00.000Z`).toISOString(),
        hasTime: false,
        matchEnd: m.index! + full.length,
      };
    }
  }
  return null;
}

/** 4-digit year in the plausible photo range, e.g. "Urlaub 2019" → 2019-01-01T00:00:00Z */
function tryYearOnly(s: string): DateHit | null {
  const currentYear = new Date().getFullYear();
  const m = s.match(/(?<!\d)(\d{4})(?!\d)/);
  if (m) {
    const y = +m[1];
    if (y >= 1940 && y <= currentYear) {
      return {
        iso: new Date(`${y}-01-01T00:00:00.000Z`).toISOString(),
        hasTime: false,
        matchEnd: m.index! + m[0].length,
      };
    }
  }
  return null;
}

/**
 * Find the last run of digits in `s` that looks like a sequence counter:
 * 1–6 digits, not a 4-digit year in the plausible photo range.
 * Returns the numeric value, or null if nothing suitable is found.
 */
function findSequenceNumber(s: string): number | null {
  const currentYear = new Date().getFullYear();
  const groups = [...s.matchAll(/\d+/g)];
  for (const g of groups.reverse()) {
    const n = +g[0];
    const len = g[0].length;
    if (len >= 1 && len <= 6 && !(len === 4 && n >= 1940 && n <= currentYear)) {
      return n;
    }
  }
  return null;
}

/**
 * Replace the midnight time in an ISO date string with one derived from a
 * sequence number so that ascending filenames produce ascending timestamps.
 * `seq % 86400` maps any counter to a valid HH:MM:SS within one day.
 */
function applySequence(iso: string, seq: number | null): string {
  if (seq === null) return iso;
  const totalSec = seq % 86400;
  const h = Math.floor(totalSec / 3600).toString().padStart(2, "0");
  const m = Math.floor((totalSec % 3600) / 60).toString().padStart(2, "0");
  const s = (totalSec % 60).toString().padStart(2, "0");
  return `${iso.slice(0, 10)}T${h}:${m}:${s}.000Z`;
}

function isPlausibleDate(y: number, m: number, d: number): boolean {
  return y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

function isPlausibleTime(h: number, m: number, s: number): boolean {
  return h <= 23 && m <= 59 && s <= 59;
}

/**
 * Locate an XMP sidecar file for the given image, following the conventions
 * used by Lightroom Classic, darktable, digiKam and RawTherapee:
 *
 *   1. `<filePath>.xmp`         — the extension is appended (e.g. `photo.jpg.xmp`)
 *   2. `<basename>.xmp`         — the image extension is replaced (e.g. `photo.xmp`)
 *
 * The first existing candidate wins. Returns `null` if no sidecar is found.
 *
 * Exported for tests.
 */
export function findXmpSidecarPath(filePath: string): string | null {
  const candidates = [
    `${filePath}.xmp`,
    `${filePath}.XMP`,
    filePath.replace(/\.[^.]+$/, ".xmp"),
    filePath.replace(/\.[^.]+$/, ".XMP"),
  ];
  for (const c of candidates) {
    if (c === filePath) continue; // guard against files that are themselves .xmp
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* ignore — fall through to next candidate */
    }
  }
  return null;
}

/**
 * Parse a standalone XMP sidecar file with exifr and return the raw tag map.
 * Returns `null` on read or parse errors so the caller can fall back to the
 * embedded metadata.
 */
async function parseXmpSidecar(sidecarPath: string): Promise<Record<string, any> | null> {
  try {
    const buf = await fs.promises.readFile(sidecarPath);
    // exifr.parse accepts a Buffer and auto-detects the format. Standalone
    // .xmp packets carry only XMP data, but we keep iptc enabled in case the
    // file actually wraps a JPEG with an XMP-only producer pipeline.
    const data = await exifr.parse(buf, { xmp: true, iptc: true, gps: true });
    return (data as Record<string, any>) ?? null;
  } catch (err: any) {
    console.warn(`[xmp-sidecar] failed to parse ${sidecarPath}:`, err?.message ?? err);
    return null;
  }
}

/**
 * Extract EXIF, IPTC and XMP metadata from an image file. Exported for tests.
 *
 * If an external XMP sidecar file exists alongside the image (see
 * `findXmpSidecarPath`), its values take precedence over the embedded
 * metadata — sidecars represent the user's intentional edits in tools like
 * Lightroom or darktable. Merge priority (highest → lowest):
 *   sidecar XMP → embedded XMP → embedded IPTC → embedded EXIF
 *
 * Always returns a defined object — on parse errors every field falls back to
 * its "not present" value (null / empty array) so callers don't need to handle
 * exceptions.
 */
export async function getExifMetadata(filePath: string, originalFilename?: string): Promise<ExifMetadata> {
  const empty: ExifMetadata = {
    takenAt: null,
    latitude: null,
    longitude: null,
    description: null,
    keywords: [],
    rating: null,
    author: null,
    headline: null,
    title: null,
    copyright: null,
    credit: null,
    city: null,
    state: null,
    country: null,
    rating: null,
  };
  try {
    const embedded = await exifr.parse(filePath, { gps: true, xmp: true, iptc: true });
    // Probe for an external `.xmp` sidecar (Lightroom / darktable / digiKam
    // workflow). Sidecar values represent the user's intentional edits and
    // therefore take precedence over the embedded metadata.
    const sidecarPath = findXmpSidecarPath(filePath);
    const sidecar = sidecarPath ? await parseXmpSidecar(sidecarPath) : null;
    // Shallow merge so any tag present in the sidecar wins. Embedded keys
    // that the sidecar does not redefine survive untouched.
    const data: Record<string, any> = {
      ...(embedded ?? {}),
      ...(sidecar ?? {}),
    };
    // `taken_at` is the photo's wall-clock (see normalizeClientCapturedAt),
    // so the EXIF digits are kept as they are. `toISOString()` on exifr's
    // Date shifted every photo by the server's UTC offset whenever the
    // container ran with a TZ other than UTC — one hour in winter, two in
    // summer — while the storage path (read back in that TZ) stayed right.
    let takenAt: string | null = exifWallClock(data?.DateTimeOriginal) ?? exifWallClock(data?.CreateDate);
    if (!takenAt) {
      // Fall back to IPTC DateCreated/TimeCreated when EXIF timestamps are missing.
      takenAt = parseIptcDate(data?.DateCreated, data?.TimeCreated);
    }
    // Last resort: parse a date from the original filename when all metadata is absent.
    // Combine originalFilename (correct basename) with the directory of filePath so that
    // parent directories like "2011-12-22 Yra" are still visible to the parser.
    if (!takenAt) {
      const pathToSearch = originalFilename
        ? path.join(path.dirname(filePath), originalFilename)
        : filePath;
      takenAt = extractDateFromFilename(pathToSearch);
    }
    // Description — prefer EXIF/XMP fields, fall back to IPTC Caption-Abstract.
    // exifr normalizes XMP dc:description to lowercase `description`.
    const fix = (s: string | null) => (s ? fixMacRomanMojibake(s) : null);
    const description: string | null = fix(
      asString(data?.ImageDescription) ??
      asString(data?.Description) ??
      asString(data?.description) ??
      asString(data?.UserComment) ??
      asString(data?.Caption) ??
      asString(data?.["Caption-Abstract"]) ??
      null
    );
    // Keywords — IPTC Keywords or XMP dc:subject (exifr emits `subject`).
    const keywords = asStringArray(
      data?.Keywords ?? data?.subject
    ).map(k => fixMacRomanMojibake(k));
    const author = fix(
      asString(data?.Byline) ??
      asString(data?.["By-line"]) ??
      asString(data?.Artist) ??
      asString(data?.Creator) ??
      asString(data?.creator) ??
      null
    );
    const headline = fix(asString(data?.Headline));
    // XMP dc:title — exifr normalises to lowercase `title`.
    const title = fix(asString(data?.title));
    const copyright = fix(
      asString(data?.CopyrightNotice) ??
      asString(data?.Copyright) ??
      asString(data?.Rights) ??
      asString(data?.rights) ??
      null
    );
    const credit = fix(asString(data?.Credit));
    const city = fix(asString(data?.City));
    const state = fix(asString(data?.["Province-State"]) ?? asString(data?.State));
    const country = fix(
      asString(data?.["Country-PrimaryLocationName"]) ??
      asString(data?.Country) ??
      null
    );
    const rating = parseXmpRating(data?.Rating ?? data?.rating);
    return {
      takenAt,
      latitude: finiteOrNull(data?.latitude),
      longitude: finiteOrNull(data?.longitude),
      description,
      keywords,
      rating,
      author,
      headline,
      title,
      copyright,
      credit,
      city,
      state,
      country,
      rating,
    };
  } catch (err) {
    console.error("Error parsing EXIF data:", err);
    return empty;
  }
}

async function getExifDate(filePath: string): Promise<string | null> {
  return (await getExifMetadata(filePath)).takenAt;
}

interface GeocodeResult {
  /** Concise location, e.g. "Schlossplatz 4, Stuttgart" */
  displayName: string;
  /** Short label for title bars, e.g. "Schlossplatz" or "Stuttgart" */
  shortName: string | null;
  city: string | null;
  country: string | null;
}

/**
 * Build a concise location string from Nominatim address components.
 * Format: "Straße Hausnr, Stadt" (German style: house number after street).
 * Falls back gracefully when fields are missing.
 */
function buildLocationName(addr: Record<string, any>): { displayName: string; shortName: string | null } {
  const road = addr.road ?? addr.pedestrian ?? addr.footway ?? addr.path ?? null;
  const houseNumber = addr.house_number ?? null;
  const city = addr.city ?? addr.town ?? addr.village ?? addr.municipality ?? null;
  const tourism = addr.tourism ?? addr.amenity ?? addr.building ?? addr.leisure ?? null;

  // Short name: most specific place identifier for title bars
  const shortName = tourism ?? road ?? city ?? null;

  // Build concise display name
  const parts: string[] = [];

  // Street + house number (German format: "Straße 4")
  if (road) {
    parts.push(houseNumber ? `${road} ${houseNumber}` : road);
  } else if (tourism) {
    parts.push(tourism);
  }

  // City (only if different from what we already have)
  if (city && city !== road && city !== tourism) {
    parts.push(city);
  }

  const displayName = parts.join(", ");
  return { displayName, shortName };
}

/**
 * Reverse-geocode `(lat, lon)` into a display-ready GeocodeResult.
 *
 * Two-tier lookup:
 *   1. Local geo service if its PostGIS database covers the point.
 *      No network egress, no rate limit, sub-millisecond ST_DWithin
 *      query against the in-cluster Postgres.
 *   2. Public Nominatim as a fallback when (a) no region covers the
 *      coordinate, or (b) the geo call fails. The fallback inherits
 *      the historical 1 req/s budget enforced by the geocoding
 *      scan-worker's concurrency=1 setting.
 */
async function reverseGeocode(lat: number, lon: number): Promise<GeocodeResult> {
  const empty: GeocodeResult = { displayName: "", shortName: null, city: null, country: null };

  // 1) Local geo service.
  try {
    const match = await pickRegion(lat, lon);
    if (match) {
      const result = await getGeoClient().reverse(match.postgresDb, lat, lon);
      // Record the region as used (diagnostic last_used_at column).
      // Best-effort — a failed bump must not fail the geocoding.
      await markUsed(match.slug).catch(() => {});
      return assembleGeocodeResult(result.address, result.display_name);
    }
  } catch (err) {
    console.warn(
      `[photo] geo reverse-geocode failed for (${lat}, ${lon}); falling back to public Nominatim:`,
      (err as Error).message ?? err,
    );
  }

  // 2) Public Nominatim fallback.
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&accept-language=de,en,local`;
    const res = await fetch(url, {
      headers: { "User-Agent": "fk-encore-photo-app/1.0" },
    });
    if (!res.ok) return empty;
    const data = await res.json() as Record<string, any>;
    return assembleGeocodeResult(data.address ?? {}, data.display_name);
  } catch (err) {
    console.error("Nominatim reverse geocoding failed:", err);
    return empty;
  }
}

/**
 * Turn an address object (Nominatim-shaped, whether it came from the
 * geo service or public Nominatim) plus the upstream display_name into
 * the canonical GeocodeResult.
 */
function assembleGeocodeResult(
  addr: Record<string, any>,
  upstreamDisplayName: string | undefined,
): GeocodeResult {
  const city = addr.city ?? addr.town ?? addr.village ?? addr.municipality ?? null;
  const country = addr.country ?? null;
  const { displayName, shortName } = buildLocationName(addr);
  return {
    displayName: displayName || city || upstreamDisplayName || "",
    shortName,
    city,
    country,
  };
}

async function geocodePhotoLocation(photoId: number, lat: number, lon: number): Promise<void> {
  const geo = await reverseGeocode(lat, lon);
  await dbExec(
    db.update(photos)
      .set({
        location_name: geo.displayName || null,
        location_short: geo.shortName || null,
        location_city: geo.city,
        location_country: geo.country,
      })
      .where(eq(photos.id, photoId))
  );
}

/**
 * Build location fields directly from the IPTC location block written into the
 * file (e.g. by Lightroom's Map module or camera apps like Halide). Returns a
 * partial update payload or null if no IPTC location data is present.
 *
 * Using these values lets us skip the Nominatim round-trip on upload.
 *
 * Exported for unit tests.
 */
/**
 * Build the description string written to `photos.description`.
 *
 * Base text comes from EXIF/XMP description (with IPTC Caption-Abstract /
 * IPTC Headline as fallbacks). If XMP dc:title is also present and not
 * already contained in the base, it is appended, separated by a blank line.
 */
export function combineDescription(meta: ExifMetadata): string | null {
  const base = meta.description ?? meta.headline ?? null;
  const title = meta.title;
  if (!base && !title) return null;
  if (!base) return title;
  if (!title || base.includes(title)) return base;
  return `${base}\n\n${title}`;
}

export function iptcLocationUpdate(meta: ExifMetadata): {
  location_name: string;
  location_short: string | null;
  location_city: string | null;
  location_country: string | null;
} | null {
  const city = meta.city;
  const state = meta.state;
  const country = meta.country;
  if (!city && !state && !country) return null;
  // Display name follows the same shape reverseGeocode produces: "City, Country".
  const displayParts = [city ?? state, country].filter((p): p is string => !!p);
  const displayName = displayParts.join(", ");
  return {
    location_name: displayName,
    location_short: city ?? state ?? null,
    location_city: city,
    location_country: country,
  };
}

/**
 * Scan-queue job handler for geocoding.
 * 1. If the photo has no GPS coordinates, tries EXIF extraction.
 * 2. If GPS is available, calls Nominatim for reverse-geocoding.
 * 3. Succeeds silently when no GPS data exists (nothing to geocode).
 */
export async function indexPhotoGeocoding(photoId: number, force = false): Promise<void> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, photoId))
  );
  if (!photo) return;

  let lat = photo.latitude;
  let lon = photo.longitude;
  let iptcLoc: ReturnType<typeof iptcLocationUpdate> = null;

  // Try EXIF extraction if no GPS stored yet — or to discover IPTC location.
  const filePath = getPhotoDiskPath(photo);
  if (fs.existsSync(filePath)) {
    const exifMeta = await getExifMetadata(filePath);
    if ((lat === null || lon === null) && exifMeta.latitude !== null && exifMeta.longitude !== null) {
      lat = exifMeta.latitude;
      lon = exifMeta.longitude;
      await dbExec(
        db.update(photos).set({ latitude: lat, longitude: lon }).where(eq(photos.id, photoId))
      );
    }
    iptcLoc = iptcLocationUpdate(exifMeta);
  }

  // Already has a location name — skip unless this is a forced rescan
  if (photo.location_name && !force) return;

  // Prefer IPTC location block written by the camera / Lightroom — it's free
  // and avoids a Nominatim round-trip.
  if (iptcLoc) {
    await dbExec(
      db.update(photos).set(iptcLoc).where(eq(photos.id, photoId))
    );
    return;
  }

  // No GPS available at all — nothing to geocode.
  if (lat === null || lon === null) return;

  await geocodePhotoLocation(photoId, lat, lon);
}

// ---------- Photos ----------

/**
 * Check whether a photo with the given SHA-256 hash already exists for the
 * user. Used by the upload UI to detect duplicates client-side before
 * transferring the file.
 */
export async function checkPhotoHashLogic(
  userId: number,
  hash: string
): Promise<{ exists: boolean; photoId?: number }> {
  const existing = await dbFirst<{ id: number }>(
    db.select({ id: photos.id })
      .from(photos)
      .where(and(eq(photos.user_id, userId), eq(photos.hash, hash)))
  );
  return existing ? { exists: true, photoId: existing.id } : { exists: false };
}

/**
 * Batch variant of {@link checkPhotoHashLogic}: given a list of full-file
 * SHA-256 hashes (metadata + pixel data), returns the subset the user already
 * has. The iOS sync compares every photo in the library against the server, so
 * one batched round-trip replaces thousands of individual /photos/check-hash
 * calls (issue #432). Hashes are normalised and de-duplicated; malformed
 * entries are silently dropped.
 *
 * Besides the plain `existing` list the response carries `matches`, pairing
 * every known hash with its photo id. The client needs the id to reconcile
 * album membership for photos it skips as "already on the server": without it
 * a photo that exists but was never added to the target album stayed out of
 * that album forever, because the sync skips it on every single run and album
 * membership was only ever created on the upload path.
 */
export async function checkPhotoFullHashesLogic(
  userId: number,
  hashes: string[],
): Promise<{ existing: string[]; matches: { hash: string; photoId: number }[] }> {
  const normalized = Array.from(new Set(
    (hashes ?? [])
      .map((h) => (h ?? "").trim().toLowerCase())
      .filter((h) => /^[a-f0-9]{64}$/.test(h)),
  ));
  if (normalized.length === 0) return { existing: [], matches: [] };

  const rows = await dbAll<{ id: number; hash: string | null }>(
    db.select({ id: photos.id, hash: photos.hash })
      .from(photos)
      .where(and(eq(photos.user_id, userId), inArray(photos.hash, normalized))),
  );
  // Lowest id wins when the same hash somehow maps to several rows, so the
  // client's album reconciliation is deterministic across runs.
  const byHash = new Map<string, number>();
  for (const row of rows) {
    if (!row.hash) continue;
    const current = byHash.get(row.hash);
    if (current === undefined || row.id < current) byHash.set(row.hash, row.id);
  }
  const existing = normalized.filter((h) => byHash.has(h));
  return {
    existing,
    matches: existing.map((hash) => ({ hash, photoId: byHash.get(hash)! })),
  };
}

/**
 * Thrown by the upload routines when the user already has a photo with the
 * same SHA-256 content hash. Carries the existing photo's id so callers can
 * still operate on the duplicate (e.g. add it to a target album).
 */
export class PhotoAlreadyExistsError extends Error {
  constructor(public readonly existingPhotoId: number) {
    super("PHOTO_ALREADY_EXISTS");
    this.name = "PhotoAlreadyExistsError";
  }
}

/**
 * Merges metadata from a fresh upload (exifMeta + favorite intent) into an
 * already-existing photo record. Used in both duplicate paths (hash-match
 * and taken_at fallback) so re-uploading the same photo from iOS after the
 * user edited Date / Description / Keywords / Favorite in the Photos app
 * propagates the changes instead of silently dropping them (issue #303).
 *
 * Backfill rules — never overwrite user data on the server with an empty value:
 *   - taken_at:     fill if existing is NULL (a precise EXIF-derived timestamp
 *                   is always better than the server's NULL).
 *   - description:  the device is authoritative when it sends an explicit
 *                   caption (`deviceDescription`) — a re-share with an edited
 *                   caption overwrites the stored value, mirroring the
 *                   metadata-only sync path. Without that header we only
 *                   backfill from re-uploaded EXIF when the existing record
 *                   has none, so a server-side edit is never clobbered.
 *   - keywords:     union with existing — never lose tags the user added on
 *                   the server.
 *   - lat/lon:      backfill when existing has none.
 *   - location_*:   backfill from IPTC block when existing has none.
 *   - favorite:     when the new upload flags the photo as favourite (or
 *                   carries XMP rating ≥ 4) we promote the curation row to
 *                   "favorite". We never demote on re-upload — un-favouriting
 *                   propagates via the dedicated PATCH /photos/:id/curation
 *                   path so it can also work for photos that were never
 *                   re-uploaded.
 *   - device_asset_id: backfilled when the existing row has none, so the next
 *                   re-upload of the same asset dedups via the fast asset-id
 *                   path instead of relying on the content hashes.
 */
export async function mergeUploadMetadataIntoExisting(
  userId: number,
  existingPhotoId: number,
  exifMeta: ExifMetadata,
  isFavorite: boolean,
  imageDataHash: string | null = null,
  fullHash: string | null = null,
  deviceAssetId: string | null = null,
  deviceDescription?: string,
): Promise<void> {
  const existing = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, existingPhotoId))
  );
  if (!existing) return;

  const updates: Partial<typeof photos.$inferInsert> = {};

  // Backfill the image-data hash on rows uploaded before the hash-sync
  // protocol existed, so future metadata-only syncs (issue #432) can find
  // this photo by its pixel-data hash.
  if (imageDataHash && !existing.image_data_hash) {
    updates.image_data_hash = imageDataHash;
  }

  // Adopt the client's identity hash so the next /photos/sync/check
  // recognises the photo. Without this a pre-protocol row keeps its body
  // digest as `hash`, never matches the client's composite hash, and gets
  // re-uploaded on every sync. Only the exact hash-match dedup path passes
  // fullHash — the fuzzy taken_at path leaves it null.
  if (fullHash && fullHash !== existing.hash) {
    updates.hash = fullHash;
  }

  // Backfill the device asset id on rows that predate the asset-id protocol so
  // the next re-upload of this asset dedups via the fast device_asset_id path.
  if (deviceAssetId && !existing.device_asset_id) {
    updates.device_asset_id = deviceAssetId;
  }

  if (!existing.taken_at && exifMeta.takenAt) {
    updates.taken_at = exifMeta.takenAt;
  }

  // Description. When the device sent an explicit X-Description header
  // (`deviceDescription` is a string, possibly empty) it is authoritative — a
  // re-share with an edited caption overwrites the stored value. Without the
  // header we only backfill from the file's EXIF/IPTC, so a server-side edit
  // is never clobbered. The authoritative change is applied after the batch
  // update via updatePhotoDescriptionLogic (EXIF write-back + realtime).
  let pendingDescription: string | null | undefined;
  if (deviceDescription !== undefined) {
    const incoming = deviceDescription.trim() || null;
    if (incoming !== (existing.description ?? null)) {
      pendingDescription = incoming;
    }
  } else {
    const incomingDescription = combineDescription(exifMeta);
    if (incomingDescription && !(existing.description ?? "").trim()) {
      updates.description = incomingDescription;
    }
  }

  const incomingKeywords = mergeRatingKeyword(exifMeta.keywords, exifMeta.rating);
  if (incomingKeywords.length > 0) {
    const merged = mergeKeywordSets(existing.keywords ?? [], incomingKeywords);
    if (merged.length !== (existing.keywords ?? []).length) {
      updates.keywords = merged;
    }
  }

  if (existing.latitude === null && exifMeta.latitude !== null) {
    updates.latitude = exifMeta.latitude;
  }
  if (existing.longitude === null && exifMeta.longitude !== null) {
    updates.longitude = exifMeta.longitude;
  }

  // Only fill in IPTC location block when the existing record has nothing —
  // avoid clobbering Nominatim results that may already be more accurate.
  if (!existing.location_name) {
    const iptcLoc = iptcLocationUpdate(exifMeta);
    if (iptcLoc) Object.assign(updates, iptcLoc);
  }

  if (Object.keys(updates).length > 0) {
    await dbExec(
      db.update(photos).set(updates).where(eq(photos.id, existingPhotoId))
    );
  }

  // Device-authoritative caption change: route through the dedicated logic so
  // the EXIF write-back and realtime fan-out match a normal edit. Best-effort —
  // a hiccup here must not fail the duplicate response.
  if (pendingDescription !== undefined) {
    try {
      await updatePhotoDescriptionLogic(userId, existingPhotoId, pendingDescription, {
        fromDeviceSync: true,
      });
    } catch (err) {
      console.error(`Duplicate upload: description update failed for photo ${existingPhotoId}:`, err);
    }
  }

  if (isFavorite || (exifMeta.rating !== null && exifMeta.rating >= 4)) {
    await dbExec(
      db.insert(photoCuration)
        .values({ user_id: userId, photo_id: existingPhotoId, status: "favorite" })
        .onConflictDoUpdate({
          target: [photoCuration.user_id, photoCuration.photo_id],
          set: { status: "favorite", updated_at: sql`NOW()` },
        })
    );
  }
}

/** Metadata carried by a hash-based metadata-only sync (issue #432). */
/**
 * Applies the device's favourite state to a photo on a hash-sync re-upload.
 * Promotes to / demotes from "favorite" but never clobbers a "hidden"
 * curation. Best-effort: a write-back hiccup must not fail the sync.
 */
async function applySyncFavorite(
  userId: number,
  photoId: number,
  isFavorite: boolean,
): Promise<void> {
  const cur = await dbFirst<{ status: CurationStatus }>(
    db.select({ status: photoCuration.status }).from(photoCuration).where(and(
      eq(photoCuration.user_id, userId),
      eq(photoCuration.photo_id, photoId),
    )),
  );
  const curStatus: CurationStatus = cur?.status ?? "visible";
  try {
    if (isFavorite && curStatus !== "favorite") {
      await updatePhotoCurationLogic(userId, photoId, "favorite");
    } else if (!isFavorite && curStatus === "favorite") {
      await updatePhotoCurationLogic(userId, photoId, "visible");
    }
  } catch (err) {
    console.error(`Sync favorite update failed for photo ${photoId}:`, err);
  }
}

export interface MetadataSyncInput {
  /** SHA-256 of the image pixel data only — the primary lookup key. */
  imageDataHash?: string | null;
  /**
   * iOS PHAsset.localIdentifier (X-Asset-Id) — a fallback lookup key used when
   * the image-data hash misses. Only accepted as a metadata-only match when the
   * candidate photo's pixels are unchanged (see tryMetadataOnlySync).
   */
  deviceAssetId?: string | null;
  /**
   * SHA-256 of the complete file (metadata + pixel data) as it now exists on
   * the device. Stored as `hash` so the next full-hash lookup recognises the
   * file and the client stops re-uploading it. Should always be supplied
   * alongside a metadata change.
   */
  fullHash?: string | null;
  /**
   * `undefined` leaves the description untouched; a string (including "")
   * overwrites it — the device is authoritative on this path.
   */
  description?: string | null;
  /**
   * `undefined` leaves the favourite flag untouched; a boolean sets it — the
   * device is authoritative and may also un-favourite the photo.
   */
  isFavorite?: boolean;
  /** Offset-aware capture timestamp; reduced to wall-clock before storing. */
  capturedAt?: string | null;
}

/**
 * Hash-based metadata-only sync (issue #432).
 *
 * When the iOS client re-uploads a photo whose pixel data the server already
 * has — only the EXIF/IPTC metadata changed — it sends the X-Image-Data-Hash
 * header (and X-Asset-Id). We look the photo up and, when found, apply the new
 * metadata in place instead of storing a second copy. The caller can then
 * answer the request before the (unchanged, possibly large) image body is
 * transferred, sparing the client's bandwidth.
 *
 * Lookup order: image_data_hash (pixel identity) first, then device_asset_id
 * as a fallback — the latter only when the candidate's pixels are unchanged, so
 * an actual photo edit is still stored as a new file.
 *
 * The device is authoritative: a present `description` / `isFavorite` /
 * `capturedAt` overwrites the server value (favourites may also be removed).
 * Absent fields are left untouched.
 *
 * Returns the matched photo id, or `null` when no existing photo matches — the
 * caller should then fall back to a full upload.
 */
export async function tryMetadataOnlySync(
  userId: number,
  input: MetadataSyncInput,
): Promise<{ photoId: number } | null> {
  // Primary lookup: the image-data hash identifies the pixel content.
  let existing = input.imageDataHash
    ? await dbFirst<typeof photos.$inferSelect>(
        db.select().from(photos).where(and(
          eq(photos.user_id, userId),
          eq(photos.image_data_hash, input.imageDataHash),
        )),
      )
    : undefined;

  // Fallback lookup: device_asset_id (PHAsset.localIdentifier). Only accepted
  // as a metadata-only match when the pixels are unchanged — a candidate that
  // carries a different image_data_hash was edited and must be stored as a new
  // file, so we return null and let the caller upload it.
  if (!existing && input.deviceAssetId) {
    const candidate = await dbFirst<typeof photos.$inferSelect>(
      db.select().from(photos).where(and(
        eq(photos.user_id, userId),
        eq(photos.device_asset_id, input.deviceAssetId),
      )),
    );
    if (candidate) {
      const pixelsChanged =
        !!input.imageDataHash &&
        !!candidate.image_data_hash &&
        candidate.image_data_hash !== input.imageDataHash;
      if (!pixelsChanged) existing = candidate;
    }
  }

  if (!existing) return null;

  // Apply each field through its dedicated update path so EXIF write-back and
  // realtime fan-out stay consistent with a normal edit. Each step is
  // best-effort: a write-back hiccup on one field must not abort the others or
  // fail the whole sync (the client would otherwise retry the full upload).
  if (input.capturedAt != null) {
    // Compare wall-clock with wall-clock: the column reads back as
    // "YYYY-MM-DD HH:MM:SS", so comparing it with the "…Z" form was never
    // equal and every sync rewrote the date — and the file's EXIF.
    const normalized = normalizeClientCapturedAt(input.capturedAt);
    if (normalized && normalized !== exifWallClock(existing.taken_at)) {
      try {
        await updatePhotoDateLogic(userId, existing.id, normalized);
      } catch (err) {
        console.error(`Metadata sync: date update failed for photo ${existing.id}:`, err);
      }
    }
  }

  if (input.description !== undefined) {
    const incoming = input.description?.trim() || null;
    if (incoming !== (existing.description ?? null)) {
      try {
        await updatePhotoDescriptionLogic(userId, existing.id, incoming, { fromDeviceSync: true });
      } catch (err) {
        console.error(`Metadata sync: description update failed for photo ${existing.id}:`, err);
      }
    }
  }

  if (input.isFavorite !== undefined) {
    await applySyncFavorite(userId, existing.id, input.isFavorite);
  }

  // Refresh the stored keys so the next sync/check recognises the photo and a
  // later device_asset_id lookup keeps working.
  const hashUpdates: Partial<typeof photos.$inferInsert> = {};
  if (input.fullHash && input.fullHash !== existing.hash) {
    hashUpdates.hash = input.fullHash;
  }
  if (!existing.image_data_hash && input.imageDataHash) {
    hashUpdates.image_data_hash = input.imageDataHash;
  }
  if (!existing.device_asset_id && input.deviceAssetId) {
    hashUpdates.device_asset_id = input.deviceAssetId;
  }
  if (Object.keys(hashUpdates).length > 0) {
    await dbExec(db.update(photos).set(hashUpdates).where(eq(photos.id, existing.id)));
  }

  return { photoId: existing.id };
}

/**
 * Returns the union of two keyword arrays preserving the order of the
 * existing array (so server-side ordering edits survive a re-upload) and
 * appending any new keywords from the incoming set.
 */
function mergeKeywordSets(existing: string[], incoming: string[]): string[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((k) => k.toLowerCase()));
  const merged = [...existing];
  for (const k of incoming) {
    const key = k.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(k);
    }
  }
  return merged;
}

/**
 * Hash-sync metadata that the iOS client supplies as upload headers
 * (X-Image-Data-Hash, X-Full-Hash, X-Description) — see issue #432.
 */
export interface UploadSyncMeta {
  /** SHA-256 of the image pixel data only. Persisted as `image_data_hash`. */
  imageDataHash?: string | null;
  /**
   * The client's full identity hash, covering pixels *and* every syncable
   * property (caption, favourite, capture date). The client computes it
   * itself — it is not a hash of the uploaded bytes, because iOS keeps
   * caption/favourite outside the file. Persisted as `hash` so the
   * /photos/sync/check lookup recognises the photo on the next sync.
   */
  fullHash?: string | null;
  /**
   * `undefined` falls back to the description embedded in the file's IPTC;
   * a string (incl. "") is used verbatim — the device is authoritative.
   */
  description?: string;
  /** iOS PHAsset.localIdentifier — stable dedup key independent of byte content. */
  deviceAssetId?: string | null;
  /**
   * Client-supplied GPS fallback. iOS's `PHAssetResource.requestData` for the
   * `.photo` type was observed to return EXIF-stripped bytes in the background-
   * upload context — no GPS, no DateTimeOriginal. The client reads
   * `PHAsset.location` separately (PhotoKit keeps it in its own database) and
   * forwards it as `X-GPS-Lat` / `X-GPS-Lng` headers; the server uses these
   * only when the file's EXIF carries none.
   */
  clientLatitude?: number | null;
  clientLongitude?: number | null;
}

/**
 * Result of parsing the `POST /photos` upload request headers — the contract
 * the iOS client (`APIClient.uploadPhoto`) and Share Extension speak.
 */
export interface ParsedUploadHeaders {
  fileName: string;
  mimeType: string;
  isFavorite: boolean;
  clientCapturedAt: string | null;
  /** True when an `X-Description` header was present at all (incl. ""), which
   * makes the device authoritative over the file's embedded IPTC caption. */
  hasDescriptionHeader: boolean;
  sync: UploadSyncMeta;
  /** Date taken provided by the client (e.g., for collages, the oldest photo date). */
  dateTaken: string | null;
}

/**
 * Normalises a SHA-256 hash header to lowercase hex (only when it is exactly 64
 * hex chars, trimmed). Returns null when the header is absent or malformed.
 */
export function normalizeHashHeader(raw: string | string[] | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(v) ? v : null;
}

/**
 * Parse a finite floating-point GPS value (lat / lng / altitude) from an HTTP
 * header. Returns null when the header is absent, non-numeric, or NaN/∞.
 */
export function parseGpsHeader(raw: string | string[] | undefined): number | null {
  if (typeof raw !== "string") return null;
  const v = parseFloat(raw.trim());
  return Number.isFinite(v) ? v : null;
}

/**
 * Translates the raw `X-*` upload headers into the typed options the upload
 * pipeline consumes. Extracted from the `POST /photos` raw endpoint so the
 * client↔server header contract (header names, percent-decoding, the
 * `"true"`-favourite check, GPS string parsing, hash normalisation) can be
 * exercised by tests with the real production code — the endpoint calls this
 * exact function, so a test feeding it the iOS client's headers covers the
 * same parsing that runs in production.
 */
export function parseUploadHeaders(
  headers: Record<string, string | string[] | undefined>,
): ParsedUploadHeaders {
  const rawFileName = (headers["x-file-name"] as string) || "photo.jpg";
  // Client percent-encodes the filename to stay within ISO-8859-1 header limits.
  let fileName = rawFileName;
  try {
    fileName = decodeURIComponent(rawFileName);
  } catch {
    fileName = rawFileName;
  }

  const mimeType = (headers["content-type"] as string) || "image/jpeg";
  const isFavorite = headers["x-is-favorite"] === "true";

  const capturedAtHeader = headers["x-captured-at"];
  const clientCapturedAt = typeof capturedAtHeader === "string" ? capturedAtHeader : null;

  const imageDataHash = normalizeHashHeader(headers["x-image-data-hash"]);
  const fullHash = normalizeHashHeader(headers["x-full-hash"]);

  const descriptionHeader = headers["x-description"];
  const hasDescriptionHeader = typeof descriptionHeader === "string";
  let description: string | undefined;
  if (hasDescriptionHeader) {
    try {
      description = decodeURIComponent(descriptionHeader as string);
    } catch {
      description = descriptionHeader as string;
    }
  }

  const rawAssetId = headers["x-asset-id"];
  const deviceAssetId = typeof rawAssetId === "string" ? rawAssetId : null;

  const clientLatitude = parseGpsHeader(headers["x-gps-lat"]);
  const clientLongitude = parseGpsHeader(headers["x-gps-lng"]);

  const dateTakenHeader = headers["x-date-taken"];
  const dateTaken = typeof dateTakenHeader === "string" ? dateTakenHeader : null;

  return {
    fileName,
    mimeType,
    isFavorite,
    clientCapturedAt,
    hasDescriptionHeader,
    sync: {
      imageDataHash,
      fullHash,
      description: hasDescriptionHeader ? description : undefined,
      deviceAssetId,
      clientLatitude,
      clientLongitude,
    },
    dateTaken,
  };
}

/**
 * Replaces the stored file of an existing photo with freshly uploaded bytes,
 * matched by device_asset_id (issue #432). Used when the iOS client re-uploads
 * an asset whose pixels changed (an in-app edit) under the same
 * PHAsset.localIdentifier — the photo record is updated in place instead of a
 * duplicate being created. `tempPath` is consumed (moved into storage).
 */
async function replacePhotoContent(
  userId: number,
  existing: typeof photos.$inferSelect,
  opts: {
    tempPath: string;
    ext: string;
    mimeType: string;
    originalName: string;
    size: number;
    digest: string;
    exifMeta: ExifMetadata;
    imageDataHash: string | null;
    fullHash: string | null;
    isFavorite: boolean;
    description?: string;
  },
): Promise<Photo> {
  // Move the new bytes into a fresh storage slot (a new name also busts any
  // path-keyed thumbnail cache).
  const storageTs = pickStorageTimestamp(opts.exifMeta.takenAt ?? existing.taken_at);
  const { absPath: newAbsPath, relPath: newFilename } = await reserveStoragePath(storageTs, opts.ext);
  await fs.promises.rename(opts.tempPath, newAbsPath);

  const oldFilename = existing.filename;

  // The device is authoritative for the caption on a sync re-upload.
  const description = opts.description !== undefined
    ? (opts.description.trim() || null)
    : (combineDescription(opts.exifMeta) ?? existing.description ?? null);

  await dbExec(db.update(photos).set({
    filename: newFilename,
    original_name: opts.originalName,
    mime_type: opts.mimeType,
    size: opts.size,
    hash: opts.fullHash ?? opts.digest,
    image_data_hash: opts.imageDataHash,
    taken_at: opts.exifMeta.takenAt ?? existing.taken_at,
    description,
    // These describe the superseded pixels — null them so the re-scan
    // recomputes them for the new content.
    width: null,
    height: null,
    ai_quality_score: null,
    ai_quality_details: null,
    auto_crop: null,
  }).where(eq(photos.id, existing.id)));

  // Drop the superseded file and its cached thumbnails.
  const oldAbsPath = path.join(UPLOAD_DIR, oldFilename);
  if (oldAbsPath !== newAbsPath && fs.existsSync(oldAbsPath)) {
    await fs.promises.unlink(oldAbsPath).catch(() => {});
  }
  await deleteCachedThumbnails(oldFilename);

  // Favourite is authoritative on a hash-sync re-upload (the client always
  // sends X-Is-Favorite alongside X-Asset-Id).
  await applySyncFavorite(userId, existing.id, opts.isFavorite);

  // Re-scan: faces, quality and dimensions all changed with the new pixels.
  // Priority 1 so fresh user-driven uploads jump ahead of background work.
  enqueuePhotoScan(existing.id, userId, undefined, false, 1).then(() => triggerWorkers()).catch(err => {
    console.error("Replace re-scan enqueue error:", err);
  });

  const row = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, existing.id)),
  );
  return {
    id: row!.id,
    user_id: row!.user_id,
    filename: row!.filename,
    original_name: row!.original_name,
    mime_type: row!.mime_type,
    size: row!.size,
    hash: row!.hash ?? undefined,
    taken_at: row!.taken_at ?? undefined,
    created_at: row!.created_at ?? "",
    latitude: finiteOrNull(row!.latitude) ?? undefined,
    longitude: finiteOrNull(row!.longitude) ?? undefined,
    description: row!.description ?? undefined,
    keywords: row!.keywords ?? [],
  };
}

export async function uploadPhotoStream(
  userId: number,
  stream: IncomingMessage,
  originalName: string,
  mimeType: string,
  isFavorite: boolean = false,
  clientCapturedAt: string | null = null,
  sync: UploadSyncMeta = {},
  clientDateTaken: string | null = null,
): Promise<{ photo: Photo; replaced: boolean }> {
  const {
    imageDataHash = null,
    fullHash = null,
    deviceAssetId = null,
    clientLatitude = null,
    clientLongitude = null,
  } = sync;
  if (!SUPPORTED_MIME_TYPES.has(mimeType.toLowerCase().split(";")[0].trim())) {
    throw new Error("UNSUPPORTED_FILE_TYPE");
  }

  const ext = normalizeImageExt(originalName, mimeType);
  const tempName = `upload_${Date.now()}_${crypto.randomBytes(6).toString("hex")}${ext}`;
  const tempPath = path.join(UPLOAD_TMP_DIR, tempName);

  const fileStream = fs.createWriteStream(tempPath);
  let size = 0;
  const hash = crypto.createHash('sha256');

  // We need to track the size and calculate hash while streaming
  stream.on('data', (chunk) => {
    size += chunk.length;
    hash.update(chunk);
  });

  await pipeline(stream, fileStream);
  const digest = hash.digest('hex');

  // Extraction of EXIF data (date + GPS) after the file is saved
  const exifMeta = await getExifMetadata(tempPath, originalName);

  // Diagnostic log: trace whether the uploaded bytes carry GPS coordinates and
  // which dedup/replace branch the upload takes. Lets us tell apart the case
  // "iOS handed us GPS-less bytes" from "GPS is in the bytes but the server
  // path doesn't persist it" without device instrumentation.
  console.log("[uploadPhotoStream]", JSON.stringify({
    filename: originalName,
    mimeType,
    size,
    deviceAssetId,
    imageDataHashPrefix: imageDataHash ? imageDataHash.slice(0, 12) : null,
    fullHashPrefix: fullHash ? fullHash.slice(0, 12) : null,
    hasGps: exifMeta.latitude !== null && exifMeta.longitude !== null,
    latitude: exifMeta.latitude,
    longitude: exifMeta.longitude,
    takenAt: exifMeta.takenAt,
    clientCapturedAt,
    clientDateTaken,
  }));

  // iOS' PHImageManager strips EXIF DateTimeOriginal from rendered HEIC/JPEG. The
  // client therefore forwards PHAsset.creationDate via X-Captured-At so we can
  // recover the real capture time when the file itself no longer carries it.
  if (!exifMeta.takenAt && clientCapturedAt) {
    const parsed = normalizeClientCapturedAt(clientCapturedAt);
    if (parsed) exifMeta.takenAt = parsed;
  }

  // Collage date: use the explicitly provided date (oldest photo in the collage)
  // if available. This overrides any EXIF date from the generated collage file
  // so the collage sorts alongside its source photos rather than at "now".
  // Normalised the same way as X-Captured-At (wall-clock preserved, validated).
  if (clientDateTaken) {
    const parsed = normalizeClientCapturedAt(clientDateTaken);
    if (parsed) exifMeta.takenAt = parsed;
  }

  // GPS fallback — same pattern as X-Captured-At. iOS's PHAssetResource bytes
  // were observed to come back stripped of GPS (and DateTimeOriginal) in the
  // background-upload context; the client reads PHAsset.location from the
  // PhotoKit database and forwards it as X-GPS-* headers. Only used when the
  // file's EXIF carries no coordinates, so a future format that does preserve
  // EXIF GPS continues to win.
  if (exifMeta.latitude === null && exifMeta.longitude === null
      && clientLatitude !== null && clientLongitude !== null) {
    exifMeta.latitude = clientLatitude;
    exifMeta.longitude = clientLongitude;
    console.log("[uploadPhotoStream] applied client GPS fallback", JSON.stringify({
      filename: originalName,
      latitude: clientLatitude,
      longitude: clientLongitude,
    }));
  }

  // image-data-hash dedup (issue #432): a photo with byte-identical pixel data
  // already exists. A hash-sync client always sends X-Image-Data-Hash, so when
  // it matches we have the very same image and only the metadata (favourite,
  // caption, date) may differ — merge that in place and report a duplicate
  // instead of storing a second copy. This is the dedup that survives a missing
  // or mismatched device_asset_id: a photo first uploaded before the asset-id
  // protocol, or re-shared from the Photos-app extension, would otherwise slip
  // past the body-digest check below (which never matches a hash-sync client,
  // since `hash` holds the composite identity hash, not the body digest) and
  // get duplicated. Checking it before the device_asset_id branch also spares
  // an unnecessary file replacement when the pixels are in fact unchanged.
  if (imageDataHash) {
    const dataHashDup = await dbFirst<typeof photos.$inferSelect>(
      db.select().from(photos).where(and(
        eq(photos.user_id, userId),
        eq(photos.image_data_hash, imageDataHash),
      )),
    );
    if (dataHashDup) {
      console.log("[uploadPhotoStream] branch=merge-by-image-data-hash", JSON.stringify({
        photoId: dataHashDup.id,
        existingHasGps: dataHashDup.latitude !== null && dataHashDup.longitude !== null,
        newHasGps: exifMeta.latitude !== null && exifMeta.longitude !== null,
      }));
      await mergeUploadMetadataIntoExisting(
        userId, dataHashDup.id, exifMeta, isFavorite, imageDataHash, fullHash, deviceAssetId, sync.description,
      );
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      throw new PhotoAlreadyExistsError(dataHashDup.id);
    }
  }

  // device_asset_id replace (issue #432): the client re-uploaded an asset we
  // already have under the same PHAsset.localIdentifier. A pure metadata edit
  // was already handled before the body was read (tryMetadataOnlySync's
  // pixels-unchanged fast path) or by the image-data-hash dedup above; reaching
  // here with an asset-id match means the pixels changed — replace the stored
  // file in place instead of duplicating.
  if (deviceAssetId) {
    const assetMatch = await dbFirst<typeof photos.$inferSelect>(
      db.select().from(photos).where(and(
        eq(photos.user_id, userId),
        eq(photos.device_asset_id, deviceAssetId),
      )),
    );
    if (assetMatch && !assetMatch.external_path) {
      console.log("[uploadPhotoStream] branch=replace-by-device-asset-id", JSON.stringify({
        photoId: assetMatch.id,
        existingHasGps: assetMatch.latitude !== null && assetMatch.longitude !== null,
        newHasGps: exifMeta.latitude !== null && exifMeta.longitude !== null,
      }));
      const photo = await replacePhotoContent(userId, assetMatch, {
        tempPath, ext, mimeType, originalName, size, digest, exifMeta,
        imageDataHash, fullHash, isFavorite, description: sync.description,
      });
      return { photo, replaced: true };
    }
  }

  // Check for duplicate by content hash. A hash-protocol client has already
  // been matched precisely by tryMetadataOnlySync (image_data_hash /
  // device_asset_id) in the endpoint before the body was read, so reaching here
  // means genuinely new content; this exact-digest check still catches
  // byte-identical re-uploads (notably legacy clients and pre-protocol rows).
  const existing = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.user_id, userId), eq(photos.hash, digest)))
  );

  if (existing) {
    console.log("[uploadPhotoStream] branch=merge-by-digest", JSON.stringify({
      photoId: existing.id,
      existingHasGps: existing.latitude !== null && existing.longitude !== null,
      newHasGps: exifMeta.latitude !== null && exifMeta.longitude !== null,
    }));
    await mergeUploadMetadataIntoExisting(
      userId, existing.id, exifMeta, isFavorite, imageDataHash, fullHash, deviceAssetId, sync.description,
    );
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
    throw new PhotoAlreadyExistsError(existing.id);
  }

  // taken_at duplicate detection: iOS embeds the caption into the EXIF when
  // sharing a photo that has a description in Photos.app. This changes the
  // binary (and thus the hash) even though it is the same underlying photo.
  // When the new upload brings new metadata (a description or a favourite
  // flag) and a photo with the exact same capture second already exists for
  // this user, update that existing record instead of creating a second one.
  // Guard: skip when the new upload has NO new metadata so that burst photos
  // (same taken_at, different content, no description) each keep their own record.
  // Device is authoritative for description when it sends X-Description header.
  const descriptionValueEarly = sync.description !== undefined
    ? (sync.description.trim() || null)
    : combineDescription(exifMeta);
  const hasNewMetadata = isFavorite || !!descriptionValueEarly || (exifMeta.rating !== null && exifMeta.rating >= 4);
  // Skip takenAt fallback when imageDataHash is present: a hash-protocol client
  // reaching here means genuinely new pixels — fuzzy dedup could wrongly merge
  // same-second burst photos.
  if (exifMeta.takenAt && hasNewMetadata && !imageDataHash) {
    const takenAtDup = await dbFirst<{ id: number }>(
      db.select({ id: photos.id })
        .from(photos)
        .where(and(eq(photos.user_id, userId), eq(photos.taken_at, exifMeta.takenAt)))
    );
    if (takenAtDup) {
      console.log("[uploadPhotoStream] branch=merge-by-taken-at", JSON.stringify({
        photoId: takenAtDup.id,
        newHasGps: exifMeta.latitude !== null && exifMeta.longitude !== null,
      }));
      await mergeUploadMetadataIntoExisting(userId, takenAtDup.id, exifMeta, isFavorite, imageDataHash, null, null, sync.description);
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      throw new PhotoAlreadyExistsError(takenAtDup.id);
    }
  }

  // Move the file into its final YYYY/YYYY-MM/YYYY-MM-DD_at_HH.MM.SS_NN.ext slot.
  const storageTs = pickStorageTimestamp(exifMeta.takenAt);
  const { absPath: filePath, relPath: filename } = await reserveStoragePath(storageTs, ext);
  await fs.promises.rename(tempPath, filePath);

  // descriptionValueEarly already prefers X-Description over the file's IPTC.
  const descriptionValue = descriptionValueEarly;
  // Pre-fill location from IPTC when present, sparing us a Nominatim call.
  const iptcLoc = iptcLocationUpdate(exifMeta);
  const uploadKeywords = mergeRatingKeyword(exifMeta.keywords, exifMeta.rating);

  console.log("[uploadPhotoStream] branch=fresh-insert", JSON.stringify({
    filename,
    deviceAssetId,
    newHasGps: exifMeta.latitude !== null && exifMeta.longitude !== null,
    latitude: exifMeta.latitude,
    longitude: exifMeta.longitude,
  }));
  const row = await dbInsertReturning<typeof photos.$inferSelect>(
    db.insert(photos).values({
      user_id: userId,
      filename: filename,
      original_name: originalName,
      mime_type: mimeType,
      size: size,
      // Prefer the client's identity hash so the next /photos/sync/check
      // recognises this photo; fall back to the body digest for legacy
      // clients that send no X-Full-Hash header.
      hash: fullHash ?? digest,
      image_data_hash: imageDataHash,
      device_asset_id: deviceAssetId,
      taken_at: exifMeta.takenAt,
      latitude: exifMeta.latitude,
      longitude: exifMeta.longitude,
      description: descriptionValue,
      keywords: uploadKeywords,
      ...(iptcLoc ?? {}),
    }).returning()
  );

  // Mark as favourite if the client flagged it (X-Is-Favorite header) or if XMP Rating >= 4
  if (isFavorite || (exifMeta.rating !== null && exifMeta.rating >= 4)) {
    await dbExec(
      db.insert(photoCuration)
        .values({ user_id: userId, photo_id: row!.id, status: "favorite" })
        .onConflictDoUpdate({
          target: [photoCuration.user_id, photoCuration.photo_id],
          set: { status: "favorite", updated_at: sql`NOW()` },
        })
    );
  }

  // Add to scan queue and wake workers — upload returns immediately.
  // Priority 1 so fresh user-driven uploads jump ahead of background scans
  // (library imports, bulk rescans) that run at the default priority 2.
  enqueuePhotoScan(row!.id, userId, undefined, false, 1).then(() => triggerWorkers()).catch(err => {
    console.error("Enqueue error:", err);
  });

  // Reverse-geocode GPS coordinates in background. Skipped when IPTC already
  // carries location info — Lightroom / camera apps often write that block on
  // export, and trusting it avoids a Nominatim round-trip per import.
  if (!iptcLoc && exifMeta.latitude !== null && exifMeta.longitude !== null) {
    geocodePhotoLocation(row!.id, exifMeta.latitude, exifMeta.longitude).catch(err => {
      console.error("Geocoding error:", err);
    });
  }

  return {
    photo: {
      id: row!.id,
      user_id: row!.user_id,
      filename: row!.filename,
      original_name: row!.original_name,
      mime_type: row!.mime_type,
      size: row!.size,
      hash: row!.hash ?? undefined,
      taken_at: row!.taken_at ?? undefined,
      created_at: row!.created_at ?? "",
      latitude: finiteOrNull(row!.latitude) ?? undefined,
      longitude: finiteOrNull(row!.longitude) ?? undefined,
      description: row!.description ?? undefined,
      keywords: row!.keywords ?? [],
    },
    replaced: false,
  };
}

export async function uploadPhotoLogic(
  userId: number,
  file: { data: Buffer; name: string; mimeType: string },
  clientCapturedAt: string | null = null
): Promise<Photo> {
  if (!SUPPORTED_MIME_TYPES.has(file.mimeType.toLowerCase().split(";")[0].trim())) {
    throw new Error("UNSUPPORTED_FILE_TYPE");
  }

  const digest = crypto.createHash('sha256').update(file.data).digest('hex');

  const ext = normalizeImageExt(file.name, file.mimeType);
  const tempName = `upload_${Date.now()}_${crypto.randomBytes(6).toString("hex")}${ext}`;
  const tempPath = path.join(UPLOAD_TMP_DIR, tempName);

  fs.writeFileSync(tempPath, file.data);

  // Extraction of EXIF data (date + GPS) happens before dedup so a hash-match
  // duplicate can still merge the freshly extracted metadata into the existing
  // record (issue #303).
  const exifMeta2 = await getExifMetadata(tempPath, file.name);

  // See uploadPhotoStream — accept client-supplied capture time when EXIF is
  // missing (typical for iOS PHImageManager outputs).
  if (!exifMeta2.takenAt && clientCapturedAt) {
    const parsed = normalizeClientCapturedAt(clientCapturedAt);
    if (parsed) exifMeta2.takenAt = parsed;
  }

  // Hash-based duplicate detection.
  const existing2 = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.user_id, userId), eq(photos.hash, digest)))
  );

  if (existing2) {
    await mergeUploadMetadataIntoExisting(userId, existing2.id, exifMeta2, false);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    throw new PhotoAlreadyExistsError(existing2.id);
  }

  // taken_at fallback dedup — same rationale as in uploadPhotoStream.
  const descriptionValueEarly2 = combineDescription(exifMeta2);
  const hasNewMetadata2 = !!descriptionValueEarly2 || (exifMeta2.rating !== null && exifMeta2.rating >= 4);
  if (exifMeta2.takenAt && hasNewMetadata2) {
    const takenAtDup2 = await dbFirst<{ id: number }>(
      db.select({ id: photos.id })
        .from(photos)
        .where(and(eq(photos.user_id, userId), eq(photos.taken_at, exifMeta2.takenAt)))
    );
    if (takenAtDup2) {
      await mergeUploadMetadataIntoExisting(userId, takenAtDup2.id, exifMeta2, false);
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      throw new PhotoAlreadyExistsError(takenAtDup2.id);
    }
  }

  // Move the file into its final YYYY/YYYY-MM/YYYY-MM-DD_at_HH.MM.SS_NN.ext slot.
  const storageTs2 = pickStorageTimestamp(exifMeta2.takenAt);
  const { absPath: filePath, relPath: filename } = await reserveStoragePath(storageTs2, ext);
  await fs.promises.rename(tempPath, filePath);

  const descriptionValue2 = combineDescription(exifMeta2);
  // Pre-fill location from IPTC when present, sparing us a Nominatim call.
  const iptcLoc2 = iptcLocationUpdate(exifMeta2);
  const uploadKeywords2 = mergeRatingKeyword(exifMeta2.keywords, exifMeta2.rating);

  const row2 = await dbInsertReturning<typeof photos.$inferSelect>(
    db.insert(photos).values({
      user_id: userId,
      filename: filename,
      original_name: file.name,
      mime_type: file.mimeType,
      size: file.data.length,
      hash: digest,
      taken_at: exifMeta2.takenAt,
      latitude: exifMeta2.latitude,
      longitude: exifMeta2.longitude,
      description: descriptionValue2,
      keywords: uploadKeywords2,
      ...(iptcLoc2 ?? {}),
    }).returning()
  );

  // Mark as favourite if XMP Rating >= 4
  if (exifMeta2.rating !== null && exifMeta2.rating >= 4) {
    await dbExec(
      db.insert(photoCuration)
        .values({ user_id: userId, photo_id: row2!.id, status: "favorite" })
        .onConflictDoUpdate({
          target: [photoCuration.user_id, photoCuration.photo_id],
          set: { status: "favorite", updated_at: sql`NOW()` },
        })
    );
  }

  // Add to scan queue and wake workers — upload returns immediately.
  // Priority 1 keeps interactive uploads ahead of background scans.
  enqueuePhotoScan(row2!.id, userId, undefined, false, 1).then(() => triggerWorkers()).catch(err => {
    console.error("Enqueue error:", err);
  });

  // Reverse-geocode GPS coordinates in background. Skipped when IPTC already
  // carries location info — see uploadPhotoStream for rationale.
  if (!iptcLoc2 && exifMeta2.latitude !== null && exifMeta2.longitude !== null) {
    geocodePhotoLocation(row2!.id, exifMeta2.latitude, exifMeta2.longitude).catch(err => {
      console.error("Geocoding error:", err);
    });
  }

  return {
    id: row2!.id,
    user_id: row2!.user_id,
    filename: row2!.filename,
    original_name: row2!.original_name,
    mime_type: row2!.mime_type,
    size: row2!.size,
    hash: row2!.hash ?? undefined,
    taken_at: row2!.taken_at ?? undefined,
    created_at: row2!.created_at ?? "",
    latitude: finiteOrNull(row2!.latitude) ?? undefined,
    longitude: finiteOrNull(row2!.longitude) ?? undefined,
    description: row2!.description ?? undefined,
    keywords: row2!.keywords ?? [],
  };
}

/**
 * What a photo list can be ranked by. `date` is the taken date; every other
 * name is a metric, highest first with `order: "desc"`, photos without a
 * value last either way, the date order breaking ties.
 */
export const PHOTO_SORT_FIELDS = ["date", "quality", "aesthetics", "favorites", "comments", "face", "size"] as const;
export type PhotoSortField = (typeof PHOTO_SORT_FIELDS)[number];

export function parsePhotoSortField(v: unknown): PhotoSortField {
  return (PHOTO_SORT_FIELDS as readonly unknown[]).includes(v) ? (v as PhotoSortField) : "date";
}

export interface ListPhotosOptions {
  /** Date order of the rows; newest first by default. With a metric in `sortBy`, the order of that metric. */
  order?: "asc" | "desc";
  /**
   * `quality`: the composite quality score; `aesthetics`: the Q-Align or
   * CLIP aesthetics score; `favorites`: how many users (of all who may see
   * the photo) marked it a favourite; `comments`: comments under it in any
   * album; `face`: how well the faces of `facePersonIds` show (bounding-box
   * share of the frame times sharpness, best face counts); `size`: bytes.
   */
  sortBy?: PhotoSortField;
  /** The persons `sortBy: "face"` rates; without them the face metric is empty. */
  facePersonIds?: number[];
  limit?: number;
  offset?: number;
}

/**
 * The SQL of a ranking metric, or null for the date order. The face metric
 * reads the bounding box the scan stored as JSON (`{x, y, width, height}`
 * relative to the frame) and weights it with the measured sharpness; an
 * unmeasured face counts as half sharp so an old scan still ranks.
 */
function photoRankSql(sortBy: PhotoSortField, userId: number, facePersonIds: number[]): SQL | null {
  switch (sortBy) {
    case "quality":
      return sql`${photos.ai_quality_score}`;
    case "aesthetics":
      return sql`(${photos.ai_quality_details}->>'clip_aesthetics')::real`;
    case "favorites":
      return sql`(SELECT COUNT(*)::int FROM ${photoCuration} pc WHERE pc.photo_id = ${photos.id} AND pc.status = 'favorite')`;
    case "comments":
      return sql`(SELECT COUNT(*)::int FROM ${photoComments} c WHERE c.photo_id = ${photos.id})`;
    case "face": {
      if (facePersonIds.length === 0) return sql`NULL::real`;
      const idList = sql.join(facePersonIds.map((id) => sql`${id}`), sql`, `);
      return sql`(SELECT MAX(
          COALESCE(f.sharpness, 0.5)
          * COALESCE((f.bbox::jsonb->>'width')::real, 0)
          * COALESCE((f.bbox::jsonb->>'height')::real, 0)
          * 100
        )::real
        FROM ${faces} f
        JOIN ${userFaceAssignments} ufa ON ufa.face_id = f.id AND ufa.user_id = ${userId}
        WHERE f.photo_id = ${photos.id} AND ufa.ignored = false AND ufa.person_id IN (${idList}))`;
    }
    case "size":
      return sql`${photos.size}`;
    case "date":
      return null;
  }
}

/**
 * Whose photos `GET /photos` lists: the caller's own, and — when the filter
 * names albums to look in — also the photos of those albums that someone
 * else owns, as long as the caller sees the album (its owner, or shared
 * with them). "Is anyone of X in album Y" must not miss the photos a
 * partner added to a shared album. The access check sits in the subquery,
 * so an album the caller cannot see adds nothing.
 */
export function listScopeCondition(userId: number, filter: PhotoFilterParams): SQL {
  const own = eq(photos.user_id, userId);
  if (!filter.albumIds?.length || (filter.albumMode ?? "include") !== "include") return own;
  const ids = sql.join(filter.albumIds.map((id) => sql`${id}`), sql`, `);
  return or(own, sql`${photos.id} IN (
    SELECT ap.photo_id
    FROM ${albumPhotos} ap
    JOIN ${albums} a ON a.id = ap.album_id
    LEFT JOIN ${albumShares} s ON s.album_id = a.id AND s.user_id = ${userId}
    WHERE ap.album_id IN (${ids})
      AND (a.user_id = ${userId} OR s.user_id IS NOT NULL)
  )`)!;
}

export async function listPhotosLogic(
  userId: number,
  filter: PhotoFilterParams = {},
  options: ListPhotosOptions = {}
): Promise<ListPhotosResponse> {
  const filterConds = buildPhotoFilterConditions(userId, filter);
  const whereClause = and(listScopeCondition(userId, filter), ...filterConds);
  const dateOrder = options.order === "asc" ? sql`${photoDateOrder} ASC NULLS LAST` : sql`${photoDateOrder} DESC`;
  const rankSql = photoRankSql(options.sortBy ?? "date", userId, options.facePersonIds ?? []);
  const rankOrder = rankSql === null
    ? []
    : [options.order === "asc" ? sql`${rankSql} ASC NULLS LAST` : sql`${rankSql} DESC NULLS LAST`];

  let query = db
      .select({
        id: photos.id,
        rank_value: rankSql === null ? sql<number | null>`NULL::real` : sql<number | null>`${rankSql}`,
        user_id: photos.user_id,
        filename: photos.filename,
        original_name: photos.original_name,
        mime_type: photos.mime_type,
        size: photos.size,
        hash: photos.hash,
        taken_at: photos.taken_at,
        created_at: photos.created_at,
        curation_status: photoCuration.status,
        latitude: photos.latitude,
        longitude: photos.longitude,
        location_name: photos.location_name,
        location_city: photos.location_city,
        location_country: photos.location_country,
        location_short: photos.location_short,
        ai_quality_score: photos.ai_quality_score,
        ai_quality_details: photos.ai_quality_details,
        aesthetic_model: photos.aesthetic_model,
        auto_crop: photos.auto_crop,
        description: photos.description,
        keywords: photos.keywords,
        link_visibility: photos.link_visibility,
        has_known_face: sql<boolean>`${knownFaceExistsSql(sql`${photos.id}`, [userId])}`,
        width: photos.width,
        height: photos.height,
      })
      .from(photos)
      .leftJoin(
        photoCuration,
        and(eq(photos.id, photoCuration.photo_id), eq(photoCuration.user_id, userId))
      )
      .where(whereClause)
      .orderBy(...rankOrder, dateOrder, photos.id)
      .$dynamic();
  if (options.limit !== undefined) query = query.limit(options.limit);
  if (options.offset) query = query.offset(options.offset);

  const rows = await dbAll<{
    id: number; rank_value: number | string | null; user_id: number; filename: string; original_name: string;
    mime_type: string; size: number; hash: string | null; taken_at: string | null;
    created_at: string | null; curation_status: string | null;
    latitude: number | null; longitude: number | null;
    location_name: string | null; location_city: string | null; location_country: string | null;
    location_short: string | null;
    ai_quality_score: number | null;
    ai_quality_details: Record<string, number> | null;
    aesthetic_model: string | null;
    auto_crop: { x: number; y: number } | null;
    description: string | null;
    keywords: string[] | null;
    link_visibility: string | null;
    has_known_face: boolean | null;
    width: number | null;
    height: number | null;
  }>(query);

  return {
    photos: rows.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      filename: r.filename,
      original_name: r.original_name,
      mime_type: r.mime_type,
      size: r.size,
      hash: r.hash ?? undefined,
      taken_at: r.taken_at ?? undefined,
      created_at: r.created_at ?? "",
      curation_status: (r.curation_status as CurationStatus) ?? "visible",
      latitude: finiteOrNull(r.latitude) ?? undefined,
      longitude: finiteOrNull(r.longitude) ?? undefined,
      location_name: r.location_name ?? undefined,
      location_city: r.location_city ?? undefined,
      location_country: r.location_country ?? undefined,
      location_short: r.location_short ?? undefined,
      ai_quality_score: r.ai_quality_score ?? undefined,
      ai_quality_details: r.ai_quality_details ?? undefined,
      aesthetic_model: r.aesthetic_model ?? undefined,
      auto_crop: r.auto_crop ?? undefined,
      description: r.description ?? undefined,
      keywords: r.keywords ?? [],
      link_visibility: (r.link_visibility as PhotoLinkVisibility) ?? "auto",
      has_known_face: !!r.has_known_face,
      rank_value: rankSql === null ? undefined : finiteOrNull(r.rank_value === null ? null : Number(r.rank_value)) ?? undefined,
      orientation: photoOrientation(r.width, r.height),
    })),
  };
}

/**
 * Lightweight gallery index: returns only the columns required to render the
 * grid (id, filename, dates, curation_status, auto_crop) and group photos by
 * year/month. Heavy fields (location_*, ai_quality_*, description, hash, GPS)
 * are loaded on demand via getPhotoDetailsBatchLogic.
 *
 * Designed to make the initial photo list load fast even with many thousands
 * of photos.
 */

/**
 * Cheap user-scoped snapshot used for the /photos/index ETag.
 *
 * Returns:
 *   maxUpdatedAt – MAX(photos.updated_at) across the user's photos. Bumped
 *                  by DB triggers (see migration 0034) on every photo
 *                  mutation AND on every per-user curation mutation.
 *   count        – COUNT(*) across the user's photos. Catches deletes
 *                  that do not move the MAX (e.g., an old photo is
 *                  removed while a newer one still holds the max).
 *
 *   albumsFp     – fingerprint over the albums visible to the user (owned
 *                  or shared with them): MAX(album_photos.added_at),
 *                  MAX(photos.updated_at) of the member photos, and the
 *                  membership COUNT. Adding an existing photo to an album
 *                  only inserts an album_photos row — the photo row itself
 *                  is untouched — so without this component the ETag stayed
 *                  stable and the iOS download sync's 304 fast-skip never
 *                  saw server-side album additions/removals (or metadata
 *                  changes on other users' photos in shared albums).
 *
 * The queries are aggregated SELECTs; the photos part uses the
 * (user_id, updated_at DESC) index, so it is effectively O(1) on large
 * libraries. When a user has zero photos, maxUpdatedAt is "0" so the
 * resulting ETag is still well-defined.
 */
export async function getPhotoIndexFingerprint(
  userId: number,
): Promise<{ maxUpdatedAt: string; count: number; albumsFp: string }> {
  const row = await dbFirst<{ max_u: string | null; c: number }>(
    db
      .select({
        max_u: sql<string | null>`MAX(${photos.updated_at})`,
        c: sql<number>`COUNT(*)::int`,
      })
      .from(photos)
      .where(eq(photos.user_id, userId)),
  );
  const albumRow = await dbFirst<{ max_a: string | null; max_p: string | null; c: number }>(
    db
      .select({
        max_a: sql<string | null>`MAX(${albumPhotos.added_at})`,
        max_p: sql<string | null>`MAX(${photos.updated_at})`,
        c: sql<number>`COUNT(*)::int`,
      })
      .from(albumPhotos)
      .innerJoin(albums, eq(albums.id, albumPhotos.album_id))
      .innerJoin(photos, eq(photos.id, albumPhotos.photo_id))
      .where(or(
        eq(albums.user_id, userId),
        sql`EXISTS (SELECT 1 FROM ${albumShares} WHERE ${albumShares.album_id} = ${albums.id} AND ${albumShares.user_id} = ${userId})`
      )),
  );
  return {
    maxUpdatedAt: row?.max_u ?? "0",
    count: row?.c ?? 0,
    albumsFp: `${albumRow?.max_a ?? "0"}|${albumRow?.max_p ?? "0"}|${albumRow?.c ?? 0}`,
  };
}

/**
 * Build the ETag value for a /photos/index response given the user's
 * fingerprint and the serialized filter+pagination string. Wrapped in
 * quotes to conform with RFC 7232; the "W/" weak prefix is intentionally
 * NOT used because the body really is byte-identical for a given key.
 */
export function photoIndexEtag(
  userId: number,
  fp: { maxUpdatedAt: string; count: number; albumsFp: string },
  serializedFilter: string,
): string {
  const hash = crypto
    .createHash("md5")
    .update(`${userId}|${fp.maxUpdatedAt}|${fp.count}|${fp.albumsFp}|${serializedFilter}`)
    .digest("hex");
  return `"${hash}"`;
}

export async function listPhotoIndexLogic(
  userId: number,
  filter: PhotoFilterParams = {},
  pagination: { limit?: number; offset?: number } = {}
): Promise<ListPhotoIndexResponse> {
  const filterConds = buildPhotoFilterConditions(userId, filter);
  const whereClause = and(eq(photos.user_id, userId), ...filterConds);

  // Only run the COUNT(*) when the caller requested a page — otherwise the
  // full-list path keeps its original cost profile (no extra query).
  let total: number | undefined;
  if (pagination.limit !== undefined) {
    const countRow = await dbFirst<{ c: number }>(
      db
        .select({ c: sql<number>`COUNT(*)::int` })
        .from(photos)
        .leftJoin(
          photoCuration,
          and(eq(photos.id, photoCuration.photo_id), eq(photoCuration.user_id, userId))
        )
        .where(whereClause)
    );
    total = countRow?.c ?? 0;
  }

  let query = db
    .select({
      id: photos.id,
      user_id: photos.user_id,
      filename: photos.filename,
      original_name: photos.original_name,
      mime_type: photos.mime_type,
      size: photos.size,
      taken_at: photos.taken_at,
      created_at: photos.created_at,
      updated_at: photos.updated_at,
      hash: photos.hash,
      curation_status: photoCuration.status,
      auto_crop: photos.auto_crop,
    })
    .from(photos)
    .leftJoin(
      photoCuration,
      and(eq(photos.id, photoCuration.photo_id), eq(photoCuration.user_id, userId))
    )
    .where(whereClause)
    .orderBy(sql`${photoDateOrder} DESC`)
    .$dynamic();

  if (pagination.limit !== undefined) {
    query = query.limit(pagination.limit);
  }
  if (pagination.offset !== undefined && pagination.offset > 0) {
    query = query.offset(pagination.offset);
  }

  const rows = await dbAll<{
    id: number; user_id: number; filename: string; original_name: string;
    mime_type: string; size: number;
    taken_at: string | null; created_at: string | null;
    updated_at: string | null; hash: string | null;
    curation_status: string | null;
    auto_crop: { x: number; y: number } | null;
  }>(query);

  const result: PhotoIndexEntry[] = rows.map((r) => ({
    id: r.id,
    user_id: r.user_id,
    filename: r.filename,
    original_name: r.original_name,
    mime_type: r.mime_type,
    size: r.size,
    taken_at: r.taken_at ?? undefined,
    created_at: r.created_at ?? "",
    updated_at: r.updated_at ?? undefined,
    hash: r.hash ?? undefined,
    curation_status: (r.curation_status as CurationStatus) ?? "visible",
    auto_crop: r.auto_crop ?? undefined,
  }));

  return total !== undefined
    ? { photos: result, total }
    : { photos: result };
}

/**
 * Returns full PhotoWithCuration records for a list of photo IDs that belong
 * to the given user. Used by the frontend to progressively hydrate the photo
 * index with the heavy fields needed for the detail sidebar/fullscreen view.
 *
 * IDs not owned by the user are silently skipped (no leak of existence).
 */
export async function getPhotoDetailsBatchLogic(
  userId: number,
  ids: number[]
): Promise<PhotoDetailsBatchResponse> {
  if (ids.length === 0) return { photos: [] };

  const rows = await dbAll<{
    id: number; user_id: number; filename: string; original_name: string;
    mime_type: string; size: number; hash: string | null; taken_at: string | null;
    created_at: string | null; curation_status: string | null;
    latitude: number | null; longitude: number | null;
    location_name: string | null; location_city: string | null; location_country: string | null;
    location_short: string | null;
    ai_quality_score: number | null;
    ai_quality_details: Record<string, number> | null;
    aesthetic_model: string | null;
    auto_crop: { x: number; y: number } | null;
    description: string | null;
    keywords: string[] | null;
    link_visibility: string | null;
    has_known_face: boolean | null;
    width: number | null;
    height: number | null;
  }>(
    db
      .select({
        id: photos.id,
        user_id: photos.user_id,
        filename: photos.filename,
        original_name: photos.original_name,
        mime_type: photos.mime_type,
        size: photos.size,
        hash: photos.hash,
        taken_at: photos.taken_at,
        created_at: photos.created_at,
        curation_status: photoCuration.status,
        latitude: photos.latitude,
        longitude: photos.longitude,
        location_name: photos.location_name,
        location_city: photos.location_city,
        location_country: photos.location_country,
        location_short: photos.location_short,
        ai_quality_score: photos.ai_quality_score,
        ai_quality_details: photos.ai_quality_details,
        aesthetic_model: photos.aesthetic_model,
        auto_crop: photos.auto_crop,
        description: photos.description,
        keywords: photos.keywords,
        link_visibility: photos.link_visibility,
        has_known_face: sql<boolean>`${knownFaceExistsSql(sql`${photos.id}`, [userId])}`,
        width: photos.width,
        height: photos.height,
      })
      .from(photos)
      .leftJoin(
        photoCuration,
        and(eq(photos.id, photoCuration.photo_id), eq(photoCuration.user_id, userId))
      )
      .where(
        and(
          inArray(photos.id, ids),
          or(
            // own photos
            eq(photos.user_id, userId),
            // photos in albums the user can access (as owner or via share row) —
            // mirrors galleryScopeCondition so the batch returns the same photos
            // the grid already showed (album owner viewing contributor uploads,
            // or a shared viewer seeing any album member's photos)
            sql`EXISTS (
              SELECT 1 FROM ${albumPhotos} ap
              JOIN ${albums} a ON a.id = ap.album_id
              LEFT JOIN ${albumShares} s ON s.album_id = a.id AND s.user_id = ${userId}
              WHERE ap.photo_id = ${photos.id}
                AND (a.user_id = ${userId} OR s.user_id IS NOT NULL)
            )`
          )
        )
      )
  );

  return {
    photos: rows.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      filename: r.filename,
      original_name: r.original_name,
      mime_type: r.mime_type,
      size: r.size,
      hash: r.hash ?? undefined,
      taken_at: r.taken_at ?? undefined,
      created_at: r.created_at ?? "",
      curation_status: (r.curation_status as CurationStatus) ?? "visible",
      latitude: finiteOrNull(r.latitude) ?? undefined,
      longitude: finiteOrNull(r.longitude) ?? undefined,
      location_name: r.location_name ?? undefined,
      location_city: r.location_city ?? undefined,
      location_country: r.location_country ?? undefined,
      location_short: r.location_short ?? undefined,
      ai_quality_score: r.ai_quality_score ?? undefined,
      ai_quality_details: r.ai_quality_details ?? undefined,
      aesthetic_model: r.aesthetic_model ?? undefined,
      auto_crop: r.auto_crop ?? undefined,
      description: r.description ?? undefined,
      keywords: r.keywords ?? [],
      link_visibility: (r.link_visibility as PhotoLinkVisibility) ?? "auto",
      has_known_face: !!r.has_known_face,
      orientation: photoOrientation(r.width, r.height),
    })),
  };
}

export async function deletePhotoLogic(userId: number, photoId: number): Promise<DeleteResponse> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );

  if (!photo) {
    throw new Error("Photo not found or unauthorized");
  }

  // Soft-delete: set curation status to 'hidden'
  await dbExec(
    db.insert(photoCuration)
      .values({ user_id: userId, photo_id: photoId, status: "hidden" })
      .onConflictDoUpdate({
        target: [photoCuration.user_id, photoCuration.photo_id],
        set: { status: "hidden", updated_at: sql`NOW()` },
      })
  );

  return { success: true, message: "Photo hidden" };
}

/** Returns the 2-char hex shard subdirectory for a thumbnail baseName (MD5-based, 256 buckets). */
export function thumbnailShardPath(baseName: string): string {
  const shard = crypto.createHash('md5').update(baseName).digest('hex').slice(0, 2);
  return path.join(THUMBNAIL_DIR, shard);
}

/** Delete all cached thumbnail variants for a given photo filename. */
async function deleteCachedThumbnails(filename: string): Promise<void> {
  const baseName = path.basename(filename, path.extname(filename));
  // Library photos use a hashed cache key to avoid basename collisions across
  // libraries — see getPhotoFile for the matching cache-write logic.
  const cacheBase = filename.startsWith("__library/")
    ? `${baseName}_${crypto.createHash("md5").update(filename).digest("hex").slice(0, 8)}`
    : baseName;
  const prefix = `${cacheBase}_`;
  const shardPath = thumbnailShardPath(cacheBase);
  try {
    const entries = await fs.promises.readdir(shardPath);
    await Promise.all(
      entries
        .filter(f => f.startsWith(prefix) && f.endsWith('.jpg'))
        .map(f => fs.promises.unlink(path.join(shardPath, f)).catch(() => {}))
    );
  } catch {
    // shard dir missing or unreadable — nothing to clean up
  }
}

export async function hardDeletePhotoLogic(userId: number, photoId: number): Promise<DeleteResponse> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );

  if (!photo) {
    throw new Error("Photo not found or unauthorized");
  }

  // For `link`-imported photos the file lives outside our storage and the
  // library is the source of truth — only drop the DB row + thumbnails. The
  // unlink watcher does the same when the source file disappears externally.
  if (!photo.external_path) {
    const filePath = path.join(UPLOAD_DIR, photo.filename);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
  await deleteCachedThumbnails(photo.filename);

  // Hard delete from DB (cascades to curation, faces, album_photos, group_members)
  await dbExec(db.delete(photos).where(eq(photos.id, photoId)));

  return { success: true, message: "Photo permanently deleted" };
}

export interface BatchDeleteSkippedPhoto {
  id: number;
  reason: 'not_owner' | 'readonly';
}

export interface BatchDeleteResult {
  deleted: number[];
  skipped: BatchDeleteSkippedPhoto[];
}

export async function batchDeletePhotosLogic(
  userId: number,
  photoIds: number[]
): Promise<BatchDeleteResult> {
  const deleted: number[] = [];
  const skipped: BatchDeleteSkippedPhoto[] = [];

  for (const photoId of photoIds) {
    const photo = await dbFirst<typeof photos.$inferSelect>(
      db.select().from(photos).where(eq(photos.id, photoId))
    );

    if (!photo) continue;

    if (photo.user_id !== userId) {
      skipped.push({ id: photoId, reason: 'not_owner' });
      continue;
    }

    if (photo.external_path) {
      skipped.push({ id: photoId, reason: 'readonly' });
      continue;
    }

    const filePath = path.join(UPLOAD_DIR, photo.filename);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    await deleteCachedThumbnails(photo.filename);
    await dbExec(db.delete(photos).where(eq(photos.id, photoId)));

    deleted.push(photoId);
  }

  return { deleted, skipped };
}

export interface DeleteDuplicateGroupResult {
  deleted: number[];
  kept_photo_id: number;
  freed_bytes: number;
  file_cleanup_failed: number;
}

/**
 * Permanently remove only the caller-owned redundant copies of a group that
 * still passes the strict duplicate test at deletion time. The client does
 * not choose the survivor: favorite, quality, resolution and recency are
 * evaluated again inside the transaction so a stale/tampered request cannot
 * delete the best copy.
 */
export async function deleteDuplicateGroupLogic(
  userId: number,
  groupId: number,
): Promise<DeleteDuplicateGroupResult> {
  const isPg = process.env.DB_TYPE?.toLowerCase() === "postgres";
  type DuplicateRow = {
    photo_id: number;
    user_id: number;
    filename: string;
    external_path: string | null;
    size: number;
    similarity_score: number | null;
    taken_at: string | null;
    width: number | null;
    height: number | null;
    latitude: number | null;
    longitude: number | null;
    description: string | null;
    keywords: string[];
    curation: string | null;
    ai_quality_score: number | null;
    created_at: string | null;
  };

  const run = async (tx: typeof db | any) => {
    if (isPg) {
      // Serialize deletion with regroup/review changes. Validation below then
      // observes one stable group until its rows are removed and committed.
      await tx.execute(sql`
        SELECT id FROM photo_groups
        WHERE id = ${groupId} AND user_id = ${userId}
        FOR UPDATE
      `);
    }
    const group = await dbFirst<{ id: number }>(
      tx.select({ id: photoGroups.id })
        .from(photoGroups)
        .where(and(
          eq(photoGroups.id, groupId),
          eq(photoGroups.user_id, userId),
          isNull(photoGroups.reviewed_at),
        ))
        .limit(1),
    );
    if (!group) throw APIError.notFound("duplicate group not found");

    const members = await dbAll<DuplicateRow>(
      tx.select({
        photo_id: photos.id,
        user_id: photos.user_id,
        filename: photos.filename,
        external_path: photos.external_path,
        size: photos.size,
        similarity_score: photoGroupMembers.similarity_score,
        taken_at: photos.taken_at,
        width: photos.width,
        height: photos.height,
        latitude: photos.latitude,
        longitude: photos.longitude,
        description: photos.description,
        keywords: photos.keywords,
        curation: photoCuration.status,
        ai_quality_score: photos.ai_quality_score,
        created_at: photos.created_at,
      })
        .from(photoGroupMembers)
        .innerJoin(photos, eq(photos.id, photoGroupMembers.photo_id))
        .leftJoin(photoCuration, and(
          eq(photoCuration.photo_id, photos.id),
          eq(photoCuration.user_id, userId),
        ))
        .where(eq(photoGroupMembers.group_id, groupId)),
    );

    const memberIds = members.map((member) => member.photo_id);
    const albumRows = memberIds.length === 0
      ? []
      : await dbAll<{ photo_id: number; album_id: number }>(
          tx.select({ photo_id: albumPhotos.photo_id, album_id: albumPhotos.album_id })
            .from(albumPhotos)
            .where(inArray(albumPhotos.photo_id, memberIds)),
        );
    const albumsByPhotoId = new Map<number, number[]>();
    for (const row of albumRows) {
      const ids = albumsByPhotoId.get(row.photo_id);
      if (ids) ids.push(row.album_id);
      else albumsByPhotoId.set(row.photo_id, [row.album_id]);
    }
    for (const ids of albumsByPhotoId.values()) ids.sort((a, b) => a - b);

    if (!isHighConfidenceDuplicateGroup(members, albumsByPhotoId)) {
      throw APIError.failedPrecondition("group is no longer a high-confidence duplicate");
    }
    const keptPhotoId = recommendDuplicatePhoto(members);
    if (keptPhotoId == null || !members.some((member) => member.photo_id === keptPhotoId)) {
      throw APIError.failedPrecondition("no safe duplicate survivor could be selected");
    }

    // Linked library originals are read-only. Photos owned by somebody else
    // are never deletion candidates, even when visible through a shared album.
    const targets = selectDeletableDuplicateMembers(members, keptPhotoId, userId);
    if (targets.length === 0) {
      throw APIError.failedPrecondition("no owned duplicate copies can be permanently deleted");
    }

    const targetIds = targets.map((target) => target.photo_id);
    await dbExec(tx.delete(photos).where(inArray(photos.id, targetIds)));
    // Remove the reviewed snapshot as part of the same transaction. Cascades
    // have already removed target membership; deleting the group prevents a
    // stale one-photo card from surviving until the next regroup.
    await dbExec(tx.delete(photoGroups).where(eq(photoGroups.id, groupId)));
    return {
      targets,
      keptPhotoId,
      freedBytes: targets.reduce((sum, target) => sum + target.size, 0),
    };
  };

  const result = isPg
    ? await (db as any).transaction(run, { isolationLevel: "serializable" })
    : await run(db);

  let fileCleanupFailed = 0;
  await Promise.all(result.targets.map(async (target: DuplicateRow) => {
    try {
      await fs.promises.unlink(path.join(UPLOAD_DIR, target.filename));
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        fileCleanupFailed++;
        console.error(`[duplicate-delete] failed to delete ${target.filename}:`, err);
      }
    }
    await deleteCachedThumbnails(target.filename);
  }));

  void scheduleRegroup(userId);
  return {
    deleted: result.targets.map((target: DuplicateRow) => target.photo_id),
    kept_photo_id: result.keptPhotoId,
    freed_bytes: result.freedBytes,
    file_cleanup_failed: fileCleanupFailed,
  };
}

/**
 * Whether anybody other than `exceptUserId` currently holds this photo as a
 * favourite. Read right after the actor's own row was written, so their fresh
 * row is excluded instead of counting itself.
 *
 * The AI's quality vote writes a `favorite` row too (see `indexPhotoQuality`),
 * but a score above the threshold is not somebody picking a photo out — it
 * must never make the first human like look like a second one.
 */
async function favoritedBySomeoneElse(photoId: number, exceptUserId: number): Promise<boolean> {
  const aiUserId = await getAiUserId();
  const notThese = aiUserId != null ? [exceptUserId, aiUserId] : [exceptUserId];
  const row = await dbFirst<{ user_id: number }>(
    db.select({ user_id: photoCuration.user_id })
      .from(photoCuration)
      .where(and(
        eq(photoCuration.photo_id, photoId),
        eq(photoCuration.status, "favorite"),
        notInArray(photoCuration.user_id, notThese),
      ))
      .limit(1),
  );
  return row !== undefined;
}

export async function updatePhotoCurationLogic(
  userId: number,
  photoId: number,
  status: CurationStatus
): Promise<{ success: boolean }> {
  // Curation (favorites/hiding) is the caller's own and allowed on any
  // photo they may see — their own, or one in an album they own or that is
  // shared with them, at any access level. Anything else reads as missing.
  await assertPhotoAccess(userId, photoId);
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, photoId))
  );
  if (!photo) throw APIError.notFound("photo not found");

  // Read the previous status so we can detect favourite transitions for
  // the XMP write-back below.
  const prev = await dbFirst<{ status: CurationStatus; source: string }>(
    db.select({ status: photoCuration.status, source: photoCuration.source })
      .from(photoCuration)
      .where(and(eq(photoCuration.user_id, userId), eq(photoCuration.photo_id, photoId)))
  );
  const prevStatus: CurationStatus = prev?.status ?? "visible";

  if (status === "visible") {
    if (prev?.source === "adopted") {
      // Un-hiding a photo that was hidden by adopting somebody else's group
      // review (documentation/group-review-adoption.md). Deleting the row would let
      // the next adoption pass hide it straight back, so the disagreement is
      // recorded as a user-made "visible" tombstone instead. Every consumer
      // already reads "status is not 'hidden'" as visible, so the row is
      // inert everywhere else.
      await dbExec(
        db.update(photoCuration)
          .set({ status: "visible", source: "user", updated_at: sql`NOW()` })
          .where(and(eq(photoCuration.user_id, userId), eq(photoCuration.photo_id, photoId)))
      );
    } else {
      // Remove the curation row entirely (visible is the default)
      await dbExec(
        db.delete(photoCuration)
          .where(and(eq(photoCuration.user_id, userId), eq(photoCuration.photo_id, photoId)))
      );
    }
  } else {
    await dbExec(
      db.insert(photoCuration)
        .values({ user_id: userId, photo_id: photoId, status, source: "user" })
        .onConflictDoUpdate({
          target: [photoCuration.user_id, photoCuration.photo_id],
          set: { status, source: "user", updated_at: sql`NOW()` },
        })
    );
  }

  // Sync the favourite flag into the file's XMP rating when the requester is
  // the owner — favourites are per-user but the file is shared. Only writes
  // on an actual transition into or out of "favorite".
  if (photo.user_id === userId && prevStatus !== status) {
    if (status === "favorite") {
      await writeFavoriteRatingXmp(getPhotoDiskPath(photo), true);
    } else if (prevStatus === "favorite") {
      await writeFavoriteRatingXmp(getPhotoDiskPath(photo), false);
    }
  }

  // Social fan-out on "→ favorite" transition: notify everyone who can
  // see the photo via a shared album. We only emit on the transition
  // (not on repeat favourites of an already-favourited photo) to keep
  // the event count bounded, and only when the photo is actually
  // shared — a private favourite is strictly personal.
  if (prevStatus !== status) {
    // Only those who see the photo the way the actor does: people in an
    // unrelated album holding the same photo must not learn that the actor
    // liked or hid it.
    const audience = await coViewerIds(userId, photoId);
    const recipients = audience.filter((uid) => uid !== userId);

    // Live update for every open photo view that can see this photo —
    // including the actor's own session so things that aren't visible
    // in the optimistic local toggle (fav-count aggregate, "Meinungen"
    // bars, other tabs) refresh in place. The push + feed fan-out
    // below still excludes the actor; this is purely a UI-refresh
    // signal. Best-effort; realtime outages must not block the
    // curation update itself.
    if (audience.length > 0) {
      try {
        await realtime.publishEvent({
          userIds: audience.map((id) => String(id)),
          channel: "photos",
          type: "curation.changed",
          resourceId: String(photoId),
          payload: { userId, status, prevStatus },
        });
      } catch (err) {
        console.warn(
          `[photo] realtime publish curation.changed failed photo=${photoId}: ${(err as Error).message}`,
        );
      }
    }

    // A favourite is one of the four acts that put a photo in the content
    // feed, so the *first* one floats it for everyone who can see it —
    // including the actor, whose own feed should show what they just picked
    // out. Every like after that only raises the counter under the photo.
    //
    // With a like button on every feed card, one bump per like kept the same
    // photos cycling back to the top of the whole household's feed: each
    // member liking the same picture over a week re-floated it as many times,
    // and because bumps are monotonic it stayed there in between. Only on the
    // way *into* favourite either, so a change of mind re-floats nothing.
    if (status === "favorite" && !(await favoritedBySomeoneElse(photoId, userId))) {
      await contentFeed.onFavorite(photoId);
    }

    // Push + feed only on the explicit "into favorite" transition so
    // un-favouriting doesn't spam recipients.
    if (status === "favorite" && recipients.length > 0) {
      // The deep-link target: a shared album holding the photo in which
      // the actor takes part — the one the recipients see it through.
      // Owner-only albums are skipped because recipients couldn't open them.
      const albumRow = await dbFirst<{ album_id: number }>(
        db
          .select({ album_id: albumPhotos.album_id })
          .from(albumPhotos)
          .innerJoin(albums, eq(albums.id, albumPhotos.album_id))
          .innerJoin(albumShares, eq(albumShares.album_id, albumPhotos.album_id))
          .where(and(
            eq(albumPhotos.photo_id, photoId),
            or(
              eq(albums.user_id, userId),
              sql`EXISTS (SELECT 1 FROM ${albumShares} s2 WHERE s2.album_id = ${albums.id} AND s2.user_id = ${userId})`,
            ),
          ))
          .limit(1),
      );
      if (albumRow) {
        await emitFeedItem(recipients, userId, "photo_favorited", {
          albumId: albumRow.album_id,
          photoId,
        });
      }
    }
  }

  // After hiding a photo, check whether it belongs to an unreviewed group that
  // now has fewer than two visible members. Such a group has nothing left to
  // compare (you can't review a single photo against itself), so mark it
  // reviewed — otherwise it would linger as unreviewed forever, with no badge
  // to ever re-open it.
  if (status === "hidden") {
    const memberOfGroups = await dbAll<{ group_id: number }>(
      db.select({ group_id: photoGroupMembers.group_id })
        .from(photoGroupMembers)
        .innerJoin(photoGroups, eq(photoGroups.id, photoGroupMembers.group_id))
        .where(and(
          eq(photoGroupMembers.photo_id, photoId),
          eq(photoGroups.user_id, userId),
          isNull(photoGroups.reviewed_at)
        ))
    );

    for (const { group_id } of memberOfGroups) {
      // Count members that are NOT hidden for this user
      const visibleMembers = await dbAll<{ photo_id: number }>(
        db.select({ photo_id: photoGroupMembers.photo_id })
          .from(photoGroupMembers)
          .leftJoin(
            photoCuration,
            and(
              eq(photoCuration.photo_id, photoGroupMembers.photo_id),
              eq(photoCuration.user_id, userId)
            )
          )
          .where(and(
            eq(photoGroupMembers.group_id, group_id),
            or(isNull(photoCuration.status), sql`${photoCuration.status} != 'hidden'`)
          ))
      );

      if (visibleMembers.length < 2) {
        // Fewer than two members are still visible – nothing left to review.
        await dbExec(
          db.update(photoGroups)
            .set({ reviewed_at: new Date().toISOString(), review_source: "user" })
            .where(eq(photoGroups.id, group_id))
        );
        const resolvedMembers = await dbAll<{ photo_id: number }>(
          db.select({ photo_id: photoGroupMembers.photo_id })
            .from(photoGroupMembers)
            .where(eq(photoGroupMembers.group_id, group_id))
        );
        void scheduleAdoptionForPeers(userId, resolvedMembers.map((m) => m.photo_id));
      }
    }
  }

  return { success: true };
}

/**
 * Batch-favorite multiple photos within an album context.
 * Verifies album access and that all photos belong to the album.
 */
export async function batchFavoritePhotosLogic(
  userId: number,
  albumId: number,
  photoIds: number[]
): Promise<{ success: boolean; favorited: number }> {
  if (photoIds.length === 0) return { success: true, favorited: 0 };

  // Verify album access
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );
  if (!album) throw APIError.notFound("Album not found");

  const isOwner = album.user_id === userId;
  if (!isOwner) {
    const share = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
    );
    if (!share) throw APIError.permissionDenied("Unauthorized access to album");
  }

  // Verify all photos belong to the album
  const albumPhotoRows = await dbAll<{ photo_id: number }>(
    db.select({ photo_id: albumPhotos.photo_id })
      .from(albumPhotos)
      .where(and(eq(albumPhotos.album_id, albumId), inArray(albumPhotos.photo_id, photoIds)))
  );
  const validPhotoIds = albumPhotoRows.map(r => r.photo_id);

  if (validPhotoIds.length === 0) return { success: true, favorited: 0 };

  // Batch upsert curation rows to 'favorite'
  for (const photoId of validPhotoIds) {
    await dbExec(
      db.insert(photoCuration)
        .values({ user_id: userId, photo_id: photoId, status: "favorite" })
        .onConflictDoUpdate({
          target: [photoCuration.user_id, photoCuration.photo_id],
          set: { status: "favorite", updated_at: sql`NOW()` },
        })
    );
  }

  // Write the favourite flag back to XMP for photos owned by the requester.
  // Shared photos stay read-only on disk — favourites are per-user but the
  // file is not.
  const ownedPhotos = await dbAll<{ id: number; filename: string; external_path: string | null }>(
    db.select({
      id: photos.id,
      filename: photos.filename,
      external_path: photos.external_path,
    })
    .from(photos)
    .where(and(eq(photos.user_id, userId), inArray(photos.id, validPhotoIds)))
  );
  for (const p of ownedPhotos) {
    await writeFavoriteRatingXmp(getPhotoDiskPath(p), true);
  }

  return { success: true, favorited: validPhotoIds.length };
}

export async function getPhotosToRefreshMetadataLogic(userId: number): Promise<{ ids: number[] }> {
  const rows = await dbAll<{ id: number }>(
    db.select({ id: photos.id }).from(photos).where(eq(photos.user_id, userId))
  );
  return { ids: rows.map((r) => r.id) };
}

/**
 * The wall-clock in a storage path ("2025/2025-03/2025-03-14_at_11.22.33_00.heic")
 * as a "…Z" ISO string, or null when the name does not follow the layout.
 * Exported for unit tests.
 */
export function wallClockFromStoragePath(filename: string): string | null {
  const m = path.basename(filename).match(/^(\d{4})-(\d{2})-(\d{2})_at_(\d{2})\.(\d{2})\.(\d{2})_\d+\./);
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m;
  return exifWallClock(`${y}-${mo}-${d}T${h}:${mi}:${se}`);
}

/**
 * True when `taken_at` sits a whole time-zone step (a multiple of 15 minutes,
 * at most 14 hours, not zero) away from the storage path. Exported for tests.
 */
export function isZoneShift(pathWallClock: string, takenAt: string): boolean {
  const a = Date.parse(pathWallClock);
  const b = Date.parse(exifWallClock(takenAt) ?? "");
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  const diff = Math.abs(a - b);
  return diff > 0 && diff <= 14 * 3600_000 && diff % (15 * 60_000) === 0;
}

export interface ShiftedCaptureTime {
  id: number;
  filename: string;
  taken_at: string;
  path_time: string;
}

/**
 * iOS uploads whose capture time drifted a whole time-zone step away from the
 * time in their storage path. The path is named once, at the first upload,
 * from the photo's own wall-clock; the drift came later from metadata syncs
 * that formatted the capture date in the zone the iPhone happened to be in
 * (off by the difference between the two zones). Only
 * photos sent by the app (`image_data_hash`) count: a library scan names its
 * path the same way but was never synced.
 */
export async function findShiftedCaptureTimesLogic(userId: number): Promise<ShiftedCaptureTime[]> {
  const rows = await dbAll<{ id: number; filename: string; taken_at: string }>(
    db.select({ id: photos.id, filename: photos.filename, taken_at: photos.taken_at })
      .from(photos)
      .where(and(
        eq(photos.user_id, userId),
        isNotNull(photos.taken_at),
        isNotNull(photos.image_data_hash),
      )),
  );
  const out: ShiftedCaptureTime[] = [];
  for (const r of rows) {
    const pathTime = wallClockFromStoragePath(r.filename);
    if (pathTime && isZoneShift(pathTime, r.taken_at)) {
      out.push({ id: r.id, filename: r.filename, taken_at: r.taken_at, path_time: pathTime });
    }
  }
  return out;
}

/**
 * Puts the storage-path time back as capture time (database and the file's
 * EXIF) for every photo `findShiftedCaptureTimesLogic` lists. With `dryRun`
 * only counts.
 */
export async function repairShiftedCaptureTimesLogic(
  userId: number,
  dryRun: boolean,
): Promise<{ found: number; repaired: number; failed: number }> {
  const shifted = await findShiftedCaptureTimesLogic(userId);
  if (dryRun) return { found: shifted.length, repaired: 0, failed: 0 };
  let repaired = 0;
  let failed = 0;
  for (const s of shifted) {
    try {
      await updatePhotoDateLogic(userId, s.id, s.path_time);
      repaired++;
    } catch (err) {
      failed++;
      console.error(`Capture-time repair failed for photo ${s.id}:`, err);
    }
  }
  return { found: shifted.length, repaired, failed };
}

export async function refreshPhotoMetadataLogic(userId: number, photoId: number): Promise<{ success: boolean; taken_at?: string }> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );

  if (!photo) {
    throw new Error("Photo not found or unauthorized");
  }

  const filePath = getPhotoDiskPath(photo);
  if (!fs.existsSync(filePath)) {
    throw new Error("File not found on disk");
  }

  const exifMeta = await getExifMetadata(filePath, photo.original_name);

  // A file without a capture date keeps the one it has: iOS uploads whose
  // EXIF was stripped got theirs from X-Captured-At, and re-reading must not
  // wipe it. Description falls back to the IPTC Headline when no caption was
  // written. Keywords sync is one-way: we trust what's on disk.
  const iptcLoc = iptcLocationUpdate(exifMeta);
  await dbExec(db.update(photos).set({
    taken_at: exifMeta.takenAt ?? photo.taken_at,
    description: combineDescription(exifMeta) ?? photo.description,
    keywords: exifMeta.keywords,
    ...(iptcLoc ?? {}),
  }).where(eq(photos.id, photoId)));

  return { success: true, taken_at: exifMeta.takenAt ?? photo.taken_at ?? undefined };
}

export async function updatePhotoDateLogic(
  userId: number,
  photoId: number,
  takenAt: string
): Promise<{ success: boolean; taken_at: string }> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );

  if (!photo) {
    throw new Error("Photo not found or unauthorized");
  }

  const filePath = getPhotoDiskPath(photo);
  if (!fs.existsSync(filePath)) {
    throw new Error("File not found on disk");
  }

  const parsedDate = new Date(takenAt);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new Error("Invalid taken_at date");
  }

  // 1. Update database
  await dbExec(db.update(photos).set({ taken_at: takenAt }).where(eq(photos.id, photoId)));

  // Deliberately no content-feed bump: correcting a capture date is
  // bookkeeping, not something the household wants shown again. Only a
  // favourite, a comment, a description or an album put a photo in the feed.

  // 2. Update file metadata
  try {
    if (!XMP_WRITE_BACK_ENABLED) {
      return { success: true, taken_at: takenAt };
    }
    const ext = path.extname(filePath).toLowerCase();
    if (!EXIF_WRITABLE_EXTENSIONS.has(ext)) {
      return { success: true, taken_at: takenAt };
    }

    // The literal wall-clock digits, as stored in `taken_at` — the local
    // getters of `parsedDate` moved a "…Z" value by the server's UTC offset.
    const wall = exifWallClock(takenAt) ?? parsedDate.toISOString();
    const [year, month, day] = wall.slice(0, 10).split("-");
    const [hours, minutes, seconds] = wall.slice(11, 19).split(":");
    const formattedDate = `${year}:${month}:${day} ${hours}:${minutes}:${seconds}`;
    const iptcDate = `${year}:${month}:${day}`;
    const iptcTime = `${hours}:${minutes}:${seconds}`;

    // Write to multiple tags to ensure compatibility across EXIF, IPTC and XMP.
    await Promise.race([
      exiftool.write(filePath, {
        // EXIF
        DateTimeOriginal: formattedDate,
        CreateDate: formattedDate,
        ModifyDate: formattedDate,
        // IPTC IIM
        DateCreated: iptcDate,
        TimeCreated: iptcTime,
        DigitalCreationDate: iptcDate,
        DigitalCreationTime: iptcTime,
      }, ["-overwrite_original"]),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`EXIF_WRITE_TIMEOUT after ${EXIF_WRITE_TIMEOUT_MS}ms`)), EXIF_WRITE_TIMEOUT_MS);
      })
    ]);
  } catch (err) {
    console.error("Error updating EXIF data with exiftool:", err);
    // Don't throw error if DB update succeeded, but log it
  }

  try {
    await realtime.publishEvent({
      userIds: [String(userId)],
      channel: "photos",
      type: "metadata.changed",
      resourceId: String(photoId),
      payload: { taken_at: takenAt },
    });
  } catch {
    // best-effort
  }

  return { success: true, taken_at: takenAt };
}

export interface UpdateDescriptionOptions {
  /**
   * Set by the device-sync paths, which re-apply the caption the phone
   * already holds. That is bookkeeping, not somebody writing something for
   * the household to read, so it never puts the photo back into the content
   * feed — same reasoning as a corrected capture date.
   */
  fromDeviceSync?: boolean;
}

export async function updatePhotoDescriptionLogic(
  userId: number,
  photoId: number,
  description: string | null,
  opts: UpdateDescriptionOptions = {}
): Promise<{ success: boolean; description: string | null }> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );

  if (!photo) {
    throw new Error("Photo not found or unauthorized");
  }

  const trimmed = description?.trim() || null;
  // Compared trimmed on both sides: a legacy import whose stored text only
  // differs in surrounding whitespace is being normalised here, not written.
  const isNewText = trimmed !== null && trimmed !== (photo.description?.trim() || null);

  // 1. Update database
  await dbExec(db.update(photos).set({ description: trimmed }).where(eq(photos.id, photoId)));

  // Content feed: a *newly written* description bumps the photo for everyone
  // who sees it. Three cases deliberately do not. Clearing the text: there is
  // nothing new to read, and re-floating a photo because its text was deleted
  // reads as a mistake. Saving the same text again: no client compares before
  // sending, so opening the editor and confirming without a change used to
  // re-float the photo for the whole household. And a device sync, which only
  // carries the phone's existing caption across.
  if (isNewText && !opts.fromDeviceSync) {
    await contentFeed.onDescriptionWritten(photoId);
  }

  // 2. Write description into EXIF, IPTC and XMP. Keeping the three kept in
  //    sync makes the description survive third-party tooling that only reads
  //    one of the three (e.g. Windows Explorer reads XMP, Lightroom reads IPTC,
  //    legacy viewers read EXIF ImageDescription). Gated on the global
  //    XMP_WRITE_BACK_ENABLED flag so operators can keep file bytes
  //    immutable when an external tool owns the truth.
  if (XMP_WRITE_BACK_ENABLED) {
    try {
      const filePath = getPhotoDiskPath(photo);
      if (fs.existsSync(filePath)) {
        const ext = path.extname(filePath).toLowerCase();
        if (EXIF_WRITABLE_EXTENSIONS.has(ext)) {
          const value = trimmed ?? "";
          await Promise.race([
            exiftool.write(filePath, {
              // EXIF
              ImageDescription: value,
              // XMP (dc:description). exiftool-vendored's `Description` write
              // shortcut targets XMP:Description.
              "Description": value,
              // IPTC Caption-Abstract
              "Caption-Abstract": value,
            }, ["-overwrite_original"]),
            new Promise((_, reject) => {
              setTimeout(() => reject(new Error(`EXIF_WRITE_TIMEOUT after ${EXIF_WRITE_TIMEOUT_MS}ms`)), EXIF_WRITE_TIMEOUT_MS);
            })
          ]);
        }
      }
    } catch (err) {
      console.error("Error writing description to EXIF:", err);
    }
  }

  try {
    await realtime.publishEvent({
      userIds: [String(userId)],
      channel: "photos",
      type: "metadata.changed",
      resourceId: String(photoId),
      payload: { description: trimmed },
    });
  } catch {
    // best-effort
  }

  return { success: true, description: trimmed };
}

export interface BatchDescriptionResult {
  updated: number[];
  skipped: number[];
  description: string | null;
}

/**
 * Apply one description to a selection without creating a burst of client
 * requests. Three workers keep EXIF write-back moving while avoiding dozens
 * of simultaneous exiftool processes for a large selection.
 */
export async function batchUpdatePhotoDescriptionsLogic(
  userId: number,
  photoIds: number[],
  description: string | null,
): Promise<BatchDescriptionResult> {
  const ids = [...new Set(photoIds.filter(id => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) {
    return { updated: [], skipped: [], description: description?.trim() || null };
  }
  const owned = await dbAll<{ id: number }>(
    db.select({ id: photos.id }).from(photos).where(and(
      eq(photos.user_id, userId),
      inArray(photos.id, ids),
    )),
  );
  const ownedIds = owned.map(row => row.id);
  const ownedSet = new Set(ownedIds);
  const skipped = ids.filter(id => !ownedSet.has(id));
  const updated: number[] = [];
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < ownedIds.length) {
      const id = ownedIds[nextIndex++];
      await updatePhotoDescriptionLogic(userId, id, description);
      updated.push(id);
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, ownedIds.length) }, () => worker()));
  return { updated, skipped, description: description?.trim() || null };
}

/**
 * Write the favourite flag back to the photo file as `xmp:Rating`.
 *
 * Mapping mirrors the import direction (see `getExifMetadata` /
 * `favorite_rating_threshold`): a favourite is persisted as rating `5`, an
 * un-favourite as `0` (Adobe's "not rated" convention). This means toggling
 * favourites round-trips through XMP and stays in sync with third-party tools
 * (Lightroom, digiKam, Finder, Windows Explorer, iOS Photos sync).
 *
 * Callers are expected to gate on ownership — favourites are per-user but the
 * file is shared, so only the photo owner's changes propagate to disk.
 */
async function writeFavoriteRatingXmp(filePath: string, isFavorite: boolean): Promise<void> {
  if (!XMP_WRITE_BACK_ENABLED) return;
  if (!fs.existsSync(filePath)) return;
  const ext = path.extname(filePath).toLowerCase();
  if (!EXIF_WRITABLE_EXTENSIONS.has(ext)) return;
  try {
    await Promise.race([
      exiftool.write(filePath, {
        Rating: isFavorite ? 5 : 0,
      }, ["-overwrite_original"]),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`EXIF_WRITE_TIMEOUT after ${EXIF_WRITE_TIMEOUT_MS}ms`)), EXIF_WRITE_TIMEOUT_MS);
      })
    ]);
  } catch (err) {
    console.error("Error writing favorite rating to XMP:", err);
  }
}

export function getPhotoFileLogic(filename: string): { data: string; mimeType: string } {
  const filePath = path.join(UPLOAD_DIR, filename);
  if (!fs.existsSync(filePath)) {
    throw new Error("File not found");
  }
  const data = fs.readFileSync(filePath).toString('base64');
  const ext = path.extname(filename).toLowerCase();
  let mimeType = "application/octet-stream";
  if (ext === ".jpg" || ext === ".jpeg") mimeType = "image/jpeg";
  else if (ext === ".png") mimeType = "image/png";
  else if (ext === ".gif") mimeType = "image/gif";
  else if (ext === ".webp") mimeType = "image/webp";

  return { data, mimeType };
}

// Note: isHeicBuffer / convertHeicToJpeg live in heic-convert.service.ts
// and are re-exported at the top of this module for callers that import
// them from `photo.service`.

/**
 * Resize an image buffer to the given target width, preserving aspect ratio.
 * Always outputs JPEG. If the image is already smaller than targetWidth, it is
 * returned as-is (no upscaling). Returns a JPEG buffer.
 */
export async function resizeImage(
  imageBuffer: Buffer,
  targetWidth: number,
  priority: ImagePoolPriority = "high",
): Promise<Buffer> {
  // Route through the sharp worker pool when available so the main thread
  // never blocks on libvips decode/encode. Falls back to an in-process call
  // when the pool is disabled (see resizeImageInPool implementation).
  // `priority` defaults to high (user-facing serving); background callers
  // pass "low" so they don't starve photos a user is actively viewing.
  return resizeImageInPool(imageBuffer, targetWidth, { priority });
}

/**
 * Build the thumbnail cache filename for a given photo filename + target
 * width. Mirrors the logic in photo.ts:getPhotoFile so a cache entry created
 * here is a hit for the /photos/file endpoint.
 */
export function thumbnailCacheKey(filename: string, targetWidth: number): {
  shardPath: string;
  cachePath: string;
} {
  const baseName = path.basename(filename, path.extname(filename));
  const isLibrary = filename.startsWith("__library/");
  const cacheBase = isLibrary
    ? `${baseName}_${crypto.createHash("md5").update(filename).digest("hex").slice(0, 8)}`
    : baseName;
  const shardPath = thumbnailShardPath(cacheBase);
  const cachePath = path.join(shardPath, `${cacheBase}_${targetWidth}w.jpg`);
  return { shardPath, cachePath };
}

/**
 * Pre-generate thumbnails for a photo at the widths listed in
 * THUMBNAIL_PREWARM_WIDTHS. Runs on a background worker so the /photos/file
 * endpoint always hits the on-disk cache and never blocks on sharp() or
 * heic-convert on the request path.
 *
 * Skips widths whose cache file already exists. Any IO/decode errors are
 * logged and do not fail the job — a missing thumbnail simply means the
 * next request re-generates it on-demand.
 */
export async function indexPhotoThumbnails(photoId: number): Promise<void> {
  if (!ENABLE_THUMBNAIL_PREWARM) return;
  if (THUMBNAIL_PREWARM_WIDTHS.length === 0) return;

  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, photoId))
  );
  if (!photo) return;

  const filePath = getPhotoDiskPath(photo);
  try {
    await fs.promises.access(filePath);
  } catch {
    return; // source file missing — nothing to prewarm
  }

  // Figure out which widths still need to be generated. `fs.promises.access`
  // with F_OK is the cheapest existence check (no fd open).
  const targets: number[] = [];
  for (const width of THUMBNAIL_PREWARM_WIDTHS) {
    const { cachePath } = thumbnailCacheKey(photo.filename, width);
    try {
      await fs.promises.access(cachePath);
      // already cached — skip
    } catch {
      targets.push(width);
    }
  }
  if (targets.length === 0) return;

  // Decode the source once and re-use the buffer for every width. HEIC files
  // need the WASM decoder; everything else goes straight through libvips.
  const ext = path.extname(photo.filename).toLowerCase();
  let sourceBuffer: Buffer;
  try {
    if (ext === ".heic" || ext === ".heif") {
      sourceBuffer = await convertHeicToJpeg(filePath);
    } else {
      sourceBuffer = await fs.promises.readFile(filePath);
    }
  } catch (err) {
    console.error(`[thumbnail] source read/convert failed for photo ${photoId}:`, err);
    return;
  }

  // Generate widths sequentially to keep peak memory + CPU low. Parallelising
  // across widths on a single worker would fight with other scan workers
  // for the libuv thread pool and is not worth the complexity.
  for (const width of targets) {
    const { cachePath } = thumbnailCacheKey(photo.filename, width);
    try {
      // Prewarm is background work — low priority so it can't occupy the
      // whole sharp pool while someone is browsing (see image-pool reserve).
      const resized = await resizeImage(sourceBuffer, width, "low");
      await writeCacheFileAtomically(cachePath, resized);
    } catch (err) {
      console.error(`[thumbnail] generate w=${width} for photo ${photoId} failed:`, err);
    }
  }
}

// ---------- Albums ----------

async function getAlbumStats(albumId: number, userId?: number): Promise<{ newest_photo_at?: string, oldest_photo_at?: string, photo_count: number, newest_photo_filename?: string }> {
  const hiddenFilter = userId
    ? sql`AND NOT EXISTS (SELECT 1 FROM ${photoCuration} WHERE ${photoCuration.photo_id} = ${albumPhotos.photo_id} AND ${photoCuration.user_id} = ${userId} AND ${photoCuration.status} = 'hidden')`
    : sql``;

  const stats = await dbFirst<any>(
    db.select({
      newest_photo_at: sql<string>`MAX(COALESCE(${photos.taken_at}, ${photos.created_at}))`,
      oldest_photo_at: sql<string>`MIN(COALESCE(${photos.taken_at}, ${photos.created_at}))`,
      photo_count: sql<number>`COUNT(*)`,
    })
    .from(albumPhotos)
    .innerJoin(photos, eq(albumPhotos.photo_id, photos.id))
    .where(sql`${albumPhotos.album_id} = ${albumId} ${hiddenFilter}`)
  );

  let newestFilename: string | undefined = undefined;
  if (stats && Number(stats.photo_count) > 0) {
    const newest = await dbFirst<any>(
      db.select({ filename: photos.filename })
      .from(albumPhotos)
      .innerJoin(photos, eq(albumPhotos.photo_id, photos.id))
      .where(sql`${albumPhotos.album_id} = ${albumId} ${hiddenFilter}`)
      .orderBy(desc(sql`COALESCE(${photos.taken_at}, ${photos.created_at})`))
      .limit(1)
    );
    newestFilename = newest?.filename;
  }

  return {
    newest_photo_at: stats?.newest_photo_at ?? undefined,
    oldest_photo_at: stats?.oldest_photo_at ?? undefined,
    photo_count: Number(stats?.photo_count || 0),
    newest_photo_filename: newestFilename
  };
}

/**
 * Album names are stored trimmed. The web UI already trims before posting, but
 * the iOS sync derives the name from the iOS album title, which keeps trailing
 * spaces — an album "Urlaub " then no longer matched "Urlaub" and the sync
 * created a duplicate (issue #849). Normalising here makes the storage layer
 * the single authority, independent of the client.
 */
export function normalizeAlbumName(name: string): string {
  return name.trim();
}

/**
 * The owner's album that already carries `name`, ignoring case and
 * surrounding spaces — the same key as the unique index
 * albums_owner_name_unique. `exceptId` leaves out the album being renamed.
 */
export async function findAlbumByName(
  ownerId: number,
  name: string,
  exceptId?: number,
): Promise<{ id: number; name: string } | undefined> {
  const key = normalizeAlbumName(name).toLowerCase();
  const row = await dbFirst<{ id: number; name: string }>(
    db.select({ id: albums.id, name: albums.name })
      .from(albums)
      .where(and(
        eq(albums.user_id, ownerId),
        sql`lower(btrim(${albums.name})) = lower(${key})`,
        exceptId !== undefined ? sql`${albums.id} <> ${exceptId}` : undefined,
      ))
      .orderBy(albums.id)
      .limit(1)
  );
  return row ? { id: Number(row.id), name: row.name } : undefined;
}

/** 409 with the existing album's id, so a client can offer to open it. */
function albumNameTaken(existing: { id: number; name: string }): APIError {
  return APIError.alreadyExists(`Es gibt schon ein Album „${existing.name}“.`)
    .withDetails({ album_id: existing.id });
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return (e?.code ?? e?.cause?.code) === "23505";
}

export async function createAlbumLogic(userId: number, req: CreateAlbumRequest): Promise<Album> {
  const name = normalizeAlbumName(req.name);
  if (!name) throw APIError.invalidArgument("Der Name des Albums darf nicht leer sein.");
  const existing = await findAlbumByName(userId, name);
  if (existing) throw albumNameTaken(existing);
  let row: typeof albums.$inferSelect | undefined;
  try {
    row = await dbInsertReturning<typeof albums.$inferSelect>(
      db.insert(albums).values({ user_id: userId, name, description: req.description ?? null, display_mode: req.displayMode ?? "grid" }).returning()
    );
  } catch (err) {
    // Two requests with the same name at once: the index lets one through.
    const winner = isUniqueViolation(err) ? await findAlbumByName(userId, name) : undefined;
    if (winner) throw albumNameTaken(winner);
    throw err;
  }

  return {
    id: row!.id,
    user_id: row!.user_id,
    name: row!.name,
    description: row!.description ?? undefined,
    cover_photo_id: row!.cover_photo_id ?? undefined,
    cover_filename: undefined,
    display_mode: (row!.display_mode as "grid" | "map") ?? "grid",
    photo_count: 0,
    // A fresh album has neither participants nor a public link yet.
    is_shared: false,
    created_at: row!.created_at ?? "",
    updated_at: row!.updated_at ?? "",
    my_access_level: "owner",
  };
}

/** Same rule as the list: other participants or an active public link. */
async function albumIsShared(albumId: number): Promise<boolean> {
  const row = await dbFirst<{ shared: boolean }>(
    db.select({
      shared: sql<boolean>`EXISTS (
        SELECT 1 FROM ${albumShares} WHERE ${albumShares.album_id} = ${albumId}
      ) OR EXISTS (
        SELECT 1 FROM ${albumPublicLinks}
        WHERE ${albumPublicLinks.album_id} = ${albumId}
          AND ${albumPublicLinks.disabled_at} IS NULL
          AND (${albumPublicLinks.expires_at} IS NULL OR ${albumPublicLinks.expires_at} > NOW())
      )`,
    }).from(albums).where(eq(albums.id, albumId))
  );
  return !!row?.shared;
}

export async function listAlbumsLogic(userId: number): Promise<ListAlbumsResponse> {
  // Albums owned by user OR shared with user
  const sharedAlbumIdsRows = await dbAll<{ album_id: number; access_level: string }>(
    db.select({ album_id: albumShares.album_id, access_level: albumShares.access_level }).from(albumShares).where(eq(albumShares.user_id, userId))
  );
  const sharedAlbumIds = sharedAlbumIdsRows.map((s) => s.album_id);
  const accessByAlbumId = new Map<number, string>(sharedAlbumIdsRows.map((s) => [s.album_id, s.access_level]));

  const rows = await dbAll<any>(
    db
      .select({
        id: albums.id,
        user_id: albums.user_id,
        name: albums.name,
        description: albums.description,
        event_name: albums.event_name,
        cover_photo_id: albums.cover_photo_id,
        display_mode: albums.display_mode,
        created_at: albums.created_at,
        updated_at: albums.updated_at,
        is_shared: sql<boolean>`EXISTS (
          SELECT 1 FROM ${albumShares}
          WHERE ${albumShares.album_id} = ${albums.id}
        ) OR EXISTS (
          SELECT 1 FROM ${albumPublicLinks}
          WHERE ${albumPublicLinks.album_id} = ${albums.id}
            AND ${albumPublicLinks.disabled_at} IS NULL
            AND (${albumPublicLinks.expires_at} IS NULL OR ${albumPublicLinks.expires_at} > NOW())
        )`,
        cover_filename: sql<string>`COALESCE(
          ${photos.filename},
          (
            SELECT p_cover.filename
            FROM ${albumPhotos} ap_cover
            JOIN ${photos} p_cover ON ap_cover.photo_id = p_cover.id
            WHERE ap_cover.album_id = ${albums.id}
              AND NOT EXISTS (SELECT 1 FROM ${photoCuration} pc WHERE pc.photo_id = ap_cover.photo_id AND pc.user_id = ${userId} AND pc.status = 'hidden')
            ORDER BY COALESCE(p_cover.taken_at, p_cover.created_at) DESC
            LIMIT 1
          )
        )`,
        newest_photo_at: sql<string>`(
          SELECT MAX(COALESCE(p_new.taken_at, p_new.created_at))
          FROM ${albumPhotos} ap_new
          JOIN ${photos} p_new ON ap_new.photo_id = p_new.id
          WHERE ap_new.album_id = ${albums.id}
            AND NOT EXISTS (SELECT 1 FROM ${photoCuration} pc WHERE pc.photo_id = ap_new.photo_id AND pc.user_id = ${userId} AND pc.status = 'hidden')
        )`,
        oldest_photo_at: sql<string>`(
          SELECT MIN(COALESCE(p_old.taken_at, p_old.created_at))
          FROM ${albumPhotos} ap_old
          JOIN ${photos} p_old ON ap_old.photo_id = p_old.id
          WHERE ap_old.album_id = ${albums.id}
            AND NOT EXISTS (SELECT 1 FROM ${photoCuration} pc WHERE pc.photo_id = ap_old.photo_id AND pc.user_id = ${userId} AND pc.status = 'hidden')
        )`,
        photo_count: sql<number>`(
          SELECT COUNT(*)
          FROM ${albumPhotos} ap_cnt
          WHERE ap_cnt.album_id = ${albums.id}
            AND NOT EXISTS (SELECT 1 FROM ${photoCuration} pc WHERE pc.photo_id = ap_cnt.photo_id AND pc.user_id = ${userId} AND pc.status = 'hidden')
        )`,
      })
      .from(albums)
      .leftJoin(photos, eq(photos.id, albums.cover_photo_id))
      .where(or(eq(albums.user_id, userId), sharedAlbumIds.length > 0 ? inArray(albums.id, sharedAlbumIds) : undefined))
  );

  return {
    albums: rows.map((r: any) => ({
      id: r.id,
      user_id: r.user_id,
      name: r.name,
      description: r.description ?? undefined,
      cover_photo_id: r.cover_photo_id ?? undefined,
      cover_filename: r.cover_filename ?? undefined,
      display_mode: (r.display_mode as "grid" | "map") ?? "grid",
      newest_photo_at: r.newest_photo_at ?? undefined,
      oldest_photo_at: r.oldest_photo_at ?? undefined,
      photo_count: Number(r.photo_count || 0),
      is_shared: !!r.is_shared,
      created_at: r.created_at ?? "",
      updated_at: r.updated_at ?? "",
      my_access_level: r.user_id === userId
        ? "owner"
        : (accessByAlbumId.get(r.id) as "read" | "write" | "write_share" | undefined),
    })),
  };
}

// ── View Presets ─────────────────────────────────────────────────────────────

const VIEW_PRESETS: Record<string, ViewConfig> = {
  all:                { hideFilter: "mine",      favFilter: "all" },
  favorites:          { hideFilter: "mine",      favFilter: "mine" },
  consensus:          { hideFilter: "consensus", favFilter: "consensus", hideConsensusMin: 1, favConsensusMin: 2 },
  "others-favorites": { hideFilter: "mine",      favFilter: "others-not-mine" },
};

/** Resolve effective ViewConfig from active_view preset or custom view_config */
function resolveViewConfig(activeView: string, viewConfig: ViewConfig | null | undefined, hideMode: string): ViewConfig {
  // Known preset → use it directly
  if (activeView in VIEW_PRESETS) {
    return VIEW_PRESETS[activeView]!;
  }
  // Custom view with config → use as-is
  if (activeView === "custom" && viewConfig) {
    return viewConfig;
  }
  // Legacy fallback: map old hide_mode to hideFilter
  return { hideFilter: hideMode === "all" ? "consensus" : "mine", favFilter: "all", hideConsensusMin: 1 };
}

export async function getAlbumLogic(
  userId: number,
  albumId: number,
  opts?: { includePhotos?: boolean },
): Promise<AlbumWithPhotos> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );

  if (!album) {
    throw APIError.notFound("Album not found");
  }

  // Check access
  const isOwner = album.user_id === userId;
  const share = await dbFirst<typeof albumShares.$inferSelect>(
    db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
  );

  if (!isOwner && !share) {
    throw APIError.permissionDenied("Unauthorized access to album");
  }

  const hasWriteAccess = share?.access_level === "write" || share?.access_level === "write_share";
  const role: "owner" | "admin" | "contributor" | "viewer" = isOwner ? "owner" : (hasWriteAccess ? "contributor" : "viewer");
  const myAccessLevel: "owner" | "read" | "write" | "write_share" = isOwner
    ? "owner"
    : (share!.access_level as "read" | "write" | "write_share");

  // Get user settings for this album
  let settings = await dbFirst<typeof albumUserSettings.$inferSelect>(
    db.select().from(albumUserSettings).where(and(eq(albumUserSettings.album_id, albumId), eq(albumUserSettings.user_id, userId)))
  );

  if (!settings) {
    // Create default settings if they don't exist
    await dbExec(db.insert(albumUserSettings).values({ album_id: albumId, user_id: userId, hide_mode: "mine", active_view: "all", cover_photo_id: null }));
    settings = { album_id: albumId, user_id: userId, hide_mode: "mine", active_view: "all", view_config: null, cover_photo_id: undefined, group_review_adoption: null };
  }

  const viewConfig = resolveViewConfig(settings.active_view, settings.view_config as ViewConfig | null, settings.hide_mode);

  // Determine album participant IDs (owner + shared users + AI user)
  const shareRows = await dbAll<{ user_id: number }>(
    db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, albumId))
  );
  const humanParticipantIds = [album.user_id, ...shareRows.map(s => s.user_id)];
  const aiUserId = await getAiUserId();
  const participantIds = aiUserId ? [...humanParticipantIds, aiUserId] : humanParticipantIds;
  const memberCount = participantIds.length;

  // Album counts as shared if it has other members OR an active public link
  const activePublicLink = await dbFirst<typeof albumPublicLinks.$inferSelect>(
    db
      .select()
      .from(albumPublicLinks)
      .where(
        and(
          eq(albumPublicLinks.album_id, albumId),
          isNull(albumPublicLinks.disabled_at),
          or(
            isNull(albumPublicLinks.expires_at),
            gt(albumPublicLinks.expires_at, sql`NOW()`)
          )
        )
      )
  );

  // Album counts as shared if it has other participants or an active public link.
  const isShared = memberCount > 1 || !!activePublicLink;

  // The participant aggregate (the second photo_curation join + GROUP BY) is
  // only needed when a consensus/any/others view filter is active, or when we
  // surface per-photo curation_stats (shared albums only). For a plain own
  // album with the default "all"/"mine" view we skip it entirely — that is the
  // dominant cost of this query on large own albums.
  const needsParticipantAggregate =
    viewConfig.hideFilter === "consensus" ||
    viewConfig.favFilter === "any" ||
    viewConfig.favFilter === "consensus" ||
    viewConfig.favFilter === "others-not-mine";
  const includeAllPc = isShared || needsParticipantAggregate;

  // Cover: prefer the user-specific cover, then the album-level cover. Falls
  // back to the newest visible photo (resolved per path below).
  const coverPhotoIdToUse: number | null = (settings as any).cover_photo_id ?? album.cover_photo_id ?? null;
  async function resolveExplicitCover(): Promise<string | undefined> {
    if (!coverPhotoIdToUse) return undefined;
    const cp = await dbFirst<any>(
      db.select({ filename: photos.filename }).from(photos).where(eq(photos.id, coverPhotoIdToUse))
    );
    return cp?.filename;
  }

  const commonMeta = {
    id: album.id,
    user_id: album.user_id,
    name: album.name,
    description: album.description ?? undefined,
    cover_photo_id: album.cover_photo_id ?? undefined,
    display_mode: (album.display_mode as "grid" | "map") ?? "grid",
    is_shared: isShared,
    created_at: album.created_at ?? "",
    updated_at: album.updated_at ?? "",
    role,
    my_access_level: myAccessLevel,
    settings: {
      album_id: settings.album_id,
      user_id: settings.user_id,
      hide_mode: settings.hide_mode as "mine" | "all",
      active_view: settings.active_view as ActiveView,
      view_config: settings.view_config as ViewConfig | null,
      cover_photo_id: settings.cover_photo_id ?? undefined,
      group_review_adoption: (settings.group_review_adoption as "on" | "off" | null) ?? null,
    },
  };

  // ── Fast meta path ──────────────────────────────────────────────────────
  // The album-detail grid and map fetch the actual photos through dedicated
  // endpoints, so the view can ask for metadata only (includePhotos: false).
  // When no participant aggregate is required the filtered count / date span /
  // cover collapse to a single index-friendly aggregate instead of
  // materialising and serialising every row of the album.
  if (opts?.includePhotos === false && !needsParticipantAggregate) {
    const hideCond = viewConfig.hideFilter === "mine"
      ? sql` AND my_pc.status IS DISTINCT FROM 'hidden'`
      : sql``;
    const favCond = viewConfig.favFilter === "mine"
      ? sql` AND my_pc.status = 'favorite'`
      : sql``;
    const aggRow = (await db.execute(sql`
      SELECT
        COUNT(*)::int AS cnt,
        MIN(COALESCE(p.taken_at, p.created_at))::text AS oldest,
        MAX(COALESCE(p.taken_at, p.created_at))::text AS newest
      FROM photos p
      INNER JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ${albumId}
      LEFT JOIN photo_curation my_pc ON my_pc.photo_id = p.id AND my_pc.user_id = ${userId}
      WHERE TRUE${hideCond}${favCond}
    `)).rows[0] as any;
    let coverFilename = await resolveExplicitCover();
    if (!coverFilename) {
      const covRow = (await db.execute(sql`
        SELECT p.filename
        FROM photos p
        INNER JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ${albumId}
        LEFT JOIN photo_curation my_pc ON my_pc.photo_id = p.id AND my_pc.user_id = ${userId}
        WHERE TRUE${hideCond}${favCond}
        ORDER BY COALESCE(p.taken_at, p.created_at) DESC NULLS LAST, p.id DESC
        LIMIT 1
      `)).rows[0] as any;
      coverFilename = covRow?.filename;
    }
    return {
      ...commonMeta,
      cover_filename: coverFilename,
      newest_photo_at: aggRow?.newest ?? undefined,
      oldest_photo_at: aggRow?.oldest ?? undefined,
      photo_count: Number(aggRow?.cnt ?? 0),
      photos: [],
    };
  }

  // ── Full path: load every album photo with curation status ────────────────
  // `all_pc` (the participant aggregate) and the matching GROUP BY are only
  // emitted when actually needed (see includeAllPc); otherwise the query is a
  // single LEFT JOIN against the caller's own curation rows.
  const allPcJoin = includeAllPc
    ? sql`
    LEFT JOIN photo_curation all_pc ON all_pc.photo_id = p.id AND all_pc.source = 'user' AND all_pc.user_id = ANY(ARRAY[${sql.join(participantIds.map(id => sql`${id}`), sql`, `)}]::int[])`
    : sql``;
  const favHideSelect = includeAllPc
    ? sql`,
      COALESCE(SUM(CASE WHEN all_pc.status = 'favorite' THEN 1 ELSE 0 END), 0)::int AS fav_count,
      COALESCE(SUM(CASE WHEN all_pc.status = 'hidden' THEN 1 ELSE 0 END), 0)::int AS hide_count`
    : sql``;
  const groupByClause = includeAllPc
    ? sql`
    GROUP BY p.id, p.user_id, p.filename, p.original_name, p.mime_type, p.size, p.hash, p.image_data_hash,
             p.taken_at, p.created_at, p.updated_at, p.width, p.height,
             p.ai_quality_score, p.auto_crop, p.description, p.link_visibility,
             p.latitude, p.longitude,
             p.location_name, p.location_city, p.location_country, p.location_short,
             ap.added_by_user_id, ap.added_at, my_pc.status`
    : sql``;
  const photoRows = (await db.execute(sql`
    SELECT
      p.id, p.user_id, p.filename, p.original_name, p.mime_type, p.size, p.hash, p.image_data_hash,
      p.taken_at, p.created_at, p.updated_at, p.width, p.height,
      p.ai_quality_score, p.auto_crop, p.description, p.link_visibility,
      (p.ai_quality_details->>'clip_aesthetics')::real AS clip_aesthetics,
      ${knownFaceExistsSql("p", participantIds)} AS has_known_face,
      p.latitude, p.longitude,
      p.location_name, p.location_city, p.location_country, p.location_short,
      ap.added_by_user_id, ap.added_at,
      my_pc.status AS curation_status${favHideSelect}
    FROM photos p
    INNER JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ${albumId}
    LEFT JOIN photo_curation my_pc ON my_pc.photo_id = p.id AND my_pc.user_id = ${userId}${allPcJoin}${groupByClause}
  `)).rows;

  // Apply view filters in JS (cleaner than building dynamic HAVING clauses).
  // fav_count / hide_count only exist when the participant aggregate ran; the
  // consensus/any/others filters that read them imply includeAllPc, so the
  // `?? 0` fallbacks below are only ever hit by the no-op "all"/"mine" case.
  const filteredPhotos = photoRows.filter((r: any) => {
    // ── Hide filter ──
    if (viewConfig.hideFilter === "mine") {
      if (r.curation_status === "hidden") return false;
    } else if (viewConfig.hideFilter === "consensus") {
      const min = viewConfig.hideConsensusMin ?? 1;
      if ((r.hide_count ?? 0) >= min) return false;
    }
    // hideFilter === "none" → no filtering

    // ── Favorites filter ──
    if (viewConfig.favFilter === "mine") {
      if (r.curation_status !== "favorite") return false;
    } else if (viewConfig.favFilter === "any") {
      if ((r.fav_count ?? 0) < 1) return false;
    } else if (viewConfig.favFilter === "consensus") {
      const min = viewConfig.favConsensusMin ?? 2;
      if ((r.fav_count ?? 0) < min) return false;
    } else if (viewConfig.favFilter === "others-not-mine") {
      // Show photos favorited by at least one other participant but not by the current user
      if ((r.fav_count ?? 0) < 1 || r.curation_status === "favorite") return false;
    }
    // favFilter === "all" → no filtering

    return true;
  });

  // Compute stats from filtered photos so count/timespan match what the user sees
  const filteredCount = filteredPhotos.length;
  let filteredNewest: string | undefined;
  let filteredOldest: string | undefined;
  let newestFilteredFilename: string | undefined;
  for (const p of filteredPhotos) {
    const d = p.taken_at || p.created_at;
    if (d) {
      if (!filteredNewest || d > filteredNewest) { filteredNewest = d; newestFilteredFilename = p.filename; }
      if (!filteredOldest || d < filteredOldest) { filteredOldest = d; }
    }
  }

  let coverFilename = await resolveExplicitCover();
  if (!coverFilename) coverFilename = newestFilteredFilename;

  return {
    ...commonMeta,
    cover_filename: coverFilename,
    newest_photo_at: filteredNewest,
    oldest_photo_at: filteredOldest,
    photo_count: filteredCount,
    photos: filteredPhotos.map((r: any) => ({
      id: r.id,
      user_id: r.user_id,
      filename: r.filename,
      original_name: r.original_name,
      mime_type: r.mime_type,
      size: r.size,
      hash: r.hash ?? undefined,
      image_data_hash: r.image_data_hash ?? undefined,
      taken_at: r.taken_at ?? undefined,
      created_at: r.created_at ?? "",
      updated_at: r.updated_at ?? undefined,
      curation_status: (r.curation_status as CurationStatus) ?? "visible",
      added_by_user_id: r.added_by_user_id ?? undefined,
      added_at: r.added_at ?? "",
      auto_crop: r.auto_crop ?? undefined,
      // Score and aesthetics only, so the album's own sort and filter can read them.
      ai_quality_score: finiteOrNull(r.ai_quality_score) ?? undefined,
      ai_quality_details: finiteOrNull(r.clip_aesthetics) !== null ? { clip_aesthetics: r.clip_aesthetics } : undefined,
      latitude: finiteOrNull(r.latitude) ?? undefined,
      longitude: finiteOrNull(r.longitude) ?? undefined,
      location_name: r.location_name ?? undefined,
      location_city: r.location_city ?? undefined,
      location_country: r.location_country ?? undefined,
      location_short: r.location_short ?? undefined,
      description: r.description ?? undefined,
      link_visibility: (r.link_visibility as PhotoLinkVisibility) ?? "auto",
      has_known_face: !!r.has_known_face,
      // The similar-photo review of the album reads this to recognise a
      // format pair (portrait and landscape of one motif).
      orientation: photoOrientation(r.width, r.height),
      curation_stats: isShared ? {
        fav_count: Number(r.fav_count),
        hide_count: Number(r.hide_count),
        member_count: memberCount,
      } : undefined,
    })),
  };
}

/**
 * Album photos only — the heavy per-photo payload split out of getAlbumLogic
 * so the album-detail view can render its (windowed) grid from album metadata
 * first and hydrate stacks / map / curation-context in the background.
 */
export async function getAlbumPhotosLogic(
  userId: number,
  albumId: number,
): Promise<{ photos: AlbumPhotoWithMeta[] }> {
  const full = await getAlbumLogic(userId, albumId, { includePhotos: true });
  return { photos: full.photos };
}

export async function updateAlbumUserSettingsLogic(userId: number, req: UpdateAlbumUserSettingsRequest): Promise<AlbumUserSettings> {
  // Verify the album exists and the user has access (owner or any share level)
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, req.albumId))
  );
  if (!album) throw APIError.notFound("Album not found");

  const isOwner = album.user_id === userId;
  if (!isOwner) {
    const share = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, req.albumId), eq(albumShares.user_id, userId)))
    );
    if (!share) throw APIError.permissionDenied("Unauthorized access to album");
  }

  const values: any = {};
  if (req.hideMode) values.hide_mode = req.hideMode;
  if (req.activeView) values.active_view = req.activeView;
  if (req.viewConfig !== undefined) values.view_config = req.viewConfig;
  if (req.groupReviewAdoption !== undefined) values.group_review_adoption = req.groupReviewAdoption;
  if (req.coverPhotoId !== undefined) {
    if (req.coverPhotoId === null) {
      values.cover_photo_id = null;
    } else {
      const ap = await dbFirst<typeof albumPhotos.$inferSelect>(
        db.select().from(albumPhotos).where(and(eq(albumPhotos.album_id, req.albumId), eq(albumPhotos.photo_id, req.coverPhotoId)))
      );
      if (!ap) throw new Error("Cover photo must be part of the album");
      values.cover_photo_id = req.coverPhotoId;
    }
  }

  // When switching to a preset, store corresponding view_config for consistency
  if (req.activeView && req.activeView in VIEW_PRESETS && req.viewConfig === undefined) {
    values.view_config = VIEW_PRESETS[req.activeView];
  }

  // Ensure settings row exists (may not if user never opened album detail view)
  await dbExec(
    db.insert(albumUserSettings)
      .values({ album_id: req.albumId, user_id: userId, hide_mode: "mine", active_view: "all", cover_photo_id: null })
      .onConflictDoNothing()
  );

  await dbExec(
    db.update(albumUserSettings)
      .set(values)
      .where(and(eq(albumUserSettings.album_id, req.albumId), eq(albumUserSettings.user_id, userId)))
  );

  const updated = await dbFirst<typeof albumUserSettings.$inferSelect>(
    db.select().from(albumUserSettings).where(and(eq(albumUserSettings.album_id, req.albumId), eq(albumUserSettings.user_id, userId)))
  );

  if (!updated) throw new Error("Settings not found");

  if (req.groupReviewAdoption !== undefined) {
    // Switching the album's group-review adoption reshapes what the user
    // sees, so apply it now instead of waiting for the next peer review:
    // "off" gives the adopted stacks and their photos back, "on" (or back
    // to inheriting an enabled default) closes what the peers already
    // answered. Best-effort — the setting itself is saved either way.
    void (async () => {
      try {
        const memberGroupIds = await dbAll<{ id: number }>(
          db.selectDistinct({ id: photoGroups.id })
            .from(photoGroups)
            .innerJoin(photoGroupMembers, eq(photoGroupMembers.group_id, photoGroups.id))
            .innerJoin(albumPhotos, eq(albumPhotos.photo_id, photoGroupMembers.photo_id))
            .where(and(
              eq(photoGroups.user_id, userId),
              eq(albumPhotos.album_id, req.albumId),
              eq(photoGroups.review_source, "adopted"),
            )),
        );
        await revertAdoptionForUser(userId, memberGroupIds.map((g) => g.id));
        await runAdoptionForUser(userId);
      } catch (err) {
        console.error(`[group-adoption] applying album setting failed for user ${userId}:`, err);
      }
    })();
  }

  return {
    album_id: updated.album_id,
    user_id: updated.user_id,
    hide_mode: updated.hide_mode as "mine" | "all",
    active_view: updated.active_view as ActiveView,
    view_config: updated.view_config as ViewConfig | null,
    cover_photo_id: updated.cover_photo_id ?? undefined,
    group_review_adoption: (updated.group_review_adoption as "on" | "off" | null) ?? null,
  };
}

export async function updateAlbumLogic(userId: number, req: UpdateAlbumRequest): Promise<Album> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, req.id))
  );
  if (!album) throw APIError.notFound("Album not found");

  // Check write access
  const isOwner = album.user_id === userId;
  const share = await dbFirst<typeof albumShares.$inferSelect>(
    db.select().from(albumShares).where(and(eq(albumShares.album_id, req.id), eq(albumShares.user_id, userId)))
  );

  if (!isOwner && (!share || (share.access_level !== "write" && share.access_level !== "write_share"))) {
    throw new Error("Unauthorized to update album");
  }

  const values: any = { updated_at: new Date().toISOString() };
  if (req.name !== undefined) {
    const name = normalizeAlbumName(req.name);
    if (!name) throw APIError.invalidArgument("Der Name des Albums darf nicht leer sein.");
    // Names are unique per owner, also when a participant renames the album.
    const existing = await findAlbumByName(album.user_id, name, album.id);
    if (existing) throw albumNameTaken(existing);
    values.name = name;
    // A new name ends the exemption of an album that predates unique names.
    if (name.toLowerCase() !== normalizeAlbumName(album.name).toLowerCase()) values.legacy_duplicate_name = false;
  }
  if (req.description !== undefined) values.description = req.description;
  if (req.displayMode !== undefined) values.display_mode = req.displayMode;
  if (req.coverPhotoId !== undefined) {
    if (req.coverPhotoId === null) {
      values.cover_photo_id = null;
    } else {
      // ensure the photo belongs to this album
      const ap = await dbFirst<typeof albumPhotos.$inferSelect>(
        db.select().from(albumPhotos).where(and(eq(albumPhotos.album_id, req.id), eq(albumPhotos.photo_id, req.coverPhotoId)))
      );
      if (!ap) throw new Error("Cover photo must be part of the album");
      values.cover_photo_id = req.coverPhotoId;
    }
  }

  try {
    await dbExec(
      db.update(albums).set(values).where(eq(albums.id, req.id))
    );
  } catch (err) {
    const winner = isUniqueViolation(err) && values.name ? await findAlbumByName(album.user_id, values.name, album.id) : undefined;
    if (winner) throw albumNameTaken(winner);
    throw err;
  }

  const updated = (await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, req.id))
  ))!;
  const stats = await getAlbumStats(req.id, userId);
  let coverFilename: string | undefined = undefined;
  if (updated.cover_photo_id) {
    const cp = await dbFirst<any>(db.select({ filename: photos.filename }).from(photos).where(eq(photos.id, updated.cover_photo_id)));
    coverFilename = cp?.filename;
  } else {
    coverFilename = stats.newest_photo_filename;
  }

  return {
    id: updated.id,
    user_id: updated.user_id,
    name: updated.name,
    description: updated.description ?? undefined,
    cover_photo_id: updated.cover_photo_id ?? undefined,
    cover_filename: coverFilename,
    display_mode: (updated.display_mode as "grid" | "map") ?? "grid",
    newest_photo_at: stats.newest_photo_at,
    oldest_photo_at: stats.oldest_photo_at,
    photo_count: stats.photo_count,
    is_shared: await albumIsShared(req.id),
    created_at: updated.created_at ?? "",
    updated_at: updated.updated_at ?? "",
    my_access_level: isOwner ? "owner" : (share!.access_level as Exclude<Album["my_access_level"], "owner" | undefined>),
  };
}

export async function deleteAlbumLogic(userId: number, albumId: number): Promise<DeleteResponse> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );
  // DELETE is intentionally idempotent. A duplicate request can occur when a
  // touch/click is submitted twice or retried by the client. The first request
  // has already achieved the desired state, so the retry must not surface as
  // an internal server error.
  if (!album) return { success: true, message: "Album deleted" };

  if (album.user_id !== userId) {
    throw APIError.permissionDenied("Only owner can delete album");
  }

  // Capture membership before the cascade wipes album_photos so the content
  // feed can drop entries for viewers who lose access along with the album.
  const albumPhotoIds = (await dbAll<{ photo_id: number }>(
    db.select({ photo_id: albumPhotos.photo_id }).from(albumPhotos).where(eq(albumPhotos.album_id, albumId))
  )).map((r) => r.photo_id);
  if (album.cover_photo_id != null) albumPhotoIds.push(album.cover_photo_id);
  const participants = await albumParticipantIds(albumId, album.user_id);

  await dbExec(db.delete(albums).where(eq(albums.id, albumId)));
  await contentFeed.reconcilePhotoViewers(albumPhotoIds);
  // Everyone who saw these photos only through this album loses their face data for them.
  for (const uid of participants) await cleanupAfterUnshare(uid, albumPhotoIds);
  return { success: true, message: "Album deleted" };
}

export async function addPhotoToAlbumLogic(userId: number, req: AddPhotoToAlbumRequest): Promise<{ success: boolean }> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, req.albumId))
  );
  if (!album) throw APIError.notFound("Album not found");

  // Check write access
  const isOwner = album.user_id === userId;
  const share = await dbFirst<typeof albumShares.$inferSelect>(
    db.select().from(albumShares).where(and(eq(albumShares.album_id, req.albumId), eq(albumShares.user_id, userId)))
  );

  if (!isOwner && (!share || (share.access_level !== "write" && share.access_level !== "write_share"))) {
    throw new Error("Unauthorized to add photos to album");
  }

  // The caller may add a photo they don't own when it already lives in an
  // album they own or co-manage with write_share access — those roles are
  // trusted to re-use participants' photos. Plain read/write participants
  // can still only add their own photos.
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, req.photoId))
  );
  if (!photo) {
    throw new Error("Photo not found");
  }
  if (photo.user_id !== userId) {
    const reusable = await dbFirst<{ ok: number }>(
      db.select({ ok: sql<number>`1` })
        .from(albumPhotos)
        .innerJoin(albums, eq(albums.id, albumPhotos.album_id))
        .where(and(
          eq(albumPhotos.photo_id, req.photoId),
          or(
            eq(albums.user_id, userId),
            sql`EXISTS (SELECT 1 FROM ${albumShares} WHERE ${albumShares.album_id} = ${albums.id} AND ${albumShares.user_id} = ${userId} AND ${albumShares.access_level} = 'write_share')`
          )
        )).limit(1)
    );
    if (!reusable) {
      throw new Error("Photo not found or not accessible to user");
    }
  }

  // Idempotent insert: when an iOS sync re-uploads a photo whose pixels match
  // an existing record (Phase-1 dedup) the same (album, photo) pair is added
  // again. Without ON CONFLICT this raises a unique-constraint violation and
  // bubbles up as 500 internal error. Treat the no-op case as a clean success
  // and skip the side-effects that already fired on the original add.
  const inserted = await dbExec(
    db.insert(albumPhotos).values({
      album_id: req.albumId,
      photo_id: req.photoId,
      added_by_user_id: userId,
      added_at: new Date().toISOString()
    }).onConflictDoNothing()
  );
  if (inserted.changes === 0) {
    return { success: true };
  }

  // Enqueue face_assignment for all shared users of this album (not the owner — they
  // already have it from the upload).  Fire-and-forget so the API responds immediately.
  if (ENABLE_LOCAL_FACES) {
    const sharedUsers = await dbAll<{ user_id: number }>(
      db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, req.albumId))
    );
    if (sharedUsers.length > 0) {
      // Bulk insert replaces N parallel enqueuePhotoScan() round-trips so
      // sharing an album with hundreds of users stays cheap.
      enqueuePhotoScanBulkPerUser(
        req.photoId,
        sharedUsers.map((s) => s.user_id),
        "face_assignment",
      )
        .then(() => triggerWorkers())
        .catch((err) => {
          console.error("Error enqueueing face assignments for shared album photo:", err);
        });
    }
  }

  // Re-run similar-photo grouping for shared users so the new photo is considered.
  // Scheduled per-user so rapid consecutive adds don't race each other.
  const sharedUsersForGrouping = await dbAll<{ user_id: number }>(
    db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, req.albumId))
  );
  for (const { user_id } of sharedUsersForGrouping) {
    scheduleRegroup(user_id);
  }

  // Notify everyone who sees the album — owner plus all shared users —
  // so open album views can slot the new photo in without polling.
  // Exclude the actor; their UI just completed the action.
  const recipients = new Set<number>([album.user_id, ...sharedUsersForGrouping.map((s) => s.user_id)]);
  recipients.delete(userId);
  const recipientList = Array.from(recipients);
  await publishAlbumEvent(recipientList, "photo_added", req.albumId, {
    photoId: req.photoId,
    addedByUserId: userId,
  });
  // Same audience gets a persistent feed entry so the activity shows
  // up later even if the user was offline when the photo was added.
  await emitFeedItem(recipientList, userId, "photo_added", {
    albumId: req.albumId,
    photoId: req.photoId,
  });
  // Content feed: bump for every album participant (incl. the actor — you
  // see your own photos in the content stream, unlike the notification feed).
  await contentFeed.onPhotoAddedToAlbum(req.photoId, req.albumId);
  // Fan out to guests who have accessed a public link of this album.
  await sharedalbum
    .fanoutAlbum({
      albumId: req.albumId,
      kind: "photo_added",
      payload: { photoIds: [req.photoId] },
    })
    .catch((err: unknown) => {
      console.warn(
        `[photo] guest fanout failed album=${req.albumId}: ${(err as Error).message}`,
      );
    });

  return { success: true };
}

export async function getPhotoAlbumsLogic(userId: number, photoIds: number[]): Promise<ListPhotoAlbumsResponse> {
  if (photoIds.length === 0) return { results: [] };

  const res = await dbAll<{ photo_id: number, album_id: number }>(
    db.select({ photo_id: albumPhotos.photo_id, album_id: albumPhotos.album_id })
      .from(albumPhotos)
      .innerJoin(albums, eq(albums.id, albumPhotos.album_id))
      .where(and(
        inArray(albumPhotos.photo_id, photoIds),
        or(
          eq(albums.user_id, userId),
          sql`EXISTS (SELECT 1 FROM ${albumShares} WHERE ${albumShares.album_id} = ${albums.id} AND ${albumShares.user_id} = ${userId})`
        )
      ))
  );

  const map = new Map<number, number[]>();
  photoIds.forEach(id => map.set(id, []));
  res.forEach(r => {
    map.get(r.photo_id)?.push(r.album_id);
  });

  return {
    results: Array.from(map.entries()).map(([photoId, albumIds]) => ({ photoId, albumIds }))
  };
}

/**
 * Jump destinations for a single photo. Lists all albums (owned or shared with
 * the user) the photo belongs to, all named persons the user has tagged in
 * faces on the photo, and whether the photo has GPS coordinates.
 */
export async function getPhotoLocationsLogic(
  userId: number,
  photoId: number
): Promise<import("../db/types").PhotoLocationsResponse> {
  // The same gate as every photo addressed by id: outside the caller's
  // scope the photo reads as missing.
  await assertPhotoAccess(userId, photoId);
  const photo = await dbFirst<{ id: number; user_id: number; latitude: number | null; longitude: number | null }>(
    db.select({
      id: photos.id,
      user_id: photos.user_id,
      latitude: photos.latitude,
      longitude: photos.longitude,
    }).from(photos).where(eq(photos.id, photoId))
  );
  if (!photo) throw APIError.notFound("photo not found");

  const albumRows = await dbAll<{ id: number; name: string }>(
    db.select({ id: albums.id, name: albums.name })
      .from(albumPhotos)
      .innerJoin(albums, eq(albums.id, albumPhotos.album_id))
      .where(and(
        eq(albumPhotos.photo_id, photoId),
        or(
          eq(albums.user_id, userId),
          sql`EXISTS (SELECT 1 FROM ${albumShares} WHERE ${albumShares.album_id} = ${albums.id} AND ${albumShares.user_id} = ${userId})`
        )
      ))
  );

  const personRows = await dbAll<{ id: number; name: string }>(
    db.selectDistinct({ id: persons.id, name: persons.name })
      .from(userFaceAssignments)
      .innerJoin(faces, eq(faces.id, userFaceAssignments.face_id))
      .innerJoin(persons, eq(persons.id, userFaceAssignments.person_id))
      .where(and(
        eq(userFaceAssignments.user_id, userId),
        eq(userFaceAssignments.ignored, false),
        eq(faces.photo_id, photoId),
        isNotNull(userFaceAssignments.person_id),
        eq(persons.user_id, userId)
      ))
  );

  // Filter out unnamed persons (default "Unbenannt").
  const namedPersons = personRows.filter(
    p => !!p.name && p.name.trim().toLowerCase() !== "unbenannt"
  );

  const hasGps =
    photo.latitude !== null && photo.latitude !== undefined &&
    photo.longitude !== null && photo.longitude !== undefined;

  // Stable order: alphabetical by name.
  albumRows.sort((a, b) => a.name.localeCompare(b.name));
  namedPersons.sort((a, b) => a.name.localeCompare(b.name));

  return {
    photoId,
    albums: albumRows,
    persons: namedPersons,
    hasGps,
  };
}

export async function batchUpdateAlbumPhotosLogic(userId: number, req: BatchAlbumPhotosRequest): Promise<{ success: boolean }> {
  const { albumIds, photoIds, action } = req;
  if (albumIds.length === 0 || photoIds.length === 0) return { success: true };

  // Check write access for all albums
  for (const albumId of albumIds) {
    const album = await dbFirst<typeof albums.$inferSelect>(
      db.select().from(albums).where(eq(albums.id, albumId))
    );
    if (!album) throw new Error(`Album ${albumId} not found`);

    const isOwner = album.user_id === userId;
    const share = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
    );

    if (!isOwner && (!share || (share.access_level !== "write" && share.access_level !== "write_share"))) {
      throw new Error(`Unauthorized to modify album ${albumId}`);
    }
  }

  // Verify the caller may use every photo: either they own it, or it already
  // lives in an album they own or co-manage with write_share access.
  const accessiblePhotos = await dbAll<{ id: number }>(
    db.selectDistinct({ id: photos.id })
      .from(photos)
      .leftJoin(albumPhotos, eq(albumPhotos.photo_id, photos.id))
      .leftJoin(albums, eq(albums.id, albumPhotos.album_id))
      .where(and(
        inArray(photos.id, photoIds),
        or(
          eq(photos.user_id, userId),
          eq(albums.user_id, userId),
          sql`EXISTS (SELECT 1 FROM ${albumShares} WHERE ${albumShares.album_id} = ${albums.id} AND ${albumShares.user_id} = ${userId} AND ${albumShares.access_level} = 'write_share')`
        )
      ))
  );
  if (accessiblePhotos.length !== photoIds.length) {
    throw new Error("One or more photos not found or not accessible to user");
  }

  if (action === "add") {
    for (const albumId of albumIds) {
      // Look up the album owner once per albumId — we need it as a
      // notification recipient and it doesn't change across photoIds.
      const album = await dbFirst<{ user_id: number }>(
        db.select({ user_id: albums.user_id }).from(albums).where(eq(albums.id, albumId))
      );
      const addedPhotoIds: number[] = [];

      for (const photoId of photoIds) {
        const exists = await dbFirst(
          db.select().from(albumPhotos).where(and(eq(albumPhotos.album_id, albumId), eq(albumPhotos.photo_id, photoId)))
        );
        if (!exists) {
          await dbExec(
            db.insert(albumPhotos).values({
              album_id: albumId,
              photo_id: photoId,
              added_by_user_id: userId,
              added_at: new Date().toISOString()
            })
          );
          addedPhotoIds.push(photoId);
        }
      }

      // Content feed: bump every album participant (incl. the actor) for the
      // newly-added photos — only when the album is shared; a private album
      // is the owner's archive and stays out of the feed.
      await contentFeed.onPhotosAddedToAlbum(addedPhotoIds, albumId);

      // Enqueue face_assignment for all shared users of this album
      if (ENABLE_LOCAL_FACES) {
        const sharedUsers = await dbAll<{ user_id: number }>(
          db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, albumId))
        );
        if (sharedUsers.length > 0) {
          Promise.all(
            sharedUsers.flatMap(({ user_id }) =>
              photoIds.map(photoId => enqueuePhotoScan(photoId, user_id, ["face_assignment"]))
            )
          ).then(() => triggerWorkers()).catch(err => {
            console.error("Error enqueueing face assignments for batch album add:", err);
          });
        }
      }

      // Realtime + feed fanout for every newly-inserted (album, photo)
      // pair. The single-photo path in `addPhotoToAlbumLogic` does the
      // same; this branch handles the batch case the UI actually calls.
      if (addedPhotoIds.length > 0 && album) {
        const sharedForFeed = await dbAll<{ user_id: number }>(
          db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, albumId))
        );
        const recipients = new Set<number>([album.user_id, ...sharedForFeed.map((s) => s.user_id)]);
        recipients.delete(userId);
        const recipientList = Array.from(recipients);
        if (recipientList.length > 0) {
          // Realtime stays per-photo so open AlbumDetailView slots each
          // new photo into the grid as it lands.
          for (const photoId of addedPhotoIds) {
            await publishAlbumEvent(recipientList, "photo_added", albumId, {
              photoId,
              addedByUserId: userId,
            });
          }
          // Feed/push fans out once per batch — the feed-service
          // debouncer further coalesces near-simultaneous batches for
          // the same album.
          await emitFeedItem(recipientList, userId, "photo_added", {
            albumId,
            photoId: addedPhotoIds[0],
            payload: { photoIds: addedPhotoIds },
          });
        }
        // One guest-fanout call per batch (not per photo) — the digest
        // cron groups per-guest anyway, so N photo notifications for
        // the same album-add burst collapse cleanly.
        await sharedalbum
          .fanoutAlbum({
            albumId,
            kind: "photo_added",
            payload: { photoIds: addedPhotoIds },
          })
          .catch((err: unknown) => {
            console.warn(
              `[photo] guest fanout failed album=${albumId}: ${(err as Error).message}`,
            );
          });
      }
    }
  } else if (action === "remove") {
    const participants = new Set<number>();
    for (const albumId of albumIds) {
      const album = await dbFirst<{ user_id: number }>(
        db.select({ user_id: albums.user_id }).from(albums).where(eq(albums.id, albumId))
      );
      for (const uid of await albumParticipantIds(albumId, album?.user_id ?? null)) participants.add(uid);
    }
    await dbExec(
      db.delete(albumPhotos).where(and(
        inArray(albumPhotos.album_id, albumIds),
        inArray(albumPhotos.photo_id, photoIds)
      ))
    );
    // Content feed: drop entries for viewers who no longer see these photos
    // via any album they still participate in.
    await contentFeed.reconcilePhotoViewers(photoIds);
    // And their face data for photos they can no longer open at all.
    for (const uid of participants) await cleanupAfterUnshare(uid, photoIds);
  }

  return { success: true };
}

export async function shareAlbumLogic(userId: number, req: ShareAlbumRequest): Promise<{ success: boolean }> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, req.albumId))
  );
  if (!album) throw APIError.notFound("Album not found");

  const isOwner = album.user_id === userId;
  if (!isOwner) {
    const callerShare = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, req.albumId), eq(albumShares.user_id, userId)))
    );
    if (callerShare?.access_level !== "write_share") {
      throw new Error("Unauthorized to share album");
    }
    // Sharing-delegates cannot escalate: they may grant read/write, not
    // write_share. Otherwise every invitee could invite further and the
    // owner loses control of the trust chain.
    if (req.accessLevel === "write_share") {
      throw new Error("Only the album owner can grant write_share access");
    }
    // Delegates cannot modify the owner's existing assignments — they may
    // only add new participants or revise their own earlier invites.
    const existing = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, req.albumId), eq(albumShares.user_id, req.userId)))
    );
    if (existing && existing.invited_by_user_id !== userId) {
      throw new Error("Cannot modify a share created by someone else");
    }
    // Cannot re-share to the owner (they already have full access).
    if (req.userId === album.user_id) {
      throw new Error("Cannot share the album with its owner");
    }
  }

  await dbExec(
    db.insert(albumShares)
      .values({ album_id: req.albumId, user_id: req.userId, access_level: req.accessLevel, invited_by_user_id: userId })
      .onConflictDoUpdate({ target: [albumShares.album_id, albumShares.user_id], set: { access_level: req.accessLevel, invited_by_user_id: userId } })
  );

  // Enqueue face_assignment jobs for all photos in the shared album for the new user.
  // This way, the new user immediately gets face data without re-running InsightFace.
  enqueueAlbumFaceAssignments(req.albumId, req.userId).catch(err => {
    console.error(`Error enqueueing face assignments for shared album ${req.albumId}:`, err);
  });

  // Re-run similar-photo grouping for the new shared user so shared photos are considered.
  scheduleRegroup(req.userId);

  // Notify the new viewer so their album list picks the album up without
  // a manual refresh.
  await publishAlbumEvent([req.userId], "shared", req.albumId, {
    accessLevel: req.accessLevel,
    ownerUserId: album.user_id,
  });
  // Persistent feed entry — the recipient will see the share even if
  // they weren't online when it happened.
  await emitFeedItem([req.userId], userId, "album_shared", {
    albumId: req.albumId,
    payload: { accessLevel: req.accessLevel },
  });
  // Content feed: the new participant gets the album as one card.
  await contentFeed.onAlbumShared(req.albumId, req.userId);

  return { success: true };
}

/**
 * Enqueue face_assignment jobs for all photos in an album for a specific user.
 * Called when an album is shared — the new user gets face assignments without re-running detection.
 */
async function enqueueAlbumFaceAssignments(albumId: number, targetUserId: number): Promise<void> {
  if (!ENABLE_LOCAL_FACES) return;

  const albumPhotoRows = await dbAll<{ photo_id: number }>(
    db.select({ photo_id: albumPhotos.photo_id }).from(albumPhotos).where(eq(albumPhotos.album_id, albumId))
  );

  console.log(`[face-assign] Enqueueing face_assignment for ${albumPhotoRows.length} photos in album ${albumId} for user ${targetUserId}`);

  for (const { photo_id } of albumPhotoRows) {
    await enqueuePhotoScan(photo_id, targetUserId, ["face_assignment"]);
  }

  if (albumPhotoRows.length > 0) {
    triggerWorkers();
  }
}

export async function getAlbumSharesLogic(userId: number, albumId: number): Promise<GetAlbumSharesResponse> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );
  if (!album) throw APIError.notFound("Album not found");

  const isOwner = album.user_id === userId;
  const callerShare = isOwner ? null : await dbFirst<typeof albumShares.$inferSelect>(
    db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
  );
  const canShareLink = isOwner || callerShare?.access_level === "write_share";
  if (!isOwner && !canShareLink) {
    throw new Error("Unauthorized to view shares");
  }

  const rows = await dbAll<{ album_id: number; user_id: number; access_level: string; invited_by_user_id: number | null; name: string; email: string }>(
    db.select({
      album_id: albumShares.album_id,
      user_id: albumShares.user_id,
      access_level: albumShares.access_level,
      invited_by_user_id: albumShares.invited_by_user_id,
      name: users.name,
      email: users.email,
    })
    .from(albumShares)
    .innerJoin(users, eq(users.id, albumShares.user_id))
    .where(eq(albumShares.album_id, albumId))
  );

  // Disabled links (issue #435) stay in the DB so a re-create returns the
  // same token, but they should look "gone" to the owner UI until they
  // re-enable the link.
  const publicLink = await dbFirst<typeof albumPublicLinks.$inferSelect>(
    db.select().from(albumPublicLinks).where(and(
      eq(albumPublicLinks.album_id, albumId),
      isNull(albumPublicLinks.disabled_at),
    ))
  );

  return {
    shares: rows.map(r => ({
      album_id: r.album_id,
      user_id: r.user_id,
      access_level: r.access_level as "read" | "write" | "write_share",
      invited_by_user_id: r.invited_by_user_id ?? null,
      user_name: r.name,
      user_email: r.email,
    })),
    publicLink: publicLink ? toPublicLinkResponse(publicLink) : undefined,
  };
}

/**
 * Return users that the caller may invite to share an album. Available to
 * owners and write_share delegates so the share dialog can populate its
 * user dropdown without requiring the global `users.list` permission.
 * Excludes the album owner, the caller, and already-invited users.
 */
export async function getAlbumShareableUsersLogic(
  userId: number,
  albumId: number
): Promise<GetAlbumShareableUsersResponse> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );
  if (!album) throw APIError.notFound("Album not found");

  const isOwner = album.user_id === userId;
  if (!isOwner) {
    const callerShare = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
    );
    if (callerShare?.access_level !== "write_share") {
      throw APIError.permissionDenied("Unauthorized to list shareable users");
    }
  }

  const existingShareUserIds = (await dbAll<{ user_id: number }>(
    db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, albumId))
  )).map(r => r.user_id);

  const excluded = new Set<number>([album.user_id, userId, ...existingShareUserIds]);

  // The AI system user (KI-Bewertung) is a real users-row used to attribute
  // virtual curation votes, but must never appear as an invitable account.
  // Link-invited recipients without an account live in the separate `guests`
  // table and therefore can't leak in via this query.
  const rows = await dbAll<{ id: number; name: string; email: string }>(
    db.select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(sql`${users.email} <> ${AI_USER_EMAIL}`)
      .orderBy(users.name)
  );

  return {
    users: rows
      .filter(r => !excluded.has(r.id))
      .map(r => ({ id: r.id, name: r.name, email: r.email })),
  };
}

export async function removeAlbumShareLogic(userId: number, req: RemoveAlbumShareRequest): Promise<{ success: boolean }> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, req.albumId))
  );
  if (!album) throw APIError.notFound("Album not found");

  const isOwner = album.user_id === userId;
  if (!isOwner) {
    const [callerShare, targetShare] = await Promise.all([
      dbFirst<typeof albumShares.$inferSelect>(
        db.select().from(albumShares).where(and(eq(albumShares.album_id, req.albumId), eq(albumShares.user_id, userId)))
      ),
      dbFirst<typeof albumShares.$inferSelect>(
        db.select().from(albumShares).where(and(eq(albumShares.album_id, req.albumId), eq(albumShares.user_id, req.userId)))
      ),
    ]);
    if (callerShare?.access_level !== "write_share") {
      throw new Error("Unauthorized to remove shares");
    }
    // Delegates can only revoke invitations they created themselves. Shares
    // with NULL invited_by predate this feature and are treated as owner-
    // created, so they stay owner-managed.
    if (!targetShare || targetShare.invited_by_user_id !== userId) {
      throw new Error("Can only remove shares you created yourself");
    }
  }

  // Collect photo IDs in this album BEFORE deleting the share
  const albumPhotoIds = (await dbAll<{ photo_id: number }>(
    db.select({ photo_id: albumPhotos.photo_id }).from(albumPhotos).where(eq(albumPhotos.album_id, req.albumId))
  )).map(r => r.photo_id);

  await dbExec(
    db.delete(albumShares).where(and(eq(albumShares.album_id, req.albumId), eq(albumShares.user_id, req.userId)))
  );

  // Clean up face assignments, queue entries, and orphaned persons for the
  // unshared user — but only for photos they no longer have access to.
  if (albumPhotoIds.length > 0) {
    cleanupAfterUnshare(req.userId, albumPhotoIds).catch(err => {
      console.error(`Error cleaning up after unshare of album ${req.albumId}:`, err);
    });
    // Content feed: drop entries for photos the unshared user can no longer
    // see via another shared album — and the owner's too, when this was the
    // album's last share and it went back to being private.
    await contentFeed.reconcilePhotoViewers(albumPhotoIds);
  }
  await contentFeed.dropAlbumCard(req.userId, req.albumId);

  // Re-run grouping so removed shared photos are no longer in groups.
  scheduleRegroup(req.userId);

  return { success: true };
}

/**
 * Leave an album share. The caller must be a shared participant (not the
 * owner) — this removes their own entry from album_shares, clears their
 * per-user settings and cleans up face data for photos they lose access to.
 */
export async function leaveAlbumLogic(userId: number, albumId: number): Promise<{ success: boolean }> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );
  if (!album) throw APIError.notFound("Album not found");
  if (album.user_id === userId) {
    throw APIError.failedPrecondition("Eigentümer können die Freigabe nicht verlassen");
  }

  const share = await dbFirst<typeof albumShares.$inferSelect>(
    db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
  );
  if (!share) throw APIError.notFound("Du bist kein Teilnehmer dieses Albums");

  const albumPhotoIds = (await dbAll<{ photo_id: number }>(
    db.select({ photo_id: albumPhotos.photo_id }).from(albumPhotos).where(eq(albumPhotos.album_id, albumId))
  )).map(r => r.photo_id);

  await dbExec(
    db.delete(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
  );
  await dbExec(
    db.delete(albumUserSettings).where(and(eq(albumUserSettings.album_id, albumId), eq(albumUserSettings.user_id, userId)))
  );

  if (albumPhotoIds.length > 0) {
    cleanupAfterUnshare(userId, albumPhotoIds).catch(err => {
      console.error(`Error cleaning up after leaving album ${albumId}:`, err);
    });
    // Content feed: drop entries for photos the leaving user can no longer
    // see via another shared album — and the owner's too, when they were the
    // last participant and the album is private again.
    await contentFeed.reconcilePhotoViewers(albumPhotoIds);
  }
  await contentFeed.dropAlbumCard(userId, albumId);

  scheduleRegroup(userId);

  // Notify the leaving user's other sessions so their album list updates,
  // and the owner so the shares panel reflects the change.
  await publishAlbumEvent([userId, album.user_id], "unshared", albumId, {
    leftUserId: userId,
  });
  // Persistent feed entry for the owner — they may have been offline
  // when the participant left.
  await emitFeedItem([album.user_id], userId, "album_left", {
    albumId,
  });

  return { success: true };
}

/** The album's owner and everyone it is shared with. */
async function albumParticipantIds(albumId: number, ownerId: number | null): Promise<number[]> {
  const shared = await dbAll<{ user_id: number }>(
    db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, albumId))
  );
  return [...new Set([...(ownerId != null ? [ownerId] : []), ...shared.map((s) => s.user_id)])];
}

/** A face is addressed like its photo: outside the caller's scope it reads as missing. */
async function assertFaceAccess(userId: number, faceId: number): Promise<void> {
  const face = await dbFirst<{ photo_id: number }>(
    db.select({ photo_id: faces.photo_id }).from(faces).where(eq(faces.id, faceId))
  );
  if (!face) throw APIError.notFound("face not found");
  try {
    await assertPhotoAccess(userId, face.photo_id);
  } catch {
    throw APIError.notFound("face not found");
  }
}

/**
 * After a user loses sight of photos — an album share removed, the album
 * left or deleted, photos taken out of an album — delete their face data for
 * the ones they no longer have access to (`accessiblePhotoCondition`), so
 * their people pages stop showing faces, places and dates from photos they
 * cannot open.
 */
async function cleanupAfterUnshare(sharedUserId: number, albumPhotoIds: number[]): Promise<void> {
  if (albumPhotoIds.length === 0) return;
  const stillAccessible = await dbAll<{ id: number }>(
    db.select({ id: photos.id })
      .from(photos)
      .where(and(inArray(photos.id, albumPhotoIds), accessiblePhotoCondition(sharedUserId)))
  );
  const stillAccessibleSet = new Set(stillAccessible.map(r => r.id));
  const orphanedPhotoIds = albumPhotoIds.filter(id => !stillAccessibleSet.has(id));

  if (orphanedPhotoIds.length === 0) return;

  console.log(`[unshare] Cleaning up ${orphanedPhotoIds.length} orphaned photos for user ${sharedUserId}`);

  // Get face IDs for the orphaned photos
  const orphanedFaceIds = (await dbAll<{ id: number }>(
    db.select({ id: faces.id }).from(faces).where(inArray(faces.photo_id, orphanedPhotoIds))
  )).map(r => r.id);

  if (orphanedFaceIds.length > 0) {
    // Delete user_face_assignments for these faces
    await dbExec(
      db.delete(userFaceAssignments).where(and(
        eq(userFaceAssignments.user_id, sharedUserId),
        inArray(userFaceAssignments.face_id, orphanedFaceIds)
      ))
    );
  }

  // Remove all face_assignment queue entries for these photos
  await dbExec(
    db.delete(photoScanQueue).where(and(
      eq(photoScanQueue.user_id, sharedUserId),
      inArray(photoScanQueue.photo_id, orphanedPhotoIds),
      eq(photoScanQueue.service, "face_assignment"),
    ))
  );

  // Clean up orphaned persons (persons with no remaining face assignments)
  await cleanupOrphanedPersons(sharedUserId);
}

// ---------- Album Public Links ----------

function toPublicLinkResponse(row: typeof albumPublicLinks.$inferSelect): AlbumPublicLink {
  return {
    id: row.id,
    album_id: row.album_id,
    token: row.token,
    created_by_user_id: row.created_by_user_id,
    created_at: row.created_at ?? "",
    expires_at: row.expires_at ?? undefined,
  };
}

const EXPIRES_IN_MS: Record<string, number> = {
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

export async function createAlbumPublicLinkLogic(userId: number, albumId: number, expiresIn?: string): Promise<AlbumPublicLink> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );
  if (!album) throw APIError.notFound("Album not found");
  if (album.user_id !== userId) {
    const share = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
    );
    if (!share || share.access_level !== "write_share") {
      throw new Error("Unauthorized to create public link");
    }
  }

  const expiresAt = expiresIn && EXPIRES_IN_MS[expiresIn]
    ? new Date(Date.now() + EXPIRES_IN_MS[expiresIn]).toISOString()
    : undefined;

  // Issue #435 — the row is kept across delete + re-create so external URLs
  // remain stable. If a (possibly disabled) link exists, clear the soft-
  // delete marker and refresh the expiry; only insert a new token when
  // no row has ever existed for this album.
  const existing = await dbFirst<typeof albumPublicLinks.$inferSelect>(
    db.select().from(albumPublicLinks).where(eq(albumPublicLinks.album_id, albumId))
  );
  if (existing) {
    if (existing.disabled_at || (expiresIn && EXPIRES_IN_MS[expiresIn])) {
      const updated = await dbInsertReturning<typeof albumPublicLinks.$inferSelect>(
        db.update(albumPublicLinks)
          .set({
            disabled_at: null,
            ...(expiresIn && EXPIRES_IN_MS[expiresIn] ? { expires_at: expiresAt } : {}),
          })
          .where(eq(albumPublicLinks.id, existing.id))
          .returning()
      );
      return toPublicLinkResponse(updated);
    }
    return toPublicLinkResponse(existing);
  }

  const token = crypto.randomBytes(32).toString("base64url");
  const row = await dbInsertReturning<typeof albumPublicLinks.$inferSelect>(
    db.insert(albumPublicLinks).values({
      album_id: albumId,
      token,
      created_by_user_id: userId,
      expires_at: expiresAt,
    }).returning()
  );

  return toPublicLinkResponse(row);
}

export async function deleteAlbumPublicLinkLogic(userId: number, albumId: number): Promise<{ success: boolean }> {
  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, albumId))
  );
  if (!album) throw APIError.notFound("Album not found");
  if (album.user_id !== userId) {
    const share = await dbFirst<typeof albumShares.$inferSelect>(
      db.select().from(albumShares).where(and(eq(albumShares.album_id, albumId), eq(albumShares.user_id, userId)))
    );
    if (!share || share.access_level !== "write_share") {
      throw new Error("Unauthorized to delete public link");
    }
  }

  // Soft-delete (issue #435): mark disabled so a future create returns the
  // same token instead of minting a fresh one. The public-token lookup in
  // getPublicAlbumLogic / getAlbumSharesLogic skips disabled rows.
  await dbExec(
    db.update(albumPublicLinks)
      .set({ disabled_at: new Date().toISOString() })
      .where(and(
        eq(albumPublicLinks.album_id, albumId),
        isNull(albumPublicLinks.disabled_at),
      ))
  );
  return { success: true };
}

export async function getPublicAlbumLogic(token: string): Promise<PublicAlbumResponse> {
  const link = await dbFirst<typeof albumPublicLinks.$inferSelect>(
    db.select().from(albumPublicLinks).where(eq(albumPublicLinks.token, token))
  );
  if (!link) throw APIError.notFound("Dieser Link ist ungültig oder existiert nicht mehr.");
  if (link.disabled_at) throw APIError.notFound("Dieser Link ist ungültig oder existiert nicht mehr.");

  // Check expiration
  if (link.expires_at && new Date(link.expires_at) < new Date()) {
    throw APIError.notFound("Dieser Link ist abgelaufen.");
  }

  const album = await dbFirst<typeof albums.$inferSelect>(
    db.select().from(albums).where(eq(albums.id, link.album_id))
  );
  if (!album) throw APIError.notFound("Album not found");

  // A photo hidden by ANY album participant (owner or a shared collaborator)
  // must never reach an anonymous public-link visitor — there's no "current
  // user" to scope hiding to here, so we exclude at the SQL level rather than
  // just flagging it for client-side filtering (that flag can trivially be
  // bypassed by calling this endpoint directly).
  const shareRows = await dbAll<{ user_id: number }>(
    db.select({ user_id: albumShares.user_id }).from(albumShares).where(eq(albumShares.album_id, link.album_id))
  );
  const participantIds = [album.user_id, ...shareRows.map(s => s.user_id)];

  // Get all photos in the album, excluding any hidden by a participant.
  const photoRows = (await db.execute(sql`
    SELECT
      p.id, p.filename, p.original_name, p.mime_type, p.size,
      p.taken_at, p.created_at, p.ai_quality_score, p.auto_crop, p.description,
      p.latitude, p.longitude,
      p.location_name, p.location_city, p.location_country, p.location_short,
      EXISTS (
        SELECT 1 FROM ${photoGroups} pg
        WHERE pg.user_id = ${album.user_id} AND pg.cover_photo_id = p.id
      ) AS is_highlight
    FROM photos p
    INNER JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ${link.album_id}
    WHERE ${linkVisiblePhotoSql("p", participantIds)}
      AND NOT EXISTS (
        SELECT 1 FROM ${photoCuration} pc
        WHERE pc.photo_id = p.id
          AND pc.status = 'hidden'
          -- Self-made hides only. An adopted row echoes a peer who may not
          -- even participate in this album, so letting it veto the public
          -- listing would carry that peer's opinion somewhere they never
          -- expressed it (documentation/group-review-adoption.md).
          AND pc.source = 'user'
          AND pc.user_id = ANY(ARRAY[${sql.join(participantIds.map(id => sql`${id}`), sql`, `)}]::int[])
      )
    ORDER BY p.taken_at ASC NULLS LAST, p.created_at ASC
  `)).rows;

  // A cover that link visitors may not see must not leak through the public
  // listing (or the Open Graph preview built from it), so fall back to the
  // newest photo that actually survived the filter above.
  let coverFilename: string | undefined;
  if (album.cover_photo_id) {
    const visibleIds = new Set((photoRows as any[]).map(r => r.id));
    if (visibleIds.has(album.cover_photo_id)) {
      const cp = await dbFirst<{ filename: string }>(
        db.select({ filename: photos.filename }).from(photos).where(eq(photos.id, album.cover_photo_id))
      );
      coverFilename = cp?.filename;
    }
  }
  if (!coverFilename) {
    const visibleCover = photoRows[photoRows.length - 1] as any | undefined;
    coverFilename = visibleCover?.filename ?? undefined;
  }

  // Timespan of what the visitor actually sees (rows are sorted ascending).
  let publicNewest: string | undefined;
  let publicOldest: string | undefined;
  for (const r of photoRows as any[]) {
    const d: string | undefined = r.taken_at || r.created_at || undefined;
    if (!d) continue;
    if (!publicNewest || d > publicNewest) publicNewest = d;
    if (!publicOldest || d < publicOldest) publicOldest = d;
  }

  return {
    id: album.id,
    name: album.name,
    description: album.description ?? undefined,
    display_mode: (album.display_mode as "grid" | "map") ?? "grid",
    cover_filename: coverFilename,
    newest_photo_at: publicNewest,
    oldest_photo_at: publicOldest,
    photo_count: photoRows.length,
    photos: photoRows.map((r: any) => ({
      id: r.id,
      filename: r.filename,
      original_name: r.original_name,
      mime_type: r.mime_type,
      size: r.size,
      taken_at: r.taken_at ?? undefined,
      created_at: r.created_at ?? "",
      latitude: finiteOrNull(r.latitude) ?? undefined,
      longitude: finiteOrNull(r.longitude) ?? undefined,
      location_name: r.location_name ?? undefined,
      location_city: r.location_city ?? undefined,
      location_country: r.location_country ?? undefined,
      location_short: r.location_short ?? undefined,
      ai_quality_score: r.ai_quality_score != null ? Number(r.ai_quality_score) : undefined,
      auto_crop: r.auto_crop ?? undefined,
      description: r.description ?? undefined,
      is_highlight: !!r.is_highlight,
    })),
  };
}

async function findBestPersonMatch(
  userId: number,
  embedding: number[]
): Promise<{ personId: number; distance: number } | null> {
  const allFaces = await dbAll<{ person_id: number | null; embedding: string }>(
    db
      .select({ person_id: userFaceAssignments.person_id, embedding: faces.embedding })
      .from(userFaceAssignments)
      .innerJoin(faces, eq(faces.id, userFaceAssignments.face_id))
      .where(and(
        eq(userFaceAssignments.user_id, userId),
        sql`${userFaceAssignments.person_id} IS NOT NULL`,
        eq(userFaceAssignments.ignored, false)
      ))
  );

  // Group embeddings by person
  const personEmbeddings: Record<number, number[][]> = {};
  for (const face of allFaces) {
    if (!personEmbeddings[face.person_id!]) {
      personEmbeddings[face.person_id!] = [];
    }
    personEmbeddings[face.person_id!].push(JSON.parse(face.embedding as string) as number[]);
  }

  let bestMatch: { personId: number; distance: number } | null = null;

  for (const [personIdStr, embeddings] of Object.entries(personEmbeddings)) {
    const personId = parseInt(personIdStr);

    const centroid = computeCentroid(embeddings);
    const similarity = cosineSimilarity(embedding, centroid);

    if (similarity > FACE_SIMILARITY_THRESHOLD) {
      if (!bestMatch || similarity > bestMatch.distance) {
        bestMatch = { personId, distance: similarity };
      }
    }
  }

  return bestMatch;
}

/**
 * Compute the centroid (mean) of a set of embedding vectors.
 */
function computeCentroid(embeddings: number[][]): number[] {
  const dim = embeddings[0].length;
  const centroid = new Array(dim).fill(0);
  for (const emb of embeddings) {
    for (let i = 0; i < dim; i++) {
      centroid[i] += emb[i];
    }
  }
  for (let i = 0; i < dim; i++) {
    centroid[i] /= embeddings.length;
  }
  return centroid;
}

/**
 * Cosine similarity between two vectors.
 */
function cosineSimilarity(v1: number[], v2: number[]): number {
  let dotProduct = 0;
  let norm1 = 0;
  let norm2 = 0;
  for (let i = 0; i < v1.length; i++) {
    dotProduct += v1[i] * v2[i];
    norm1 += v1[i] * v1[i];
    norm2 += v2[i] * v2[i];
  }
  if (norm1 === 0 || norm2 === 0) return 0;
  return dotProduct / (Math.sqrt(norm1) * Math.sqrt(norm2));
}

function calculateOverlap(b1: any, b2: any): number {
  const x1 = Math.max(b1.x, b2.x);
  const y1 = Math.max(b1.y, b2.y);
  const x2 = Math.min(b1.x + b1.width, b2.x + b2.width);
  const y2 = Math.min(b1.y + b1.height, b2.y + b2.height);

  if (x1 >= x2 || y1 >= y2) return 0;

  const intersectionArea = (x2 - x1) * (y2 - y1);
  const area1 = b1.width * b1.height;
  const area2 = b2.width * b2.height;
  const unionArea = area1 + area2 - intersectionArea;

  if (unionArea === 0) return 0;
  return intersectionArea / unionArea;
}

/**
 * Which of a person's faces the person grid shows as cover. A face large
 * enough to crop comes first (a tiny face in a group shot makes a blurry
 * tile), then photos the user has not hidden, then the best photo by
 * ai_quality_score (aesthetics and technique), then the sharpest face, and
 * only then the newest — so a person without any scores still gets the
 * latest photo, as before.
 */
const PERSON_COVER_MIN_FACE_WIDTH = 0.05;
const personCoverOrder = sql.raw(`
  CASE WHEN COALESCE((f.bbox::jsonb->>'width')::float, 0) >= ${PERSON_COVER_MIN_FACE_WIDTH} THEN 0 ELSE 1 END,
  CASE WHEN pc.status = 'hidden' THEN 1 ELSE 0 END,
  p.ai_quality_score DESC NULLS LAST,
  f.sharpness DESC NULLS LAST,
  COALESCE(p.taken_at, p.created_at) DESC NULLS LAST,
  f.id DESC`);

export async function listPersonsLogic(
  userId: number,
  limit?: number,
  opts: { hidden?: "include" | "exclude" } = {},
): Promise<ListPersonsResponse> {
  // "exclude" leaves faces on the user's hidden photos out of the count and
  // the period (the assistant); the people page counts every face.
  const notHidden = opts.hidden === "exclude"
    ? sql`AND NOT EXISTS (
        SELECT 1 FROM faces hf
        INNER JOIN photo_curation hpc ON hpc.photo_id = hf.photo_id AND hpc.user_id = persons.user_id AND hpc.status = 'hidden'
        WHERE hf.id = ufa.face_id
      )`
    : sql``;
  // A cover comes only from a photo the user can still open.
  const coverAccess = accessiblePhotoConditionFor(userId, sql`p.id`, sql`p.user_id`);
  const coverFace = (column: SQL) => sql`(
    SELECT ${column}
    FROM user_face_assignments ufa
    INNER JOIN faces f ON f.id = ufa.face_id
    INNER JOIN photos p ON p.id = f.photo_id
    LEFT JOIN photo_curation pc ON pc.photo_id = p.id AND pc.user_id = persons.user_id
    WHERE ufa.person_id = persons.id
      AND ufa.user_id = persons.user_id
      AND ufa.ignored = ${rawFalse}
      AND ${coverAccess}
    ORDER BY ${personCoverOrder}
    LIMIT 1
  )`;
  const query = db.select({
      id: persons.id,
      user_id: persons.user_id,
      name: persons.name,
      cover_face_id: sql<number>`COALESCE(${coverFace(sql.raw("f.id"))}, persons.cover_face_id)`,
      created_at: persons.created_at,
      updated_at: persons.updated_at,
      faceCount: sql<number>`CAST(COALESCE((SELECT count(*) FROM user_face_assignments ufa WHERE ufa.person_id = persons.id AND ufa.ignored = ${rawFalse} ${notHidden}), 0) AS INTEGER)`,
      cover_filename: sql<string>`COALESCE(${coverFace(sql.raw("p.filename"))}, '')`,
      cover_bbox: sql<string>`COALESCE(${coverFace(sql.raw("f.bbox"))}, '')`,
      oldest_photo_at: sql<string>`(
        SELECT MIN(${rawCoalesceDate})::text
        FROM user_face_assignments ufa
        INNER JOIN faces f ON f.id = ufa.face_id
        INNER JOIN photos p ON p.id = f.photo_id
        WHERE ufa.person_id = persons.id
          AND ufa.user_id = persons.user_id
          AND ufa.ignored = ${rawFalse}
          ${notHidden}
      )`,
      newest_photo_at: sql<string>`(
        SELECT MAX(${rawCoalesceDate})::text
        FROM user_face_assignments ufa
        INNER JOIN faces f ON f.id = ufa.face_id
        INNER JOIN photos p ON p.id = f.photo_id
        WHERE ufa.person_id = persons.id
          AND ufa.user_id = persons.user_id
          AND ufa.ignored = ${rawFalse}
          ${notHidden}
      )`,
  })
  .from(persons)
  .where(eq(persons.user_id, userId))
  .orderBy(
    sql`CASE WHEN ${persons.name} = 'Unbenannt' THEN 1 ELSE 0 END`,
    sql`CAST(COALESCE((SELECT count(*) FROM user_face_assignments ufa WHERE ufa.person_id = persons.id AND ufa.ignored = ${rawFalse} ${notHidden}), 0) AS INTEGER) DESC`
  )
  .$dynamic();

  const rows = await dbAll<{
    id: number; user_id: number; name: string; cover_face_id: number | null;
    created_at: string | null; updated_at: string | null; faceCount: number;
    cover_filename: string | null; cover_bbox: string | null;
    oldest_photo_at: string | null; newest_photo_at: string | null;
  }>(limit !== undefined ? query.limit(limit) : query);

  return {
    persons: rows.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      name: r.name,
      cover_face_id: r.cover_face_id ?? undefined,
      created_at: r.created_at ?? "",
      updated_at: r.updated_at ?? "",
      faceCount: r.faceCount,
      cover_filename: r.cover_filename ?? undefined,
      cover_bbox: r.cover_bbox ? JSON.parse(r.cover_bbox) : undefined,
      oldest_photo_at: r.oldest_photo_at ?? undefined,
      newest_photo_at: r.newest_photo_at ?? undefined,
    })),
    enableLocalFaces: ENABLE_LOCAL_FACES,
  };
}

export async function getPersonDetailsLogic(userId: number, personId: number): Promise<PersonDetails> {
  const person = await dbFirst<typeof persons.$inferSelect>(
    db.select().from(persons).where(and(eq(persons.id, personId), eq(persons.user_id, userId)))
  );
  if (!person) throw new Error("Person not found");

  // NOTE: The face embedding (a 512-dimensional float vector) is deliberately
  // NOT selected here. Neither the web nor the iOS client uses it in the
  // person-detail view, but for a person with thousands of photos serializing
  // one embedding per face inflates the response to several megabytes and makes
  // the iOS Persons screen sluggish (issue #391). We return an empty embedding
  // to keep the `Face` shape intact without the payload cost.
  const faceRows = await dbAll<{
    id: number; user_id: number; photo_id: number; bbox: string;
    person_id: number | null; quality: number | null; ignored: boolean | null;
    created_at: string | null; photo_user_id: number; filename: string; original_name: string;
    mime_type: string; size: number; photo_created_at: string | null; taken_at: string | null;
    latitude: number | null; longitude: number | null; ai_quality_score: number | null;
    curation_status: string | null;
  }>(
    db
      .select({
        id: faces.id,
        user_id: userFaceAssignments.user_id,
        photo_id: faces.photo_id,
        bbox: faces.bbox,
        person_id: userFaceAssignments.person_id,
        quality: faces.quality,
        ignored: userFaceAssignments.ignored,
        created_at: faces.created_at,
        photo_user_id: photos.user_id,
        filename: photos.filename,
        original_name: photos.original_name,
        mime_type: photos.mime_type,
        size: photos.size,
        photo_created_at: photos.created_at,
        taken_at: photos.taken_at,
        latitude: photos.latitude,
        longitude: photos.longitude,
        ai_quality_score: photos.ai_quality_score,
        curation_status: photoCuration.status,
      })
      .from(userFaceAssignments)
      .innerJoin(faces, eq(faces.id, userFaceAssignments.face_id))
      .innerJoin(photos, eq(faces.photo_id, photos.id))
      .leftJoin(
        photoCuration,
        and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)),
      )
      .where(and(
        eq(userFaceAssignments.person_id, personId),
        eq(userFaceAssignments.user_id, userId),
        // Only photos the user can still open: no faces, places or dates
        // from an album that was deleted or that they left.
        accessiblePhotoCondition(userId),
      ))
      .orderBy(sql`${photoDateOrder} DESC NULLS LAST`, sql`${faces.id} DESC`)
  );

  return {
    id: person.id,
    user_id: person.user_id,
    name: person.name,
    cover_face_id: person.cover_face_id ?? undefined,
    created_at: person.created_at ?? "",
    updated_at: person.updated_at ?? "",
    faces: faceRows.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      photo_id: r.photo_id,
      bbox: JSON.parse(r.bbox),
      embedding: [],
      person_id: r.person_id ?? undefined,
      quality: r.quality ?? undefined,
      ignored: !!r.ignored,
      created_at: r.created_at ?? "",
      photo: {
        id: r.photo_id,
        user_id: r.photo_user_id,
        filename: r.filename,
        original_name: r.original_name,
        mime_type: r.mime_type,
        size: r.size,
        taken_at: r.taken_at ?? undefined,
        created_at: r.photo_created_at ?? "",
        curation_status: (r.curation_status as "visible" | "hidden" | "favorite") ?? "visible",
        latitude: r.latitude ?? undefined,
        longitude: r.longitude ?? undefined,
        ai_quality_score: r.ai_quality_score ?? undefined,
      },
    })),
  };
}

export async function updatePersonLogic(userId: number, personId: number, name: string): Promise<Person & { faceCount: number }> {
  if (name.trim().toLowerCase() === "unbenannt") {
    throw new Error("Person kann nicht in 'Unbenannt' umbenannt werden");
  }

  await dbExec(
    db.update(persons)
      .set({ name, updated_at: new Date().toISOString() })
      .where(and(eq(persons.id, personId), eq(persons.user_id, userId)))
  );

  const updated = (await dbFirst<{
    id: number; user_id: number; name: string; cover_face_id: number | null;
    created_at: string | null; updated_at: string | null; faceCount: number;
    cover_filename: string; cover_bbox: string;
  }>(
    db
      .select({
        id: persons.id,
        user_id: persons.user_id,
        name: persons.name,
        cover_face_id: persons.cover_face_id,
        created_at: persons.created_at,
        updated_at: persons.updated_at,
        faceCount: sql<number>`CAST(COALESCE((SELECT count(*) FROM user_face_assignments ufa WHERE ufa.person_id = persons.id AND ufa.ignored = ${rawFalse}), 0) AS INTEGER)`,
        cover_filename: sql<string>`COALESCE((SELECT p.filename FROM photos p INNER JOIN faces f ON f.photo_id = p.id WHERE f.id = persons.cover_face_id AND ${accessiblePhotoConditionFor(userId, sql`p.id`, sql`p.user_id`)} LIMIT 1), '')`,
        cover_bbox: sql<string>`COALESCE((SELECT f.bbox FROM faces f WHERE f.id = persons.cover_face_id LIMIT 1), '')`,
      })
      .from(persons)
      .where(and(eq(persons.id, personId), eq(persons.user_id, userId)))
  ));
  // The UPDATE above was scoped to the caller, so a miss here means the
  // person is not theirs (or does not exist) — never echo another user's
  // record back.
  if (!updated) throw APIError.notFound("person not found");

  return {
    id: updated.id,
    user_id: updated.user_id,
    name: updated.name,
    cover_face_id: updated.cover_face_id ?? undefined,
    cover_filename: updated.cover_filename ?? undefined,
    cover_bbox: updated.cover_bbox ? JSON.parse(updated.cover_bbox) : undefined,
    created_at: updated.created_at ?? "",
    updated_at: updated.updated_at ?? "",
    faceCount: updated.faceCount,
  };
}

export async function mergePersonsLogic(userId: number, req: MergePersonsRequest): Promise<{ success: boolean }> {
  const targetId = req.targetId;
  const sourceIds = req.sourceIds.filter(id => id !== targetId);

  if (sourceIds.length === 0) {
    return { success: true };
  }

  const target = await dbFirst<typeof persons.$inferSelect>(
    db.select().from(persons).where(and(eq(persons.id, targetId), eq(persons.user_id, userId)))
  );
  if (!target) throw new Error("Target person not found");
  if (target.name === "Unbenannt") {
    throw new Error("Kann nicht zu einer unbenannten Person zusammenführen");
  }

  // Move all face assignments from source persons to target person
  await dbExec(
    db.update(userFaceAssignments)
      .set({ person_id: targetId })
      .where(and(inArray(userFaceAssignments.person_id, sourceIds), eq(userFaceAssignments.user_id, userId)))
  );

  // Update target person's cover face if it doesn't have one
  if (!target.cover_face_id) {
    const firstFace = await dbFirst<{ face_id: number }>(
      db.select({ face_id: userFaceAssignments.face_id })
        .from(userFaceAssignments)
        .where(and(eq(userFaceAssignments.person_id, targetId), eq(userFaceAssignments.user_id, userId)))
        .limit(1)
    );
    if (firstFace) {
      await dbExec(
        db.update(persons).set({ cover_face_id: firstFace.face_id }).where(eq(persons.id, targetId))
      );
    }
  }

  // Set updated_at for target person
  await dbExec(
    db.update(persons).set({ updated_at: new Date().toISOString() }).where(eq(persons.id, targetId))
  );

  // Delete source persons
  await dbExec(
    db.delete(persons).where(and(inArray(persons.id, sourceIds), eq(persons.user_id, userId)))
  );

  return { success: true };
}

export async function assignFaceToPersonLogic(
  userId: number,
  faceId: number,
  personId: number
): Promise<{ success: boolean }> {
  // Only the caller's own persons may receive a face: pointing one at
  // another user's person would leak that person's name through
  // getPhotoFacesLogic and inflate their faceCount.
  const person = await dbFirst<{ id: number }>(
    db.select({ id: persons.id })
      .from(persons)
      .where(and(eq(persons.id, personId), eq(persons.user_id, userId)))
  );
  if (!person) throw APIError.notFound("person not found");
  await assertFaceAccess(userId, faceId);

  await dbExec(
    db.update(userFaceAssignments)
      .set({ person_id: personId, ignored: false })
      .where(and(eq(userFaceAssignments.face_id, faceId), eq(userFaceAssignments.user_id, userId)))
  );
  return { success: true };
}

export async function ignoreFaceLogic(
  userId: number,
  faceId: number
): Promise<{ success: boolean }> {
  await assertFaceAccess(userId, faceId);
  await dbExec(
    db.update(userFaceAssignments)
      .set({ ignored: true, person_id: null })
      .where(and(eq(userFaceAssignments.face_id, faceId), eq(userFaceAssignments.user_id, userId)))
  );
  return { success: true };
}

export async function ignorePersonFacesLogic(
  userId: number,
  personId: number
): Promise<{ success: boolean }> {
  await dbExec(
    db.update(userFaceAssignments)
      .set({ ignored: true, person_id: null })
      .where(and(eq(userFaceAssignments.person_id, personId), eq(userFaceAssignments.user_id, userId)))
  );

  // Also cleanup the person since they no longer have any associated faces
  await cleanupOrphanedPersons(userId);

  return { success: true };
}

export async function getPhotoFacesLogic(
  userId: number,
  photoId: number
): Promise<{ faces: Face[] }> {
  await assertPhotoAccess(userId, photoId);
  const rows = await dbAll<{
    id: number; user_id: number; photo_id: number; bbox: string; embedding: string;
    person_id: number | null; person_name: string | null; quality: number | null; ignored: boolean;
    created_at: string | null; eye_aspect: number | null; eye_aspect_68: number | null;
  }>(
    db.select({
      id: faces.id,
      user_id: userFaceAssignments.user_id,
      photo_id: faces.photo_id,
      bbox: faces.bbox,
      embedding: faces.embedding,
      person_id: userFaceAssignments.person_id,
      // Resolve the person name here so the sidebar can label the face
      // without relying on a separately-loaded persons list.
      person_name: persons.name,
      quality: faces.quality,
      ignored: userFaceAssignments.ignored,
      created_at: faces.created_at,
      // Eyelid landmarks, read by the "Augen zu" hint of the compare view.
      eye_aspect: faces.eye_aspect,
      eye_aspect_68: faces.eye_aspect_68,
    })
    .from(faces)
    .innerJoin(userFaceAssignments, and(
      eq(userFaceAssignments.face_id, faces.id),
      eq(userFaceAssignments.user_id, userId)
    ))
    .leftJoin(persons, and(
      eq(persons.id, userFaceAssignments.person_id),
      eq(persons.user_id, userId)
    ))
    .where(eq(faces.photo_id, photoId))
  );

  return {
    faces: rows.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      photo_id: r.photo_id,
      bbox: JSON.parse(r.bbox),
      embedding: JSON.parse(r.embedding),
      person_id: r.person_id ?? undefined,
      person_name: r.person_name ?? undefined,
      quality: r.quality ?? undefined,
      ignored: !!r.ignored,
      created_at: r.created_at ?? "",
      eye_aspect: r.eye_aspect ?? null,
      eye_aspect_68: r.eye_aspect_68 ?? null,
    })),
  };
}

export async function reindexPhotoLogic(
  userId: number,
  photoId: number
): Promise<{ success: boolean }> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );
  if (!photo) throw new Error("Photo not found");

  await indexPhotoFaces(userId, photoId, true);
  await indexPhotoEmbeddings(photoId, true);
  // Grounding-DINO landmark detection retired (Epic #383); POI
  // detection (osm-admin) replaces it on a separate scan service.
  let lat = photo.latitude;
  let lon = photo.longitude;

  if (lat === null || lon === null) {
    const filePath = getPhotoDiskPath(photo);
    const exifMeta = await getExifMetadata(filePath);
    if (exifMeta.latitude !== null && exifMeta.longitude !== null) {
      lat = exifMeta.latitude;
      lon = exifMeta.longitude;
      await dbExec(
        db.update(photos).set({ latitude: lat, longitude: lon }).where(eq(photos.id, photoId))
      );
    }
  }

  if (lat !== null && lon !== null && !photo.location_name) {
    await geocodePhotoLocation(photoId, lat, lon);
  }
  return { success: true };
}


// ── GPS Rescan ───────────────────────────────────────────────────────────────

/**
 * Returns IDs of photos that need GPS processing:
 * - latitude IS NULL  → EXIF extraction never succeeded, worth retrying
 * - latitude set but location_name IS NULL → geocoding failed, worth retrying
 */
export async function getPhotosNeedingGpsRescanLogic(userId: number): Promise<{ ids: number[] }> {
  const rows = await dbAll<{ id: number }>(
    db.select({ id: photos.id })
      .from(photos)
      .where(
        and(
          eq(photos.user_id, userId),
          or(
            isNull(photos.latitude),
            and(isNotNull(photos.latitude), isNull(photos.location_name)),
          ),
        )
      )
  );
  return { ids: rows.map(r => r.id) };
}

/**
 * Re-extracts GPS for a single photo and reverse-geocodes if needed.
 * When GPS coordinates are newly found the photo is also enqueued for all
 * other scan services — a failed EXIF extraction suggests the photo may not
 * have been fully processed on upload.
 */
export async function rescanPhotoGpsLogic(
  userId: number,
  photoId: number,
): Promise<{ gpsFound: boolean; geocoded: boolean; scansQueued: boolean }> {
  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(and(eq(photos.id, photoId), eq(photos.user_id, userId)))
  );
  if (!photo) throw new Error("Photo not found");

  let lat = photo.latitude;
  let lon = photo.longitude;
  let gpsFound = false;
  let geocoded = false;
  let scansQueued = false;
  let iptcLoc: ReturnType<typeof iptcLocationUpdate> = null;

  const filePath = getPhotoDiskPath(photo);
  if (fs.existsSync(filePath)) {
    const exifMeta = await getExifMetadata(filePath);
    if ((lat === null || lon === null) && exifMeta.latitude !== null && exifMeta.longitude !== null) {
      lat = exifMeta.latitude;
      lon = exifMeta.longitude;
      await dbExec(
        db.update(photos).set({ latitude: lat, longitude: lon }).where(eq(photos.id, photoId))
      );
      gpsFound = true;
      // EXIF parsing previously failed → re-queue all scan services.
      // User-triggered recovery, so use upload priority (1).
      await enqueuePhotoScan(photoId, userId, undefined, false, 1);
      triggerWorkers();
      scansQueued = true;
    }
    iptcLoc = iptcLocationUpdate(exifMeta);
  } else if (lat === null || lon === null) {
    return { gpsFound: false, geocoded: false, scansQueued: false };
  }

  if (!photo.location_name) {
    if (iptcLoc) {
      // IPTC location block on the file – trust it and skip Nominatim.
      await dbExec(
        db.update(photos).set(iptcLoc).where(eq(photos.id, photoId))
      );
      geocoded = true;
    } else if (lat !== null && lon !== null) {
      await geocodePhotoLocation(photoId, lat, lon);
      geocoded = true;
    }
  }

  return { gpsFound, geocoded, scansQueued };
}

// ── Scan Queue API helpers ───────────────────────────────────────────────────

import {
  getQueueStatus,
  requeueFailed,
  requeueForRescan,
  cancelPendingScans,
  getFailedJobsGrouped,
  type FailedJobGroup,
  type ScanService,
} from "./scan-queue";
import {
  requeueFailedLibraryScans,
  cancelPendingLibraryScans,
} from "./library-scan-queue";

export async function getScanQueueStatusLogic(userId: number | null) {
  return getQueueStatus(userId);
}

export async function getScanQueueFailuresLogic(
  userId: number | null,
  service: ScanService,
): Promise<{ groups: FailedJobGroup[] }> {
  return { groups: await getFailedJobsGrouped(userId, service) };
}

export async function rescanPhotosLogic(userId: number, force: boolean): Promise<{ queued: number }> {
  const queued = await requeueForRescan(userId, force);
  triggerWorkers();
  return { queued };
}

/**
 * Targeted recovery for #558: re-run `poi_detection` only for the user's
 * photos that have GPS and a finished embedding but still no POI matches.
 * Much lighter than a full force-rescan (which re-runs every service for
 * every photo).
 */
export async function redetectMissingPoisLogic(userId: number): Promise<{ queued: number }> {
  if (!ENABLE_POI_DETECTION) return { queued: 0 };
  const queued = await enqueuePoiDetectionForMissingMatches(userId);
  if (queued > 0) triggerWorkers();
  return { queued };
}

/**
 * One-shot recovery for poi_detection race victims that the idempotent
 * `redetectMissingPoisLogic` cannot reach: photos whose poi run finished after
 * the embedding (so they look "correctly processed") but never actually scored
 * against it and have no `photo_poi_matches` row. Re-runs poi_detection for
 * every GPS photo with a finished embedding and no surviving match — heavier
 * than the idempotent variant (it also re-runs photos that legitimately have no
 * POI nearby), so it is a deliberate manual action, not a routine one.
 */
export async function redetectEmptyPoisLogic(userId: number): Promise<{ queued: number }> {
  if (!ENABLE_POI_DETECTION) return { queued: 0 };
  const queued = await enqueuePoiDetectionForEmptyMatches(userId);
  if (queued > 0) triggerWorkers();
  return { queued };
}

export async function retryFailedScansLogic(userId: number | null): Promise<{ retried: number }> {
  const retried = await requeueFailed(userId);
  // Also retry any failed library-scan jobs so the "Fehler wiederholen"
  // button in Datenverwaltung covers the whole status table.
  const retriedLib = await requeueFailedLibraryScans();
  triggerWorkers();
  return { retried: retried + retriedLib };
}

export async function cancelPendingScansLogic(userId: number | null): Promise<{ cancelled: number }> {
  const cancelled = await cancelPendingScans(userId);
  const cancelledLib = await cancelPendingLibraryScans();
  return { cancelled: cancelled + cancelledLib };
}

/**
 * Recompute auto_crop for all photos of a user based on existing face data.
 */
export async function recomputeAllAutoCropsLogic(userId: number): Promise<{ updated: number }> {
  const allPhotos = await dbAll<{ id: number }>(
    db.select({ id: photos.id }).from(photos).where(eq(photos.user_id, userId))
  );

  let updated = 0;
  for (const p of allPhotos) {
    try {
      await computeAndStoreAutoCrop(userId, p.id);
      updated++;
    } catch (err) {
      console.error(`Error computing auto-crop for photo ${p.id}:`, err);
    }
  }

  return { updated };
}

/**
 * Recompute the AI transformation-suggestion payload for every photo
 * in the system. Used as a one-shot for photos indexed before the
 * suggestion-compute hook was added, and for picking up changes when
 * the model_version is bumped.
 *
 * Suggestions are stored globally (one row per photo, no user_id), so
 * this is intentionally NOT per-user: running it once benefits every
 * user looking at any photo.
 *
 * `force = false` (default): skip photos that already have a row.
 * That makes re-runs after a partial completion (e.g. client timeout
 * mid-loop, container restart) cheap — they pick up where the previous
 * run left off. New uploads run through the suggestion-compute hook
 * directly so they don't need this path.
 *
 * `force = true`: ignore existing rows, recompute everything. Use after
 * bumping `PHOTO_TRANSFORM_MODEL_VERSION` or when the suggestion
 * heuristic itself changes.
 *
 * Failures are logged and counted separately so a single bad image
 * doesn't abort the whole run.
 */
export async function recomputeAllTransformSuggestionsLogic(
  opts: { force?: boolean } = {},
): Promise<{
  updated: number;
  failed: number;
  skipped: number;
  total: number;
}> {
  const force = opts.force === true;

  const allPhotos = await dbAll<{ id: number }>(
    db.select({ id: photos.id }).from(photos),
  );

  // Build a set of photo IDs that already have a suggestion row, so we
  // can skip them in the non-force path without a per-photo SELECT.
  let alreadyDone: Set<number> | null = null;
  if (!force) {
    const existing = await dbAll<{ photo_id: number }>(
      db
        .select({ photo_id: photoTransformSuggestions.photo_id })
        .from(photoTransformSuggestions),
    );
    alreadyDone = new Set(existing.map((r) => r.photo_id));
  }

  let updated = 0;
  let failed = 0;
  let skipped = 0;
  for (const p of allPhotos) {
    if (alreadyDone && alreadyDone.has(p.id)) {
      skipped++;
      continue;
    }
    try {
      const payload = await computePhotoTransformSuggestions(p.id);
      if (payload) updated++;
      else failed++;
    } catch (err) {
      failed++;
      console.error(`Error computing transform suggestions for photo ${p.id}:`, err);
    }
  }
  return { updated, failed, skipped, total: allPhotos.length };
}

// ── Orphaned person cleanup ──────────────────────────────────────────────────

/**
 * Remove persons that have no associated faces (orphaned after re-indexing).
 */
export async function cleanupOrphanedPersons(userId: number): Promise<void> {
  const deleted = await dbExec(
    db.delete(persons)
      .where(
        and(
          eq(persons.user_id, userId),
          sql`NOT EXISTS (SELECT 1 FROM user_face_assignments WHERE user_face_assignments.person_id = persons.id)`
        )
      )
  );
  console.log(`Cleaned up ${deleted.changes} orphaned persons for user ${userId}`);
}

// ========== Photo Groups (Clustering) ==========

const SIMILARITY_THRESHOLD = 0.90;
const TIME_WINDOW_SECONDS = 10 * 60; // 10 minutes
/**
 * Quiet window after a regroup pass before the coalesced follow-up fires.
 * Bulk scans finish hundreds of embedding jobs in quick succession, each
 * triggering `scheduleRegroup`. Without a debounce the mutex chains back-to-
 * back full rebuilds. Sleeping here lets the pending flag accumulate all
 * completions that arrive in the window so the next pass sees the final
 * state and runs once, not hundreds of times.
 */
const REGROUP_DEBOUNCE_MS = 30_000;

// Serialize similar-photo regrouping per user.
// `findPhotoGroupsLogic` reads the user's accessible photos, deletes all
// un-reviewed groups and re-inserts them. Concurrent runs for the same user
// (e.g. triggered by rapid album-photo adds) race on the delete/insert and
// can wipe out groups a parallel run just created. This scheduler guarantees:
//   - At most one run per user is in flight.
//   - Triggers arriving during a run are collapsed into exactly one follow-up
//     run that sees the latest state.
const groupingRunning = new Map<number, Promise<void>>();
const groupingPending = new Set<number>();

/**
 * Runs `findPhotoGroupsLogic(userId)` with a per-user mutex + coalescing:
 *   - If no run is active, starts one immediately.
 *   - If one is active, marks a follow-up and returns the in-flight promise,
 *     which only resolves after the follow-up pass completes.
 * The returned promise lets awaiters (e.g. the manual POST endpoint) block
 * until the regroup they asked for has actually happened.
 */
export function scheduleRegroup(userId: number): Promise<void> {
  const existing = groupingRunning.get(userId);
  if (existing) {
    groupingPending.add(userId);
    return existing;
  }
  const run = (async () => {
    try {
      do {
        groupingPending.delete(userId);
        // Back off when the event loop is already lagging. Regroup is a
        // pure-CPU O(N²) pass that would prolong the stall; latency-sensitive
        // requests (health checks, gallery hydration) should drain first.
        // Bounded so the pass still eventually runs on a permanently busy
        // server — otherwise regroup could starve indefinitely.
        let wait = 0;
        while (isUnderPressure() && wait < 30_000) {
          await new Promise((r) => setTimeout(r, 500));
          wait += 500;
        }
        try {
          await findPhotoGroupsLogic(userId);
        } catch (err) {
          console.error(`[regroup] error for user ${userId}:`, err);
        }
        // Debounce: wait a quiet window before running the follow-up pass so
        // bursts of trigger events (e.g. every scan-worker embedding job during
        // a bulk scan) coalesce into a single rebuild instead of chaining
        // back-to-back O(N²) loops.
        if (groupingPending.has(userId)) {
          await new Promise((r) => setTimeout(r, REGROUP_DEBOUNCE_MS));
        }
      } while (groupingPending.has(userId));
      // Re-grouping replaced the user's unreviewed groups, so a peer review
      // that already answers one of them has to be applied again before the
      // views refresh (documentation/group-review-adoption.md).
      try {
        await runAdoptionForUser(userId);
      } catch (err) {
        console.error(`[group-adoption] post-regroup pass failed for user ${userId}:`, err);
      }
      // Groups may have changed — tell the user's open views to refresh so new
      // review badges become tappable without a remount.
      notifyUserPhotosScanned(userId);
    } finally {
      groupingRunning.delete(userId);
    }
  })();
  groupingRunning.set(userId, run);
  return run;
}

export async function findPhotoGroupsLogic(userId: number): Promise<FindGroupsResponse> {
  // 1. Get all user photos with timestamps (own + shared album photos)
  const ownPhotos = await dbAll<{ id: number; taken_at: string | null; created_at: string | null }>(
    db.select({ id: photos.id, taken_at: photos.taken_at, created_at: photos.created_at })
      .from(photos)
      .where(eq(photos.user_id, userId))
  );

  // Also get photos visible through shared albums
  const sharedPhotos = await dbAll<{ id: number; taken_at: string | null; created_at: string | null }>(
    db.selectDistinct({ id: photos.id, taken_at: photos.taken_at, created_at: photos.created_at })
      .from(photos)
      .innerJoin(albumPhotos, eq(albumPhotos.photo_id, photos.id))
      .innerJoin(albumShares, and(
        eq(albumShares.album_id, albumPhotos.album_id),
        eq(albumShares.user_id, userId)
      ))
  );

  // Merge and deduplicate by photo ID
  const photoMap = new Map<number, { id: number; taken_at: string | null; created_at: string | null }>();
  for (const p of ownPhotos) photoMap.set(p.id, p);
  for (const p of sharedPhotos) {
    if (!photoMap.has(p.id)) photoMap.set(p.id, p);
  }
  const allPhotos = Array.from(photoMap.values());

  if (allPhotos.length < 2) {
    return { groups_created: 0, total_photos_grouped: 0 };
  }

  // 2. Offload the windowed pair scan + clustering to the embedding service.
  //
  // The old flow fetched every embedding (~140 MB for 45k photos), then ran a
  // 768-dim O(N²) cosine loop in JS. That blocked the Node event loop for
  // seconds at a time and stalled every gallery request issued during a
  // regroup. /similar-groups runs the same algorithm against pgvector-stored
  // embeddings using numpy SIMD matmul — embeddings never cross the HTTP
  // boundary, the computation happens in a separate process, and Node only
  // receives the final group structures.
  const photoIds = allPhotos.map((p) => p.id.toString());
  let remoteGroups: Array<{ cover_photo_id: string; members: Array<{ photo_id: string; similarity_rank: number; similarity_score: number }> }>;
  try {
    const response = await fetchWithTimeout(`${EMBEDDING_SERVICE_URL}/similar-groups`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        photo_ids: photoIds,
        threshold: SIMILARITY_THRESHOLD,
        time_window_seconds: TIME_WINDOW_SECONDS,
      }),
    });
    if (!response.ok) throw new Error(`Embedding service returned ${response.status}`);
    const data = await response.json() as {
      groups: Array<{ cover_photo_id: string; members: Array<{ photo_id: string; similarity_rank: number; similarity_score: number }> }>;
    };
    remoteGroups = data.groups;
  } catch (err: any) {
    console.error("Failed to fetch similar groups:", err.message);
    throw new Error("Embedding service unavailable");
  }

  // Parse IDs once; guard against members the service returned that we don't
  // actually own (shouldn't happen — we sent the filtered set — but keeps us
  // honest against future schema drift).
  const accessibleIds = new Set(allPhotos.map((p) => p.id));
  const groups = remoteGroups
    .map((g) => ({
      coverPhotoId: parseInt(g.cover_photo_id, 10),
      members: g.members
        .map((m) => ({ photoId: parseInt(m.photo_id, 10), rank: m.similarity_rank, score: m.similarity_score }))
        .filter((m) => accessibleIds.has(m.photoId))
        .sort((a, b) => a.rank - b.rank),
    }))
    .filter((g) => g.members.length >= 2 && accessibleIds.has(g.coverPhotoId));

  // 3. Load reviewed groups so we can preserve / expire them against the new set.
  const reviewedGroups = await dbAll<{ id: number }>(
    db.select({ id: photoGroups.id })
      .from(photoGroups)
      .where(and(eq(photoGroups.user_id, userId), sql`${photoGroups.reviewed_at} IS NOT NULL`))
  );
  const reviewedIds = new Set(reviewedGroups.map((g) => g.id));

  const reviewedMemberSets = new Map<number, Set<number>>();
  for (const gid of reviewedIds) {
    const members = await dbAll<{ photo_id: number }>(
      db.select({ photo_id: photoGroupMembers.photo_id })
        .from(photoGroupMembers)
        .where(eq(photoGroupMembers.group_id, gid))
    );
    reviewedMemberSets.set(gid, new Set(members.map((m) => m.photo_id)));
  }

  // 4. Delete un-reviewed groups and insert new ones atomically. A single
  // transaction prevents concurrent runs from racing on the delete/insert.
  const doGroupingWork = async (tx: typeof db | any) => {
    await dbExec(
      tx.delete(photoGroups)
        .where(and(eq(photoGroups.user_id, userId), sql`${photoGroups.reviewed_at} IS NULL`))
    );

    let created = 0;
    let grouped = 0;

    for (const group of groups) {
      const memberSet = new Set(group.members.map((m) => m.photoId));

      let alreadyReviewed = false;
      const obsoleteReviewedIds: number[] = [];
      for (const [gid, reviewedSet] of reviewedMemberSets) {
        if (memberSet.size === reviewedSet.size && [...memberSet].every((id) => reviewedSet.has(id))) {
          alreadyReviewed = true;
          break;
        }
        // New group is a strict superset of a reviewed one — the reviewed
        // snapshot is obsolete (e.g. a photo was added to a shared album and
        // the group grew). Mark the old reviewed row for deletion so the user
        // can re-review the expanded group once.
        if (reviewedSet.size < memberSet.size && [...reviewedSet].every((id) => memberSet.has(id))) {
          obsoleteReviewedIds.push(gid);
        }
      }
      if (alreadyReviewed) continue;

      if (obsoleteReviewedIds.length > 0) {
        await dbExec(
          tx.delete(photoGroups).where(inArray(photoGroups.id, obsoleteReviewedIds))
        );
        for (const gid of obsoleteReviewedIds) reviewedMemberSets.delete(gid);
      }

      const inserted = await dbInsertReturning<{ id: number }>(
        tx.insert(photoGroups)
          .values({ user_id: userId, cover_photo_id: group.coverPhotoId })
          .returning({ id: photoGroups.id })
      );

      for (const member of group.members) {
        await dbExec(
          tx.insert(photoGroupMembers).values({
            group_id: inserted!.id,
            photo_id: member.photoId,
            similarity_rank: member.rank,
            similarity_score: member.score,
          })
        );
      }

      created++;
      grouped += group.members.length;
    }

    return { created, grouped };
  };

  const isPg = process.env.DB_TYPE?.toLowerCase() === 'postgres';
  const { created: groupsCreated, grouped: totalPhotosGrouped } = isPg
    ? await (db as any).transaction(doGroupingWork)
    : await doGroupingWork(db);

  console.log(`Photo grouping for user ${userId}: ${groupsCreated} groups created, ${totalPhotosGrouped} photos grouped`);

  // After regroup the previously-stored AI picks for unreviewed groups
  // refer to deleted group IDs. Re-score now so the gallery filter and
  // marker show up-to-date suggestions on the next request. Reviewed
  // groups are skipped (see recomputeAiPicksForGroups). Failure is
  // logged but does not fail the regroup — the suggestion is best-effort.
  try {
    const { recomputeAiPicksForUser } = await import("./group-auto-pick.service");
    const aiResult = await recomputeAiPicksForUser(userId);
    if (aiResult.groups_scored > 0) {
      console.log(`[ai-pick] user ${userId}: scored ${aiResult.groups_scored} groups (skipped ${aiResult.groups_skipped})`);
    }
  } catch (err) {
    console.error(`[ai-pick] failed for user ${userId}:`, err);
  }

  return { groups_created: groupsCreated, total_photos_grouped: totalPhotosGrouped };
}

/**
 * Backfill `photos.width` / `photos.height` for every photo that does
 * not yet have them. Header-only sharp() read so each photo costs
 * ~5 ms; 50 k photos finish in roughly 5 minutes.
 *
 * Used to seed the AI auto-pick orientation-diversity rule once on
 * existing libraries — going forward the face-scan path persists the
 * dimensions automatically (see processFaceDetectionForPhoto).
 *
 * Dimensions are a property of the photo file, not of a user, so the
 * default is server-wide. Pass a `userId` to restrict the pass to a
 * single owner (used e.g. by per-user maintenance flows). Caller must
 * have `data.manage` permission either way.
 *
 * `.rotate()` applies the EXIF orientation tag before metadata is
 * read, so the stored values are post-rotation (as displayed). Photos
 * whose file is unreadable are skipped and counted in `failed`.
 */
export async function backfillPhotoDimensionsLogic(userId?: number): Promise<{
  scanned: number;
  updated: number;
  failed: number;
}> {
  const sharp = (await import("sharp")).default;
  const conds = [isNull(photos.width)];
  if (typeof userId === "number") conds.push(eq(photos.user_id, userId));
  const rows = await dbAll<{ id: number; filename: string; external_path: string | null }>(
    db.select({
      id: photos.id,
      filename: photos.filename,
      external_path: photos.external_path,
    })
      .from(photos)
      .where(and(...conds)),
  );
  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    const filePath = getPhotoDiskPath(row);
    try {
      const meta = await sharp(filePath, { failOn: 'none' }).rotate().metadata();
      if (meta.width && meta.height) {
        await dbExec(
          db.update(photos)
            .set({ width: meta.width, height: meta.height })
            .where(eq(photos.id, row.id)),
        );
        updated++;
      } else {
        failed++;
      }
    } catch (err) {
      failed++;
      console.warn(`[backfill-dimensions] photo ${row.id} (${filePath}) failed:`, (err as Error).message);
    }
  }
  return { scanned: rows.length, updated, failed };
}

/**
 * A face still owes a measurement when either column is missing. The raw
 * variance was added after the first production pass had already written
 * `sharpness` for part of the library, so "has a score but no variance" is a
 * real state that has to be picked up again — the variance is what makes the
 * normalisation re-tunable later without another read of every crop.
 */
const needsMeasurement = or(isNull(faces.sharpness), isNull(faces.sharpness_variance))!;

/** Photos per round-trip of the face-sharpness backfill. Each photo costs one
 *  full decode (~50-150 ms for a 12 MP JPEG) plus a crop per face, so 200
 *  keeps a batch well inside the gateway timeout even on a slow disk. */
const FACE_SHARPNESS_BATCH_PHOTOS = 200;

export interface FaceSharpnessBackfillResult {
  /** Photos decoded in this batch. */
  photos_scanned: number;
  /** Faces that received a measurement. */
  faces_updated: number;
  /** Faces left at NULL because the crop is below MIN_FACE_PIXELS — not
   *  judgeable, and deliberately not stored as 0. */
  faces_skipped: number;
  /** Photos whose file could not be read or decoded. */
  photos_failed: number;
  /** Cursor for the next batch, or null when the pass is complete. */
  next_photo_id: number | null;
  /** Faces still missing a measurement beyond the cursor. */
  remaining_faces: number;
}

/**
 * Backfill `faces.sharpness` for existing libraries — Etappe 2 of
 * documentation/auto-pick-face-relevance.md.
 *
 * Going forward `detectPhotoFaces` writes the value during the scan; this
 * exists to seed the measurement on faces detected before the column existed.
 * Pure pixel arithmetic (Laplace variance over the bbox crop): no CLIP, no
 * GPU, no re-detection — the bboxes are already in the database.
 *
 * Batched by photo, resumable via `afterPhotoId`: one decode serves every face
 * of a photo, and the caller loops until `next_photo_id` comes back null.
 * Faces too small to judge keep NULL (see the column comment), so a fresh pass
 * will visit their photo again — cheap, and preferable to inventing a
 * sentinel value that the scoring would then have to know about.
 */
export async function backfillFaceSharpnessLogic(opts?: {
  userId?: number;
  afterPhotoId?: number;
  limit?: number;
}): Promise<FaceSharpnessBackfillResult> {
  const limit = Math.max(1, Math.min(opts?.limit ?? FACE_SHARPNESS_BATCH_PHOTOS, 1000));
  const afterPhotoId = opts?.afterPhotoId ?? 0;
  const conds = [needsMeasurement, gt(photos.id, afterPhotoId)];
  if (typeof opts?.userId === "number") conds.push(eq(photos.user_id, opts.userId));

  const photoRows = await dbAll<{
    id: number;
    filename: string;
    external_path: string | null;
    width: number | null;
    height: number | null;
  }>(
    db.select({
      id: photos.id,
      filename: photos.filename,
      external_path: photos.external_path,
      width: photos.width,
      height: photos.height,
    })
      .from(photos)
      .innerJoin(faces, eq(faces.photo_id, photos.id))
      .where(and(...conds))
      .groupBy(photos.id)
      .orderBy(photos.id)
      .limit(limit),
  );

  let facesUpdated = 0;
  let facesSkipped = 0;
  let photosFailed = 0;
  let lastPhotoId = afterPhotoId;

  for (const photo of photoRows) {
    lastPhotoId = photo.id;
    const faceRows = await dbAll<{ id: number; bbox: string }>(
      db.select({ id: faces.id, bbox: faces.bbox })
        .from(faces)
        .where(and(eq(faces.photo_id, photo.id), needsMeasurement)),
    );
    if (faceRows.length === 0) continue;

    const filePath = getPhotoDiskPath(photo);
    try {
      const ext = path.extname(photo.filename).toLowerCase();
      const source: string | Buffer =
        ext === ".heic" || ext === ".heif"
          ? await convertHeicToJpeg(filePath)
          : filePath;
      const image = await loadFaceMeasurementImage(source, {
        width: photo.width,
        height: photo.height,
      });
      if (!image) {
        photosFailed++;
        console.warn(
          `[backfill-face-sharpness] photo ${photo.id}: decoded orientation disagrees with the stored dimensions, skipping`,
        );
        continue;
      }
      const bboxes: Array<FaceBBox | null> = faceRows.map((row) => {
        try {
          return JSON.parse(row.bbox) as FaceBBox;
        } catch {
          return null;
        }
      });
      const measured = await measureFaceSharpnessBatch(image, bboxes);
      for (let i = 0; i < faceRows.length; i++) {
        const value = measured[i];
        if (value == null) {
          facesSkipped++;
          continue;
        }
        await dbExec(
          db.update(faces)
            .set({ sharpness: value.score, sharpness_variance: value.variance })
            .where(eq(faces.id, faceRows[i].id)),
        );
        facesUpdated++;
      }
    } catch (err) {
      photosFailed++;
      console.warn(
        `[backfill-face-sharpness] photo ${photo.id} (${filePath}) failed:`,
        (err as Error).message,
      );
    }
  }

  const exhausted = photoRows.length < limit;
  const remainingConds = [needsMeasurement, gt(photos.id, lastPhotoId)];
  if (typeof opts?.userId === "number") remainingConds.push(eq(photos.user_id, opts.userId));
  const remainingRow = exhausted
    ? { c: 0 }
    : await dbFirst<{ c: number }>(
        db.select({ c: sql<number>`COUNT(*)::int` })
          .from(faces)
          .innerJoin(photos, eq(photos.id, faces.photo_id))
          .where(and(...remainingConds)),
      );

  return {
    photos_scanned: photoRows.length,
    faces_updated: facesUpdated,
    faces_skipped: facesSkipped,
    photos_failed: photosFailed,
    next_photo_id: exhausted ? null : lastPhotoId,
    remaining_faces: remainingRow?.c ?? 0,
  };
}

export interface FaceLandmarksPhotoResult {
  /** Faces that received landmarks (re-detected). */
  faces_updated: number;
  /** Faces that already had landmarks and were only re-measured from them,
   *  for ratios added later (the mouth shape). No detector run. */
  faces_remeasured: number;
  /** Stored faces the re-detection did not find again (IoU below
   *  MATCH_MIN_IOU). They keep NULL; their face row is never replaced. */
  faces_unmatched: number;
}

export interface FaceLandmarksBackfillEnqueueResult {
  /** Photos put into the `face_landmarks` queue by this call. */
  photos_enqueued: number;
  /** Faces still owing landmarks or a ratio, queued or not. */
  faces_pending: number;
}

/**
 * Faces that owe the landmark backfill something: no landmarks yet, or
 * landmarks without a ratio added later (the mouth shape, migration 0273).
 * Needs `photos` joined: the size limit is in detector pixels, and faces
 * below MIN_EYE_FACE_PIXELS never get those ratios — without the limit
 * every pass would visit them again.
 */
function faceLandmarksNeeded() {
  const stale = sql`(${faces.landmarks} IS NOT NULL
    AND ${faces.mouth_lift} IS NULL AND ${faces.mouth_lift_68} IS NULL
    AND ${photos.width} IS NOT NULL
    AND COALESCE((${faces.bbox}::jsonb->>'width')::float, 0) * ${photos.width} >= ${MIN_EYE_FACE_PIXELS})`;
  return or(isNull(faces.landmarks), stale)!;
}

/**
 * Start the backfill of `faces.landmarks` and the eye and mouth ratios for
 * faces scanned before the columns existed — Etappe 5 of
 * documentation/auto-pick-face-relevance.md. Queues one `face_landmarks`
 * job per photo that owes something, at backfill priority, so the work
 * runs in the background and shows up in the scan queue. Photos already
 * queued are skipped, so pressing the button twice queues nothing twice.
 */
export async function enqueueFaceLandmarksBackfill(): Promise<FaceLandmarksBackfillEnqueueResult> {
  const needed = faceLandmarksNeeded();
  const inserted = await db.execute(sql`
    INSERT INTO photo_scan_queue (photo_id, user_id, service, status, priority, force)
    SELECT DISTINCT ${faces.photo_id}, NULL::int, 'face_landmarks'::scan_service, 'pending'::scan_status, 3, false
      FROM ${faces}
      JOIN ${photos} ON ${photos.id} = ${faces.photo_id}
     WHERE ${needed}
    ON CONFLICT DO NOTHING
  `);
  const photosEnqueued = (inserted as { rowCount?: number }).rowCount ?? 0;
  const pending = await dbFirst<{ c: number }>(
    db.select({ c: sql<number>`COUNT(*)::int` })
      .from(faces)
      .innerJoin(photos, eq(photos.id, faces.photo_id))
      .where(needed),
  );
  if (photosEnqueued > 0) {
    notifyScanQueueChanged();
    triggerWorkers();
  }
  return { photos_enqueued: photosEnqueued, faces_pending: pending?.c ?? 0 };
}

/**
 * The `face_landmarks` queue job: landmarks and ratios for one photo.
 *
 * The landmarks are not in the database, so the photo goes through the face
 * detector again. The new detections are matched to the stored rows by box
 * overlap and only the landmark columns are updated: a forced rescan would
 * delete the rows and with them every person assignment and "ignored" flag.
 *
 * Faces that already have landmarks but lack a ratio added later are
 * re-measured from the stored points instead — no detector run, so that
 * part costs next to nothing.
 *
 * Throws when the file cannot be read or the detector fails, so the queue
 * marks the job failed (or defers it on a detector timeout).
 */
export async function backfillPhotoFaceLandmarks(photoId: number): Promise<FaceLandmarksPhotoResult> {
  const result: FaceLandmarksPhotoResult = { faces_updated: 0, faces_remeasured: 0, faces_unmatched: 0 };
  const photo = await dbFirst<{
    id: number;
    filename: string;
    external_path: string | null;
    width: number | null;
    height: number | null;
  }>(
    db.select({
      id: photos.id,
      filename: photos.filename,
      external_path: photos.external_path,
      width: photos.width,
      height: photos.height,
    })
      .from(photos)
      .where(eq(photos.id, photoId)),
  );
  if (!photo) return result;

  const rows = await dbAll<{ id: number; bbox: string; landmarks: string | null }>(
    db.select({ id: faces.id, bbox: faces.bbox, landmarks: faces.landmarks })
      .from(faces)
      .innerJoin(photos, eq(photos.id, faces.photo_id))
      .where(and(eq(faces.photo_id, photo.id), faceLandmarksNeeded())),
  );

  for (const row of rows) {
    if (row.landmarks == null || photo.width == null || photo.height == null) continue;
    try {
      const ratios = ratiosFromStored(
        JSON.parse(row.landmarks) as StoredFaceLandmarks,
        JSON.parse(row.bbox) as FaceBBox,
        photo.width,
        photo.height,
      );
      if (!ratios) continue;
      await dbExec(db.update(faces).set(ratioColumns(ratios)).where(eq(faces.id, row.id)));
      result.faces_remeasured++;
    } catch (err) {
      console.warn(`[face-landmarks] face ${row.id}: stored landmarks unreadable:`, (err as Error).message);
    }
  }

  const faceRows = rows.filter((row) => row.landmarks == null);
  if (faceRows.length === 0) return result;

  const filePath = getPhotoDiskPath(photo);
  let tempPath: string | null = null;
  try {
    let processingPath = filePath;
    const ext = path.extname(photo.filename).toLowerCase();
    if (ext === ".heic" || ext === ".heif") {
      tempPath = path.join(UPLOAD_DIR, `temp_landmarks_${photo.id}_${Date.now()}.jpg`);
      await fs.promises.writeFile(tempPath, await convertHeicToJpeg(filePath));
      processingPath = tempPath;
    }
    const detected = await callInsightFaceDetect(processingPath);
    const w = detected.width;
    const h = detected.height;
    if (!(w > 0) || !(h > 0)) throw new Error("detector reported no image size");
    const detectedBoxes: FaceBBox[] = detected.faces.map((f) => ({
      x: f.bbox[0] / w,
      y: f.bbox[1] / h,
      width: (f.bbox[2] - f.bbox[0]) / w,
      height: (f.bbox[3] - f.bbox[1]) / h,
    }));
    const storedBoxes: Array<FaceBBox | null> = faceRows.map((row) => {
      try {
        return JSON.parse(row.bbox) as FaceBBox;
      } catch {
        return null;
      }
    });
    const matches = matchDetections(storedBoxes, detectedBoxes);
    for (let i = 0; i < faceRows.length; i++) {
      const di = matches[i];
      if (di == null) {
        result.faces_unmatched++;
        continue;
      }
      const f = detected.faces[di];
      const eyes = measureFaceEyes(f as RawFaceLandmarks, f.bbox[2] - f.bbox[0], w, h);
      if (!eyes.landmarks) {
        // Service build without landmarks — nothing to store, and a
        // sentinel would hide the face from the next pass.
        result.faces_unmatched++;
        continue;
      }
      await dbExec(
        db.update(faces)
          .set({
            landmarks: JSON.stringify(eyes.landmarks),
            ...ratioColumns(eyes),
          })
          .where(eq(faces.id, faceRows[i].id)),
      );
      result.faces_updated++;
    }
  } finally {
    if (tempPath) {
      try { await fs.promises.unlink(tempPath); } catch (_e) { /* ignore */ }
    }
  }
  if (result.faces_unmatched > 0) {
    console.log(`[face-landmarks] photo ${photo.id}: ${result.faces_unmatched} stored face(s) not found again`);
  }
  return result;
}

/**
 * Summary of the current grouping state for a user. Used by the manual
 * POST /photos/find-groups endpoint after scheduleRegroup() resolves, since
 * the scheduler doesn't surface the last run's counts directly.
 */
export async function countUserGroupStats(userId: number): Promise<FindGroupsResponse> {
  const rows = await dbAll<{ group_count: number; member_count: number }>(
    db.select({
      group_count: sql<number>`COUNT(DISTINCT ${photoGroups.id})`.as('group_count'),
      member_count: sql<number>`COUNT(${photoGroupMembers.photo_id})`.as('member_count'),
    })
      .from(photoGroups)
      .leftJoin(photoGroupMembers, eq(photoGroupMembers.group_id, photoGroups.id))
      .where(eq(photoGroups.user_id, userId))
  );
  const stats = rows[0] ?? { group_count: 0, member_count: 0 };
  return {
    groups_created: Number(stats.group_count) || 0,
    total_photos_grouped: Number(stats.member_count) || 0,
  };
}

export async function listPhotoGroupsLogic(userId: number): Promise<ListGroupsResponse> {
  // Opening the gallery or an album is the one moment we know the user is
  // looking at their stacks, so it is also where adoption has to catch up
  // (documentation/group-review-adoption.md). The event triggers only fire on a peer's
  // *next* review; without this, reviews made before the feature existed — or
  // while this user's own groups were being rebuilt — would never reach them.
  // Fire-and-forget and coalesced: the pass publishes a refresh event when it
  // changed something, so the view updates without blocking this response.
  void scheduleAdoption(userId);

  const groups = await dbAll<{
    id: number; user_id: number; cover_photo_id: number | null;
    reviewed_at: string | null; review_source: string | null; created_at: string | null;
    ai_picked_photo_ids: number[] | null;
    ai_picked_confidence: string | null;
    ai_picked_at: string | null;
    orientation_variants: string | null;
  }>(
    db
      .select({
        id: photoGroups.id,
        user_id: photoGroups.user_id,
        cover_photo_id: photoGroups.cover_photo_id,
        reviewed_at: photoGroups.reviewed_at,
        review_source: photoGroups.review_source,
        created_at: photoGroups.created_at,
        ai_picked_photo_ids: photoGroups.ai_picked_photo_ids,
        ai_picked_confidence: photoGroups.ai_picked_confidence,
        ai_picked_at: photoGroups.ai_picked_at,
        orientation_variants: photoGroups.orientation_variants,
      })
      .from(photoGroups)
      .where(eq(photoGroups.user_id, userId))
      .orderBy(photoGroups.created_at)
  );

  const result: PhotoGroup[] = [];
  for (const g of groups) {
    // Dimensions, taken_at and the viewer's curation ride along so the
    // format-group summary (orientation-variants.ts) can be computed from
    // the same rows instead of a second query per group.
    const members = await dbAll<{
      photo_id: number;
      width: number | null;
      height: number | null;
      taken_at: string | null;
      curation_status: string | null;
    }>(
      db.select({
        photo_id: photoGroupMembers.photo_id,
        width: photos.width,
        height: photos.height,
        taken_at: photos.taken_at,
        curation_status: photoCuration.status,
      })
        .from(photoGroupMembers)
        .innerJoin(photos, eq(photos.id, photoGroupMembers.photo_id))
        .leftJoin(
          photoCuration,
          and(eq(photoCuration.photo_id, photoGroupMembers.photo_id), eq(photoCuration.user_id, userId)),
        )
        .where(eq(photoGroupMembers.group_id, g.id))
        .orderBy(photoGroupMembers.similarity_rank)
    );
    const variants = computeOrientationVariants(
      members.map((m) => ({
        photo_id: m.photo_id,
        width: m.width,
        height: m.height,
        taken_at: m.taken_at,
        hidden: m.curation_status === "hidden",
      })),
      g.orientation_variants,
    );

    result.push({
      id: g.id,
      user_id: g.user_id,
      cover_photo_id: g.cover_photo_id ?? undefined,
      reviewed_at: g.reviewed_at ?? undefined,
      review_source: (g.review_source as "user" | "adopted" | null) ?? undefined,
      created_at: g.created_at ?? "",
      member_count: members.length,
      photo_ids: members.map((m) => m.photo_id),
      ai_picked_photo_ids: g.ai_picked_photo_ids ?? undefined,
      ai_picked_confidence: g.ai_picked_confidence as PhotoGroup["ai_picked_confidence"] ?? undefined,
      ai_picked_at: g.ai_picked_at ?? undefined,
      orientation_variants:
        g.orientation_variants === "auto" || g.orientation_variants === "off"
          ? g.orientation_variants
          : undefined,
      variants: variants ?? undefined,
    });
  }

  return { groups: result };
}

export async function getNextUnreviewedGroupLogic(userId: number): Promise<PhotoGroup | null> {
  const group = await dbFirst<{
    id: number; user_id: number; cover_photo_id: number | null;
    reviewed_at: string | null; review_source: string | null; created_at: string | null;
    ai_picked_photo_ids: number[] | null;
    ai_picked_confidence: string | null;
    ai_picked_at: string | null;
  }>(
    db
      .select({
        id: photoGroups.id,
        user_id: photoGroups.user_id,
        cover_photo_id: photoGroups.cover_photo_id,
        reviewed_at: photoGroups.reviewed_at,
        review_source: photoGroups.review_source,
        created_at: photoGroups.created_at,
        ai_picked_photo_ids: photoGroups.ai_picked_photo_ids,
        ai_picked_confidence: photoGroups.ai_picked_confidence,
        ai_picked_at: photoGroups.ai_picked_at,
      })
      .from(photoGroups)
      .where(and(eq(photoGroups.user_id, userId), sql`${photoGroups.reviewed_at} IS NULL`))
      .orderBy(photoGroups.created_at)
      .limit(1)
  );

  if (!group) return null;

  const members = await dbAll<{ photo_id: number }>(
    db.select({ photo_id: photoGroupMembers.photo_id })
      .from(photoGroupMembers)
      .where(eq(photoGroupMembers.group_id, group.id))
      .orderBy(photoGroupMembers.similarity_rank)
  );

  return {
    id: group.id,
    user_id: group.user_id,
    cover_photo_id: group.cover_photo_id ?? undefined,
    reviewed_at: undefined,
    created_at: group.created_at ?? "",
    member_count: members.length,
    photo_ids: members.map((m) => m.photo_id),
    ai_picked_photo_ids: group.ai_picked_photo_ids ?? undefined,
    ai_picked_confidence: group.ai_picked_confidence as PhotoGroup["ai_picked_confidence"] ?? undefined,
    ai_picked_at: group.ai_picked_at ?? undefined,
  };
}

export async function reviewPhotoGroupLogic(
  userId: number,
  groupId: number,
  photoIds?: number[]
): Promise<{ success: boolean }> {
  const group = await dbFirst<{ id: number }>(
    db.select({ id: photoGroups.id })
      .from(photoGroups)
      .where(and(eq(photoGroups.id, groupId), eq(photoGroups.user_id, userId)))
  );

  // Stale ID: background regrouping (scheduleRegroup) deletes all unreviewed
  // groups and recreates them with fresh IDs. If the frontend sent photo_ids,
  // try to find the current unreviewed group that has exactly the same members
  // and mark that one as reviewed instead.
  if (!group && photoIds && photoIds.length > 0) {
    const candidates = await dbAll<{ id: number }>(
      db.select({ id: photoGroups.id })
        .from(photoGroups)
        .where(and(
          eq(photoGroups.user_id, userId),
          isNull(photoGroups.reviewed_at)
        ))
    );

    for (const candidate of candidates) {
      const members = await dbAll<{ photo_id: number }>(
        db.select({ photo_id: photoGroupMembers.photo_id })
          .from(photoGroupMembers)
          .where(eq(photoGroupMembers.group_id, candidate.id))
      );
      const memberIds = new Set(members.map((m) => m.photo_id));
      if (
        memberIds.size === photoIds.length &&
        photoIds.every((id) => memberIds.has(id))
      ) {
        await dbExec(
          db.update(photoGroups)
            .set({ reviewed_at: new Date().toISOString(), review_source: "user" })
            .where(eq(photoGroups.id, candidate.id))
        );
        // The people who share these photos may now inherit this review as
        // their default (documentation/group-review-adoption.md).
        void scheduleAdoptionForPeers(userId, photoIds);
        return { success: true };
      }
    }
  }

  // If nothing matches, treat the request as idempotent: the group is either
  // already reviewed or was removed by regrouping. Returning success avoids
  // an internal error in the UI when the client holds a stale group ID.
  if (!group) return { success: true };

  await dbExec(
    db.update(photoGroups)
      .set({ reviewed_at: new Date().toISOString(), review_source: "user" })
      .where(eq(photoGroups.id, groupId))
  );

  const reviewedMembers = await dbAll<{ photo_id: number }>(
    db.select({ photo_id: photoGroupMembers.photo_id })
      .from(photoGroupMembers)
      .where(eq(photoGroupMembers.group_id, groupId))
  );
  void scheduleAdoptionForPeers(userId, reviewedMembers.map((m) => m.photo_id));

  return { success: true };
}

export interface PhotoSearchResult {
  photoId: number;
  score: number;
  filename: string;
  taken_at?: string;
  created_at: string;
}

export async function searchPhotosLogic(
  userId: number,
  query: string,
  limit: number = 20,
  threshold: number = 0.20
): Promise<{ photos: PhotoWithCuration[] }> {
  // 0. Check if query matches a known person name
  const matchedPerson = await dbFirst<{ id: number }>(
    db.select({ id: persons.id })
      .from(persons)
      .where(and(eq(persons.user_id, userId), ilike(persons.name, `%${query}%`)))
      .limit(1)
  );

  if (matchedPerson) {
    const personFaces = await dbAll<{ photo_id: number }>(
      db.select({ photo_id: faces.photo_id })
        .from(userFaceAssignments)
        .innerJoin(faces, eq(faces.id, userFaceAssignments.face_id))
        .where(and(
          eq(userFaceAssignments.user_id, userId),
          eq(userFaceAssignments.person_id, matchedPerson.id),
          eq(userFaceAssignments.ignored, false)
        ))
    );
    const uniquePhotoIds = [...new Set(personFaces.map(f => f.photo_id))];
    if (uniquePhotoIds.length === 0) return { photos: [] };

    const rows = await dbAll<{
      id: number; user_id: number; filename: string; original_name: string;
      mime_type: string; size: number; hash: string | null; taken_at: string | null;
      created_at: string | null; curation_status: string | null;
      latitude: number | null; longitude: number | null;
      location_city: string | null; location_country: string | null; location_name: string | null;
      location_short: string | null; auto_crop: { x: number; y: number } | null;
    }>(
      db.select({
        id: photos.id, user_id: photos.user_id, filename: photos.filename,
        original_name: photos.original_name, mime_type: photos.mime_type,
        size: photos.size, hash: photos.hash, taken_at: photos.taken_at,
        created_at: photos.created_at, curation_status: photoCuration.status,
        latitude: photos.latitude, longitude: photos.longitude,
        location_city: photos.location_city, location_country: photos.location_country,
        location_name: photos.location_name, location_short: photos.location_short, auto_crop: photos.auto_crop,
      })
      .from(photos)
      .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
      .where(and(eq(photos.user_id, userId), inArray(photos.id, uniquePhotoIds)))
    );
    return {
      photos: rows.map(r => ({
        id: r.id, user_id: r.user_id, filename: r.filename, original_name: r.original_name,
        mime_type: r.mime_type, size: r.size, hash: r.hash ?? undefined,
        taken_at: r.taken_at ?? undefined, created_at: r.created_at ?? "",
        curation_status: (r.curation_status as CurationStatus) ?? "visible",
        latitude: finiteOrNull(r.latitude) ?? undefined, longitude: finiteOrNull(r.longitude) ?? undefined,
        location_city: r.location_city ?? undefined, location_country: r.location_country ?? undefined,
        location_name: r.location_name ?? undefined, location_short: r.location_short ?? undefined,
        auto_crop: r.auto_crop ?? undefined,
      })),
    };
  }

  // 1. Call embedding service text search
  let embeddingResults: Array<{ photo_id: string; score: number }>;
  try {
    const response = await fetchWithTimeout(`${EMBEDDING_SERVICE_URL}/search/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: query.slice(0, EMBEDDING_TEXT_SEARCH_MAX_QUERY_LEN),
        k: Math.min(limit, EMBEDDING_TEXT_SEARCH_MAX_K),
        threshold,
      }),
      // Search is on the request path — keep the timeout short so a stalled
      // embedding service doesn't hold up the UI spinner indefinitely.
      timeoutMs: ML_RPC_QUICK_TIMEOUT_MS,
    });
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Embedding service returned ${response.status}: ${errText}`);
    }
    const data = await response.json() as { results: Array<{ photo_id: string; score: number }> };
    embeddingResults = data.results;
  } catch (err) {
    console.error("Text search via embedding service failed:", err);
    throw err;
  }

  if (embeddingResults.length === 0) {
    return { photos: [] };
  }

  // 2. Map numeric photo IDs and verify ownership
  const photoIdNumbers = embeddingResults
    .map(r => parseInt(r.photo_id, 10))
    .filter(id => !isNaN(id));

  const rows = await dbAll<{
    id: number; user_id: number; filename: string; original_name: string;
    mime_type: string; size: number; hash: string | null; taken_at: string | null;
    created_at: string | null; curation_status: string | null;
    latitude: number | null; longitude: number | null;
    location_city: string | null; location_country: string | null; location_name: string | null;
    location_short: string | null; auto_crop: { x: number; y: number } | null;
  }>(
    db.select({
      id: photos.id, user_id: photos.user_id, filename: photos.filename,
      original_name: photos.original_name, mime_type: photos.mime_type,
      size: photos.size, hash: photos.hash, taken_at: photos.taken_at,
      created_at: photos.created_at, curation_status: photoCuration.status,
      latitude: photos.latitude, longitude: photos.longitude,
      location_city: photos.location_city, location_country: photos.location_country,
      location_name: photos.location_name, location_short: photos.location_short, auto_crop: photos.auto_crop,
    })
    .from(photos)
    .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
    .where(and(eq(photos.user_id, userId), inArray(photos.id, photoIdNumbers)))
  );

  const photoMap = new Map(rows.map(r => [r.id, r]));

  // 3. Build results preserving embedding score order
  const resultPhotos: PhotoWithCuration[] = [];
  for (const r of embeddingResults) {
    const id = parseInt(r.photo_id, 10);
    const row = photoMap.get(id);
    if (!row) continue; // skip photos not belonging to user
    resultPhotos.push({
      id: row.id, user_id: row.user_id, filename: row.filename, original_name: row.original_name,
      mime_type: row.mime_type, size: row.size, hash: row.hash ?? undefined,
      taken_at: row.taken_at ?? undefined, created_at: row.created_at ?? "",
      curation_status: (row.curation_status as CurationStatus) ?? "visible",
      latitude: finiteOrNull(row.latitude) ?? undefined, longitude: finiteOrNull(row.longitude) ?? undefined,
      location_city: row.location_city ?? undefined, location_country: row.location_country ?? undefined,
      location_name: row.location_name ?? undefined, location_short: row.location_short ?? undefined,
      auto_crop: row.auto_crop ?? undefined,
    });
  }

  return { photos: resultPhotos };
}

// ---------- Photo Timeline ----------

export interface TimelineMonth {
  month: number;
  count: number;
  cover_filename: string | null;
}

export interface TimelineYear {
  year: number;
  count: number;
  cover_filename: string | null;
  months: TimelineMonth[];
}

export interface PhotoTimelineResponse {
  years: TimelineYear[];
}

export async function getPhotoTimelineLogic(userId: number): Promise<PhotoTimelineResponse> {
  // Get month-level counts + cover filename (newest photo per month) in one query
  const rows = (await db.execute(sql`
    WITH visible AS (
      SELECT
        p.filename,
        EXTRACT(YEAR  FROM COALESCE(p.taken_at, p.created_at))::int AS year,
        EXTRACT(MONTH FROM COALESCE(p.taken_at, p.created_at))::int AS month,
        COALESCE(p.taken_at, p.created_at) AS photo_date
      FROM photos p
      LEFT JOIN photo_curation pc ON pc.photo_id = p.id AND pc.user_id = ${userId}
      WHERE p.user_id = ${userId}
        AND (pc.status IS NULL OR pc.status != 'hidden')
    ),
    covers AS (
      SELECT DISTINCT ON (year, month) year, month, filename AS cover_filename
      FROM visible
      ORDER BY year, month, photo_date DESC
    ),
    counts AS (
      SELECT year, month, COUNT(*)::int AS count
      FROM visible
      GROUP BY year, month
    )
    SELECT c.year, c.month, c.count, cv.cover_filename
    FROM counts c
    JOIN covers cv ON cv.year = c.year AND cv.month = c.month
    ORDER BY c.year DESC, c.month DESC
  `)).rows as Array<{ year: number; month: number; count: number; cover_filename: string | null }>;

  // Group months under years
  const yearMap = new Map<number, TimelineYear>();
  for (const row of rows) {
    if (!yearMap.has(row.year)) {
      yearMap.set(row.year, {
        year: Number(row.year),
        count: 0,
        cover_filename: row.cover_filename,
        months: [],
      });
    }
    const yr = yearMap.get(row.year)!;
    const count = Number(row.count);
    yr.count += count;
    yr.months.push({ month: Number(row.month), count, cover_filename: row.cover_filename });
  }

  return { years: Array.from(yearMap.values()) };
}

// ---------- Date Range Search ----------

export async function searchByDateRangeLogic(
  userId: number,
  params: { from?: string; to?: string; year?: number; month?: number; limit?: number }
): Promise<{ photos: PhotoWithCuration[] }> {
  let fromDate: Date | undefined;
  let toDate: Date | undefined;

  if (params.from) fromDate = new Date(params.from);
  if (params.to) toDate = new Date(params.to);

  if (params.year !== undefined && !params.from) {
    if (params.month !== undefined) {
      fromDate = new Date(params.year, params.month - 1, 1);
      toDate = new Date(params.year, params.month, 0, 23, 59, 59, 999);
    } else {
      fromDate = new Date(`${params.year}-01-01T00:00:00`);
      toDate = new Date(`${params.year}-12-31T23:59:59`);
    }
  }

  const conditions: ReturnType<typeof and>[] = [
    eq(photos.user_id, userId),
    or(sql`${photoCuration.status} IS NULL`, sql`${photoCuration.status} != 'hidden'`),
  ];
  if (fromDate) {
    conditions.push(sql`COALESCE(${photos.taken_at}, ${photos.created_at}) >= ${fromDate.toISOString()}`);
  }
  if (toDate) {
    conditions.push(sql`COALESCE(${photos.taken_at}, ${photos.created_at}) <= ${toDate.toISOString()}`);
  }

  const rows = await dbAll<{
    id: number; user_id: number; filename: string; original_name: string;
    mime_type: string; size: number; hash: string | null; taken_at: string | null;
    created_at: string | null; curation_status: string | null;
    latitude: number | null; longitude: number | null;
    location_city: string | null; location_country: string | null; location_name: string | null;
    location_short: string | null; auto_crop: { x: number; y: number } | null;
  }>(
    db.select({
      id: photos.id, user_id: photos.user_id, filename: photos.filename,
      original_name: photos.original_name, mime_type: photos.mime_type,
      size: photos.size, hash: photos.hash, taken_at: photos.taken_at,
      created_at: photos.created_at, curation_status: photoCuration.status,
      latitude: photos.latitude, longitude: photos.longitude,
      location_city: photos.location_city, location_country: photos.location_country,
      location_name: photos.location_name, location_short: photos.location_short, auto_crop: photos.auto_crop,
    })
    .from(photos)
    .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
    .where(and(...conditions))
    .orderBy(photoDateOrder)
    .limit(params.limit ?? 500)
  );

  return {
    photos: rows.map(r => ({
      id: r.id, user_id: r.user_id, filename: r.filename, original_name: r.original_name,
      mime_type: r.mime_type, size: r.size, hash: r.hash ?? undefined,
      taken_at: r.taken_at ?? undefined, created_at: r.created_at ?? "",
      curation_status: (r.curation_status as CurationStatus) ?? "visible",
      latitude: finiteOrNull(r.latitude) ?? undefined, longitude: finiteOrNull(r.longitude) ?? undefined,
      location_city: r.location_city ?? undefined, location_country: r.location_country ?? undefined,
      location_name: r.location_name ?? undefined, location_short: r.location_short ?? undefined, auto_crop: r.auto_crop ?? undefined,
    })),
  };
}

// ---------- Location Search ----------

export interface LocationSuggestion {
  label: string;
  latitude: number;
  longitude: number;
}

const locationSearchCache = new Map<string, { expiresAt: number; results: LocationSuggestion[] }>();

/**
 * Forward-geocode a place name for the gallery's proximity filter. Requests
 * are cached and serialized to stay within the public Nominatim 1 req/s
 * policy (`nominatimSearch`, shared with the place filter); the browser
 * never talks to that service directly.
 */
export async function autocompleteLocationLogic(query: string): Promise<LocationSuggestion[]> {
  const normalized = query.trim().replace(/\s+/g, " ");
  if (normalized.length < 3 || normalized.length > 200) return [];

  const cacheKey = normalized.toLocaleLowerCase("de");
  const cached = locationSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.results;

  const data = await nominatimSearch({
    q: normalized,
    format: "jsonv2",
    limit: "5",
    addressdetails: "1",
    "accept-language": "de,en",
  }) as Array<{ display_name?: string; lat?: string; lon?: string }> | null;
  if (!data) return [];

  const seen = new Set<string>();
  const results = data
    .map((item) => ({
      label: item.display_name?.trim() ?? "",
      latitude: Number(item.lat),
      longitude: Number(item.lon),
    }))
    .filter((item) => item.label.length > 0
      && Number.isFinite(item.latitude) && item.latitude >= -90 && item.latitude <= 90
      && Number.isFinite(item.longitude) && item.longitude >= -180 && item.longitude <= 180)
    // Nominatim can return several feature types for the same point. Show
    // one unambiguous choice instead of visually identical duplicates.
    .filter((item) => {
      const key = `${item.latitude.toFixed(5)},${item.longitude.toFixed(5)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  if (locationSearchCache.size >= 100) locationSearchCache.delete(locationSearchCache.keys().next().value!);
  locationSearchCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60_000, results });
  return results;
}

export async function searchByLocationLogic(
  userId: number,
  params: { city?: string; country?: string; lat?: number; lon?: number; radius?: number; limit?: number }
): Promise<{ photos: PhotoWithCuration[] }> {
  const conditions: ReturnType<typeof and>[] = [
    eq(photos.user_id, userId),
    or(sql`${photoCuration.status} IS NULL`, sql`${photoCuration.status} != 'hidden'`),
  ];

  if (params.city) {
    conditions.push(ilike(photos.location_city, `%${params.city}%`));
  }
  if (params.country) {
    conditions.push(ilike(photos.location_country, `%${params.country}%`));
  }
  if (params.lat !== undefined && params.lon !== undefined) {
    const radius = params.radius ?? 10;
    // Bounding box pre-filter (Haversine-Näherung)
    const latDelta = radius / 111.0;
    const lonDelta = radius / (111.0 * Math.cos(params.lat * Math.PI / 180));
    conditions.push(sql`${photos.latitude} IS NOT NULL`);
    conditions.push(sql`${photos.latitude} BETWEEN ${params.lat - latDelta} AND ${params.lat + latDelta}`);
    conditions.push(sql`${photos.longitude} BETWEEN ${params.lon - lonDelta} AND ${params.lon + lonDelta}`);
  }

  const rows = await dbAll<{
    id: number; user_id: number; filename: string; original_name: string;
    mime_type: string; size: number; hash: string | null; taken_at: string | null;
    created_at: string | null; curation_status: string | null;
    latitude: number | null; longitude: number | null;
    location_city: string | null; location_country: string | null; location_name: string | null;
    location_short: string | null; auto_crop: { x: number; y: number } | null;
  }>(
    db.select({
      id: photos.id, user_id: photos.user_id, filename: photos.filename,
      original_name: photos.original_name, mime_type: photos.mime_type,
      size: photos.size, hash: photos.hash, taken_at: photos.taken_at,
      created_at: photos.created_at, curation_status: photoCuration.status,
      latitude: photos.latitude, longitude: photos.longitude,
      location_city: photos.location_city, location_country: photos.location_country,
      location_name: photos.location_name, location_short: photos.location_short, auto_crop: photos.auto_crop,
    })
    .from(photos)
    .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
    .where(and(...conditions))
    .orderBy(photoDateOrder)
    .limit(params.limit ?? 500)
  );

  return {
    photos: rows.map(r => ({
      id: r.id, user_id: r.user_id, filename: r.filename, original_name: r.original_name,
      mime_type: r.mime_type, size: r.size, hash: r.hash ?? undefined,
      taken_at: r.taken_at ?? undefined, created_at: r.created_at ?? "",
      curation_status: (r.curation_status as CurationStatus) ?? "visible",
      latitude: finiteOrNull(r.latitude) ?? undefined, longitude: finiteOrNull(r.longitude) ?? undefined,
      location_city: r.location_city ?? undefined, location_country: r.location_country ?? undefined,
      location_name: r.location_name ?? undefined, location_short: r.location_short ?? undefined, auto_crop: r.auto_crop ?? undefined,
    })),
  };
}

// Landmark detection & search retired (Epic #383). The Grounding-DINO
// container no longer ships and the `photo_landmarks` table was dropped;
// landmark category detection is replaced by osm-admin's POI matcher
// (see getPoiMatchesForPhotoLogic). Auto-crop recomputation happens inside
// detectPhotoFaces when faces are present; photos with no faces keep the
// auto-crop computed at the time of their last face scan.

// ---------- AI Quality Scoring ----------

interface FaceBBoxNorm { x: number; y: number; width: number; height: number }

/**
 * Score how well a set of detected face bounding boxes are composed within
 * the frame.  Returns a value in [0, 1], or null when no faces are present
 * (so the caller can omit the signal entirely rather than penalising photos
 * that have not yet been face-scanned or that intentionally contain no faces).
 *
 * Criteria:
 *  - Face size relative to the image (ideal 5–45 % of image area)
 *  - Proximity of the face centre to image edges (cropped faces score lower)
 */
/** Exported for testing. */
export function computeFaceCompositionScore(bboxes: FaceBBoxNorm[]): number | null {
  const visible = bboxes.filter(b => b.width > 0 && b.height > 0);
  if (visible.length === 0) return null;

  // Use the largest face as the main subject
  const main = visible.reduce((best, f) =>
    f.width * f.height > best.width * best.height ? f : best
  );

  const area = main.width * main.height;

  // Area score: ideal range 0.05–0.45 (5–45 % of image)
  let areaScore: number;
  if (area < 0.005) {
    areaScore = 0.2;                                              // very distant
  } else if (area < 0.05) {
    areaScore = 0.2 + ((area - 0.005) / 0.045) * 0.7;           // ramp up
  } else if (area <= 0.45) {
    areaScore = 0.9;                                              // ideal
  } else if (area <= 0.75) {
    areaScore = 0.9 - ((area - 0.45) / 0.30) * 0.4;             // ramp down (very close)
  } else {
    areaScore = 0.5;                                              // face fills most of frame
  }

  // Position score: penalise face centres that are very close to any edge
  const cx = main.x + main.width / 2;
  const cy = main.y + main.height / 2;
  const minEdgeDist = Math.min(cx, 1 - cx, cy, 1 - cy);
  // Full score if centre is >0.15 from any edge; zero at the edge
  const positionScore = Math.min(1.0, minEdgeDist / 0.15);

  return areaScore * 0.65 + positionScore * 0.35;
}

export async function indexPhotoQuality(photoId: number): Promise<void> {
  if (!ENABLE_QUALITY) return;

  // Face bbox data is fetched from the DB later and used for composition
  // scoring when available.  We no longer defer on pending face_detection jobs
  // because that blocks quality scanning entirely during "scan missing" when
  // both services are re-enqueued at the same time.

  const photo = await dbFirst<typeof photos.$inferSelect>(
    db.select().from(photos).where(eq(photos.id, photoId))
  );
  if (!photo) return;

  const filePath = getPhotoDiskPath(photo);
  if (!fs.existsSync(filePath)) return;

  let processingPath = filePath;
  let tempPath: string | null = null;

  // HEIC files must be converted before sending to the embedding service.
  // sharp's bundled libvips lacks HEIC decode support; use heic-convert instead.
  const ext = path.extname(photo.filename).toLowerCase();
  if (ext === ".heic" || ext === ".heif") {
    try {
      const jpegBuffer = await convertHeicToJpeg(filePath);
      tempPath = path.join(UPLOAD_DIR, `temp_q_${photoId}_${Date.now()}.jpg`);
      await fs.promises.writeFile(tempPath, jpegBuffer);
      processingPath = tempPath;
    } catch (err) {
      console.error(`HEIC conversion for quality scoring failed (photo ${photoId}):`, err);
      return;
    }
  }

  // Query face bboxes upfront — used both for the quality API and composition scoring
  let bboxes: FaceBBoxNorm[] = [];
  try {
    const faceRows = await dbAll<{ bbox: string }>(
      db.select({ bbox: faces.bbox })
        .from(faces)
        .where(eq(faces.photo_id, photoId))
    );
    bboxes = faceRows.map(r => JSON.parse(r.bbox) as FaceBBoxNorm);
  } catch (faceErr) {
    console.warn(`[quality] face bbox query failed for photo ${photoId}:`, faceErr);
  }

  try {
    const formData = new FormData();
    const fileData = await fs.promises.readFile(processingPath);
    const blob = new Blob([fileData], { type: getUploadMimeType(processingPath) });
    formData.append("file", blob, path.basename(processingPath));
    if (bboxes.length > 0) {
      formData.append("face_bboxes", JSON.stringify(bboxes));
    }

    const response = await fetchWithTimeout(`${EMBEDDING_SERVICE_URL}/quality`, {
      method: "POST",
      body: formData,
      queue: "embedding",
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Quality service returned ${response.status} for photo ${photoId}: ${errorText}`);
    }

    const result = await response.json() as {
      score: number;
      blur_score?: number;
      contrast_score?: number;
      exposure_score?: number;
      clip_aesthetics?: number;
      clip_composition?: number;
      clip_technical?: number;
      face_sharpness?: number;
      eyes_open_score?: number;
      /** Set when the provisional head replaced the zero-shot aesthetics (stage 4). */
      aesthetic_model?: string;
    };
    let compositeScore = result.score;
    const details: Record<string, number> = {};
    if (result.blur_score !== undefined) details.sharpness = Math.round(result.blur_score * 100) / 100;
    if (result.contrast_score !== undefined) details.contrast = Math.round(result.contrast_score * 100) / 100;
    if (result.exposure_score !== undefined) details.exposure = Math.round(result.exposure_score * 100) / 100;
    if (result.clip_aesthetics !== undefined) details.clip_aesthetics = Math.round(result.clip_aesthetics * 100) / 100;
    if (result.clip_composition !== undefined) details.clip_composition = Math.round(result.clip_composition * 100) / 100;
    if (result.clip_technical !== undefined) details.clip_technical = Math.round(result.clip_technical * 100) / 100;
    if (result.face_sharpness !== undefined) {
      details.face_sharpness = Math.round(result.face_sharpness * 100) / 100;
      console.log(`[quality] photo ${photoId} face_sharpness=${result.face_sharpness.toFixed(3)}`);
    }
    if (result.eyes_open_score !== undefined) {
      details.eyes_open = Math.round(result.eyes_open_score * 100) / 100;
      console.log(`[quality] photo ${photoId} eyes_open_score=${result.eyes_open_score.toFixed(3)}`);
    }

    // ── Face composition signal (position + area) ──────────────────────────
    try {
      const faceScore = computeFaceCompositionScore(bboxes);
      if (faceScore !== null) {
        details.face_composition = Math.round(faceScore * 100) / 100;
        compositeScore = compositeScore * 0.85 + faceScore * 0.15;
        console.log(`[quality] photo ${photoId} face composition score ${faceScore.toFixed(3)} → blended ${compositeScore.toFixed(3)}`);
      }
    } catch (faceErr) {
      console.warn(`[quality] face composition scoring failed for photo ${photoId}:`, faceErr);
    }

    // A photo the nightly job has scored keeps the Q-Align value: the
    // zero-shot CLIP signal from /quality is the weaker one, and a re-index
    // must not undo a night's work (documentation/plans/foto-aesthetik.md).
    const previous = photo.ai_quality_details;
    if (isAestheticScore(photo.aesthetic_model) && typeof previous?.clip_aesthetics === "number") {
      details.clip_aesthetics = previous.clip_aesthetics;
      if (typeof previous.qalign_quality === "number") details.qalign_quality = previous.qalign_quality;
      compositeScore = compositeFromDetails(details, await getCompositeWeights()) ?? compositeScore;
    }
    // Who wrote clip_aesthetics: a Q-Align score or its unreadable mark stays
    // (the CASE below), otherwise the provisional head if /quality used it.
    const aestheticModel = result.aesthetic_model ?? null;

    await db
      .update(photos)
      .set({
        ai_quality_score: compositeScore,
        ai_quality_details: Object.keys(details).length > 0 ? details : null,
        // In SQL, so a nightly score written since the read above also stays.
        aesthetic_model: sql`CASE WHEN ${photos.aesthetic_model} LIKE 'qalign%' THEN ${photos.aesthetic_model} ELSE ${aestheticModel} END`,
      })
      .where(eq(photos.id, photoId));

    console.log(`[quality] photo ${photoId} final score ${compositeScore.toFixed(3)}`);

    // ── Virtual AI curation vote ──────────────────────────────────────────
    const aiUserId = await getAiUserId();
    if (aiUserId) {
      let aiStatus: CurationStatus = "visible";
      if (compositeScore >= AI_FAV_THRESHOLD) aiStatus = "favorite";
      else if (compositeScore <= AI_HIDE_THRESHOLD) aiStatus = "hidden";

      await db
        .insert(photoCuration)
        .values({ user_id: aiUserId, photo_id: photoId, status: aiStatus })
        .onConflictDoUpdate({
          target: [photoCuration.user_id, photoCuration.photo_id],
          set: { status: aiStatus, updated_at: nowSql },
        });
      console.log(`[quality] photo ${photoId} AI curation → ${aiStatus} (score=${compositeScore.toFixed(3)}, thresholds: fav>=${AI_FAV_THRESHOLD}, hide<=${AI_HIDE_THRESHOLD})`);
    }
  } catch (err) {
    console.error(`Quality scoring failed for photo ${photoId}:`, err);
    throw err;
  } finally {
    if (tempPath && fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
  }
}

export interface PoiMatchRow {
  id: number;
  qid: string | null;
  osmRef: string;
  name: string;
  nameDe: string | null;
  wikipediaUrl: string | null;
  commonsImageUrl: string | null;
  distanceM: number | null;
  matchScore: number;
  ambiguous: boolean;
  source: string;
  regionSlug: string | null;
  createdAt: string;
}

/**
 * Per-photo POI matches produced by the osm-admin POI detection
 * pipeline (Epic #383). Joins `photo_poi_matches` against
 * `poi_references` so the response carries the Wikipedia URL and
 * Commons thumbnail URL alongside the score.
 */
export async function getPoiMatchesForPhotoLogic(
  photoId: number,
): Promise<{ matches: PoiMatchRow[] }> {
  const rows = await dbAll<{
    id: string | number;
    qid: string | null;
    osm_ref: string;
    name: string;
    name_de: string | null;
    distance_m: number | null;
    match_score: number;
    ambiguous: boolean;
    source: string;
    region_slug: string | null;
    created_at: string;
    ref_wikipedia_url: string | null;
    ref_commons_image_url: string | null;
  }>(
    db
      .select({
        id: photoPoiMatches.id,
        qid: photoPoiMatches.qid,
        osm_ref: photoPoiMatches.osm_ref,
        name: photoPoiMatches.name,
        name_de: photoPoiMatches.name_de,
        distance_m: photoPoiMatches.distance_m,
        match_score: photoPoiMatches.match_score,
        ambiguous: photoPoiMatches.ambiguous,
        source: photoPoiMatches.source,
        region_slug: photoPoiMatches.region_slug,
        created_at: photoPoiMatches.created_at,
        ref_wikipedia_url: poiReferences.wikipedia_url,
        ref_commons_image_url: poiReferences.commons_image_url,
      })
      .from(photoPoiMatches)
      .leftJoin(poiReferences, eq(poiReferences.qid, photoPoiMatches.qid))
      .where(eq(photoPoiMatches.photo_id, photoId))
      .orderBy(sql`${photoPoiMatches.match_score} DESC`),
  );

  return {
    matches: rows.map((r) => ({
      id: Number(r.id),
      qid: r.qid,
      osmRef: r.osm_ref,
      name: r.name,
      nameDe: r.name_de,
      wikipediaUrl: r.ref_wikipedia_url,
      commonsImageUrl: r.ref_commons_image_url,
      distanceM: r.distance_m,
      matchScore: r.match_score,
      ambiguous: r.ambiguous,
      source: r.source,
      regionSlug: r.region_slug,
      createdAt: r.created_at,
    })),
  };
}

// ---------- Natural Language Query Parser ----------

const GERMAN_MONTHS: Record<string, number> = {
  januar: 1, jan: 1, jänner: 1,
  februar: 2, feb: 2,
  märz: 3, maerz: 3, mar: 3,
  april: 4, apr: 4,
  mai: 5,
  juni: 6, jun: 6,
  juli: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10, oct: 10,
  november: 11, nov: 11,
  dezember: 12, dez: 12,
};

// Serializable form returned to API callers
export interface ParsedQuery {
  semanticQuery: string;
  fromDate?: string;       // ISO 8601 string
  toDate?: string;
  location?: string;
}

// Internal form used during parsing (uses Date objects)
interface ParsedQueryInternal {
  semanticQuery: string;
  fromDate?: Date;
  toDate?: Date;
  location?: string;
}

/**
 * Parse a German natural language photo search query into structured components.
 *
 * Patterns recognized (case-insensitive):
 *   "von 2004 bis 2017"        → fromDate=2004-01-01, toDate=2017-12-31
 *   "zwischen 2004 und 2017"   → same
 *   "2004-2017" / "2004 – 2017" → same
 *   "aus dem Jahr 2019" / "im Jahr 2019" → single year
 *   "im März 2019" / "März 2019" → month + year
 *   "in München" / "aus Berlin" / "bei Hamburg" → location
 */
function parseNaturalQueryInternal(raw: string): ParsedQueryInternal {
  let text = raw.trim();
  let fromDate: Date | undefined;
  let toDate: Date | undefined;
  let location: string | undefined;

  const strip = (match: RegExpExecArray) => {
    text = (text.slice(0, match.index) + " " + text.slice(match.index + match[0].length))
      .replace(/\s{2,}/g, " ").trim();
  };

  // 1. Year range: "von 2004 bis 2017" | "zwischen 2004 und 2017" | "2004-2017"
  const rangePatterns = [
    /\bvon\s+(\d{4})\s+bis\s+(\d{4})\b/i,
    /\bzwischen\s+(\d{4})\s+und\s+(\d{4})\b/i,
    /\b(\d{4})\s*[-–]\s*(\d{4})\b/,
    /\b(\d{4})\s+bis\s+(\d{4})\b/i,
  ];
  for (const pattern of rangePatterns) {
    const m = pattern.exec(text);
    if (m) {
      fromDate = new Date(`${m[1]}-01-01T00:00:00`);
      toDate = new Date(`${m[2]}-12-31T23:59:59`);
      strip(m);
      break;
    }
  }

  // 2. Month + year: "im März 2019" | "März 2019"
  if (!fromDate) {
    const monthNames = Object.keys(GERMAN_MONTHS).join("|");
    const monthYearRx = new RegExp(
      `\\b(?:im\\s+|im\\s+monat\\s+)?(${monthNames})(?:\\s+(\\d{4}))?\\b`, "i"
    );
    const m = monthYearRx.exec(text);
    if (m) {
      const month = GERMAN_MONTHS[m[1].toLowerCase()];
      const year = m[2] ? parseInt(m[2]) : new Date().getFullYear();
      fromDate = new Date(year, month - 1, 1);
      toDate = new Date(year, month, 0, 23, 59, 59, 999);
      strip(m);
    }
  }

  // 3. Single year: "aus dem Jahr 2019" | "im Jahr 2019" | bare "2019"
  if (!fromDate) {
    const singleYearPatterns = [
      /\b(?:aus\s+dem\s+jahr|im\s+jahr|vom\s+jahr|von)\s+(\d{4})\b/i,
      /\b(\d{4})\b/,
    ];
    for (const pattern of singleYearPatterns) {
      const m = pattern.exec(text);
      if (m) {
        const year = parseInt(m[1]);
        if (year >= 1800 && year <= 2100) {
          fromDate = new Date(`${year}-01-01T00:00:00`);
          toDate = new Date(`${year}-12-31T23:59:59`);
          strip(m);
          break;
        }
      }
    }
  }

  // 4. Location: "in München" | "aus Berlin" | "bei Hamburg" | "in der Schweiz"
  const locationRx = /\b(?:in\s+(?:der\s+|den\s+|dem\s+)?|aus\s+(?:der\s+|den\s+|dem\s+)?|bei\s+|nahe\s+)([A-ZÄÖÜ][a-zäöüA-ZÄÖÜ\s]{1,30}?)(?=\s|,|$|\.)/;
  const lm = locationRx.exec(text);
  if (lm) {
    location = lm[1].trim();
    strip(lm);
  }

  // Strip leftover German stop words so CLIP gets clean semantic input
  const semanticQuery = text
    .replace(/\b(von|bis|und|im|in|aus|bei|der|die|das|dem|den|nahe|zwischen|jahr|monat|an|am)\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  return { semanticQuery, fromDate, toDate, location };
}

/** Public wrapper: converts internal Date fields to ISO strings for API serialization. */
export function parseNaturalQuery(raw: string): ParsedQuery {
  const internal = parseNaturalQueryInternal(raw);
  return {
    semanticQuery: internal.semanticQuery,
    fromDate: internal.fromDate?.toISOString(),
    toDate: internal.toDate?.toISOString(),
    location: internal.location,
  };
}

/**
 * Parse a query via the embedding service's spaCy + dateparser endpoint.
 * Returns null on any failure so the caller can fall back to the regex parser.
 */
async function parseNaturalQueryRemote(raw: string): Promise<ParsedQueryInternal | null> {
  try {
    const response = await fetch(`${EMBEDDING_SERVICE_URL}/parse/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: raw }),
      // The parser is fast (5-20 ms) but the model load on first call may
      // take a few seconds. 5 s is a safe upper bound; we fall back on timeout.
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const data = await response.json() as {
      semantic_query: string;
      location: string | null;
      from_date: string | null;
      to_date: string | null;
    };
    return {
      semanticQuery: data.semantic_query ?? "",
      location: data.location ?? undefined,
      fromDate: data.from_date ? new Date(data.from_date) : undefined,
      toDate: data.to_date ? new Date(data.to_date) : undefined,
    };
  } catch (err) {
    return null;
  }
}

// ---------- Combined Natural Language Search ----------

export interface NaturalSearchResult extends PhotoSearchResult {
  location_city?: string;
  location_country?: string;
}

/**
 * CLIP text search against the embedding service, with failures mapped to
 * API errors the UI can tell apart: `deadline_exceeded` (service slow or
 * still starting), `unavailable` (unreachable / 5xx gateway), `internal`
 * (anything else, incl. a rejected internal secret).
 */
async function fetchClipTextSearch(
  semanticQuery: string,
  k: number,
  threshold: number,
): Promise<Array<{ photo_id: string; score: number }>> {
  let resp: Response;
  try {
    resp = await fetchWithTimeout(`${EMBEDDING_SERVICE_URL}/search/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: semanticQuery.slice(0, EMBEDDING_TEXT_SEARCH_MAX_QUERY_LEN),
        k,
        threshold,
      }),
      timeoutMs: ML_RPC_QUICK_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof MlRpcTimeoutError) {
      throw APIError.deadlineExceeded("embedding service did not answer in time");
    }
    throw APIError.unavailable("embedding service is unreachable");
  }
  if (!resp.ok) {
    if (resp.status === 502 || resp.status === 503 || resp.status === 504) {
      throw APIError.unavailable(`embedding service not ready (${resp.status})`);
    }
    throw APIError.internal(`embedding service error (${resp.status})`);
  }
  const data = await resp.json() as { results: Array<{ photo_id: string; score: number }> };
  return data.results;
}

export async function searchPhotosNaturalLogic(
  userId: number,
  query: string,
  limit: number = 30,
  threshold: number = 0.18,
  hiddenMode: HiddenMode = "exclude",
): Promise<{ results: NaturalSearchResult[]; parsed: ParsedQuery }> {
  // The user's hidden photos stay out unless the caller asks for them, on
  // every path below: the CLIP hits come back without any curation filter.
  const hiddenCond = hiddenMode === "include"
    ? sql`TRUE`
    : hiddenMode === "only"
      ? sql`${photoCuration.status} = 'hidden'`
      : sql`COALESCE(${photoCuration.status}, 'visible') <> 'hidden'`;
  // Prefer the spaCy-based parser running in the embedding service – it
  // understands relative dates ("letzten Sommer", "vor 2 Jahren"), case-
  // insensitive locations, and produces fewer false positives. Falls back to
  // the in-process regex parser whenever the service is unreachable, so the
  // search still works in degraded mode.
  const parsed = (await parseNaturalQueryRemote(query)) ?? parseNaturalQueryInternal(query);
  const parsedPublic: ParsedQuery = {
    semanticQuery: parsed.semanticQuery,
    fromDate: parsed.fromDate?.toISOString(),
    toDate: parsed.toDate?.toISOString(),
    location: parsed.location,
  };

  // DB conditions for date + location structural filters
  const dbConditions: ReturnType<typeof and>[] = [
    eq(photos.user_id, userId),
    hiddenCond,
  ];
  if (parsed.fromDate) {
    dbConditions.push(sql`COALESCE(${photos.taken_at}, ${photos.created_at}) >= ${parsed.fromDate.toISOString()}`);
  }
  if (parsed.toDate) {
    dbConditions.push(sql`COALESCE(${photos.taken_at}, ${photos.created_at}) <= ${parsed.toDate.toISOString()}`);
  }
  if (parsed.location) {
    dbConditions.push(
      or(
        ilike(photos.location_city, `%${parsed.location}%`),
        ilike(photos.location_country, `%${parsed.location}%`),
        ilike(photos.location_name, `%${parsed.location}%`),
      )
    );
  }

  const hasStructuredFilter = !!(parsed.fromDate || parsed.location);
  const hasSemanticQuery = parsed.semanticQuery.length > 0;

  // Text token search: every whitespace-separated token of the semantic query
  // must appear (case-insensitive substring) in at least one of: description,
  // IPTC keywords, location fields, assigned person name, comment body, or
  // POI name. This covers the expanded search scope from issue #78.
  const descriptionTokens = parsed.semanticQuery
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2);
  const buildTextMatchConditions = () => {
    const base: any[] = [
      eq(photos.user_id, userId),
      hiddenCond,
    ];
    for (const tok of descriptionTokens) {
      const pattern = `%${tok}%`;
      base.push(
        or(
          ilike(photos.description, pattern),
          sql`EXISTS (SELECT 1 FROM unnest(${photos.keywords}) AS k WHERE k ILIKE ${pattern})`,
          ilike(photos.location_city, pattern),
          ilike(photos.location_country, pattern),
          ilike(photos.location_name, pattern),
          sql`EXISTS (
            SELECT 1 FROM ${faces} f
            JOIN ${userFaceAssignments} ufa ON ufa.face_id = f.id AND ufa.user_id = ${userId}
            JOIN ${persons} p ON p.id = ufa.person_id
            WHERE f.photo_id = ${photos.id} AND ufa.ignored = false AND p.name ILIKE ${pattern}
          )`,
          sql`EXISTS (
            SELECT 1 FROM ${photoComments} pc WHERE pc.photo_id = ${photos.id} AND pc.body ILIKE ${pattern}
          )`,
          sql`EXISTS (
            SELECT 1 FROM ${photoPoiMatches} ppm
            WHERE ppm.photo_id = ${photos.id} AND (ppm.name ILIKE ${pattern} OR ppm.name_de ILIKE ${pattern})
          )`,
          // Text recognised inside the photo — a whiteboard, a sign, a menu (#1029).
          ocrTextMatches(pattern),
        )
      );
    }
    if (parsed.fromDate) {
      base.push(sql`COALESCE(${photos.taken_at}, ${photos.created_at}) >= ${parsed.fromDate.toISOString()}`);
    }
    if (parsed.toDate) {
      base.push(sql`COALESCE(${photos.taken_at}, ${photos.created_at}) <= ${parsed.toDate.toISOString()}`);
    }
    if (parsed.location) {
      base.push(
        or(
          ilike(photos.location_city, `%${parsed.location}%`),
          ilike(photos.location_country, `%${parsed.location}%`),
          ilike(photos.location_name, `%${parsed.location}%`),
        )
      );
    }
    return base;
  };
  const fetchTextMatchIds = async (): Promise<number[]> => {
    if (descriptionTokens.length === 0) return [];
    const rows = await dbAll<{ id: number }>(
      db.select({ id: photos.id })
        .from(photos)
        .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
        .where(and(...buildTextMatchConditions()))
        .orderBy(sql`${photoDateOrder} DESC`)
        .limit(limit)
    );
    return rows.map(r => r.id);
  };

  const selectFields = {
    id: photos.id, filename: photos.filename, taken_at: photos.taken_at,
    created_at: photos.created_at, location_city: photos.location_city,
    location_country: photos.location_country,
  };

  type PhotoRow = {
    id: number; filename: string; taken_at: string | null; created_at: string | null;
    location_city: string | null; location_country: string | null;
  };

  const toResult = (p: PhotoRow, score: number): NaturalSearchResult => ({
    photoId: p.id, score, filename: p.filename,
    taken_at: p.taken_at ?? undefined, created_at: p.created_at ?? "",
    location_city: p.location_city ?? undefined, location_country: p.location_country ?? undefined,
  });

  // Case A: no semantic part → pure DB filter (date/location only)
  if (!hasSemanticQuery) {
    const rows = await dbAll<PhotoRow>(
      db.select(selectFields)
        .from(photos)
        .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
        .where(and(...dbConditions))
        .orderBy(photoDateOrder)
        .limit(limit)
    );
    return { parsed: parsedPublic, results: rows.map(r => toResult(r, 1.0)) };
  }

  // Case B: semantic only, no structural filters → CLIP ∪ description matches
  if (!hasStructuredFilter) {
    const [clipResults, descIds] = await Promise.all([
      fetchClipTextSearch(parsed.semanticQuery, Math.min(limit, EMBEDDING_TEXT_SEARCH_MAX_K), threshold),
      fetchTextMatchIds(),
    ]);
    const clipScores = new Map<number, number>();
    for (const r of clipResults) {
      const id = parseInt(r.photo_id, 10);
      if (!isNaN(id)) clipScores.set(id, r.score);
    }
    // Description matches get a score of 1.0 (explicit text match wins over
    // CLIP similarity); CLIP-only hits keep their cosine score.
    const merged = new Map<number, number>(clipScores);
    for (const id of descIds) merged.set(id, 1.0);
    if (merged.size === 0) return { results: [], parsed: parsedPublic };

    const ids = [...merged.keys()];
    const rows = await dbAll<PhotoRow>(
      db.select(selectFields).from(photos)
        .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
        .where(and(eq(photos.user_id, userId), inArray(photos.id, ids), hiddenCond))
    );
    const ordered = rows
      .map(r => toResult(r, merged.get(r.id) ?? 0))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    return { parsed: parsedPublic, results: ordered };
  }

  // Case C: semantic + structural → (CLIP ∩ structural) ∪ description matches
  // Pre-fetch candidate IDs matching date + location constraints
  const candidateRows = await dbAll<{ id: number }>(
    db.select({ id: photos.id })
      .from(photos)
      .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
      .where(and(...dbConditions))
  );
  const candidateSet = new Set(candidateRows.map(r => r.id));
  if (candidateSet.size === 0) return { results: [], parsed: parsedPublic };

  // Request enlarged k so intersection still yields enough results.
  // Must stay within the embedding service's TextSearchRequest.k upper bound
  // (1000) — exceeding it would produce a 422 Unprocessable Entity.
  const clipK = Math.min(candidateSet.size, limit * 5, EMBEDDING_TEXT_SEARCH_MAX_K);
  const [clipResults, descIds] = await Promise.all([
    fetchClipTextSearch(parsed.semanticQuery, clipK, threshold),
    // fetchTextMatchIds already applies the same structural filter,
    // so we don't need to intersect manually.
    fetchTextMatchIds(),
  ]);

  // Score map: CLIP hits inside the structural candidate set + description matches.
  const merged = new Map<number, number>();
  for (const r of clipResults) {
    const id = parseInt(r.photo_id, 10);
    if (!isNaN(id) && candidateSet.has(id)) merged.set(id, r.score);
  }
  for (const id of descIds) merged.set(id, 1.0);
  if (merged.size === 0) return { results: [], parsed: parsedPublic };

  const ids = [...merged.keys()];
  const rows = await dbAll<PhotoRow>(
    db.select(selectFields).from(photos)
      .leftJoin(photoCuration, and(eq(photoCuration.photo_id, photos.id), eq(photoCuration.user_id, userId)))
      .where(and(eq(photos.user_id, userId), inArray(photos.id, ids), hiddenCond))
  );
  const ordered = rows
    .map(r => toResult(r, merged.get(r.id) ?? 0))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return { parsed: parsedPublic, results: ordered };
}

// ========================================================================
// Photo Purge (destructive — requires photos.purge permission)
// ========================================================================

export interface PurgeFilesResult {
  deleted: boolean;
  uploadsRemoved: number;
  thumbnailsRemoved: number;
  failures: number;
}

export interface PurgeEmbeddingServiceResult {
  called: boolean;
  ok: boolean;
  deleted: number;
  error: string;
}

export interface PurgeResult {
  success: boolean;
  /** Rows removed from each affected table. Order reflects FK dependencies. */
  dbCounts: Record<string, number>;
  /** When `deleteFiles` is true: number of removed files / failed removals. */
  files: PurgeFilesResult;
  /** Result of the embedding-service `/photos` DELETE. */
  embeddingService: PurgeEmbeddingServiceResult;
}

/**
 * Recursively remove every entry inside `dir` but keep `dir` itself.
 * Returns a tuple of (removedCount, failedCount). Swallows per-entry errors
 * so a single failure doesn't abort the purge.
 */
async function emptyDirectory(dir: string): Promise<{ removed: number; failed: number }> {
  let removed = 0;
  let failed = 0;
  let entries: string[] = [];
  try {
    entries = await fs.promises.readdir(dir);
  } catch {
    return { removed: 0, failed: 0 };
  }
  for (const entry of entries) {
    const full = path.join(dir, entry);
    try {
      const stat = await fs.promises.lstat(full);
      if (stat.isDirectory()) {
        await fs.promises.rm(full, { recursive: true, force: true });
      } else {
        await fs.promises.unlink(full);
      }
      removed++;
    } catch (err) {
      console.error(`[purge] Failed to remove ${full}:`, err);
      failed++;
    }
  }
  return { removed, failed };
}

/**
 * Purge ALL photo-related data for the whole installation.
 *
 * Tables cleared (in FK-safe order):
 *   photo_scan_queue → user_face_assignments → faces
 *   → photo_group_members → photo_groups
 *   → album_photos → album_shares → album_public_links → album_user_settings
 *   → albums → persons → photo_curation → photos
 *
 * User accounts, roles, permissions and other non-photo data are preserved.
 *
 * When `deleteFiles` is true, every file inside UPLOAD_DIR and THUMBNAIL_DIR
 * is removed as well (the directories themselves stay so subsequent uploads
 * keep working). The embedding service's vector store is cleared in both
 * modes — it's worthless once the photos table is empty.
 */
export async function purgeAllPhotosLogic(deleteFiles: boolean): Promise<PurgeResult> {
  const dbCounts: Record<string, number> = {};
  const runDelete = async (label: string, q: Promise<{ changes: number }>): Promise<void> => {
    const res = await q;
    dbCounts[label] = res?.changes ?? 0;
  };

  // FK-safe deletion order. Child tables first, then parents.
  await runDelete("photo_scan_queue", dbExec(db.delete(photoScanQueue)));
  await runDelete("user_face_assignments", dbExec(db.delete(userFaceAssignments)));
  await runDelete("faces", dbExec(db.delete(faces)));

  await runDelete("photo_group_members", dbExec(db.delete(photoGroupMembers)));
  await runDelete("photo_groups", dbExec(db.delete(photoGroups)));

  await runDelete("album_photos", dbExec(db.delete(albumPhotos)));
  await runDelete("album_shares", dbExec(db.delete(albumShares)));
  await runDelete("album_public_links", dbExec(db.delete(albumPublicLinks)));
  await runDelete("album_user_settings", dbExec(db.delete(albumUserSettings)));
  await runDelete("albums", dbExec(db.delete(albums)));

  await runDelete("persons", dbExec(db.delete(persons)));
  await runDelete("photo_curation", dbExec(db.delete(photoCuration)));
  await runDelete("photos", dbExec(db.delete(photos)));

  // Clear the embedding-service vector store so stale embeddings don't
  // outlive the photos they describe.
  const embeddingService: PurgeEmbeddingServiceResult = {
    called: true,
    ok: false,
    deleted: 0,
    error: "",
  };
  try {
    const resp = await fetchWithTimeout(`${EMBEDDING_SERVICE_URL}/photos`, { method: "DELETE" });
    if (resp.ok) {
      const body = (await resp.json().catch(() => ({}))) as { deleted?: number };
      embeddingService.ok = true;
      embeddingService.deleted = body?.deleted ?? 0;
    } else {
      embeddingService.error = `HTTP ${resp.status}`;
    }
  } catch (err: any) {
    embeddingService.error = err?.message || String(err);
  }

  // Reset internal AI-user cache so the next lookup refreshes its state.
  _aiUserId = undefined;

  // Optionally wipe files.
  const files: PurgeResult["files"] = {
    deleted: deleteFiles,
    uploadsRemoved: 0,
    thumbnailsRemoved: 0,
    failures: 0,
  };
  if (deleteFiles) {
    const uploads = await emptyDirectory(UPLOAD_DIR);
    const thumbs = await emptyDirectory(THUMBNAIL_DIR);
    files.uploadsRemoved = uploads.removed;
    files.thumbnailsRemoved = thumbs.removed;
    files.failures = uploads.failed + thumbs.failed;

    // Recreate the temp-staging subdir that uploads rely on.
    if (!fs.existsSync(UPLOAD_TMP_DIR)) {
      fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
    }
  }

  return { success: true, dbCounts, files, embeddingService };
}

/**
 * Users who uploaded at least one photo the caller can see — the options
 * of the gallery's uploader filter. Listing every account that owns a
 * photo would tell a viewer who else uses the module, which is nothing a
 * list of their own and shared photos says.
 */
export async function listPhotoUploadersLogic(userId: number): Promise<{ uploaders: { id: number; name: string }[] }> {
  const rows = await dbAll<{ id: number; name: string }>(
    db.selectDistinctOn([users.id], { id: users.id, name: users.name })
      .from(photos)
      .innerJoin(users, eq(photos.user_id, users.id))
      .where(accessiblePhotoCondition(userId))
      .orderBy(users.id)
  );
  return { uploaders: rows };
}
