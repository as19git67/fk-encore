import fs from "fs";
import path from "path";
import crypto from "crypto";
import { api, APIError } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { requirePermission } from "../user/auth-handler";
import { writeMaintenanceResponseIfActive } from "../backup/maintenance";
import * as service from "./photo.service";
import * as adoption from "./group-review-adoption.service";
import * as orientationVariants from "./orientation-variants";
import { writeCacheFileAtomically } from "./cache-file";
import { UPLOAD_DIR, THUMBNAIL_DIR, thumbnailShardPath } from "./photo.service";
import { PHOTO_LIBRARIES_ROOT } from "./libraries.service";
import { assertPhotoAccess, coViewerIds, denyPhotoFileRequest, viewerMayReadPhotoId } from "./photo-file-access";
import { getPhotoOcrLogic, type PhotoOcrResult } from "./photo-ocr.service";
import * as spotlight from "./photo-spotlight.service";
import type { SpotlightIdsResponse, SpotlightIndexResponse } from "./photo-spotlight.service";
import {
  setKnownFaceLinkVisibilityLogic,
  setPhotoLinkVisibilityLogic,
  LinkVisibilityAccessError,
} from "./link-visibility.service";
import { eq } from "drizzle-orm";
import db from "../db/database";
import { dbFirst } from "../db/adapter";
import { photos as photosTable } from "../db/schema";
import type {
  Album,
  AlbumWithPhotos,
  AlbumPhotoWithMeta,
  AlbumUserSettings,
  UpdateAlbumUserSettingsRequest,
  CreateAlbumRequest,
  UpdateAlbumRequest,
  AddPhotoToAlbumRequest,
  BatchAlbumPhotosRequest,
  ListPhotoAlbumsResponse,
  ShareAlbumRequest,
  GetAlbumSharesResponse,
  GetAlbumShareableUsersResponse,
  RemoveAlbumShareRequest,
  ListAlbumsResponse,
  ListPhotosResponse,
  PhotoDetailsBatchResponse,
  DeleteResponse,
  Person,
  Face,
  ListPersonsResponse,
  PersonDetails,
  MergePersonsRequest,
  AssignFaceRequest,
  CurationStatus,
  UpdateCurationRequest,
  PhotoWithCuration,
  AlbumPublicLink,
  PublicAlbumResponse,
  PhotoLocationsResponse,
  UpdatePhotoLinkVisibilityRequest,
  UpdatePhotoLinkVisibilityResponse,
  SetKnownFaceLinkVisibilityRequest,
  SetKnownFaceLinkVisibilityResponse,
  OrientationVariantsMode,
} from "../db/types";
import { Query } from "encore.dev/api";
import { parsePhotoFilterQuery, type PhotoFilterQuery } from "./photo.filters";
import { resolveLocationFilter } from "./place-filter";

type PhotoFilterQueryParams = {
  showHidden?: Query<boolean>;
  hiddenMode?: Query<string>;
  favorite?: Query<boolean>;
  albumHighlight?: Query<boolean>;
  groupHighlight?: Query<boolean>;
  inGroup?: Query<boolean>;
  othersFavorited?: Query<boolean>;
  othersHidden?: Query<boolean>;
  qualityMin?: Query<number>;
  qualityMax?: Query<number>;
  aestheticMin?: Query<number>;
  aestheticMax?: Query<number>;
  notInAnyAlbum?: Query<boolean>;
  albumIds?: Query<string>;
  albumMode?: Query<string>;
  personIds?: Query<string>;
  personMode?: Query<string>;
  /** With personIds: any (default) or all of them on the same photo. */
  personMatch?: Query<string>;
  /** Comma-separated person ids none of which is on the photo. */
  withoutPersonIds?: Query<string>;
  mediaTypes?: Query<string>;
  hasGps?: Query<boolean>;
  hasFaces?: Query<boolean>;
  hasAssignedPerson?: Query<boolean>;
  dateFrom?: Query<string>;
  dateTo?: Query<string>;
  importedDaysAgo?: Query<number>;
  sizeMin?: Query<number>;
  sizeMax?: Query<number>;
  nearLat?: Query<number>;
  nearLon?: Query<number>;
  nearRadiusKm?: Query<number>;
  showAiHidden?: Query<boolean>;
  aiHiddenMode?: Query<string>;
  /** Orientation variants: all | portrait | landscape (photo.filters.ts). */
  variantMode?: Query<string>;
  /** A place by name (city, country, reverse-geocoded place), substring. */
  locationText?: Query<string>;
  /** With (true) or without (false) a description. */
  hasDescription?: Query<boolean>;
  /** Substring of description, keyword, file name or recognised text. */
  text?: Query<string>;
  /** Substring of a keyword. */
  keyword?: Query<string>;
  /** Substring of a sight recognised at the photo. */
  sight?: Query<string>;
  /** portrait | landscape | square. */
  orientation?: Query<string>;
  /** Order of the rows: desc (default, newest or highest first) or asc. */
  sortDir?: Query<string>;
  /**
   * `date` (default) or a metric: `quality`, `aesthetics`, `favorites` (of
   * every user), `comments`, `face` (how well the persons of `personIds`
   * show), `size`. A metric fills `rank_value` on every row; the date order
   * breaks ties.
   */
  sortBy?: Query<string>;
  /** Maximum number of rows to return. Omit for "all". */
  limit?: Query<number>;
  /** Number of rows to skip before returning `limit` rows. */
  offset?: Query<number>;
};

function toFilterQuery(p: PhotoFilterQueryParams): PhotoFilterQuery {
  return {
    showHidden: p.showHidden,
    hiddenMode: p.hiddenMode,
    favorite: p.favorite,
    albumHighlight: p.albumHighlight,
    groupHighlight: p.groupHighlight,
    inGroup: p.inGroup,
    othersFavorited: p.othersFavorited,
    othersHidden: p.othersHidden,
    qualityMin: p.qualityMin,
    qualityMax: p.qualityMax,
    aestheticMin: p.aestheticMin,
    aestheticMax: p.aestheticMax,
    notInAnyAlbum: p.notInAnyAlbum,
    albumIds: p.albumIds,
    albumMode: p.albumMode,
    personIds: p.personIds,
    personMode: p.personMode,
    personMatch: p.personMatch,
    withoutPersonIds: p.withoutPersonIds,
    mediaTypes: p.mediaTypes,
    hasGps: p.hasGps,
    hasFaces: p.hasFaces,
    hasAssignedPerson: p.hasAssignedPerson,
    dateFrom: p.dateFrom,
    dateTo: p.dateTo,
    importedDaysAgo: p.importedDaysAgo,
    sizeMin: p.sizeMin,
    sizeMax: p.sizeMax,
    nearLat: p.nearLat,
    nearLon: p.nearLon,
    nearRadiusKm: p.nearRadiusKm,
    showAiHidden: p.showAiHidden,
    aiHiddenMode: p.aiHiddenMode,
    variantMode: p.variantMode,
    locationText: p.locationText,
    hasDescription: p.hasDescription,
    text: p.text,
    keyword: p.keyword,
    sight: p.sight,
    orientation: p.orientation,
  };
}

// Helper to get userId as number
function getUserId(): number {
  const authData = getAuthData();
  if (!authData) throw APIError.unauthenticated("Unauthorized");
  return parseInt(authData.userID);
}

// Check module permission
function checkModule() {
  const authData = getAuthData();
  if (!authData) throw APIError.unauthenticated("Unauthorized");
  requirePermission(authData, "module.photos");
}

/**
 * Authorization gate for the raw photo-rendering endpoints. Raw handlers
 * get no automatic error mapping, so instead of throwing we write the
 * status ourselves and report whether the caller may proceed.
 *
 * Returns true when the caller holds the photos module and `photos.view`;
 * otherwise writes 401/403 and returns false.
 */
function writeAuthorizedPhotoViewerOrRespond(res: {
  statusCode: number;
  end: (chunk?: string) => void;
}): number | null {
  const authData = getAuthData();
  if (!authData) {
    res.statusCode = 401;
    res.end("Unauthorized");
    return null;
  }
  try {
    requirePermission(authData, "module.photos");
    requirePermission(authData, "photos.view");
  } catch {
    res.statusCode = 403;
    res.end("Forbidden");
    return null;
  }
  const userId = parseInt(authData.userID, 10);
  if (!Number.isFinite(userId)) {
    res.statusCode = 401;
    res.end("Unauthorized");
    return null;
  }
  return userId;
}

/**
 * Raw-endpoint counterpart of the per-photo scope every metadata endpoint
 * applies: the caller may only have a photo rendered that is their own or
 * sits in an album they own or that is shared with them. A photo outside
 * that scope is answered exactly like one that does not exist, so the
 * sequential ids give nothing away. Returns true when the handler may go on.
 */
async function writeAccessiblePhotoOrRespond(
  res: { statusCode: number; end: (chunk?: string) => void },
  userId: number,
  photoId: number,
): Promise<boolean> {
  if (await viewerMayReadPhotoId(userId, photoId)) return true;
  res.statusCode = 404;
  res.end("Photo not found");
  return false;
}

/**
 * Upload a photo.
 * Expects the raw image data in the request body.
 * Filename should be provided in X-File-Name header.
 */
export const uploadPhoto = api.raw(
  { expose: true, method: "POST", path: "/photos", auth: true, bodyLimit: null },
  async (req, res) => {
    if (writeMaintenanceResponseIfActive(res)) return;
    try {
      checkModule();
    } catch (err: any) {
      res.statusCode = 403;
      res.end(JSON.stringify({ error: "Forbidden" }));
      return;
    }

    const userId = getUserId();
    const authData = getAuthData()!;
    try {
      requirePermission(authData, "photos.upload");
    } catch (err: any) {
      res.statusCode = 403;
      res.end(JSON.stringify({ error: "Missing permission: photos.upload" }));
      return;
    }

    // Parse the X-* upload contract via the shared, unit-tested parser so the
    // production path and the test path are the exact same code.
    const { fileName, mimeType, isFavorite, clientCapturedAt, sync, dateTaken } =
      service.parseUploadHeaders(req.headers);

    // A pure metadata edit (pixels unchanged) is NOT handled here: the client
    // detects it locally and calls the body-less POST /photos/sync/metadata
    // instead. POST /photos therefore always reads the full body — answering
    // before the body is consumed broke through Cloudflare (early response to
    // an in-flight upload surfaced as 502). This endpoint only ever creates a
    // new photo or replaces an existing one's content (an in-app edit).
    try {
      const { photo, replaced } = await service.uploadPhotoStream(userId, req, fileName, mimeType, isFavorite, clientCapturedAt, sync, dateTaken);

      // `replaced` → a device_asset_id match updated an existing photo's file
      // in place (an in-app edit); otherwise a new photo was created.
      res.statusCode = replaced ? 200 : 201;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(replaced ? { updated: true, photoId: photo.id } : photo));
    } catch (err: any) {
      if (err instanceof service.PhotoAlreadyExistsError || err?.message === "PHOTO_ALREADY_EXISTS") {
        res.statusCode = 409;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({
          error: "Duplicate photo",
          message: "Foto wurde bereits hochgeladen.",
          // Returned so the client can still operate on the existing record
          // (e.g. add to a target album when the upload was meant to do both).
          photoId: err instanceof service.PhotoAlreadyExistsError ? err.existingPhotoId : undefined,
        }));
        return;
      }
      if (err.message === "UNSUPPORTED_FILE_TYPE") {
        res.statusCode = 415;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Unsupported file type", message: "Dateiformat wird nicht unterstützt." }));
        return;
      }
      console.error("Upload error:", err);
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: err.message || "Internal Server Error", message: err.message || "Interner Server-Fehler" }));
    }
  }
);

/**
 * Check whether a photo with the given SHA-256 hash already exists for the
 * current user. Used by the client to avoid uploading duplicates and save
 * bandwidth (especially on mobile data connections).
 */
export const checkPhotoHash = api(
  { expose: true, method: "GET", path: "/photos/check-hash/:hash", auth: true },
  async ({ hash }: { hash: string }): Promise<{ exists: boolean; photoId?: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.upload");

    const normalized = (hash ?? "").trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(normalized)) {
      throw APIError.invalidArgument("hash must be a SHA-256 hex string (64 chars)");
    }

    return await service.checkPhotoHashLogic(userId, normalized);
  }
);

/**
 * Batch existence check for full-file SHA-256 hashes (issue #432). The iOS
 * sync sends the full-file hash of every photo in the device library in a few
 * batched calls and uploads only the ones the server reports as missing —
 * replacing thousands of individual /photos/check-hash round-trips.
 *
 * `matches` pairs each known hash with its photo id so the client can add an
 * already-existing photo to its target album without re-uploading the bytes.
 * Older clients that only read `existing` are unaffected.
 */
export const checkPhotoHashes = api(
  { expose: true, method: "POST", path: "/photos/sync/check", auth: true },
  async ({ hashes }: { hashes: string[] }): Promise<{
    existing: string[];
    matches: { hash: string; photoId: number }[];
  }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.upload");

    if (hashes.length > 5000) {
      throw APIError.invalidArgument("at most 5000 hashes per request");
    }
    return await service.checkPhotoFullHashesLogic(userId, hashes);
  }
);

/**
 * Body-less metadata sync (issue #432). The iOS client calls this when a
 * photo's caption, favourite flag, or date changed but the pixel data is
 * identical — avoids re-uploading the full image. Returns the matched photo
 * id or 404 when the server doesn't recognise the photo.
 */
export const syncPhotoMetadata = api(
  { expose: true, method: "POST", path: "/photos/sync/metadata", auth: true },
  async (req: {
    imageDataHash: string;
    deviceAssetId: string;
    fullHash: string;
    description: string;
    isFavorite: boolean;
    capturedAt: string;
  }): Promise<{ updated: boolean; photoId: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.upload");

    const result = await service.tryMetadataOnlySync(userId, {
      imageDataHash: req.imageDataHash || undefined,
      deviceAssetId: req.deviceAssetId || undefined,
      fullHash: req.fullHash || undefined,
      description: req.description,
      isFavorite: req.isFavorite,
      capturedAt: req.capturedAt || undefined,
    });

    if (!result) {
      throw APIError.notFound("No matching photo found for metadata sync");
    }

    return { updated: true, photoId: result.photoId };
  }
);

/**
 * List all photos owned by the user.
 */
export const listPhotos = api(
  { expose: true, method: "GET", path: "/photos", auth: true },
  async (params: PhotoFilterQueryParams): Promise<ListPhotosResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");

    const filter = await resolveLocationFilter(userId, parsePhotoFilterQuery(toFilterQuery(params)));
    // `limit` and `offset` were declared but never forwarded: every call
    // returned the whole library. The same cap as the gallery index.
    const MAX_LIMIT = 5000;
    const limit = typeof params.limit === "number" && params.limit > 0 ? Math.min(params.limit, MAX_LIMIT) : undefined;
    const offset = typeof params.offset === "number" && params.offset > 0 ? params.offset : undefined;
    return await service.listPhotosLogic(userId, filter, {
      order: params.sortDir === "asc" ? "asc" : "desc",
      sortBy: service.parsePhotoSortField(params.sortBy),
      // The face metric rates the persons the list is filtered by.
      facePersonIds: filter.personIds,
      limit,
      offset,
    });
  }
);

/**
 * Lightweight gallery index. Returns only the columns needed to render the
 * photo grid (id, filename, dates, curation_status, auto_crop). The frontend
 * then progressively loads the full details via /photos/details.
 *
 * Substantially faster than /photos for large libraries because the JSON
 * payload per row is reduced from ~20 columns to ~10 small columns and
 * the SQL query no longer materializes the heavy JSONB columns
 * (ai_quality_details, location_*, description, hash, GPS).
 *
 * Implemented as a raw endpoint so it can emit an ETag and short-circuit
 * with 304 Not Modified when the client's cached copy is still current.
 * The ETag is derived from a cheap user-scoped fingerprint:
 *   md5(userId | MAX(photos.updated_at) | COUNT(photos) | albumsFp | serializedFilter)
 * where albumsFp additionally covers album membership and member-photo
 * changes in albums the user owns or is shared into (see
 * getPhotoIndexFingerprint) — the iOS download sync relies on the ETag
 * flipping when a photo is added to or removed from a synced album.
 * MAX and COUNT over the user's photos are served by the
 * (user_id, updated_at DESC) index added in migration 0034, so the
 * fingerprint query runs in single-digit ms even on large libraries. When the fingerprint and filter match the
 * value the client supplied via If-None-Match we skip the full SELECT and
 * JSON serialization entirely.
 */
function parsePhotoIndexQuery(url: URL): PhotoFilterQueryParams {
  const sp = url.searchParams;
  const readBool = (k: string): boolean | undefined => {
    const v = sp.get(k);
    if (v === null) return undefined;
    return v === "true" || v === "1";
  };
  const readNum = (k: string): number | undefined => {
    const v = sp.get(k);
    if (v === null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const readStr = (k: string): string | undefined => sp.get(k) ?? undefined;
  return {
    showHidden: readBool("showHidden"),
    hiddenMode: readStr("hiddenMode"),
    favorite: readBool("favorite"),
    albumHighlight: readBool("albumHighlight"),
    groupHighlight: readBool("groupHighlight"),
    inGroup: readBool("inGroup"),
    othersFavorited: readBool("othersFavorited"),
    othersHidden: readBool("othersHidden"),
    qualityMin: readNum("qualityMin"),
    qualityMax: readNum("qualityMax"),
    aestheticMin: readNum("aestheticMin"),
    aestheticMax: readNum("aestheticMax"),
    notInAnyAlbum: readBool("notInAnyAlbum"),
    albumIds: readStr("albumIds"),
    albumMode: readStr("albumMode"),
    personIds: readStr("personIds"),
    personMode: readStr("personMode"),
    personMatch: readStr("personMatch"),
    withoutPersonIds: readStr("withoutPersonIds"),
    mediaTypes: readStr("mediaTypes"),
    hasGps: readBool("hasGps"),
    hasFaces: readBool("hasFaces"),
    hasAssignedPerson: readBool("hasAssignedPerson"),
    dateFrom: readStr("dateFrom"),
    dateTo: readStr("dateTo"),
    importedDaysAgo: readNum("importedDaysAgo"),
    sizeMin: readNum("sizeMin"),
    sizeMax: readNum("sizeMax"),
    nearLat: readNum("nearLat"),
    nearLon: readNum("nearLon"),
    nearRadiusKm: readNum("nearRadiusKm"),
    showAiHidden: readBool("showAiHidden"),
    aiHiddenMode: readStr("aiHiddenMode"),
    variantMode: readStr("variantMode"),
    limit: readNum("limit"),
    offset: readNum("offset"),
  };
}

/**
 * Canonical serialization of the filter + pagination pair used both for
 * ETag hashing and for cache-key logging. Keys are sorted so that URLs
 * with the same effective filter but different parameter order produce
 * identical ETags.
 */
function serializePhotoIndexKey(params: PhotoFilterQueryParams): string {
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    entries.push([k, String(v)]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.map(([k, v]) => `${k}=${v}`).join("&");
}

export const listPhotoIndex = api.raw(
  { expose: true, method: "GET", path: "/photos/index", auth: true },
  async (req, res) => {
    if (writeMaintenanceResponseIfActive(res)) return;
    try {
      checkModule();
    } catch (err: any) {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ code: "permission_denied", message: "Forbidden" }));
      return;
    }

    const userId = getUserId();
    const authData = getAuthData()!;
    try {
      requirePermission(authData, "photos.view");
    } catch {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ code: "permission_denied", message: "Missing permission: photos.view" }));
      return;
    }

    const url = new URL(req.url || "", `http://${req.headers.host ?? "localhost"}`);
    const params = parsePhotoIndexQuery(url);
    const filter = parsePhotoFilterQuery(toFilterQuery(params));

    // Same cap as before: 5000 rows per page.
    const MAX_LIMIT = 5000;
    const limit = typeof params.limit === "number" && params.limit > 0
      ? Math.min(params.limit, MAX_LIMIT)
      : undefined;
    const offset = typeof params.offset === "number" && params.offset > 0
      ? params.offset
      : 0;

    const normalizedKey = serializePhotoIndexKey({
      ...params,
      limit,
      offset: offset || undefined,
    });

    // Fingerprint query – cheap aggregated SELECT on the photos table.
    // Runs on every request but is served by an index.
    const fp = await service.getPhotoIndexFingerprint(userId);
    const etag = service.photoIndexEtag(userId, fp, normalizedKey);

    // Per-user data must not be cached by shared proxies. `private` +
    // `no-cache` tells the browser it MAY store the response but MUST
    // revalidate with If-None-Match on every subsequent fetch, which is
    // exactly what the ETag flow relies on.
    res.setHeader("Cache-Control", "private, no-cache");
    res.setHeader("ETag", etag);
    // Authorization varies the response, so proxies that ignore
    // Cache-Control must at least key on the auth header.
    res.setHeader("Vary", "Authorization");

    const ifNoneMatch = req.headers["if-none-match"];
    if (typeof ifNoneMatch === "string" && ifNoneMatch === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }

    const payload = await service.listPhotoIndexLogic(userId, filter, { limit, offset });
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.statusCode = 200;
    res.end(JSON.stringify(payload));
  },
);

/**
 * Batch fetch full photo details for a set of IDs (comma-separated query
 * parameter). Used to progressively hydrate the lightweight /photos/index
 * response with the heavy fields (location, GPS, ai_quality_*, description).
 */
export const getPhotoDetailsBatch = api(
  { expose: true, method: "GET", path: "/photos/details", auth: true },
  async ({ ids }: { ids: Query<string> }): Promise<PhotoDetailsBatchResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");

    const parsedIds = (ids ?? "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n) && n > 0);

    return await service.getPhotoDetailsBatchLogic(userId, parsedIds);
  }
);

/**
 * Delete a photo.
 */
export const deletePhoto = api(
  { expose: true, method: "DELETE", path: "/photos/:id", auth: true },
  async ({ id }: { id: number }): Promise<DeleteResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.delete");

    return await service.deletePhotoLogic(userId, id);
  }
);

/**
 * Permanently delete a photo (file + DB record).
 */
export const hardDeletePhoto = api(
  { expose: true, method: "DELETE", path: "/photos/:id/hard", auth: true },
  async ({ id }: { id: number }): Promise<DeleteResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    // Ownership is enforced in hardDeletePhotoLogic (the row is matched by
    // user_id), so deleting one's own photo needs only `photos.delete`, not
    // the admin `data.manage` permission.
    requirePermission(authData, "photos.delete");
    return await service.hardDeletePhotoLogic(userId, id);
  }
);

/**
 * Permanently delete multiple photos. Skips photos the caller does not own
 * and photos imported via library link (external_path set). Returns the IDs
 * that were deleted and the IDs that were skipped with the reason.
 */
export const batchDeletePhotos = api(
  { expose: true, method: "POST", path: "/photos/batch-delete", auth: true },
  async ({ photoIds }: { photoIds: number[] }): Promise<service.BatchDeleteResult> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    // `photos.delete` (not `data.manage`): the batch logic only ever removes
    // photos owned by the caller (others are skipped with reason 'not_owner'),
    // so deleting one's own photos must not require the admin data-management
    // permission. A "Photo User" role has photos.delete but not data.manage.
    requirePermission(authData, "photos.delete");
    return await service.batchDeletePhotosLogic(userId, photoIds);
  }
);

/**
 * Permanently delete caller-owned redundant copies from a group that is
 * revalidated as a high-confidence duplicate immediately before deletion.
 */
export const deleteDuplicatePhotoGroup = api(
  { expose: true, method: "POST", path: "/photos/groups/:id/delete-duplicates", auth: true },
  async ({ id }: { id: number }): Promise<service.DeleteDuplicateGroupResult> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.deleteDuplicateGroupLogic(userId, id);
  },
);

/**
 * Update curation status for a photo (visible/hidden/favorite).
 */
export const updatePhotoCuration = api(
  { expose: true, method: "PATCH", path: "/photos/:id/curation", auth: true },
  async ({ id, status }: UpdateCurationRequest): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    // Hiding/curation is a view-level action — require view permission, not delete.
    requirePermission(authData, "photos.view");
    try {
      return await service.updatePhotoCurationLogic(userId, id, status);
    } catch (err: any) {
      // Map service-layer unauthorized errors to a structured 403 API error
      if (err && (err.message === "Photo not found or unauthorized" || err.message === "Photo not found or unauthorized")) {
        throw APIError.permissionDenied('Nicht berechtigt, Foto-Ausblendung vorzunehmen');
      }
      throw err;
    }
  }
);

/**
 * Set how photos behave in anonymous public-link views: 'auto' (hidden while
 * a known face is on them), 'visible' (released) or 'hidden'.
 *
 * Unlike curation this is not per-user — it decides what every link visitor
 * sees — so it requires write access to the photo (owner) or to an album
 * containing it.
 */
export const updatePhotoLinkVisibility = api(
  { expose: true, method: "POST", path: "/photos/link-visibility", auth: true },
  async ({ photoIds, visibility }: UpdatePhotoLinkVisibilityRequest): Promise<UpdatePhotoLinkVisibilityResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    try {
      return await setPhotoLinkVisibilityLogic(userId, photoIds, visibility);
    } catch (err: any) {
      if (err instanceof LinkVisibilityAccessError) {
        throw APIError.permissionDenied("Nicht berechtigt, die Link-Sichtbarkeit zu ändern.");
      }
      throw err;
    }
  }
);

/**
 * Bulk pass over every photo showing a face assigned to a named person:
 * release them all to link visitors, pin them shut, or restore the default.
 * Optionally scoped to a single album or to specific persons.
 */
export const setKnownFaceLinkVisibility = api(
  { expose: true, method: "POST", path: "/photos/link-visibility/known-faces", auth: true },
  async ({ visibility, albumId, personIds }: SetKnownFaceLinkVisibilityRequest): Promise<SetKnownFaceLinkVisibilityResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    requirePermission(authData, "people.view");
    return await setKnownFaceLinkVisibilityLogic(userId, { visibility, albumId, personIds });
  }
);

/**
 * Batch-favorite multiple photos within an album.
 * Used by the "others' favorites" view to favorite all visible photos at once.
 */
export const batchFavoritePhotos = api(
  { expose: true, method: "POST", path: "/albums/:albumId/batch-favorite", auth: true },
  async ({ albumId, photoIds }: { albumId: number; photoIds: number[] }): Promise<{ success: boolean; favorited: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await service.batchFavoritePhotosLogic(userId, albumId, photoIds);
  }
);

/**
 * Get all photo IDs for metadata refresh.
 */
export const getPhotosToRefreshMetadata = api(
  { expose: true, method: "GET", path: "/photos/refresh-metadata", auth: true },
  async (): Promise<{ ids: number[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.refresh_metadata");

    return await service.getPhotosToRefreshMetadataLogic(userId);
  }
);

/**
 * Refresh metadata for a specific photo.
 */
export const refreshPhotoMetadata = api(
  { expose: true, method: "POST", path: "/photos/:id/refresh-metadata", auth: true },
  async ({ id }: { id: number }): Promise<{ success: boolean; taken_at?: string }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.refresh_metadata");

    return await service.refreshPhotoMetadataLogic(userId, id);
  }
);

/**
 * Put the storage-path time back as capture time for iOS uploads whose
 * capture time drifted a whole time-zone step (see
 * `repairShiftedCaptureTimesLogic`). `dryRun` only counts.
 */
export const repairShiftedCaptureTimes = api(
  { expose: true, method: "POST", path: "/photos/capture-time-repair", auth: true },
  async ({ dryRun }: { dryRun: boolean }): Promise<{ found: number; repaired: number; failed: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.refresh_metadata");

    return await service.repairShiftedCaptureTimesLogic(userId, dryRun);
  }
);

/**
 * Update the "taken at" date of a photo.
 */
export const updatePhotoDate = api(
  { expose: true, method: "PATCH", path: "/photos/:id/date", auth: true },
  async ({ id, taken_at }: { id: number; taken_at: string }): Promise<{ success: boolean; taken_at: string }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.upload");

    const parsed = new Date(taken_at);
    if (!taken_at || Number.isNaN(parsed.getTime())) {
      throw APIError.invalidArgument("taken_at must be a valid ISO datetime");
    }

    return await service.updatePhotoDateLogic(userId, id, taken_at);
  }
);

/**
 * Update the description/text of a photo. Also writes to EXIF data.
 */
export const updatePhotoDescription = api(
  { expose: true, method: "PATCH", path: "/photos/:id/description", auth: true },
  async ({ id, description }: { id: number; description: string | null }): Promise<{ success: boolean; description: string | null }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.upload");

    return await service.updatePhotoDescriptionLogic(userId, id, description);
  }
);

/** Apply one description to multiple caller-owned photos. */
export const batchUpdatePhotoDescriptions = api(
  { expose: true, method: "POST", path: "/photos/batch-description", auth: true },
  async ({ photoIds, description }: { photoIds: number[]; description: string | null }): Promise<service.BatchDescriptionResult> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.upload");

    if (!Array.isArray(photoIds) || photoIds.length === 0 || photoIds.length > 1000) {
      throw APIError.invalidArgument("photoIds must contain between 1 and 1000 IDs");
    }
    return await service.batchUpdatePhotoDescriptionsLogic(userId, photoIds, description);
  }
);

/**
 * Cache policy for photo bytes: still a year and still immutable, because
 * a filename never names different content — but `private`, not `public`.
 * Access now depends on who is asking, and the credential travels in the
 * query string for <img src>, so a shared cache in front of the app must
 * not be allowed to hand one visitor's copy to the next caller.
 */
const PHOTO_CACHE_CONTROL = "private, max-age=31536000, immutable";

/**
 * Serve a photo file.
 */
/**
 * Resolve a `/photos/file/*filename` URL to a real on-disk path.
 *
 * Two layouts are supported:
 *   - Uploaded photos: filename is `YYYY/YYYY-MM/<name>.<ext>` and the file
 *     lives under UPLOAD_DIR.
 *   - Library photos in `link` mode: filename is `__library/<id>/<basename>`
 *     and the actual file lives under PHOTO_LIBRARIES_ROOT (looked up via
 *     the photos.external_path column).
 *
 * Returns null when the path is invalid or refers to nothing on disk; in
 * that case the caller should respond with 404.
 */
export async function resolvePhotoFilePath(filename: string): Promise<string | null> {
  const topSegment = filename.split("/")[0];
  if (topSegment === "_tmp" || topSegment.startsWith(".")) {
    return null;
  }

  if (topSegment === "__library") {
    const row = await dbFirst<{ external_path: string | null }>(
      db.select({ external_path: photosTable.external_path })
        .from(photosTable)
        .where(eq(photosTable.filename, filename))
    );
    if (!row?.external_path) return null;
    const abs = path.resolve(row.external_path);
    const rootWithSep = PHOTO_LIBRARIES_ROOT.endsWith(path.sep)
      ? PHOTO_LIBRARIES_ROOT
      : PHOTO_LIBRARIES_ROOT + path.sep;
    if (abs !== PHOTO_LIBRARIES_ROOT && !abs.startsWith(rootWithSep)) {
      console.error("Rejected library path outside PHOTO_LIBRARIES_ROOT:", abs);
      return null;
    }
    try {
      await fs.promises.access(abs);
      return abs;
    } catch {
      return null;
    }
  }

  const filePath = path.resolve(UPLOAD_DIR, filename);
  const uploadDirWithSep = UPLOAD_DIR.endsWith(path.sep) ? UPLOAD_DIR : UPLOAD_DIR + path.sep;
  if (filePath !== UPLOAD_DIR && !filePath.startsWith(uploadDirWithSep)) {
    return null;
  }
  try {
    await fs.promises.access(filePath);
    return filePath;
  } catch {
    return null;
  }
}

/**
 * Serve a photo original (optionally resized / HEIC-converted).
 *
 * Stays `auth: false` because a public share link has to be able to point
 * an <img> at it without an account, but it is no longer open: every
 * request is checked by `denyPhotoFileRequest`, which admits a signed-in
 * photo viewer or a live `?share=` token that actually covers this file.
 * See photo-file-access.ts.
 */
export const getPhotoFile = api.raw(
  { expose: true, method: "GET", path: "/photos/file/*filename", auth: false },
  async (req, res) => {
    if (writeMaintenanceResponseIfActive(res)) return;
    try {
      const url = new URL(req.url || "", `http://${req.headers.host}`);
      // Strip the fixed route prefix to retrieve the (possibly multi-segment)
      // filename, which is now of the form `YYYY/YYYY-MM/<name>.<ext>`.
      const rawPath = decodeURIComponent(url.pathname.replace(/^\/photos\/file\//, ""));
      const filename = rawPath.replace(/^\/+/, "");

      const denial = await denyPhotoFileRequest(filename, url.searchParams.get("share"));
      if (denial) {
        res.statusCode = denial.status;
        res.end(denial.body);
        return;
      }

      console.log("Serving photo file:", filename);

      const filePath = await resolvePhotoFilePath(filename);
      if (!filePath) {
        res.statusCode = 404;
        res.end("File not found");
        return;
      }

      const ext = path.extname(filename).toLowerCase();
      let mimeType = "application/octet-stream";
      if (ext === ".jpg" || ext === ".jpeg") mimeType = "image/jpeg";
      else if (ext === ".png") mimeType = "image/png";
      else if (ext === ".gif") mimeType = "image/gif";
      else if (ext === ".webp") mimeType = "image/webp";
      else if (ext === ".heic") mimeType = "image/heic";
      else if (ext === ".heif") mimeType = "image/heif";

      const widthStr = url.searchParams.get("w");
      const shouldConvert = url.searchParams.get("convert") === "true";
      // Used only after an <img> reports a failed decode. It bypasses a
      // possibly truncated legacy cache entry and regenerates it once.
      const retryThumbnail = url.searchParams.get("retry") === "1";
      const targetWidth = widthStr ? parseInt(widthStr, 10) : null;

      const isHeicFile = ext === ".heic" || ext === ".heif";
      const needsConvert = isHeicFile && shouldConvert;
      const needsResize = targetWidth !== null && !isNaN(targetWidth) && targetWidth > 0;

      // The thumbnail cache and the originals on disk are both immutable for
      // the duration of a photo's lifetime — filenames are content-addressed
      // (upload timestamp or external library path) and we never overwrite
      // existing files. So we can emit a strong ETag derived purely from the
      // filename + its transform parameters, without hashing the file bytes.
      // If-None-Match with the same value gets a cheap 304 and the browser
      // uses its local copy, saving both the transfer and the sharp() call
      // for cache-miss regeneration.
      const etagSource = `${filename}|w=${targetWidth ?? ""}|c=${shouldConvert ? "1" : "0"}`;
      const etag = `"${crypto.createHash("md5").update(etagSource).digest("hex")}"`;
      const ifNoneMatch = req.headers["if-none-match"];
      if (typeof ifNoneMatch === "string" && ifNoneMatch === etag) {
        // Must still send cache-related headers on 304 per RFC 9111 § 4.3.4.
        res.statusCode = 304;
        res.setHeader("ETag", etag);
        res.setHeader("Cache-Control", PHOTO_CACHE_CONTROL);
        res.end();
        return;
      }

      if (needsConvert || needsResize) {
          try {
              // Build a deterministic cache path: <THUMBNAIL_DIR>/<shard>/<basename>_<key>.jpg
              // For uploaded photos `filename` is timestamp-based so basename is
              // unique. For library photos basenames can collide across libraries —
              // disambiguate by hashing the full filename and prefixing it.
              const baseName = path.basename(filename, path.extname(filename));
              const isLibrary = filename.startsWith("__library/");
              const cacheBase = isLibrary
                ? `${baseName}_${crypto.createHash("md5").update(filename).digest("hex").slice(0, 8)}`
                : baseName;
              const cacheFile = needsResize
                ? `${cacheBase}_${targetWidth}w.jpg`
                : `${cacheBase}_converted.jpg`;
              const shardPath = thumbnailShardPath(cacheBase);
              const cachePath = path.join(shardPath, cacheFile);

              let cacheHit = false;
              try {
                  await fs.promises.access(cachePath);
                  cacheHit = true;
              } catch {
                  // cache miss — fall through to regeneration below
              }
              if (cacheHit && !retryThumbnail) {
                  res.setHeader("Content-Type", "image/jpeg");
                  res.setHeader("Cache-Control", PHOTO_CACHE_CONTROL);
                  res.setHeader("ETag", etag);
                  fs.createReadStream(cachePath).pipe(res);
                  return;
              }

              let buffer: Buffer;

              if (isHeicFile) {
                  buffer = await service.convertHeicToJpeg(filePath);
              } else {
                  buffer = await fs.promises.readFile(filePath);
              }

              if (needsResize) {
                  buffer = await service.resizeImage(buffer, targetWidth!);
              }

              // Persist to thumbnail cache (fire-and-forget, don't block the response).
              // Atomic publication prevents a parallel request from reading a
              // partially-written JPEG and displaying a broken thumbnail.
              writeCacheFileAtomically(cachePath, buffer)
                .catch(err => console.error("Failed to write thumbnail cache:", err));

              res.setHeader("Content-Type", "image/jpeg");
              res.setHeader("Cache-Control", PHOTO_CACHE_CONTROL);
              res.setHeader("ETag", etag);
              res.end(buffer);
              return;
          } catch (err) {
              console.error("Error processing image:", err);
              // Fallback to original below
          }
      }

      res.setHeader("Content-Type", mimeType);
      res.setHeader("Cache-Control", PHOTO_CACHE_CONTROL);
      res.setHeader("ETag", etag);
      fs.createReadStream(filePath).pipe(res);
    } catch (err: any) {
      console.error("Error serving photo file:", err);
      res.statusCode = 500;
      res.end("Internal Server Error");
    }
  }
);

// ---------- AI photo transformations ----------

import {
  computeAutoLevelsForPhoto,
  renderSuggestedAndCache,
  renderUserAndCache,
  resolvePhotoFilename,
} from "./photo-transforms-render.service";
import {
  getPhotoTransformsLogic,
  upsertOwnTransformLogic,
  deleteOwnTransformLogic,
  materializeSuggestionLogic,
  adoptTransformLogic,
  listMyTransformedPhotoIdsLogic,
  type PhotoTransformsBundle,
  type PhotoTransformRow,
  type UpsertTransformRequest,
} from "./photo-transforms-crud.service";
import type { PhotoTransformAspectRatio, PhotoTransformCrop } from "../db/schema";

const VALID_RATIOS: ReadonlySet<PhotoTransformAspectRatio> = new Set([
  "1:1",
  "4:5",
  "5:4",
  "3:4",
  "4:3",
  "16:9",
  "9:16",
]);

/**
 * Server-render a photo with an AI-suggested or user recipe applied.
 *
 * Query params:
 *   v=suggested            — apply the AI suggestion (requires ratio=)
 *   v=user                 — apply a specific user's recipe (requires user=)
 *   v=original             — 302 redirect to /photos/file/<filename>
 *   ratio=…                — one of 1:1, 4:5, 5:4, 3:4, 4:3, 16:9, 9:16
 *   user=<id>              — required for v=user; numeric user id
 *   w=…                    — target width in pixels; omit for full resolution
 *
 * Requires authentication, and the photo has to be within the caller's
 * scope (own, or in an album they own or that is shared with them; see
 * photo-file-access.ts). This endpoint is addressed by the photo's
 * sequential id, so leaving it open let anyone walk `id=1,2,3,…` and pull
 * the whole library; `v=original` additionally answered with the photo's
 * filename, handing out the one piece of information /photos/file/* relies
 * on not being guessable. Browsers cannot set an Authorization header on
 * an <img src>, so the frontend passes the access token as the `?token=`
 * query parameter the gateway already accepts (same as the documents
 * service); the iOS client sends a normal bearer header.
 */
export const renderPhotoTransformed = api.raw(
  { expose: true, method: "GET", path: "/photos/:id/render", auth: true },
  async (req, res) => {
    if (writeMaintenanceResponseIfActive(res)) return;
    const viewerId = writeAuthorizedPhotoViewerOrRespond(res);
    if (viewerId === null) return;
    try {
      const url = new URL(req.url || "", `http://${req.headers.host}`);
      // api.raw doesn't surface path params; parse `:id` from the URL.
      const match = url.pathname.match(/\/photos\/(\d+)\/render$/);
      if (!match) {
        res.statusCode = 404;
        res.end("Not Found");
        return;
      }
      const photoId = parseInt(match[1], 10);
      if (!Number.isFinite(photoId)) {
        res.statusCode = 400;
        res.end("Invalid photo id");
        return;
      }
      if (!(await writeAccessiblePhotoOrRespond(res, viewerId, photoId))) return;

      const variant = (url.searchParams.get("v") ?? "suggested").toLowerCase();
      if (variant !== "suggested" && variant !== "user" && variant !== "original") {
        res.statusCode = 400;
        res.end("v must be one of: suggested, user, original");
        return;
      }

      if (variant === "original") {
        const filename = await resolvePhotoFilename(photoId);
        if (!filename) {
          res.statusCode = 404;
          res.end("Photo not found");
          return;
        }
        // Carry forward an optional width query param so the client can
        // still use the existing /photos/file/* resize.
        const widthStr = url.searchParams.get("w");
        const qs = widthStr ? `?w=${encodeURIComponent(widthStr)}` : "";
        // /photos/file expects URL-encoded forward slashes preserved.
        const safe = filename.split("/").map(encodeURIComponent).join("/");
        res.statusCode = 302;
        res.setHeader("Location", `/photos/file/${safe}${qs}`);
        res.end();
        return;
      }

      const widthStr = url.searchParams.get("w");
      const targetWidth = widthStr ? parseInt(widthStr, 10) : null;
      if (widthStr != null && (!Number.isFinite(targetWidth!) || targetWidth! <= 0)) {
        res.statusCode = 400;
        res.end("w must be a positive integer");
        return;
      }

      let result;
      if (variant === "user") {
        const userIdStr = url.searchParams.get("user");
        const userId = userIdStr ? parseInt(userIdStr, 10) : NaN;
        if (!Number.isFinite(userId)) {
          res.statusCode = 400;
          res.end("v=user requires a numeric user= query parameter");
          return;
        }
        // Somebody else's recipe only when the viewer could see it in the editor.
        result =
          userId === viewerId || (await coViewerIds(viewerId, photoId)).includes(userId)
            ? await renderUserAndCache(photoId, userId, targetWidth)
            : null;
        if (!result) {
          res.statusCode = 404;
          res.end("No transform exists for this photo+user");
          return;
        }
      } else {
        const ratio = url.searchParams.get("ratio");
        if (!ratio || !VALID_RATIOS.has(ratio as PhotoTransformAspectRatio)) {
          res.statusCode = 400;
          res.end(
            `ratio must be one of: ${Array.from(VALID_RATIOS).join(", ")}`,
          );
          return;
        }
        result = await renderSuggestedAndCache(
          photoId,
          ratio as PhotoTransformAspectRatio,
          targetWidth,
        );
        if (!result) {
          res.statusCode = 404;
          res.end("No suggestion available for this photo+ratio");
          return;
        }
      }

      // Cheap conditional GET — every change to the recipe / model version
      // flips the etag because it's derived from the same key as the cache.
      const ifNoneMatch = req.headers["if-none-match"];
      if (typeof ifNoneMatch === "string" && ifNoneMatch === result.etag) {
        res.statusCode = 304;
        res.setHeader("ETag", result.etag);
        res.setHeader("Cache-Control", PHOTO_CACHE_CONTROL);
        res.end();
        return;
      }

      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", PHOTO_CACHE_CONTROL);
      res.setHeader("ETag", result.etag);
      res.setHeader("X-Cache", result.cacheHit ? "HIT" : "MISS");
      res.end(result.buffer);
    } catch (err: any) {
      console.error("Error rendering transformed photo:", err);
      res.statusCode = 500;
      res.end("Internal Server Error");
    }
  },
);

/**
 * Get the full transforms bundle for a photo: my recipe (if any), other
 * users' recipes (with display name for the adopt banner), and the AI
 * suggestion payload. One request — the editor uses all three at once.
 */
export const getPhotoTransforms = api(
  { expose: true, method: "GET", path: "/photos/:id/transforms", auth: true },
  async ({ id }: { id: number }): Promise<PhotoTransformsBundle> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await getPhotoTransformsLogic(userId, id);
  },
);

/**
 * Upsert (PUT-semantics: idempotent create-or-replace) the caller's
 * transform for a photo. Source is always 'user' — the dedicated adopt
 * and from-suggestion endpoints handle the other two sources.
 */
export const upsertPhotoTransform = api(
  { expose: true, method: "PUT", path: "/photos/:id/transforms", auth: true },
  async (
    req: { id: number } & UpsertTransformRequest,
  ): Promise<PhotoTransformRow> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    const { id, ...body } = req;
    return await upsertOwnTransformLogic(userId, id, body);
  },
);

/**
 * Delete the caller's transform. Idempotent — returns deleted:true even
 * if there was nothing to delete.
 */
export const deletePhotoTransform = api(
  { expose: true, method: "DELETE", path: "/photos/:id/transforms", auth: true },
  async ({ id }: { id: number }): Promise<{ deleted: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await deleteOwnTransformLogic(userId, id);
  },
);

/**
 * Materialize the AI suggestion as the caller's transform. Body picks
 * which aspect ratio to use — required because the suggestion stores
 * one crop per ratio but a transform has exactly one crop.
 */
export const materializePhotoTransform = api(
  {
    expose: true,
    method: "POST",
    path: "/photos/:id/transforms/from-suggestion",
    auth: true,
  },
  async (
    req: { id: number; ratio: PhotoTransformAspectRatio },
  ): Promise<PhotoTransformRow> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await materializeSuggestionLogic(userId, req.id, req.ratio);
  },
);

/**
 * Adopt another user's transform on this photo as the caller's own.
 */
export const adoptPhotoTransform = api(
  {
    expose: true,
    method: "POST",
    path: "/photos/:id/transforms/adopt",
    auth: true,
  },
  async (
    req: { id: number; from_transform_id: number },
  ): Promise<PhotoTransformRow> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await adoptTransformLogic(userId, req.id, req.from_transform_id);
  },
);

/**
 * Return the set of photo IDs the caller has a transform on. The
 * gallery / album grid uses this as a one-shot to decide per tile
 * whether to render the bare original or the user-recipe-rendered
 * version — avoiding an N-fan-out of per-tile transform lookups.
 */
export const listMyTransformedPhotoIds = api(
  {
    expose: true,
    method: "GET",
    path: "/photos/transforms/mine",
    auth: true,
  },
  async (): Promise<{ photo_ids: number[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await listMyTransformedPhotoIdsLogic(userId);
  },
);

/**
 * Compute an auto-levels recipe for a photo (and optional crop). Returns
 * the exposure / contrast / gamma triple — does NOT persist; the editor's
 * "Auto-Levels" button applies it locally and the user saves when ready.
 */
export const computeAutoLevels = api(
  {
    expose: true,
    method: "POST",
    path: "/photos/:id/transforms/auto-levels",
    auth: true,
  },
  async (
    req: { id: number; crop?: PhotoTransformCrop | null },
  ): Promise<{ exposure: number; contrast: number; gamma: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    await assertPhotoAccess(userId, req.id);
    const result = await computeAutoLevelsForPhoto(req.id, req.crop ?? null);
    if (!result) {
      throw APIError.notFound(`photo ${req.id} not found`);
    }
    return result;
  },
);

/**
 * Full-resolution export with a recipe applied. Same query semantics as
 * /photos/:id/render but: no `w` parameter, no caching, sends
 * Content-Disposition: attachment so the browser saves the file. Used
 * for "Download with my edits" / share workflows.
 *
 * Requires authentication for the same reason as /photos/:id/render: it is
 * addressed by the sequential photo id and returns full-resolution bytes.
 */
export const exportPhotoTransformed = api.raw(
  { expose: true, method: "GET", path: "/photos/:id/export", auth: true },
  async (req, res) => {
    if (writeMaintenanceResponseIfActive(res)) return;
    const viewerId = writeAuthorizedPhotoViewerOrRespond(res);
    if (viewerId === null) return;
    try {
      const url = new URL(req.url || "", `http://${req.headers.host}`);
      const match = url.pathname.match(/\/photos\/(\d+)\/export$/);
      if (!match) {
        res.statusCode = 404;
        res.end("Not Found");
        return;
      }
      const photoId = parseInt(match[1], 10);
      if (!Number.isFinite(photoId)) {
        res.statusCode = 400;
        res.end("Invalid photo id");
        return;
      }
      if (!(await writeAccessiblePhotoOrRespond(res, viewerId, photoId))) return;

      const variant = (url.searchParams.get("v") ?? "user").toLowerCase();
      if (variant !== "suggested" && variant !== "user") {
        res.statusCode = 400;
        res.end("v must be one of: suggested, user");
        return;
      }

      let buffer: Buffer | null = null;
      if (variant === "user") {
        const userIdStr = url.searchParams.get("user");
        const userId = userIdStr ? parseInt(userIdStr, 10) : NaN;
        if (!Number.isFinite(userId)) {
          res.statusCode = 400;
          res.end("v=user requires a numeric user= query parameter");
          return;
        }
        const r =
          userId === viewerId || (await coViewerIds(viewerId, photoId)).includes(userId)
            ? await renderUserAndCache(photoId, userId, null)
            : null;
        buffer = r?.buffer ?? null;
      } else {
        const ratio = url.searchParams.get("ratio");
        if (!ratio || !VALID_RATIOS.has(ratio as PhotoTransformAspectRatio)) {
          res.statusCode = 400;
          res.end(
            `ratio must be one of: ${Array.from(VALID_RATIOS).join(", ")}`,
          );
          return;
        }
        const r = await renderSuggestedAndCache(
          photoId,
          ratio as PhotoTransformAspectRatio,
          null,
        );
        buffer = r?.buffer ?? null;
      }

      if (!buffer) {
        res.statusCode = 404;
        res.end("No recipe available for this photo+variant");
        return;
      }

      // Filename hint: photo-<id>-<variant>.jpg. Browsers honour the
      // attachment disposition by triggering Save-As.
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="photo-${photoId}-${variant}.jpg"`,
      );
      res.setHeader("Cache-Control", "no-store");
      res.end(buffer);
    } catch (err: any) {
      console.error("Error exporting transformed photo:", err);
      res.statusCode = 500;
      res.end("Internal Server Error");
    }
  },
);

const ENABLE_LOCAL_FACES = process.env.ENABLE_LOCAL_FACES === "true";

// ---------- Albums ----------

/**
 * Create a new album.
 */
export const createAlbum = api(
  { expose: true, method: "POST", path: "/albums", auth: true },
  async (req: CreateAlbumRequest): Promise<Album> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "albums.manage");
    
    return await service.createAlbumLogic(userId, req);
  }
);

/**
 * List all albums accessible to the user.
 */
export const listAlbums = api(
  { expose: true, method: "GET", path: "/albums", auth: true },
  async (): Promise<ListAlbumsResponse> => {
    checkModule();
    const userId = getUserId();
    return await service.listAlbumsLogic(userId);
  }
);

/**
 * Get an album with its photos.
 */
export const getAlbum = api(
  { expose: true, method: "GET", path: "/albums/:id", auth: true },
  async ({ id, includePhotos }: { id: number; includePhotos?: Query<boolean> }): Promise<AlbumWithPhotos> => {
    checkModule();
    const userId = getUserId();
    // Default: include the full photo list (backwards compatible). The album
    // detail view passes includePhotos=false to render the grid from metadata
    // first and hydrate photos via /albums/:id/photos in the background.
    return await service.getAlbumLogic(userId, id, { includePhotos: includePhotos !== false });
  }
);

/**
 * Get only an album's photos (the heavy per-photo payload). Split from
 * getAlbum so the detail view can fetch metadata first and lazily hydrate the
 * photo array used by stacks, the map view and the curation-stats overlay.
 */
export const getAlbumPhotos = api(
  { expose: true, method: "GET", path: "/albums/:id/photos", auth: true },
  async ({ id }: { id: number }): Promise<{ photos: AlbumPhotoWithMeta[] }> => {
    checkModule();
    const userId = getUserId();
    return await service.getAlbumPhotosLogic(userId, id);
  }
);

/**
 * Update an album (rename).
 */
export const updateAlbum = api(
  { expose: true, method: "PATCH", path: "/albums", auth: true },
  async (req: UpdateAlbumRequest): Promise<Album> => {
    checkModule();
    const userId = getUserId();
    return await service.updateAlbumLogic(userId, req);
  }
);

/**
 * Delete an album.
 */
export const deleteAlbum = api(
  { expose: true, method: "DELETE", path: "/albums/:id", auth: true },
  async ({ id }: { id: number }): Promise<DeleteResponse> => {
    checkModule();
    const userId = getUserId();
    return await service.deleteAlbumLogic(userId, id);
  }
);

/**
 * Add a photo to an album.
 */
export const addPhotoToAlbum = api(
  { expose: true, method: "POST", path: "/albums/photos", auth: true },
  async (req: AddPhotoToAlbumRequest): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    return await service.addPhotoToAlbumLogic(userId, req);
  }
);

/**
 * Get album IDs for a list of photos.
 */
export const getPhotosAlbums = api(
  { expose: true, method: "GET", path: "/photos/albums", auth: true },
  async ({ ids }: { ids: Query<string> }): Promise<ListPhotoAlbumsResponse> => {
    checkModule();
    const userId = getUserId();
    const photoIds = ids.split(",").map(id => parseInt(id)).filter(id => !isNaN(id));
    return await service.getPhotoAlbumsLogic(userId, photoIds);
  }
);

/**
 * Get jump destinations for a photo: list of albums containing the photo,
 * list of named persons tagged in it and whether it has GPS coordinates.
 * Used by the "Show photo in…" menu in the web UI.
 */
export const getPhotoLocations = api(
  { expose: true, method: "GET", path: "/photos/:id/locations", auth: true },
  async ({ id }: { id: number }): Promise<PhotoLocationsResponse> => {
    checkModule();
    const userId = getUserId();
    return await service.getPhotoLocationsLogic(userId, id);
  }
);

/**
 * Batch add/remove photos to/from albums.
 */
export const batchUpdateAlbumPhotos = api(
  { expose: true, method: "POST", path: "/albums/photos/batch", auth: true },
  async (req: BatchAlbumPhotosRequest): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    return await service.batchUpdateAlbumPhotosLogic(userId, req);
  }
);

/**
 * Share an album with another user.
 */
export const shareAlbum = api(
  { expose: true, method: "POST", path: "/albums/share", auth: true },
  async (req: ShareAlbumRequest): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    return await service.shareAlbumLogic(userId, req);
  }
);

/**
 * Get all shares for an album (owner only).
 */
export const getAlbumShares = api(
  { expose: true, method: "GET", path: "/albums/:id/shares", auth: true },
  async ({ id }: { id: number }): Promise<GetAlbumSharesResponse> => {
    checkModule();
    const userId = getUserId();
    return await service.getAlbumSharesLogic(userId, id);
  }
);

/**
 * List users that the caller can invite to share an album. Available to
 * the album owner and write_share delegates — does not require the
 * global users.list permission.
 */
export const getAlbumShareableUsers = api(
  { expose: true, method: "GET", path: "/albums/:id/shareable-users", auth: true },
  async ({ id }: { id: number }): Promise<GetAlbumShareableUsersResponse> => {
    checkModule();
    const userId = getUserId();
    return await service.getAlbumShareableUsersLogic(userId, id);
  }
);

/**
 * Remove a share from an album (owner only).
 */
export const removeAlbumShare = api(
  { expose: true, method: "DELETE", path: "/albums/:albumId/shares/:userId", auth: true },
  async ({ albumId, userId: sharedUserId }: { albumId: number; userId: number }): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    return await service.removeAlbumShareLogic(userId, { albumId, userId: sharedUserId });
  }
);

/**
 * Leave an album share. A non-owner participant removes themselves.
 */
export const leaveAlbum = api(
  { expose: true, method: "DELETE", path: "/albums/:id/leave", auth: true },
  async ({ id }: { id: number }): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    return await service.leaveAlbumLogic(userId, id);
  }
);

/**
 * Create a public share link for an album (owner only).
 */
export const createAlbumPublicLink = api(
  { expose: true, method: "POST", path: "/albums/:id/public-link", auth: true },
  async ({ id, expiresIn }: { id: number; expiresIn?: string }): Promise<AlbumPublicLink> => {
    checkModule();
    const userId = getUserId();
    return await service.createAlbumPublicLinkLogic(userId, id, expiresIn);
  }
);

/**
 * Delete the public share link for an album (owner only).
 */
export const deleteAlbumPublicLink = api(
  { expose: true, method: "DELETE", path: "/albums/:id/public-link", auth: true },
  async ({ id }: { id: number }): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    return await service.deleteAlbumPublicLinkLogic(userId, id);
  }
);

/**
 * Get an album by public share token (no authentication required).
 */
export const getPublicAlbum = api(
  { expose: true, method: "GET", path: "/albums/public/:token", auth: false },
  async ({ token }: { token: string }): Promise<PublicAlbumResponse> => {
    return await service.getPublicAlbumLogic(token);
  }
);

/**
 * Update personal settings/preferences for an album.
 */
export const updateAlbumUserSettings = api(
  { expose: true, method: "PATCH", path: "/albums/:id/settings", auth: true },
  async ({ id, ...req }: { id: number } & Omit<UpdateAlbumUserSettingsRequest, "albumId">): Promise<AlbumUserSettings> => {
    checkModule();
    const userId = getUserId();
    return await service.updateAlbumUserSettingsLogic(userId, { ...req, albumId: id });
  }
);

// ---------- People & Faces ----------

/**
 * List all persons owned by the user.
 */
export const listPersons = api(
  { expose: true, method: "GET", path: "/persons", auth: true },
  async ({ limit, hidden }: {
    limit?: Query<number>;
    /** Faces on the user's hidden photos: "include" counts them, "exclude" leaves them out. */
    hidden?: Query<string>;
  }): Promise<ListPersonsResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.view");
    return await service.listPersonsLogic(userId, limit, { hidden: hidden === "exclude" ? "exclude" : "include" });
  }
);

/**
 * Get person details with their faces.
 */
export const getPersonDetails = api(
  { expose: true, method: "GET", path: "/persons/:id", auth: true },
  async ({ id }: { id: number }): Promise<PersonDetails> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.view");
    return await service.getPersonDetailsLogic(userId, id);
  }
);

/**
 * Update person (rename).
 */
export const updatePerson = api(
  { expose: true, method: "PATCH", path: "/persons/:id", auth: true },
  async ({ id, name }: { id: number; name: string }): Promise<Person & { faceCount: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.edit");
    return await service.updatePersonLogic(userId, id, name);
  }
);

/**
 * Merge multiple persons into one.
 */
export const mergePersons = api(
  { expose: true, method: "POST", path: "/persons/merge", auth: true },
  async (req: MergePersonsRequest): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.edit");
    return await service.mergePersonsLogic(userId, req);
  }
);

/**
 * Assign a face to a person.
 */
export const assignFaceToPerson = api(
  { expose: true, method: "POST", path: "/faces/:faceId/assign", auth: true },
  async ({ faceId, personId }: AssignFaceRequest): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.edit");
    return await service.assignFaceToPersonLogic(userId, faceId, personId);
  }
);

/**
 * Ignore a face (manual removal).
 */
export const ignoreFace = api(
  { expose: true, method: "POST", path: "/faces/:faceId/ignore", auth: true },
  async ({ faceId }: { faceId: number }): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.edit");
    return await service.ignoreFaceLogic(userId, faceId);
  }
);

/**
 * Ignore all faces of a person (manual removal).
 */
export const ignorePersonFaces = api(
  { expose: true, method: "POST", path: "/persons/:id/ignore", auth: true },
  async ({ id }: { id: number }): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.edit");
    return await service.ignorePersonFacesLogic(userId, id);
  }
);

/**
 * Reindex a single photo.
 */
export const reindexPhoto = api(
  { expose: true, method: "POST", path: "/photos/:id/reindex", auth: true },
  async ({ id }: { id: number }): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.refresh_metadata");
    return await service.reindexPhotoLogic(userId, id);
  }
);

/**
 * Get faces for a specific photo.
 */
export const getPhotoFaces = api(
  { expose: true, method: "GET", path: "/photos/:id/faces", auth: true },
  async ({ id }: { id: number }): Promise<{ faces: Face[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "people.view");
    return await service.getPhotoFacesLogic(userId, id);
  }
);


// ========== Service Health ==========

import { getAllServiceHealthStatuses, getServerPressureStatus, type ServiceHealthStatus, type ServerPressureStatus } from "./service-health";

export const getExternalServiceHealth = api(
  { expose: true, method: "GET", path: "/photos/service-health", auth: true },
  async (): Promise<{ services: ServiceHealthStatus[]; serverPressure: ServerPressureStatus }> => {
    checkModule();
    return {
      services: getAllServiceHealthStatuses(),
      serverPressure: getServerPressureStatus(),
    };
  }
);

// ========== Scan Queue ==========

import type { QueueStatus, FailedJobGroup } from "./scan-queue";
import { isScanService } from "./scan-queue";

export const getScanQueueStatus = api(
  { expose: true, method: "GET", path: "/photos/scan-queue/status", auth: true },
  async (): Promise<QueueStatus> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.getScanQueueStatusLogic(null);
  }
);

interface ScanQueueFailuresParams {
  /** Which scan service to break down. Validated against the enum. */
  service: Query<string>;
}

interface ScanQueueFailuresResponse {
  groups: FailedJobGroup[];
}

export const getScanQueueFailures = api(
  { expose: true, method: "GET", path: "/photos/scan-queue/failures", auth: true },
  async ({ service: svc }: ScanQueueFailuresParams): Promise<ScanQueueFailuresResponse> => {
    checkModule();
    requirePermission(getAuthData()!, "data.manage");
    if (!isScanService(svc)) {
      throw APIError.invalidArgument(`unknown scan service: ${svc}`);
    }
    return await service.getScanQueueFailuresLogic(null, svc);
  }
);

export const getPhotosNeedingGpsRescan = api(
  { expose: true, method: "GET", path: "/photos/needs-gps-rescan", auth: true },
  async (): Promise<{ ids: number[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.getPhotosNeedingGpsRescanLogic(userId);
  }
);

export const rescanPhotoGps = api(
  { expose: true, method: "POST", path: "/photos/:id/rescan-gps", auth: true },
  async ({ id }: { id: number }): Promise<{ gpsFound: boolean; geocoded: boolean; scansQueued: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.rescanPhotoGpsLogic(userId, id);
  }
);

export const rescanPhotos = api(
  { expose: true, method: "POST", path: "/photos/rescan", auth: true },
  async ({ force }: { force: boolean }): Promise<{ queued: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.rescanPhotosLogic(userId, force);
  }
);

/**
 * Targeted POI recovery (#558): re-enqueue poi_detection only for photos that
 * have GPS + a finished embedding but no POI matches yet. Lightweight
 * alternative to the full force-rescan.
 */
export const redetectMissingPois = api(
  { expose: true, method: "POST", path: "/photos/poi-redetect", auth: true },
  async (): Promise<{ queued: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.redetectMissingPoisLogic(userId);
  }
);

/**
 * One-shot POI recovery: re-run poi_detection for every GPS photo with a
 * finished embedding but no POI match — including race victims that the
 * idempotent `/photos/poi-redetect` skips because their run finished after the
 * embedding. Heavier than that variant (also re-scores legitimately empty
 * photos), so it is a separate, explicit action.
 */
export const redetectEmptyPois = api(
  { expose: true, method: "POST", path: "/photos/poi-redetect-empty", auth: true },
  async (): Promise<{ queued: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.redetectEmptyPoisLogic(userId);
  }
);

export const retryFailedScans = api(
  { expose: true, method: "POST", path: "/photos/scan-queue/retry-failed", auth: true },
  async (): Promise<{ retried: number }> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.retryFailedScansLogic(null);
  }
);

export const cancelPendingScans = api(
  { expose: true, method: "POST", path: "/photos/scan-queue/cancel", auth: true },
  async (): Promise<{ cancelled: number }> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.cancelPendingScansLogic(null);
  }
);

/**
 * Recompute auto-crop focus points for all photos based on existing face data.
 */
export const recomputeAutoCrops = api(
  { expose: true, method: "POST", path: "/photos/recompute-auto-crops", auth: true },
  async (): Promise<{ updated: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.recomputeAllAutoCropsLogic(userId);
  }
);

/**
 * Recompute the AI transformation-suggestion payload for every photo
 * in the system. Suggestions are global per-photo (one row, no
 * user_id), so this is a system-wide admin operation gated on
 * data.manage — running it once benefits every user. Used to backfill
 * suggestions for photos indexed before the suggestion-compute hook
 * existed, and to pick up the latest values when the model_version
 * is bumped.
 */
export const recomputeTransformSuggestions = api(
  {
    expose: true,
    method: "POST",
    path: "/photos/recompute-transform-suggestions",
    auth: true,
  },
  async (
    req: { force?: boolean } = {},
  ): Promise<{ updated: number; failed: number; skipped: number; total: number }> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.recomputeAllTransformSuggestionsLogic({ force: req.force });
  },
);

// ========== Photo Groups ==========

import type {
  PhotoGroup,
  ListGroupsResponse,
  FindGroupsResponse,
} from "../db/types";
import {
  acceptAiPickLogic,
  keepBestPerOrientationLogic,
  acceptPeerConsensusLogic,
  bulkAcceptHighConfidencePicksLogic,
  exportCalibrationDatasetLogic,
  listReviewQueueLogic,
  recomputeAiPicksForAllUsers,
  type BulkAcceptResult,
  type CalibrationEntry,
  type PeerConsensusResult,
  type RecomputeResult,
  type ReviewQueueResponse,
} from "./group-auto-pick.service";

/**
 * Find similar photo groups using DINOv2 embeddings.
 */
export const findPhotoGroups = api(
  { expose: true, method: "POST", path: "/photos/find-groups", auth: true },
  async (): Promise<FindGroupsResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    // Serialize with any in-flight background regroup (e.g. triggered by a
    // recently added shared-album photo) so the manual call doesn't race
    // against it. The scheduler awaits the full pass (including any queued
    // follow-up) before resolving.
    await service.scheduleRegroup(userId);
    return await service.countUserGroupStats(userId);
  }
);

/**
 * Take an adopted group back for a real review: the hides made on the
 * user's behalf are dropped and the stack reappears as open work. This is
 * the "Selbst prüfen" action behind the adopted stack badge.
 */
export const reclaimAdoptedGroup = api(
  { expose: true, method: "POST", path: "/photos/groups/:id/adoption/revert", auth: true },
  async ({ id }: { id: number }): Promise<adoption.RevertResult> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.delete");
    return await adoption.revertAdoptionForUser(userId, [id]);
  }
);

/**
 * The user's global default for adopting other people's group reviews.
 */
export const getGroupReviewAdoption = api(
  { expose: true, method: "GET", path: "/photos/groups/adoption", auth: true },
  async (): Promise<adoption.GroupReviewAdoptionSettings> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await adoption.getAdoptionDefaultLogic(userId);
  }
);

/**
 * Turn adoption of other people's group reviews on or off globally. The
 * change is applied immediately: off gives the adopted stacks back, on
 * closes the groups the household has already answered.
 */
export const setGroupReviewAdoption = api(
  { expose: true, method: "PATCH", path: "/photos/groups/adoption", auth: true },
  async ({ enabled }: { enabled: boolean }): Promise<adoption.GroupReviewAdoptionSettings> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    // Same gate as marking a group reviewed: the toggle decides whether
    // photos get hidden on the user's behalf.
    requirePermission(authData, "photos.delete");
    return await adoption.setAdoptionDefaultLogic(userId, enabled);
  }
);

/**
 * The user's global switch for portrait/landscape format groups
 * (documentation/plans/orientierungs-varianten.md): on, lists show only the side
 * that matches the screen orientation.
 */
export const getCollapseOrientationVariants = api(
  { expose: true, method: "GET", path: "/photos/groups/orientation-variants", auth: true },
  async (): Promise<orientationVariants.CollapseOrientationVariantsSettings> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await orientationVariants.getCollapseOrientationVariantsLogic(userId);
  }
);

/**
 * Turn the format-group view on or off globally. Nothing is materialised, so
 * the change simply applies to the next list request.
 */
export const setCollapseOrientationVariants = api(
  { expose: true, method: "PATCH", path: "/photos/groups/orientation-variants", auth: true },
  async ({ enabled }: { enabled: boolean }): Promise<orientationVariants.CollapseOrientationVariantsSettings> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    // A pure view preference of the caller's own library — nothing gets
    // hidden on their behalf, so viewing rights are enough.
    requirePermission(authData, "photos.view");
    return await orientationVariants.setCollapseOrientationVariantsLogic(userId, enabled);
  }
);

/**
 * "Nicht dasselbe Motiv" (`off`) / "Als Formatpaar behandeln" (`auto`) on one
 * of the caller's groups. Immediately reversible, no dialog.
 */
export const setGroupOrientationVariants = api(
  { expose: true, method: "PATCH", path: "/photos/groups/:id/variants", auth: true },
  async ({ id, mode }: { id: number; mode: OrientationVariantsMode }): Promise<orientationVariants.GroupOrientationVariantsResult> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await orientationVariants.setGroupOrientationVariantsLogic(userId, id, mode);
  }
);

/**
 * List all photo groups for the current user.
 */
export const listPhotoGroups = api(
  { expose: true, method: "GET", path: "/photos/groups", auth: true },
  async (): Promise<ListGroupsResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await service.listPhotoGroupsLogic(userId);
  }
);

/**
 * Get the next unreviewed photo group.
 */
export const getNextUnreviewedGroup = api(
  { expose: true, method: "GET", path: "/photos/groups/next-unreviewed", auth: true },
  async (): Promise<{ group: PhotoGroup | null }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return { group: await service.getNextUnreviewedGroupLogic(userId) };
  }
);

/**
 * Mark a photo group as reviewed.
 */
export const reviewPhotoGroup = api(
  { expose: true, method: "POST", path: "/photos/groups/:id/review", auth: true },
  async ({ id, photoIds }: { id: number; photoIds?: number[] }): Promise<{ success: boolean }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.delete");
    return await service.reviewPhotoGroupLogic(userId, id, photoIds);
  }
);

/**
 * Backfill width/height on every photo on the server that does not
 * yet have them. Dimensions are a property of the file, not of the
 * owner — `data.manage` already gates this so admin scope is fine.
 * Needed once on existing libraries so the AI auto-pick orientation-
 * diversity rule can classify portrait/landscape; new photos get
 * dimensions for free via the face-scan path.
 */
export const backfillPhotoDimensions = api(
  { expose: true, method: "POST", path: "/photos/backfill-dimensions", auth: true },
  async (): Promise<{ scanned: number; updated: number; failed: number }> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.backfillPhotoDimensionsLogic();
  }
);

/**
 * Backfill `faces.sharpness` (Etappe 2 of
 * documentation/auto-pick-face-relevance.md) for faces detected before the column
 * existed. Like the dimensions backfill this is a property of the file, so
 * `data.manage` gates it server-wide.
 *
 * Batched and resumable: pass the `next_photo_id` of the previous response
 * back as `afterPhotoId` until it comes back null.
 */
export const backfillFaceSharpness = api(
  { expose: true, method: "POST", path: "/photos/backfill-face-sharpness", auth: true },
  async (params: { afterPhotoId?: number; limit?: number }): Promise<service.FaceSharpnessBackfillResult> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.backfillFaceSharpnessLogic({
      afterPhotoId: params.afterPhotoId,
      limit: params.limit,
    });
  }
);

/**
 * Backfill facial landmarks, eye openness and mouth shape (Etappe 5 of
 * documentation/auto-pick-face-relevance.md) for faces scanned before the
 * columns existed. Queues one `face_landmarks` job per photo that owes
 * something; the scan worker re-runs the face detector and matches by box
 * overlap, so person assignments stay untouched. `data.manage`.
 */
export const backfillFaceLandmarks = api(
  { expose: true, method: "POST", path: "/photos/backfill-face-landmarks", auth: true },
  async (): Promise<service.FaceLandmarksBackfillEnqueueResult> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await service.enqueueFaceLandmarksBackfill();
  }
);

// ========== AI Auto-Pick (Track I) ==========

/**
 * Force-recompute the AI suggested "best of group" pick for every
 * unreviewed group across all users. Normally this runs automatically
 * after `/photos/find-groups`; this endpoint exists so the maintenance
 * UI can re-trigger scoring server-wide without each user having to
 * click their own re-compute (e.g. after a backfill that newly
 * populated width/height for the orientation-diversity rule).
 */
export const recomputeAiPicks = api(
  { expose: true, method: "POST", path: "/photos/groups/recompute-ai-picks", auth: true },
  async (): Promise<RecomputeResult> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await recomputeAiPicksForAllUsers();
  }
);

/**
 * "Accept the KI suggestion for this group" — turns the AI pick into a
 * concrete user review. Non-picked members are hidden via the existing
 * photo_curation mechanism (skipping favorites). The group's
 * `reviewed_at` is set, removing it from the AI-hidden filter going
 * forward.
 */
export const acceptAiPick = api(
  { expose: true, method: "POST", path: "/photos/groups/:id/accept-ai-pick", auth: true },
  async ({ id }: { id: number }): Promise<{ success: boolean; hidden_count: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.delete");
    return await acceptAiPickLogic(userId, id);
  }
);

/**
 * Manual "keep these photos, hide the rest" review action. Used by the
 * One-Click-Pick UI in the review queue (Stufe C) when the user wants
 * to overrule the AI suggestion in a 2- or 3-photo group: a single tap
 * on a photo marks it as "the one I want to keep" and the rest get
 * hidden in the same atomic step that the regular accept-AI path uses.
 *
 * Behaves identically to /accept-ai-pick otherwise (favorites are
 * preserved; group is marked reviewed). Requires every supplied
 * photo_id to actually belong to the group — protects against UI
 * bugs that would otherwise hide every group member.
 */
export const pickPhotosInGroup = api(
  { expose: true, method: "POST", path: "/photos/groups/:id/pick-photos", auth: true },
  async ({ id, photoIds }: { id: number; photoIds: number[] }): Promise<{ success: boolean; hidden_count: number }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.delete");
    if (!Array.isArray(photoIds) || photoIds.length === 0) {
      throw APIError.invalidArgument("photoIds must be a non-empty array");
    }
    return await acceptAiPickLogic(userId, id, photoIds);
  }
);

/**
 * "Bestes je Format behalten" (documentation/plans/orientierungs-varianten.md):
 * keep the best-rated photo of every orientation in the group, hide the rest
 * and mark the group reviewed. Same gate as the other review actions.
 */
export const keepBestPerOrientation = api(
  { expose: true, method: "POST", path: "/photos/groups/:id/keep-best-per-orientation", auth: true },
  async ({ id }: { id: number }): Promise<{ success: boolean; hidden_count: number; kept_photo_ids: number[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.delete");
    return await keepBestPerOrientationLogic(userId, id);
  }
);

/**
 * "Konsens übernehmen" — let the requester adopt the majority of their
 * album-peers' curation decisions for one similar-photo group. See
 * acceptPeerConsensusLogic for the consensus rule + privacy boundary.
 *
 * Same `photos.delete` permission as the AI-pick path: hiding a photo
 * is a destructive-feeling action even though the underlying file
 * stays on disk.
 */
export const acceptPeerConsensus = api(
  { expose: true, method: "POST", path: "/photos/groups/:id/accept-peer-consensus", auth: true },
  async ({ id }: { id: number }): Promise<PeerConsensusResult> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.delete");
    return await acceptPeerConsensusLogic(userId, id);
  }
);

/**
 * Bulk-accept every unreviewed high-confidence AI pick. Used by the
 * "Alle hochkonfidenten KI-Picks bestätigen" admin button to make the
 * initial rollout against thousands of groups practical without manual
 * per-group clicks.
 */
export const bulkAcceptHighConfidenceAiPicks = api(
  { expose: true, method: "POST", path: "/photos/groups/bulk-accept-ai-picks", auth: true },
  async (): Promise<BulkAcceptResult> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await bulkAcceptHighConfidencePicksLogic(userId);
  }
);

/**
 * Calibration export. Returns every reviewed group's members alongside
 * the AI's pick, the user's keep/hide decision, and the per-photo
 * sub-signals — the dataset used to regress weights in Stufe D.
 */
export const exportAiPickCalibration = api(
  { expose: true, method: "GET", path: "/photos/groups/ai-pick-calibration", auth: true },
  async (): Promise<{ entries: CalibrationEntry[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    return await exportCalibrationDatasetLogic(userId);
  }
);

/**
 * Fit per-user scoring weights from the user's reviewed groups
 * (pairwise logistic regression — see
 * group-auto-pick.calibration.ts). Persists the result on
 * `ai_pick_user_weights`; next `recomputeAiPicks` pass will pick it
 * up automatically. Returns diagnostics so the UI can surface
 * "X % Übereinstimmung mit deinen Reviews".
 *
 * Requires at least `MIN_PAIRS_FOR_FIT` (10) kept-vs-hidden pairs in
 * each branch the user wants to calibrate; below that, defaults are
 * kept for the under-sampled branch.
 */
export const calibrateAiPickWeights = api(
  { expose: true, method: "POST", path: "/photos/groups/calibrate-ai-pick-weights", auth: true },
  async (): Promise<{
    weights: { face: number[]; non_face: number[] };
    metadata: {
      pair_count_face: number;
      pair_count_non_face: number;
      pair_count_skipped_mixed: number;
      top1_accuracy_face: number;
      top1_accuracy_non_face: number;
      top1_accuracy_face_baseline: number;
      top1_accuracy_non_face_baseline: number;
    };
  }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "data.manage");
    const { calibrateAndPersist } = await import("./group-auto-pick.calibration");
    return await calibrateAndPersist(userId);
  }
);

/**
 * Paginated stream of the user's unreviewed similar-photo groups,
 * enriched with thumbnail filenames + per-photo AI-pick flags. Drives
 * the "Rapid Review" view (Track I Stufe A). Sorted high → medium →
 * low → no-pick so the user can blast through the easy decisions
 * first and tackle ambiguous ones at the end.
 */
export const listReviewQueue = api(
  { expose: true, method: "GET", path: "/photos/groups/review-queue", auth: true },
  async ({
    offset,
    limit,
    confidence,
    orientationPair,
  }: {
    offset?: Query<number>;
    limit?: Query<number>;
    confidence?: Query<string>;
    /** true → only format pairs (portrait + landscape of one motif). */
    orientationPair?: Query<boolean>;
  }): Promise<ReviewQueueResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    const conf =
      confidence === "high" || confidence === "medium" || confidence === "low"
        ? (confidence as "high" | "medium" | "low")
        : undefined;
    return await listReviewQueueLogic(userId, {
      offset: typeof offset === "number" ? offset : undefined,
      limit: typeof limit === "number" ? limit : undefined,
      confidence: conf,
      orientationPair: orientationPair === true,
    });
  },
);

/**
 * Semantic photo search using natural language query via CLIP text embeddings.
 */
export const searchPhotos = api(
  { expose: true, method: "POST", path: "/photos/search", auth: true },
  async ({
    query,
    limit,
    threshold,
  }: {
    query: string;
    limit?: number;
    threshold?: number;
  }): Promise<{ photos: PhotoWithCuration[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await service.searchPhotosLogic(userId, query, limit ?? 500, threshold ?? 0.20);
  }
);

/**
 * Get a year/month timeline summary with counts and cover photos.
 * Used by the iOS app for hierarchical year → month → photos navigation.
 */
export const getPhotoTimeline = api(
  { expose: true, method: "GET", path: "/photos/timeline", auth: true },
  async (): Promise<service.PhotoTimelineResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await service.getPhotoTimelineLogic(userId);
  }
);

/**
 * Search photos by date range, year, or year+month.
 * Parameters: from, to (ISO 8601 strings), year, month, limit
 */
export const searchPhotosByDate = api(
  { expose: true, method: "GET", path: "/photos/search/date", auth: true },
  async ({
    from,
    to,
    year,
    month,
    limit,
  }: {
    from?: Query<string>;
    to?: Query<string>;
    year?: Query<number>;
    month?: Query<number>;
    limit?: Query<number>;
  }): Promise<{ photos: PhotoWithCuration[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await service.searchByDateRangeLogic(userId, { from, to, year, month, limit });
  }
);

/**
 * Search photos by location: city/country name or GPS coordinates with radius (km).
 */
export const searchPhotosByLocation = api(
  { expose: true, method: "GET", path: "/photos/search/location", auth: true },
  async ({
    city,
    country,
    lat,
    lon,
    radius,
    limit,
  }: {
    city?: Query<string>;
    country?: Query<string>;
    lat?: Query<number>;
    lon?: Query<number>;
    radius?: Query<number>;
    limit?: Query<number>;
  }): Promise<{ photos: PhotoWithCuration[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await service.searchByLocationLogic(userId, { city, country, lat, lon, radius, limit });
  }
);

/** Search place names for the gallery's proximity filter. */
export const autocompletePhotoLocations = api(
  { expose: true, method: "GET", path: "/photos/locations/autocomplete", auth: true },
  async ({ query }: { query: Query<string> }): Promise<{ locations: service.LocationSuggestion[] }> => {
    checkModule();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return { locations: await service.autocompleteLocationLogic(query ?? "") };
  },
);

// Landmark detection & search were retired in Epic #383. The
// Grounding-DINO landmark-service container no longer ships and the
// `photo_landmarks` table was dropped; "Sehenswürdigkeiten" are now
// surfaced via the osm-admin `poi_detection` pipeline (see
// getPhotoPoiMatches below) and re-detected through a force-rescan from
// data management.

export interface PoiMatchItem {
  id: number;
  qid: string | null;
  osmRef: string;
  name: string;
  nameDe: string | null;
  /** Full URL to the Wikipedia article (de preferred). Null when none exists. */
  wikipediaUrl: string | null;
  /** Commons image URL for the POI's P18, when available. */
  commonsImageUrl: string | null;
  distanceM: number | null;
  matchScore: number;
  ambiguous: boolean;
  source: string;
  regionSlug: string | null;
  createdAt: string;
}

/**
 * Return per-photo POI matches produced by the osm-admin POI
 * detection pipeline (Epic #383). Sorted by `match_score` descending
 * so the most likely match is row 0; siblings with `ambiguous=true`
 * follow when the matcher couldn't pick a clear winner.
 */
export const getPhotoPoiMatches = api(
  { expose: true, method: "GET", path: "/photos/:id/poi-matches", auth: true },
  async ({ id }: { id: number }): Promise<{ matches: PoiMatchItem[] }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    await assertPhotoAccess(userId, id);
    return await service.getPoiMatchesForPhotoLogic(id);
  }
);

/**
 * Text recognised inside a photo (#1029) — the lines with their geometry,
 * relative to the image, plus the whole text for copying.
 *
 * `null` means the photo has not been through recognition yet, which the UI
 * shows differently from a photo that was scanned and simply carries no text.
 */
export const getPhotoOcr = api(
  { expose: true, method: "GET", path: "/photos/:id/ocr", auth: true },
  async ({ id }: { id: number }): Promise<{ ocr: PhotoOcrResult | null }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    await assertPhotoAccess(userId, id);
    return { ocr: await getPhotoOcrLogic(id) };
  }
);

// ---------- Spotlight index feed (iOS, #768) ----------

/**
 * Photos with text — recognised or described — that changed since `cursor`,
 * oldest change first. The iOS app keeps its Core Spotlight index in step
 * with this; see `photo-spotlight.service.ts`.
 */
export const listSpotlightChanges = api(
  { expose: true, method: "GET", path: "/photos/spotlight-index", auth: true },
  async ({ cursor, limit }: { cursor?: Query<string>; limit?: Query<number> }): Promise<SpotlightIndexResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await spotlight.listChangedLogic(userId, cursor, limit);
  }
);

/**
 * Every photo id the Spotlight index should hold. The delta above cannot
 * report deletions, so the app diffs its index against this list.
 */
export const listSpotlightIds = api(
  { expose: true, method: "GET", path: "/photos/spotlight-index/ids", auth: true },
  async (): Promise<SpotlightIdsResponse> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    return await spotlight.listIdsLogic(userId);
  }
);

// ========== Destructive: Purge All Photos ==========

/**
 * Purge ALL photo-related data across the installation. Intentionally
 * separate from `photos.delete` — requires the standalone `photos.purge`
 * permission that Admins do NOT receive by default.
 *
 * When `deleteFiles` is true, the original uploads and all cached thumbnails
 * are removed from disk as well. When false, only the database rows (including
 * embeddings, albums, faces, persons, scan queue, …) are cleared so the files
 * are kept but become orphaned.
 */
export const purgePhotos = api(
  { expose: true, method: "POST", path: "/photos/purge", auth: true },
  async ({ deleteFiles }: { deleteFiles: boolean }): Promise<service.PurgeResult> => {
    const authData = getAuthData();
    if (!authData) throw APIError.unauthenticated("Unauthorized");
    requirePermission(authData, "photos.purge");
    return await service.purgeAllPhotosLogic(!!deleteFiles);
  }
);

/**
 * Combined natural language photo search.
 * Parses German queries like "Kirchen in München von 2004 bis 2017" into:
 *   - a semantic CLIP query ("Kirchen")
 *   - a location filter ("München")
 *   - a date range filter (2004-01-01 – 2017-12-31)
 * Returns results and the parsed query components for transparency.
 */
export const searchPhotosNatural = api(
  { expose: true, method: "POST", path: "/photos/search/natural", auth: true },
  async ({
    query,
    limit,
    threshold,
    hiddenMode,
  }: {
    query: string;
    limit?: number;
    threshold?: number;
    /** "exclude" (default), "include" or "only" the user's hidden photos. */
    hiddenMode?: string;
  }): Promise<{ results: service.NaturalSearchResult[]; parsed: service.ParsedQuery }> => {
    checkModule();
    const userId = getUserId();
    const authData = getAuthData()!;
    requirePermission(authData, "photos.view");
    const mode = hiddenMode === "include" || hiddenMode === "only" ? hiddenMode : "exclude";
    return await service.searchPhotosNaturalLogic(userId, query, limit ?? 500, threshold ?? 0.18, mode);
  }
);

export const listPhotoUploaders = api(
  { expose: true, method: "GET", path: "/photos/uploaders", auth: true },
  async (): Promise<{ uploaders: { id: number; name: string }[] }> => {
    checkModule();
    requirePermission(getAuthData()!, "photos.view");
    return await service.listPhotoUploadersLogic(getUserId());
  }
);
