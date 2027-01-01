import { pgTable, text, integer, primaryKey, serial, boolean, timestamp, real, doublePrecision, pgEnum, jsonb, bigserial, numeric, uuid, uniqueIndex, index, bigint, date, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { DocumentReferenceNumber } from "../documents/reference-numbers";
import type { CollectionKind, CollectionRule } from "../documents/dossiers";
import type { CollectionSortKey } from "../documents/collection-sort";
import type { BusinessFacts } from "../documents/business-facts";
import type { PropertyFacts } from "../documents/property-facts";
import { sql } from "drizzle-orm";

/**
 * A spot with an extent (trip-planner/extent.ts): where it finishes and,
 * where known, how long and how steep the way is. Kept as one JSON
 * value because the three belong together and are absent together.
 */
export type SpotExtentColumn = {
  end: { lat: number; lon: number };
  lengthM?: number | null;
  ascentM?: number | null;
};

// ========== Users ==========

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").unique().notNull(),
  name: text("name").notNull(),
  password_hash: text("password_hash").notNull(),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string" }).defaultNow(),
  // Per-user push notification preferences: maps FeedItemKind → boolean.
  // Absent keys default to true (enabled). false = explicitly disabled.
  notification_prefs: jsonb("notification_prefs").notNull().default({}),
  // Per-user label-printing preferences (e.g. the selected CUPS printer).
  label_prefs: jsonb("label_prefs").notNull().default({}),
  // Global default for adopting other people's similar-photo group reviews
  // (documentation/group-review-adoption.md). Per-album overrides live on
  // album_user_settings.group_review_adoption.
  adopt_group_reviews: boolean("adopt_group_reviews").notNull().default(true),
  // Show only the side of a portrait/landscape format group that matches the
  // screen orientation (documentation/plans/orientierungs-varianten.md). Off gives
  // back both sides next to each other everywhere.
  collapse_orientation_variants: boolean("collapse_orientation_variants").notNull().default(true),
  // The sender block of a letter the assistant drafts (#1534), kept once typed.
  postal_address: text("postal_address"),
});

// ========== Roles ==========

export const roles = pgTable("roles", {
  id: serial("id").primaryKey(),
  name: text("name").unique().notNull(),
  description: text("description").default(""),
});

// ========== User Roles (Many-to-Many) ==========

export const userRoles = pgTable(
  "user_roles",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role_id: integer("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.role_id] })]
);

// ========== Sessions ==========

export const sessions = pgTable("sessions", {
  token: text("token").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at").defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string" }).notNull(),
});

// ========== Refresh Tokens ==========

export const refreshTokens = pgTable("refresh_tokens", {
  token: text("token").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at").defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string" }).notNull(),
});

// ========== Password Reset Tokens ==========

export const passwordResetTokens = pgTable("password_reset_tokens", {
  token: text("token").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at").defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string" }).notNull(),
});

// ========== Web handover tokens ==========
//
// A signed-in app hands its session to the web app it opens in an in-app
// browser (documentation/plans/assistent-ios.md, stage 5): one token, used
// once, good for a minute. Redeeming it issues an ordinary session, so the
// bearer token itself never travels in a URL.

export const handoverTokens = pgTable("auth_handover_tokens", {
  token: text("token").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at").defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string" }).notNull(),
});

// ========== User Invites ==========
//
// Accounts are created by invitation only: somebody holding `users.create`
// names an address, and the token mailed to that address is the sole way to
// reach `POST /users`. Registration used to be open to the internet.
//
// The invite grants nothing but the right to exist — no roles are attached
// here, deliberately. Otherwise `users.create` alone would be enough to mint
// an admin; roles stay behind `roles.assign` as a separate, later step.

export const userInvites = pgTable(
  "user_invites",
  {
    id: serial("id").primaryKey(),
    token: text("token").notNull().unique(),
    // The account is created for this address, taken from here rather than
    // from the request, so an invite cannot be redirected to another one.
    email: text("email").notNull(),
    // Kept for the audit trail; an invite outlives the account that sent it.
    invited_by_user_id: integer("invited_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
    expires_at: timestamp("expires_at", { mode: "string" }).notNull(),
    // Set when the invite is redeemed. The row stays so the admin list can
    // show what happened, and so a token is never accepted twice.
    accepted_at: timestamp("accepted_at", { mode: "string" }),
  },
  (table) => [index("user_invites_email_idx").on(table.email)]
);

// ========== Passkeys ==========

export const passkeys = pgTable("passkeys", {
  credential_id: text("credential_id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  public_key: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  device_type: text("device_type").notNull().default("singleDevice"),
  backed_up: integer("backed_up").notNull().default(0),
  transports: text("transports").default("[]"),
  name: text("name").notNull().default("Passkey"),
  disabled: integer("disabled").notNull().default(0),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
});

// ========== Challenges ==========

export const challenges = pgTable("challenges", {
  id: text("id").primaryKey(),
  challenge: text("challenge").notNull(),
  user_id: integer("user_id").references(() => users.id, {
    onDelete: "cascade",
  }),
  created_at: timestamp("created_at").defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string" }).notNull(),
});

// ========== Permissions ==========

export const permissions = pgTable("permissions", {
  id: serial("id").primaryKey(),
  key: text("key").unique().notNull(),
  description: text("description").default(""),
});

// ========== Role Permissions (Many-to-Many) ==========

export const rolePermissions = pgTable(
  "role_permissions",
  {
    role_id: integer("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permission_id: integer("permission_id")
      .notNull()
      .references(() => permissions.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.role_id, table.permission_id] })]
);

// ========== Photo Libraries (external photo directories) ==========

export const libraryImportModeEnum = pgEnum("library_import_mode", ["link", "move"]);

export const photoLibraries = pgTable("photo_libraries", {
  id: serial("id").primaryKey(),
  // Owner of all photos imported from this library.
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  // Path inside the container, must be under PHOTO_LIBRARIES_ROOT.
  path: text("path").notNull().unique(),
  import_mode: libraryImportModeEnum("import_mode").notNull().default("link"),
  // When true a filesystem watcher imports newly arriving files automatically.
  auto_import: boolean("auto_import").notNull().default(false),
  // When true an album per first-level sub-directory is auto-created and each
  // imported photo is added to it.
  auto_albums: boolean("auto_albums").notNull().default(false),
  // Minimum XMP:Rating (1..5) at which a newly imported photo is marked as
  // favourite for the library owner. 0 disables the auto-favourite behaviour.
  favorite_rating_threshold: integer("favorite_rating_threshold").notNull().default(0),
  excluded_dirs: text("excluded_dirs").array().notNull().default(sql`'{}'::text[]`),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  last_scan_at: timestamp("last_scan_at", { mode: "string" }),
});

// ========== Photos ==========

export const photos = pgTable("photos", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  original_name: text("original_name").notNull(),
  mime_type: text("mime_type").notNull(),
  size: integer("size").notNull(),
  hash: text("hash"),
  // SHA-256 over the decoded image pixel data only (no embedded EXIF/IPTC/XMP
  // metadata). Sent by the iOS client as the X-Image-Data-Hash header so a
  // re-upload that only changed metadata is recognised as the same photo and
  // updated in place instead of creating a duplicate (issue #432). NULL for
  // rows uploaded before this protocol existed and for library-scanned files.
  image_data_hash: text("image_data_hash"),
  taken_at: timestamp("taken_at", { mode: "string" }),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  // Maintained by a DB trigger (see migration 0034) on every photo UPDATE
  // and every photo_curation mutation. Read by the /photos/index ETag
  // computation to emit cheap 304 Not Modified responses.
  updated_at: timestamp("updated_at", { mode: "string" }).notNull().defaultNow(),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  location_name: text("location_name"),
  location_city: text("location_city"),
  location_country: text("location_country"),
  location_short: text("location_short"),
  ai_quality_score: real("ai_quality_score"),
  ai_quality_details: jsonb("ai_quality_details").$type<Record<string, number>>(),
  // Which scorer wrote ai_quality_details.clip_aesthetics: NULL for the
  // zero-shot CLIP signal, "qalign_v1" after the nightly job, and
  // "qalign_v1:failed" for a photo the scorer cannot read (migration 0263,
  // photo/aesthetic-store.ts).
  aesthetic_model: text("aesthetic_model"),
  // Image dimensions post-EXIF-rotation (so a portrait phone shot stored
  // as 4032x3024 EXIF rot=6 lands here as width=3024, height=4032).
  // Used by the AI auto-pick orientation-diversity rule. NULL until
  // the next face scan or the dimensions-backfill admin pass populates them.
  width: integer("width"),
  height: integer("height"),
  auto_crop: jsonb("auto_crop").$type<{ x: number; y: number }>(),
  description: text("description"),
  // IPTC Keywords / XMP dc:subject — user-facing tags imported from the file.
  keywords: text("keywords").array().notNull().default(sql`'{}'::text[]`),
  // External photo library this row belongs to (NULL = uploaded via HTTP).
  library_id: integer("library_id").references(() => photoLibraries.id, { onDelete: "set null" }),
  // Absolute filesystem path for `link`-imported photos. NULL for uploads and
  // for `move`-imported photos (which live under UPLOAD_DIR like uploads do).
  external_path: text("external_path"),
  // iOS PHAsset.localIdentifier (X-Asset-Id header). A stable per-device key
  // used as a fast-path dedup lookup on re-upload — gated on image_data_hash
  // equality so an actual content edit is still stored as a new photo (#432).
  device_asset_id: text("device_asset_id"),
  // Per-photo visibility in anonymous public-link views — 'auto' | 'visible'
  // | 'hidden'. 'auto' (the default) shows the photo unless it carries a face
  // an album participant assigned to a named person: pictures of people the
  // household knows stay off a link unless they are explicitly released.
  // Signed-in users and album collaborators are unaffected by this column.
  link_visibility: text("link_visibility").notNull().default("auto"),
});

// ========== Persons ==========

export const persons = pgTable("persons", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("Unbenannt"),
  cover_face_id: integer("cover_face_id"),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string" }).defaultNow(),
});

// ========== Faces (global detection results — one row per detected face per photo) ==========

export const faces = pgTable("faces", {
  id: serial("id").primaryKey(),
  photo_id: integer("photo_id")
    .notNull()
    .references(() => photos.id, { onDelete: "cascade" }),
  // Bounding box as JSON string: { x, y, width, height } relativ zu Bildgröße (0..1)
  bbox: text("bbox").notNull(),
  // Embedding als JSON-kodierte Float32-Liste (z. B. 128/512 Dimensionen)
  embedding: text("embedding").notNull(),
  quality: integer("quality").default(0),
  // Per-face sharpness (0..1), Laplace variance over the bbox crop —
  // see photo/face-sharpness.ts. NULL means "not measured yet" (backfill
  // pending) or "too small to judge"; both must stay distinguishable from
  // a measured 0.0, which means "measured, and out of focus".
  sharpness: real("sharpness"),
  // Raw Laplace variance behind `sharpness`, kept so the normalisation scale
  // can be re-calibrated without re-reading every crop in the library.
  sharpness_variance: real("sharpness_variance"),
  // Landmarks from the face scan as JSON { kps, lm106, lm68 }, each a list of
  // [x, y] normalised like `bbox` — see photo/face-eyes.ts. NULL: scanned
  // before the column existed (backfill pending) or the face could not be
  // matched again on re-detection.
  landmarks: text("landmarks"),
  // Raw eye openness (height/width of the eye contours, mean of both eyes)
  // from the 106-point model, and the textbook EAR from the 68-point model.
  // NULL: no landmarks, or the face is below MIN_EYE_FACE_PIXELS. Raw ratios
  // only: where "closed" begins is decided by the replay, not stored here.
  eye_aspect: real("eye_aspect"),
  eye_aspect_68: real("eye_aspect_68"),
  // Raw mouth shape from the same landmarks (photo/face-eyes.ts mouthShape):
  // width over the eye distance and corner lift over the mouth width, per
  // model. Stand-ins for a smile until the diagnosis shows they track one.
  mouth_width: real("mouth_width"),
  mouth_lift: real("mouth_lift"),
  mouth_width_68: real("mouth_width_68"),
  mouth_lift_68: real("mouth_lift_68"),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
});

// ========== User Face Assignments (per-user person mapping & ignored state) ==========

export const userFaceAssignments = pgTable(
  "user_face_assignments",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    face_id: integer("face_id")
      .notNull()
      .references(() => faces.id, { onDelete: "cascade" }),
    person_id: integer("person_id").references(() => persons.id, { onDelete: "set null" }),
    ignored: boolean("ignored").notNull().default(false),
    created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.face_id] })]
);

// ========== Photo Curation (per-user visibility) ==========

export const photoCuration = pgTable(
  "photo_curation",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    photo_id: integer("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("visible"), // 'visible' | 'hidden' | 'favorite'
    // Provenance of this row: 'user' = the user decided it themselves,
    // 'adopted' = derived from a peer's group review (see
    // documentation/group-review-adoption.md). Adopted rows are revertible and are
    // excluded from the anonymised fav/hide consensus counters, so three
    // passive users can't turn one person's opinion into a fake 4/4.
    source: text("source").notNull().default("user"), // 'user' | 'adopted'
    updated_at: timestamp("updated_at").defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.photo_id] })]
);

// ========== Photo Groups (similar photo stacks) ==========

export const photoGroups = pgTable("photo_groups", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  cover_photo_id: integer("cover_photo_id")
    .references(() => photos.id, { onDelete: "set null" }),
  reviewed_at: timestamp("reviewed_at", { mode: "string" }),
  // Who made the review: 'user' (self) or 'adopted' (taken over from a
  // peer). NULL while unreviewed. Adopted reviews never cascade on to a
  // third user — only a real review is worth spreading.
  review_source: text("review_source"), // 'user' | 'adopted' | null
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  // AI auto-pick (see migration 0075). NULL until the scoring pass has
  // run for this group; user reviewed_at always takes precedence over
  // the AI pick.
  ai_picked_photo_ids: integer("ai_picked_photo_ids").array(),
  ai_picked_at: timestamp("ai_picked_at", { mode: "string" }),
  ai_picked_confidence: text("ai_picked_confidence"),
  ai_pick_details: jsonb("ai_pick_details").$type<AiPickDetails>(),
  // Portrait/landscape format group (migration 0225): 'auto' (computed at
  // read time) | 'off' (user: "not the same motif", never a format group) |
  // NULL = never looked at, behaves like 'auto'.
  orientation_variants: text("orientation_variants"),
});

// Per-photo scoring breakdown stored in photo_groups.ai_pick_details.
// Kept verbose so future calibration runs (Stufe D) can regress the
// weights from User-Override events without re-fetching every signal.
export interface AiPickPhotoScore {
  photo_id: number;
  score: number;
  has_face: boolean;
  orientation?: "portrait" | "landscape" | "square";
  /** Sum of per-face prominence weights (Etappe 1). Absent on rows
   *  scored before prominence was introduced. */
  face_prominence?: number;
  /** Regime blend factor when between 0 and 1. Absent when the
   *  regime is fully face (1) or fully non-face (0). */
  face_regime_blend?: number;
  signals: {
    face_sharpness?: number;
    eyes_open?: number;
    face_coverage?: number;
    face_composition?: number;
    blur?: number;
    contrast?: number;
    exposure?: number;
    clip_aesthetics?: number;
    clip_composition?: number;
    clip_technical?: number;
    /** Q-Align quality, when the user's weights put it in the technical slot. */
    qalign_quality?: number;
    /** What the user's taste model adds to the score (foto-aesthetik.md, stage 7). */
    taste?: number;
  };
}

/**
 * One field read off a letterhead, with the evidence for it.
 *
 * `bbox` is where the reading was located in the page's own OCR words — null
 * when the model's answer could not be found there at all, which is how a
 * hallucinated value is told apart from a real one without re-reading the page.
 */
export interface LetterheadReading {
  value: string;
  bbox: { left: number; top: number; right: number; bottom: number } | null;
  /**
   * The 1-based page the reading came from.
   *
   * A date lives in one of two places: the letterhead of the first page or
   * beside the signature of the last. Recording which one answered makes a
   * signature date recognisable as the weaker evidence it is — the letterhead
   * dates the document, the signature dates the act of signing it, and they
   * are usually but not always the same day.
   */
  page?: number;
}

export interface DocumentLetterhead {
  date: LetterheadReading | null;
  /**
   * The caption the model took the date from ("Rechnungsdatum", "Lieferdatum"),
   * or null when it stood unlabelled.
   *
   * Evidence, not a value: an unlabelled date is the document dating itself,
   * which is what the vision stage is for; a labelled one can be weighed
   * against what that caption means on this kind of document. It also makes a
   * last-resort answer — a franking date, taken because nothing better was
   * printed — recognisable as one.
   */
  date_label?: string | null;
  sender: LetterheadReading | null;
  /**
   * ISO 639-1 code of the language the page is written in, as the vision model
   * judged it. Used only to break a tie when a numeric date's order is not
   * settled by the document's own numbers — never on its own, because a letter
   * can be written in one language and dated in another's convention.
   */
  language?: string | null;
}

export interface AiPickDetails {
  // Score-difference between top-1 and the best non-pick. Drives the
  // confidence gate (see migration 0075).
  runner_up_delta: number;
  // Multi-pick threshold actually applied (default 0.92).
  multi_pick_threshold: number;
  scores: AiPickPhotoScore[];
  // Photos the multi-pick rule had selected but that were dropped again
  // because a better pick showed the same shot (see REDUNDANCY_SIMILARITY).
  // Absent on groups scored before the redundancy rule existed, and on
  // groups where it changed nothing.
  redundancy_suppressed?: number[];
  // Photos promoted into the pick set to fill a slot freed by the rule —
  // visually different siblings that scored below the multi-pick threshold
  // but above DIVERSITY_FLOOR.
  diversity_promoted?: number[];
}

export const photoGroupMembers = pgTable(
  "photo_group_members",
  {
    group_id: integer("group_id")
      .notNull()
      .references(() => photoGroups.id, { onDelete: "cascade" }),
    photo_id: integer("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    similarity_rank: integer("similarity_rank").notNull().default(0),
    // DINOv2 cosine similarity to the group medoid. Values near 1 are used
    // together with matching metadata to flag format-independent duplicates.
    similarity_score: real("similarity_score"),
  },
  (table) => [
    primaryKey({ columns: [table.group_id, table.photo_id] }),
    index("photo_group_members_photo_id_idx").on(table.photo_id),
  ]
);

// Persistent checkpoint for the format-independent duplicate backfill.
// A versioned row lets a future detector revision deliberately reprocess the
// library while completed installations remain a cheap no-op after restart.
export const photoDuplicateBackfillState = pgTable("photo_duplicate_backfill_state", {
  user_id: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(0),
  processing_at: timestamp("processing_at", { mode: "string", withTimezone: true }),
  next_attempt_at: timestamp("next_attempt_at", { mode: "string", withTimezone: true }),
  completed_at: timestamp("completed_at", { mode: "string", withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  last_error: text("last_error"),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Per-user weights for the AI auto-pick scoring formula. Fitted from
// the user's reviewed groups via pairwise logistic regression (see
// photo/group-auto-pick.calibration.ts). Absent rows fall back to the
// hardcoded defaults in scorePhoto().
export interface AiPickWeights {
  face: number[];     // [face_sharpness, eyes_open, face_coverage,
                      //  face_composition, blur, clip_aesthetics,
                      //  exposure_contrast_avg]
  non_face: number[]; // [blur, clip_aesthetics, clip_composition,
                      //  clip_technical, exposure_contrast_avg]
  /** Technical slot of the non-face branch; see ScoringWeights in group-auto-pick.ts. */
  technical?: "clip" | "qalign";
}

export interface AiPickWeightsMetadata {
  pair_count_face: number;
  pair_count_non_face: number;
  pair_count_skipped_mixed: number;
  // Top-1 agreement on the training data after the fit. 0..1.
  top1_accuracy_face: number;
  top1_accuracy_non_face: number;
  // Top-1 agreement of the *defaults* on the same data, for reference.
  top1_accuracy_face_baseline: number;
  top1_accuracy_non_face_baseline: number;
  /** Set when the weights were adopted from a replay (foto-aesthetik.md, stage 5). */
  replay?: {
    variant: string;
    groups: number;
    hit_rate_before: number;
    hit_rate_after: number;
  };
}

export const aiPickUserWeights = pgTable("ai_pick_user_weights", {
  user_id: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  weights: jsonb("weights").$type<AiPickWeights>().notNull(),
  fitted_at: timestamp("fitted_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
  metadata: jsonb("metadata").$type<AiPickWeightsMetadata>().notNull().default({} as any),
});

/** How the taste model was adopted (foto-aesthetik.md, stage 7). */
export interface AiPickTasteMetadata {
  groups: number;
  pairs: number;
  ridge_lambda: number;
  train_pair_accuracy: number;
  hit_rate_before: number;
  hit_rate_after: number;
}

// The user's personal taste model: weights on the CLIP vector, learnt from
// their own reviewed groups. The auto-pick adds (weights · vector − offset) /
// base_weight to the formula score. No row: the formula alone.
export const aiPickTasteModel = pgTable("ai_pick_taste_model", {
  user_id: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  version: text("version").notNull(),
  weights: jsonb("weights").$type<number[]>().notNull(),
  base_weight: doublePrecision("base_weight").notNull(),
  offset: doublePrecision("offset").notNull(),
  metadata: jsonb("metadata").$type<AiPickTasteMetadata>().notNull(),
  fitted_at: timestamp("fitted_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});

// ========== Albums ==========

export const albums = pgTable("albums", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  // Optional event label derived from the source folder (e.g. "Hochzeit" from
  // "2020-06 Hochzeit"). Only populated by the library auto-album feature;
  // manual albums leave it null.
  event_name: text("event_name"),
  cover_photo_id: integer("cover_photo_id")
    .references(() => photos.id, { onDelete: "set null" }),
  display_mode: text("display_mode").notNull().default("grid"), // 'grid' | 'map'
  // True for an album that already shared its name with an older album of the
  // same owner when names became unique (migration 0278). Those pairs stay as
  // they were; the flag only exempts them from the unique index below and is
  // cleared when the album gets a new name.
  legacy_duplicate_name: boolean("legacy_duplicate_name").notNull().default(false),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string" }).defaultNow(),
}, (table) => [
  // One album per name and owner, ignoring case and surrounding spaces
  // (albumNameTaken in photo/photo.service.ts checks the same key first).
  uniqueIndex("albums_owner_name_unique")
    .on(table.user_id, sql`lower(btrim(${table.name}))`)
    .where(sql`NOT ${table.legacy_duplicate_name}`),
]);

// ========== Album Photos (Many-to-Many) ==========

export const albumPhotos = pgTable(
  "album_photos",
  {
    album_id: integer("album_id")
      .notNull()
      .references(() => albums.id, { onDelete: "cascade" }),
    photo_id: integer("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    added_by_user_id: integer("added_by_user_id").references(() => users.id, { onDelete: "set null" }),
    added_at: timestamp("added_at", { mode: "string" }).defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.album_id, table.photo_id] })]
);

// ========== Album Public Links ==========

export const albumPublicLinks = pgTable("album_public_links", {
  id: serial("id").primaryKey(),
  album_id: integer("album_id")
    .notNull()
    .references(() => albums.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  created_by_user_id: integer("created_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string" }),
  // Soft-delete marker — see migration 0092 / issue #435. Keeping the row
  // (and its token) lets a previously-shared URL come back to life when
  // the owner re-creates the link, instead of issuing a fresh token.
  disabled_at: timestamp("disabled_at", { mode: "string" }),
});

// ========== Album Shares ==========

export const albumShares = pgTable(
  "album_shares",
  {
    album_id: integer("album_id")
      .notNull()
      .references(() => albums.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    access_level: text("access_level").notNull().default("read"),
    invited_by_user_id: integer("invited_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [primaryKey({ columns: [table.album_id, table.user_id] })]
);

// ========== Album User Settings (Preferences) ==========

export const albumUserSettings = pgTable(
  "album_user_settings",
  {
    album_id: integer("album_id")
      .notNull()
      .references(() => albums.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    hide_mode: text("hide_mode").notNull().default("mine"), // 'mine' | 'all'
    active_view: text("active_view").notNull().default("all"), // 'all' | 'favorites' | 'by_user'
    view_config: jsonb("view_config"),
    // Per-album override of users.adopt_group_reviews: NULL inherits the
    // user default, 'on' / 'off' decide for groups whose members live in
    // this album. 'off' wins over 'on' when several albums disagree.
    group_review_adoption: text("group_review_adoption"), // 'on' | 'off' | null
        cover_photo_id: integer("cover_photo_id").references(() => photos.id, { onDelete: "set null" }),
  },
  (table) => [primaryKey({ columns: [table.album_id, table.user_id] })]
);

// ========== Photo Transformations (AI crop/exposure suggestions + per-user recipes) ==========
//
// See documentation/photos-ai-transforms.md. Originals are never overwritten; user
// recipes live here, and the AI suggestion payload is shared per photo.

export type PhotoTransformCrop = { x: number; y: number; w: number; h: number };

export type PhotoTransformAspectRatio =
  | "1:1"
  | "4:5"
  | "5:4"
  | "3:4"
  | "4:3"
  | "16:9"
  | "9:16";

export interface PhotoTransformSuggestionsPayload {
  // One crop per supported aspect ratio. Missing keys mean the subject hull
  // didn't fit that ratio at this orientation; the client should fall back
  // to the cropper UI for that one.
  crops: Partial<Record<PhotoTransformAspectRatio, PhotoTransformCrop>>;
  exposure: number;     // EV, e.g. -2..+2
  contrast: number;     // -1..+1
  gamma: number;        // multiplicative, default 1
  white_point?: number; // 0..1, optional
  black_point?: number; // 0..1, optional
}

export const photoTransformSuggestions = pgTable("photo_transform_suggestions", {
  photo_id: integer("photo_id")
    .primaryKey()
    .references(() => photos.id, { onDelete: "cascade" }),
  payload: jsonb("payload").$type<PhotoTransformSuggestionsPayload>().notNull(),
  model_version: text("model_version").notNull(),
  computed_at: timestamp("computed_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});

export const photoTransforms = pgTable(
  "photo_transforms",
  {
    id: serial("id").primaryKey(),
    photo_id: integer("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // 'ai' = materialised from a suggestion. 'user' = composed in the editor.
    // 'adopted' = copied from another user's row (adopted_from points to it).
    source: text("source").notNull(),
    // Self-reference FK (defined in SQL only — drizzle struggles with circular
    // references at table-definition time). ON DELETE SET NULL so adopted
    // recipes survive deletion of the source.
    adopted_from: integer("adopted_from"),
    crop: jsonb("crop").$type<PhotoTransformCrop>(),
    rotation: integer("rotation").notNull().default(0), // 0 | 90 | 180 | 270
    exposure: real("exposure").notNull().default(0),
    contrast: real("contrast").notNull().default(0),
    gamma: real("gamma").notNull().default(1),
    white_point: real("white_point"),
    black_point: real("black_point"),
    applied_at: timestamp("applied_at", { withTimezone: true, mode: "string" }),
    created_at: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("photo_transforms_photo_user_uniq").on(table.photo_id, table.user_id),
    index("photo_transforms_user_id_idx").on(table.user_id),
  ]
);

// Per-photo POI matches produced by the osm-admin POI matcher (Epic #383).
// The (photo_id, qid|osm_ref) uniqueness + the score-sorted index are
// declared in raw SQL (migration 0087) — drizzle's coalesce-in-index
// support isn't strong enough.
export const photoPoiMatches = pgTable("photo_poi_matches", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  photo_id: integer("photo_id")
    .notNull()
    .references(() => photos.id, { onDelete: "cascade" }),
  qid: text("qid"),
  osm_ref: text("osm_ref").notNull(),
  name: text("name").notNull(),
  name_de: text("name_de"),
  distance_m: real("distance_m"),
  heading_match: real("heading_match"),
  match_score: real("match_score").notNull(),
  ambiguous: boolean("ambiguous").notNull().default(false),
  source: text("source").notNull(),
  region_slug: text("region_slug"),
  created_at: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ========== Photo OCR (text in photos) ==========

/**
 * One recognised line of text in a photo, with its geometry relative to the
 * image (0..1 on both axes) so it survives thumbnails, fullscreen and the
 * downscale the OCR service applies before recognition.
 *
 * `polygon` is the detector's own quadrilateral — text on a sign photographed
 * at an angle is not axis-aligned — and the box is the rectangle around it,
 * for callers that only need a rough position.
 */
/** A point on a photo, relative to its width and height (0..1). */
export interface PhotoOcrPoint {
  x: number;
  y: number;
}

export interface PhotoOcrBlock {
  text: string;
  /** Recogniser confidence for this line, 0..1. */
  confidence: number;
  /**
   * The four corner points, relative to the image. Objects rather than [x, y]
   * pairs: this shape is returned by GET /photos/:id/ocr, and Encore's schema
   * parser takes neither tuples nor bare nested arrays in an API payload —
   * the same reason photos.auto_crop is an object.
   */
  polygon: PhotoOcrPoint[];
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// One row per photo that went through text recognition — including photos
// with no text on them, which is what tells the queue not to look again.
// `blocks` holds the recognised lines with their geometry, relative to the
// image (0..1) so the frontend can map them onto whatever size it renders.
// `full_text` is the same text as one string, and is what search reads: the
// `text_tsv` column and its GIN index are added by migration 0201 and
// maintained by a trigger (drizzle has no first-class tsvector support, and a
// generated column fails the whole INSERT on Postgres's 1 MB lexeme cap — see
// migration 0155 for that lesson in the documents table).
export const photoOcr = pgTable("photo_ocr", {
  photo_id: integer("photo_id")
    .primaryKey()
    .references(() => photos.id, { onDelete: "cascade" }),
  blocks: jsonb("blocks").$type<PhotoOcrBlock[]>().notNull().default(sql`'[]'::jsonb`),
  full_text: text("full_text").notNull().default(""),
  /** Character-weighted mean confidence over all recognised lines (0..1). */
  mean_confidence: real("mean_confidence").notNull().default(0),
  /** Long edge the photo was scaled to for recognition, for later re-runs. */
  scanned_long_side: integer("scanned_long_side"),
  created_at: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ========== Scan Queue ==========

export const scanServiceEnum = pgEnum("scan_service", ["embedding", "face_detection", "face_assignment", "landmark", "quality", "geocoding", "thumbnail", "poi_detection", "text_ocr", "face_landmarks"]);
export const scanStatusEnum = pgEnum("scan_status", ["pending", "processing", "failed", "done"]);

export const photoScanQueue = pgTable("photo_scan_queue", {
  id: serial("id").primaryKey(),
  photo_id: integer("photo_id")
    .notNull()
    .references(() => photos.id, { onDelete: "cascade" }),
  user_id: integer("user_id")
    .references(() => users.id, { onDelete: "cascade" }),
  service: scanServiceEnum("service").notNull(),
  status: scanStatusEnum("status").notNull().default("pending"),
  priority: integer("priority").notNull().default(2),
  force: boolean("force").notNull().default(false),
  attempts: integer("attempts").notNull().default(0),
  error_msg: text("error_msg"),
  enqueued_at: timestamp("enqueued_at", { mode: "string" }).notNull().defaultNow(),
  started_at: timestamp("started_at", { mode: "string" }),
  finished_at: timestamp("finished_at", { mode: "string" }),
});

// ========== Library Scan Queue ==========

export const libraryScanQueue = pgTable("library_scan_queue", {
  id: serial("id").primaryKey(),
  library_id: integer("library_id")
    .notNull()
    .references(() => photoLibraries.id, { onDelete: "cascade" }),
  status: scanStatusEnum("status").notNull().default("pending"),
  // When true the worker also runs reconcileLibrary() before scanLibrary().
  reconcile: boolean("reconcile").notNull().default(false),
  attempts: integer("attempts").notNull().default(0),
  error_msg: text("error_msg"),
  enqueued_at: timestamp("enqueued_at", { mode: "string" }).notNull().defaultNow(),
  started_at: timestamp("started_at", { mode: "string" }),
  finished_at: timestamp("finished_at", { mode: "string" }),
  // Post-run counts from ScanReport (null while pending/processing).
  scanned: integer("scanned"),
  imported: integer("imported"),
  skipped_duplicate: integer("skipped_duplicate"),
  skipped_unsupported: integer("skipped_unsupported"),
  skipped_empty: integer("skipped_empty"),
  errors: integer("errors"),
  removed: integer("removed"),
  total: integer("total"),
});

// ========== Documents ==========

export const documentStatusEnum = pgEnum("document_status", [
  "pending",
  "extracting",
  "classifying",
  "ready",
  "failed",
  // The PDF needs an open ("user") password we don't have. The pipeline
  // parks the document here until the user supplies it via the unlock
  // endpoint (migration 0104).
  "encrypted",
]);

export const documentJobServiceEnum = pgEnum("document_job_service", [
  "text_extract",
  "classify",
  "embed",
  "receipt_ocr",
  // Backfill of document_page_words for documents extracted before positions
  // were kept (#1531); yields to text_extract.
  "page_words",
  // Values read off tax evidence per form field (steuer-ausfuellhilfe, stage 2).
  "tax_values",
  // The model's judgement of a Beleg after the guided tax return (steuer-durchgang, stage 5).
  "tax_check",
  // Details of a rented property read off old tax returns and contracts (steuer-vermietung, stage 4).
  "property_facts",
  // A farm, its assets and parcels read off documents (steuer-landwirtschaft).
  "business_facts",
]);

export const documentJobStatusEnum = pgEnum("document_job_status", [
  "pending",
  "processing",
  "failed",
  "done",
]);

export const documentSuggestionStatusEnum = pgEnum("document_suggestion_status", [
  "open",
  "accepted",
  "rejected",
]);

export const documentTaxSourceEnum = pgEnum("document_tax_source", [
  "ai",
  "cloud",
  "user",
]);

// Provenance of a document's category assignment (migration 0132). Three-tier:
// 'ai' (raw local Qwen guess) < 'cloud' (Claude-verified via the offline
// Cloud-Teacher) < 'user' (human-pinned). Replaces `attributes_reviewed` as the
// category-guard source — see documentation/design/cloud-teacher-gold-set.md.
// Trust tiers for the category assignment, weakest first: 'ai' (local
// classifier guess) < 'system' (assigned by the application from how the
// document arrived — see receipt capture, migration 0151) < 'cloud'
// (Claude-verified) < 'user' (human). runClassify may overwrite 'ai' only.
export const documentCategorySourceEnum = pgEnum("document_category_source", [
  "ai",
  "system",
  "cloud",
  "user",
]);

export const documentVisibilityEnum = pgEnum("document_visibility", [
  "private",
  "group",
]);

export const receiptOcrStateEnum = pgEnum("receipt_ocr_state", [
  "pending",
  "booked",
  "incomplete",
  "failed",
]);

export const groupMemberRoleEnum = pgEnum("group_member_role", [
  "owner",
  "member",
]);

// A group groups users who share a pool of documents (visibility='group').
// The slug is used both as the URL path and as the filesystem directory name.
export const groups = pgTable("groups", {
  id: serial("id").primaryKey(),
  slug: text("slug").unique().notNull(),
  name: text("name").notNull(),
  // The group is a household (#1647): its members share utility meters and
  // the meter settings behind costs and reports.
  household: boolean("household").notNull().default(false),
  created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
});

export const groupMembers = pgTable(
  "group_members",
  {
    group_id: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: groupMemberRoleEnum("role").notNull().default("member"),
    joined_at: timestamp("joined_at", { mode: "string" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.group_id, table.user_id] })]
);

export const documentCategories = pgTable("document_categories", {
  id: serial("id").primaryKey(),
  slug: text("slug").unique().notNull(),
  name: text("name").notNull(),
  parent_id: integer("parent_id").references((): any => documentCategories.id, { onDelete: "set null" }),
  icon: text("icon"),
  sort_order: integer("sort_order").notNull().default(0),
});

export const documents = pgTable("documents", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  sha256: text("sha256").unique().notNull(),
  original_filename: text("original_filename").notNull(),
  mime_type: text("mime_type").notNull(),
  size_bytes: integer("size_bytes").notNull(),
  disk_path: text("disk_path").notNull(),
  uploaded_at: timestamp("uploaded_at", { mode: "string" }).defaultNow(),
  status: documentStatusEnum("status").notNull().default("pending"),
  // AI-produced fields (nullable until the worker has run).
  category_id: integer("category_id").references(() => documentCategories.id, { onDelete: "set null" }),
  title: text("title"),
  // ISO date-only (YYYY-MM-DD) — date printed on the document itself, if detected.
  doc_date: text("doc_date"),
  sender: text("sender"),
  document_number: text("document_number"),
  // Canonical correspondent identity derived from `sender` (institution level,
  // e.g. "musterversicherung"/"Musterversicherung"; see documents/correspondent.ts). Persisted so the
  // document list can filter/group by correspondent without re-deriving.
  // Populated by `relocateDocument`, so the "Dateinamen aktualisieren" backfill
  // fills it for the whole corpus (migration 0130).
  correspondent_slug: text("correspondent_slug"),
  correspondent_display: text("correspondent_display"),
  summary: text("summary"),
  extracted_text: text("extracted_text"),
  classification_confidence: real("classification_confidence"),
  // Document-type facet (Dokumentart), orthogonal to the category taxonomy
  // (migration 0139). One value per document, validated in the service layer
  // against documents/document-types.ts (no enum). Nullable until a
  // (re-)classification writes it; a document the classifier can't type stays
  // NULL rather than a forced "sonstiges".
  document_type: text("document_type"),
  document_type_confidence: real("document_type_confidence"),
  // When true, `text_extract` skips the PDF text layer and always runs
  // OCR. Used to recover documents whose pre-baked text layer lost its
  // spaces (see migration 0028).
  force_ocr: boolean("force_ocr").notNull().default(false),
  // Which path produced `extracted_text` — 'text_layer' | 'ocr' | 'mixed' —
  // and how well the OCR pass read, when it ran (migration 0154). Diagnostics
  // only: nothing decides anything on them. They exist so "which documents
  // needed OCR?" is answerable in SQL, which targeted re-extraction and any
  // before/after measurement of an OCR change both start from.
  // What the vision model read off page 1's letterhead, and where each reading
  // was located in the page's own OCR words (migration 0156). Written by
  // text_extract, read by classify: the two run as separate jobs, and the
  // evidence a reading rests on — the page raster and the word boxes — exists
  // only inside text_extract. NULL means no reading was taken (stage off, or
  // the document predates it), which is not the same as a reading that found
  // nothing.
  letterhead: jsonb("letterhead").$type<DocumentLetterhead>(),
  text_source: text("text_source"),
  ocr_mean_confidence: real("ocr_mean_confidence"),
  // Pages present vs. pages OCR actually reached (migration 0155). Unequal
  // means the OCR time budget truncated the document — which otherwise looks
  // exactly like a complete extraction from the outside: partial text, status
  // 'ready', no error anywhere.
  pages_total: integer("pages_total"),
  pages_ocred: integer("pages_ocred"),
  // Tax-return metadata (migration 0029). Filled by the LLM classifier;
  // the user can override via the tax-detail endpoint (flips
  // `tax_reviewed` to true). Section assignments live in the N:M
  // join table `document_tax_sections` below.
  tax_relevant: boolean("tax_relevant").notNull().default(false),
  // Role of the document for the return (migration 0261,
  // documentation/plans/steuer-belegrolle.md): 'beleg' is the evidence
  // (tax_relevant = true), 'bezug' concerns a tax matter and keeps its
  // sections but never counts, 'keine' has no tax relation.
  tax_role: text("tax_role").$type<"beleg" | "bezug" | "keine">().notNull().default("keine"),
  tax_year: integer("tax_year"),
  tax_year_confidence: real("tax_year_confidence"),
  tax_reviewed: boolean("tax_reviewed").notNull().default(false),
  // Soft "please check whether you actually paid this deductible expense" signal
  // (migration 0136). Set by runClassify when a document concerns a Bezugsperson
  // AND carries a personal-deduction tax section. Kept SEPARATE from
  // classification_confidence so the work-item basket only reacts to genuine
  // category uncertainty; surfaced instead as a filter in the tax area. Cleared
  // when the user pins the tax fields (tax_reviewed = true).
  tax_review_needed: boolean("tax_review_needed").notNull().default(false),
  // When set, this tax document belongs to the referenced Bezugsperson's own
  // tax return ("Steuerakte") — e.g. an adult child filing their own return —
  // and is excluded from the user's review queue (migration 0146).
  tax_return_person_id: integer("tax_return_person_id").references(
    () => userSubjectPersons.id,
    { onDelete: "set null" },
  ),
  // When true, a human has pinned the editable attributes (title, doc_date,
  // sender, document_number, summary, category) via the edit dialog and a
  // re-classify must not overwrite them (migration 0101). Mirrors
  // `tax_reviewed` for the tax fields.
  attributes_reviewed: boolean("attributes_reviewed").notNull().default(false),
  // Markdown of a text document written in the app (migration 0266,
  // documents/text-documents.ts). The PDF at `disk_path` is rendered from it
  // on every save. NULL for uploaded and imported documents.
  markdown_source: text("markdown_source"),
  // Provenance of the category assignment (migration 0132): 'ai' < 'cloud' <
  // 'user'. The offline Cloud-Teacher writes 'cloud'; the edit dialog writes
  // 'user'. Intended as the category-guard source that supersedes the
  // attributes_reviewed boolean once the classify path is wired to it
  // (documentation/design/cloud-teacher-gold-set.md, step 4). Backfilled to 'user' for
  // rows that were attributes_reviewed at migration time.
  category_source: documentCategorySourceEnum("category_source").notNull().default("ai"),
  // Classify-time diagnostics (migration 0153). Three layers sit above the
  // model's answer (content rule > sender rule > learned rule, see
  // document-ops.ts), and a slug the model invents resolves to no row and
  // silently keeps the previous category. Until now the only record of any of
  // that was a console.log, so once the container restarted it became
  // impossible to tell whether a stored category came from the model or from a
  // rule — which is exactly what the 2026-08-24 audit needed to know and could
  // not answer.
  //
  // `classifier_raw_category_slug` is what the model returned, verbatim and
  // before any rule or lookup. `category_decided_by` names the layer that
  // produced the stored category: 'model', 'content_rule', 'sender_rule',
  // 'learned', 'unresolved_slug' (the chosen slug matched no category) or
  // 'pinned' (a human/cloud/system label meant the classifier was not applied).
  // Plain text rather than an enum on purpose: adding a value to a pgEnum needs
  // its own migration and cannot be used in the transaction that adds it
  // (migration 0151 hit exactly that), and this list will grow as layers do.
  classifier_raw_category_slug: text("classifier_raw_category_slug"),
  category_decided_by: text("category_decided_by"),
  // Manual "queue for Cloud-Teacher" flag (migration 0133). A user who finds a
  // document hard to classify sets this; the offline Cloud-Teacher picks flagged
  // documents first (priority bucket) and clears the flag once it writes a label.
  // Only actionable while the category is still untrusted (category_source='ai'
  // AND attributes_reviewed=false); otherwise the teacher skips it.
  teacher_requested: boolean("teacher_requested").notNull().default(false),
  teacher_requested_at: timestamp("teacher_requested_at", { mode: "string" }),
  // Access control (migration 0036/0069). `visibility` drives who can see
  // the document; `group_id` must be set iff visibility='group'
  // (DB CHECK constraint). `user_id` stays as the uploader regardless.
  visibility: documentVisibilityEnum("visibility").notNull().default("private"),
  group_id: integer("group_id").references(() => groups.id, { onDelete: "restrict" }),
  // Last failure reason from the worker pipeline. Set by markDocumentFailed,
  // cleared whenever the document re-enters the pipeline (reclassify) so a
  // stale error never lingers on a healthy document.
  last_error: text("last_error"),
  // Free-form human notes on the document. Shared document metadata —
  // independent of the per-user follow-up feature (issue #750).
  notes: text("notes"),
  // The folder the file came from, relative to the inbox root or to the
  // uploaded folder (migration 0231, #1477): `/`-separated, no leading slash,
  // NULL for a file dropped on its own at the root. Data about the document,
  // not a filing location — `disk_path` alone says where the file lives.
  source_folder: text("source_folder"),
  // Contract, policy, customer and case numbers found in the text (#1479,
  // migration 0233): `[{ kind, value, normalized, source }]`, see
  // documents/reference-numbers.ts. Separate from `document_number`, which is
  // the document's own "#1234" sticker only.
  reference_numbers: jsonb("reference_numbers").$type<DocumentReferenceNumber[]>().notNull().default([]),
  // Cached, lowercase, space-separated list of the document's tag names.
  // Kept in sync by triggers on document_tag_links and document_tags
  // (migration 0090) so the generated text_tsv column can fold tags
  // into the full-text index without referencing other tables.
  tags_text: text("tags_text").notNull().default(""),
  // NOTE: the generated `text_tsv tsvector` column and its GIN index are
  // (re)defined by migration 0099 over title || sender || document_number ||
  // tags_text || extracted_text and accessed only via raw SQL (drizzle-orm
  // has no first-class tsvector support).
  // Receipt OCR async pipeline (migration 0113).
  // `receipt_ocr_state` tracks background processing for receipt documents.
  // `receipt_account_id` stores the cash account chosen when photographing.
  // `receipt_transaction_id` is the idempotency anchor — set once the
  // auto-created transaction exists, preventing duplicate bookings.
  receipt_ocr_state: receiptOcrStateEnum("receipt_ocr_state"),
  receipt_account_id: integer("receipt_account_id").references(() => financeAccount.id, { onDelete: "set null" }),
  // FK to finance_transaction declared in migration SQL only to avoid circular reference.
  receipt_transaction_id: bigint("receipt_transaction_id", { mode: "number" }),
});

// 1:1 structured extraction result from receipt-OCR pipeline (migration 0113).
// Kept separate from `documents` to avoid growing that table with nullable
// receipt-only columns.
export const documentReceiptExtraction = pgTable(
  "document_receipt_extraction",
  {
    id: serial("id").primaryKey(),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" })
      .unique(),
    amount: numeric("amount", { precision: 14, scale: 2 }),
    items: jsonb("items").$type<Array<{ name: string; amount: number }>>().notNull().default([]),
    ocr_confidence: real("ocr_confidence"),
    amount_confidence: real("amount_confidence"),
    amount_source: text("amount_source"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
);

// N:M mapping of a document to one or more German tax-return sections
// (Anlagen / Abzugsbereiche). Slug values are NOT a Postgres enum —
// they are validated in the service layer against
// `documents/tax-sections.ts`, so new sections don't need a migration.
export const documentTaxSections = pgTable(
  "document_tax_sections",
  {
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    tax_section: text("tax_section").notNull(),
    confidence: real("confidence"),
    source: documentTaxSourceEnum("source").notNull().default("ai"),
    created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.document_id, table.tax_section] })]
);

export const documentTags = pgTable("document_tags", {
  id: serial("id").primaryKey(),
  name: text("name").unique().notNull(),
  color: text("color"),
});

// Household-global correspondent overrides (migration 0131). When a document's
// normalised sender contains `sender_pattern`, the correspondent resolver forces
// the given identity instead of consulting the built-in registry — so a user can
// unify or correct how senders map to correspondent folders/filters. See
// documents/correspondent-overrides.ts.
export const documentCorrespondentOverrides = pgTable("document_correspondent_overrides", {
  id: serial("id").primaryKey(),
  // Already-normalised sender fragment (lowercase, [a-z0-9äöüß] only).
  sender_pattern: text("sender_pattern").unique().notNull(),
  correspondent_slug: text("correspondent_slug").notNull(),
  correspondent_display: text("correspondent_display").notNull(),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
});

// Household-global sender → category rule overrides (migration 0141). Lets a
// user pin household-specific senders (employer, parish, …) to a taxonomy
// category without hard-coding those institution names in the public source
// tree. The only source of sender rules; see
// documents/sender-rule-overrides.ts and documents/sender-rules.ts.
export const documentSenderRuleOverrides = pgTable("document_sender_rule_overrides", {
  id: serial("id").primaryKey(),
  note: text("note"),
  sender_pattern: text("sender_pattern").notNull(),
  require_any: text("require_any").array(),
  exclude_any: text("exclude_any").array(),
  category: text("category").notNull(),
  sort_order: integer("sort_order").notNull().default(0),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
});

// One row per one-time import (migration 0274). The seed once copied the
// former built-in sender rules and correspondents into the override tables;
// the import code is gone, the rows stay as a record of when it ran.
export const documentSenderRuleImports = pgTable("document_sender_rule_imports", {
  key: text("key").primaryKey(),
  rule_count: integer("rule_count").notNull(),
  imported_at: timestamp("imported_at", { mode: "string" }).notNull().defaultNow(),
});

// Per-user "Bezugspersonen" — maps a literal name as it appears on
// documents to a relationship tag (mutter, vater, …). The classify
// step forwards this list to the LLM so address/recipient matches
// auto-tag the document. Added by migration 0091.
export const userSubjectPersons = pgTable("user_subject_persons", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  full_name: text("full_name").notNull(),
  relation_tag: text("relation_tag").notNull(),
  relation_kind: text("relation_kind")
    .$type<"self" | "spouse" | "child" | "parent" | "sibling" | "ward" | "other">()
    .notNull()
    .default("other"),
  birth_date: text("birth_date"),
  in_household: boolean("in_household").notNull().default(false),
  tax_cost_bearer: text("tax_cost_bearer")
    .$type<"user" | "person" | "unknown">()
    .notNull()
    .default("unknown"),
  requires_tax_review: boolean("requires_tax_review").notNull().default(false),
  requires_tax_review_override: boolean("requires_tax_review_override"),
  // NULL = no own tax return. A year means: this person's tax documents with
  // tax_year >= this value belong to their own return ("Steuerakte"), not the
  // user's (migration 0146).
  own_tax_return_from_tax_year: integer("own_tax_return_from_tax_year"),
  // Church tax rate in percent (8 or 9), null = no church tax (migration 0335).
  church_tax_pct: integer("church_tax_pct"),
  created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string" }).notNull().defaultNow(),
});

export const userAssessmentSettings = pgTable("user_assessment_settings", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  assessment_type: text("assessment_type")
    .$type<"zusammen" | "einzeln" | "unknown">()
    .notNull()
    .default("unknown"),
  valid_from_tax_year: integer("valid_from_tax_year"),
  created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string" }).notNull().defaultNow(),
});

// N:M mapping of a document to the owner's Bezugspersonen. Populated
// deterministically at classify time (name found in the text → source='ai')
// and manually via the edit dialog (source='user'). User rows survive a
// re-classify; AI rows are replaced. Added by migration 0102.
export const documentSubjectPersons = pgTable(
  "document_subject_persons",
  {
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    subject_person_id: integer("subject_person_id")
      .notNull()
      .references(() => userSubjectPersons.id, { onDelete: "cascade" }),
    source: text("source").$type<"ai" | "cloud" | "user">().notNull().default("ai"),
    created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.document_id, table.subject_person_id] })]
);

// Explicit "the user removed this Bezugsperson from this document" markers
// (migration 0138). Written when a save deselects an existing link; read by
// runClassify so neither the deterministic name detection nor the learned
// sender-memory merge re-links the person. Re-adding the person manually
// deletes the row again.
export const documentSubjectPersonRemovals = pgTable(
  "document_subject_person_removals",
  {
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    subject_person_id: integer("subject_person_id")
      .notNull()
      .references(() => userSubjectPersons.id, { onDelete: "cascade" }),
    created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.document_id, table.subject_person_id] })]
);

export const documentTagLinks = pgTable(
  "document_tag_links",
  {
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    tag_id: integer("tag_id")
      .notNull()
      .references(() => documentTags.id, { onDelete: "cascade" }),
    // Origin of the link: 'ai' rows are owned by the classifier and replaced
    // on every re-classify; 'user' rows are human-curated and must survive a
    // re-classify; 'cloud' rows come from the offline Cloud-Teacher. See
    // migration 0100/0132 and documents/document-ops.ts.
    source: text("source").$type<"ai" | "cloud" | "user">().notNull().default("ai"),
  },
  (table) => [primaryKey({ columns: [table.document_id, table.tag_id] })]
);

// ─── Sammelmappen (document collections, migration 0175) ────────────────────

/**
 * A named folder of documents that produces one PDF.
 *
 * Membership is N:M on purpose — the same document belongs in the tax folder
 * and in the folder that goes to the insurer, and what is true of it differs
 * between the two (its place in the order, which pages are left out). Those
 * facts live on `documentCollectionItems`, never on the document.
 */
export const documentCollections = pgTable("document_collections", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  /** Free-form covering note, printed under the title on the cover page. */
  notes: text("notes"),
  /**
   * Summary across the member documents, written by the llm-service.
   * `summary_stale` is set by every membership change and cleared by the
   * background job, so the cover never carries a summary of a folder that has
   * moved on since. `summary_error` keeps a permanently failing job
   * distinguishable from a collection nobody has summarised yet.
   */
  summary: text("summary"),
  summary_generated_at: timestamp("summary_generated_at", { mode: "string", withTimezone: true }),
  summary_stale: boolean("summary_stale").notNull().default(true),
  summary_error: text("summary_error"),
  /** Failed tries since the last summary; three and the job waits for the next change. */
  summary_failures: integer("summary_failures").notNull().default(0),
  summary_failed_at: timestamp("summary_failed_at", { mode: "string", withTimezone: true }),
  /** Which parts of the front matter the generated PDF carries. */
  include_cover: boolean("include_cover").notNull().default(true),
  include_toc: boolean("include_toc").notNull().default(true),
  include_summary: boolean("include_summary").notNull().default(true),
  /**
   * Same access model as `documents` — private, or shared with one group
   * (DB CHECK ties `group_id` to `visibility='group'`). The member documents
   * keep their own visibility: a collection never widens access to what is
   * inside it, and a member the reader may not see is skipped on export.
   */
  visibility: documentVisibilityEnum("visibility").notNull().default("private"),
  group_id: integer("group_id").references(() => groups.id, { onDelete: "restrict" }),
  // A dossier (#1480, migration 0234) is a collection with a membership rule:
  // documents matching `rule` join after classification. See
  // documents/dossiers.ts for the rule's shape and semantics.
  kind: text("kind").$type<CollectionKind>().notNull().default("manual"),
  rule: jsonb("rule").$type<CollectionRule>(),
  // Automatic order (migration 0241, documents/collection-sort.ts). NULL =
  // the order set by hand; otherwise positions follow these keys.
  sort_order: jsonb("sort_order").$type<CollectionSortKey[]>(),
  /**
   * What the collection may hold (#1548, migration 0242): one entity type, or
   * NULL for any. Every collection made before was a document folder.
   */
  entity_type: text("entity_type").$type<CollectionEntityType | null>().default("document"),
  /** Set when a finished collection leaves the default view (#1548). */
  archived_at: timestamp("archived_at", { mode: "string", withTimezone: true }),
  /** Who made it: a person, or the assistant (#1532). */
  created_by: text("created_by").$type<"user" | "assistant">().notNull().default("user"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/** Every type a collection can hold (#1548). Documents keep their own table. */
export type CollectionEntityType =
  | "document"
  | "photo"
  | "album"
  | "transaction"
  | "security"
  | "meter"
  | "meter_reading"
  | "home_system"
  | "home_part";

/** The types held in `collection_members` — everything but documents. */
export type CollectionMemberType = Exclude<CollectionEntityType, "document">;

/**
 * A collection member that is not a document (#1548, migration 0242).
 *
 * Polymorphic on purpose: one column points into six tables, so there is no
 * foreign key; triggers on those tables delete the membership with the row.
 * Documents stay in `document_collection_items`, whose membership carries
 * what only a document has in a folder (PDF order, pages, redactions).
 */
export const collectionMembers = pgTable(
  "collection_members",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    collection_id: integer("collection_id")
      .notNull()
      .references(() => documentCollections.id, { onDelete: "cascade" }),
    entity_type: text("entity_type").$type<CollectionMemberType>().notNull(),
    entity_id: bigint("entity_id", { mode: "number" }).notNull(),
    joined_by: text("joined_by").$type<"user" | "rule">().notNull().default("user"),
    added_by: integer("added_by").references(() => users.id, { onDelete: "set null" }),
    added_at: timestamp("added_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("collection_members_member_key").on(
      table.collection_id,
      table.entity_type,
      table.entity_id,
    ),
    index("collection_members_entity_idx").on(table.entity_type, table.entity_id),
  ],
);

/** What one reader keeps about a collection: their star and when they last opened it. */
export const collectionUserState = pgTable(
  "collection_user_state",
  {
    collection_id: integer("collection_id")
      .notNull()
      .references(() => documentCollections.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    favourite: boolean("favourite").notNull().default(false),
    last_opened_at: timestamp("last_opened_at", { mode: "string", withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.collection_id, table.user_id] })],
);

/**
 * A named set of export options kept with a collection (#1548, stage 6,
 * migration 0244). The options are `collections/export-options.ts`'s
 * `ExportOptions`; the same profile later drives sending, the share link and
 * the scheduled export.
 */
export const collectionExportProfiles = pgTable("collection_export_profiles", {
  id: serial("id").primaryKey(),
  collection_id: integer("collection_id")
    .notNull()
    .references(() => documentCollections.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  options: jsonb("options").$type<Record<string, unknown>>().notNull(),
  created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * One export run of a collection for one reader (#1548, stage 6). The file
 * lives on disk (collections/exports.ts) until `expires_at`; the row says how
 * the run went and what was left out.
 */
export const collectionExports = pgTable("collection_exports", {
  id: serial("id").primaryKey(),
  collection_id: integer("collection_id")
    .notNull()
    .references(() => documentCollections.id, { onDelete: "cascade" }),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  profile_id: integer("profile_id").references(() => collectionExportProfiles.id, { onDelete: "set null" }),
  options: jsonb("options").$type<Record<string, unknown>>().notNull(),
  status: text("status").$type<"running" | "done" | "failed">().notNull(),
  filename: text("filename"),
  mime_type: text("mime_type"),
  size_bytes: bigint("size_bytes", { mode: "number" }),
  item_count: integer("item_count").notNull().default(0),
  skipped: jsonb("skipped")
    .$type<Array<{ entity_type: string; entity_id: number; reason: string }>>()
    .notNull()
    .default([]),
  error: text("error"),
  document_id: integer("document_id").references(() => documents.id, { onDelete: "set null" }),
  started_at: timestamp("started_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  finished_at: timestamp("finished_at", { mode: "string", withTimezone: true }),
  expires_at: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  /** A link for people without an account, valid as long as the file (#1548, stage 7). */
  download_token: text("download_token"),
});

/**
 * A scheduled export of a collection (#1548, stage 9, migration 0252): when
 * it runs (weekly on `weekday`, monthly on `day`, yearly on `month`/`day`),
 * what it takes (all members, or those dated in the elapsed period) and where
 * the file goes (kept as a run, filed as a document, mailed).
 */
export const collectionSchedules = pgTable("collection_schedules", {
  id: serial("id").primaryKey(),
  collection_id: integer("collection_id")
    .notNull()
    .references(() => documentCollections.id, { onDelete: "cascade" }),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  profile_id: integer("profile_id").references(() => collectionExportProfiles.id, { onDelete: "set null" }),
  options: jsonb("options").$type<Record<string, unknown>>().notNull(),
  cadence: text("cadence").$type<"weekly" | "monthly" | "yearly">().notNull(),
  weekday: integer("weekday"),
  day: integer("day"),
  month: integer("month"),
  scope: text("scope").$type<"all" | "period">().notNull(),
  save_as_document: boolean("save_as_document").notNull().default(false),
  recipients: text("recipients").array().notNull().default(sql`'{}'::text[]`),
  single_files: boolean("single_files").notNull().default(false),
  /** Mails from the owner's own address (same domain only, migration 0255). */
  send_as_self: boolean("send_as_self").notNull().default(false),
  message: text("message"),
  enabled: boolean("enabled").notNull().default(true),
  next_run_at: timestamp("next_run_at", { mode: "string", withTimezone: true }).notNull(),
  last_run_at: timestamp("last_run_at", { mode: "string", withTimezone: true }),
  last_status: text("last_status").$type<"done" | "failed" | "skipped">(),
  last_error: text("last_error"),
  last_export_id: integer("last_export_id").references(() => collectionExports.id, { onDelete: "set null" }),
  failures: integer("failures").notNull().default(0),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * Anonymous share links of a collection (#1548, stage 8, migration 0256).
 * Live: the link shows the collection as it is now, as far as its creator
 * may see it. Soft-deleted through `disabled_at`.
 */
export const collectionPublicLinks = pgTable("collection_public_links", {
  id: serial("id").primaryKey(),
  collection_id: integer("collection_id")
    .notNull()
    .references(() => documentCollections.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  created_by_user_id: integer("created_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string", withTimezone: true }),
  disabled_at: timestamp("disabled_at", { mode: "string", withTimezone: true }),
});

/**
 * Every mail sent with a collection's export (#1548, stage 7): when, by whom,
 * to whom and how — attached, as single files, or as a link.
 */
export const collectionSends = pgTable("collection_sends", {
  id: serial("id").primaryKey(),
  collection_id: integer("collection_id")
    .notNull()
    .references(() => documentCollections.id, { onDelete: "cascade" }),
  export_id: integer("export_id").references(() => collectionExports.id, { onDelete: "set null" }),
  user_id: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  recipients: text("recipients").array().notNull(),
  mode: text("mode").$type<"attachment" | "items" | "link">().notNull(),
  filename: text("filename"),
  status: text("status").$type<"sent" | "failed">().notNull(),
  error: text("error"),
  /** The From address (migration 0254): the sender's, or the app's. */
  sender: text("sender"),
  sent_at: timestamp("sent_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * The last PDF built from a collection, per reader (migration 0235).
 *
 * Per reader because the export is: a group folder leaves out what the
 * particular reader may not open, so two members of the group can get two
 * different files. The bytes live on disk (documents/collection-export.ts);
 * this row says whether a build is running, how the last one ended, and from
 * which inputs it was built — `fingerprint` — so a folder changed since then
 * can say its PDF is out of date instead of handing out a stale file silently.
 */
export const documentCollectionExports = pgTable(
  "document_collection_exports",
  {
    collection_id: integer("collection_id")
      .notNull()
      .references(() => documentCollections.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").$type<"running" | "done" | "failed">().notNull(),
    fingerprint: text("fingerprint"),
    started_at: timestamp("started_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    finished_at: timestamp("finished_at", { mode: "string", withTimezone: true }),
    error: text("error"),
    filename: text("filename"),
    page_count: integer("page_count"),
    size_bytes: integer("size_bytes"),
    /** Members that did not make it into the file, with the reason. */
    skipped: jsonb("skipped").$type<Array<{ document_id: number; reason: string }>>().notNull().default([]),
  },
  (table) => [primaryKey({ columns: [table.collection_id, table.user_id] })],
);

// Near-duplicate candidates found by content (#1481, migration 0232). Both
// document columns are nullable with SET NULL so a merged pair survives the
// loser's deletion and still names the keeper. `document_a_id` <
// `document_b_id` while both exist.
export const documentDuplicateCandidates = pgTable("document_duplicate_candidates", {
  id: serial("id").primaryKey(),
  document_a_id: integer("document_a_id").references(() => documents.id, { onDelete: "set null" }),
  document_b_id: integer("document_b_id").references(() => documents.id, { onDelete: "set null" }),
  score: real("score").notNull(),
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").notNull().default("open"),
  keeper_id: integer("keeper_id").references(() => documents.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  decided_at: timestamp("decided_at", { mode: "string", withTimezone: true }),
}, (table) => [
  uniqueIndex("document_duplicate_candidates_pair_idx").on(table.document_a_id, table.document_b_id),
]);

export const documentCollectionItems = pgTable("document_collection_items", {
  id: serial("id").primaryKey(),
  collection_id: integer("collection_id")
    .notNull()
    .references(() => documentCollections.id, { onDelete: "cascade" }),
  document_id: integer("document_id")
    .notNull()
    .references(() => documents.id, { onDelete: "cascade" }),
  /** Dense, 0-based sort key — renumbered on every reorder. */
  position: integer("position").notNull(),
  // Who put the document in (#1480): 'user' by hand, 'rule' by the dossier's
  // rule. The rule withdraws only what it added.
  joined_by: text("joined_by").$type<"user" | "rule">().notNull().default("user"),
  /**
   * Switched off means "still in the folder, not in the PDF". Kept as a flag
   * rather than a deleted row so deselecting a document does not throw away
   * the page selection made for it.
   */
  included: boolean("included").notNull().default(true),
  /**
   * 1-based page numbers left out of the PDF, ascending and deduplicated.
   * `[]` is the whole document.
   */
  excluded_pages: jsonb("excluded_pages").$type<number[]>().notNull().default([]),
  /**
   * Rectangles blacked out in the PDF, relative to the visible page (0..1,
   * origin top left). See `normalizeRedactions` in documents/collection-pdf.ts.
   */
  redactions: jsonb("redactions")
    .$type<Array<{ page: number; x: number; y: number; w: number; h: number }>>()
    .notNull()
    .default([]),
  added_at: timestamp("added_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

export const documentScanQueue = pgTable("document_scan_queue", {
  id: serial("id").primaryKey(),
  document_id: integer("document_id")
    .notNull()
    .references(() => documents.id, { onDelete: "cascade" }),
  service: documentJobServiceEnum("service").notNull(),
  status: documentJobStatusEnum("status").notNull().default("pending"),
  priority: integer("priority").notNull().default(2),
  attempts: integer("attempts").notNull().default(0),
  // How often this job was put back to `pending` without counting as a
  // failure (upstream not finished, llm-service unavailable, ai-queue slot
  // timeout). Bounded by DOC_SCAN_MAX_DEFERS so a permanently-deferring job
  // ends up as a visible failure instead of sitting in "wartend" forever.
  defer_count: integer("defer_count").notNull().default(0),
  error_msg: text("error_msg"),
  enqueued_at: timestamp("enqueued_at", { mode: "string" }).notNull().defaultNow(),
  started_at: timestamp("started_at", { mode: "string" }),
  finished_at: timestamp("finished_at", { mode: "string" }),
});

// Per-user follow-up ("Wiedervorlage") reminders for documents (issue #750).
// A row means the user has snoozed a document out of their work-item basket
// until `follow_up_date`. The daily follow-up cron deletes due rows so the
// document re-surfaces in the basket and notifies the user. The basket itself
// is derived (low-confidence / failed documents minus the user's active
// follow-ups), so there is no separate basket table.
export const documentFollowUps = pgTable(
  "document_follow_ups",
  {
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // ISO date-only (YYYY-MM-DD) — the day the document returns to the basket.
    follow_up_date: text("follow_up_date").notNull(),
    // Optional reminder note the user attaches when scheduling the follow-up.
    note: text("note"),
    created_at: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.document_id, table.user_id] }),
    index("document_follow_ups_user_date_idx").on(table.user_id, table.follow_up_date),
  ],
);

// AI-proposed taxonomy refinements. Populated by the classifier when
// confidence is low or documents end up in "sonstiges". Admin accepts /
// rejects entries in the UI; accepted ones create new document_categories.
export const documentCategorySuggestions = pgTable("document_category_suggestions", {
  id: serial("id").primaryKey(),
  suggested_name: text("suggested_name").notNull(),
  parent_slug: text("parent_slug"),
  example_document_ids: integer("example_document_ids").array().notNull().default(sql`'{}'::integer[]`),
  rationale: text("rationale"),
  status: documentSuggestionStatusEnum("status").notNull().default("open"),
  created_at: timestamp("created_at", { mode: "string" }).defaultNow(),
});

// AI-mined hint improvement suggestions surfaced to the admin for review.
// `kind` = 'tax-section' or 'category'; `target_slug` = the tax-section or
// category slug the hint applies to. One open suggestion per (kind, target)
// (enforced by a partial unique index in migration 0118).
export const documentHintSuggestions = pgTable("document_hint_suggestions", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull().$type<"tax-section" | "category">(),
  target_slug: text("target_slug").notNull(),
  draft_hint: text("draft_hint").notNull(),
  rationale: text("rationale"),
  example_document_ids: integer("example_document_ids").array().notNull().default(sql`'{}'::integer[]`),
  status: documentSuggestionStatusEnum("status").notNull().default("open"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

// Admin overrides for the per-section `hint` string that is sent to the
// LLM in the /classify prompt. Missing row → use the hardcoded default
// from documents/tax-sections.ts.
export const taxSectionHintOverrides = pgTable("tax_section_hint_overrides", {
  slug: text("slug").primaryKey(),
  hint: text("hint").notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// Periodic taxonomy health snapshots captured by the daily cron job
// `documents-taxonomy-cockpit`. One row per day; the admin dashboard
// renders trends and recommendations from the last N snapshots.
export const taxonomySnapshots = pgTable("taxonomy_snapshots", {
  id: serial("id").primaryKey(),
  snapshot_date: date("snapshot_date").unique().notNull(),
  total_documents: integer("total_documents").notNull().default(0),
  classified_documents: integer("classified_documents").notNull().default(0),
  sonstiges_count: integer("sonstiges_count").notNull().default(0),
  sonstiges_pct: real("sonstiges_pct").notNull().default(0),
  avg_confidence: real("avg_confidence"),
  low_confidence_count: integer("low_confidence_count").notNull().default(0),
  teacher_requested_count: integer("teacher_requested_count").notNull().default(0),
  open_suggestions_count: integer("open_suggestions_count").notNull().default(0),
  category_count: integer("category_count").notNull().default(0),
  created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
});

// NOTE: `document_embeddings` (pgvector) is created via raw SQL in migration
// 0025 and accessed only through raw queries — drizzle-orm has no native
// vector column type.

// ========== POI Detection (Epic #383) ==========
//
// `osm_region_imports` tracks per-region Geofabrik extracts imported
// into the geo service's PostGIS database (one db per region). The
// bbox columns are used by the request router to map a photo's GPS
// coordinates to the right region database.
//
// Status values (kept as TEXT, not an enum, so the lifecycle can evolve
// without migrations):
//   pending_approval | importing | ready_running | failed
//
// `ready_stopped` and `blocked_disk` are legacy values left over from
// the docker-driven era — pickRegion still accepts ready_stopped as a
// synonym for ready_running so existing rows stay readable.

export const osmRegionImports = pgTable("osm_region_imports", {
  slug: text("slug").primaryKey(),
  geofabrik_url: text("geofabrik_url").notNull(),
  pbf_size_mb: integer("pbf_size_mb"),
  postgres_db: text("postgres_db").notNull(),
  bbox_min_lat: doublePrecision("bbox_min_lat").notNull(),
  bbox_min_lon: doublePrecision("bbox_min_lon").notNull(),
  bbox_max_lat: doublePrecision("bbox_max_lat").notNull(),
  bbox_max_lon: doublePrecision("bbox_max_lon").notNull(),
  status: text("status").notNull().default("pending_approval"),
  last_used_at: timestamp("last_used_at", { withTimezone: true, mode: "string" }),
  imported_at: timestamp("imported_at", { withTimezone: true, mode: "string" }),
  replication_seq: text("replication_seq"),
  replication_last_attempt_at: timestamp("replication_last_attempt_at", { withTimezone: true, mode: "string" }),
  replication_last_success_at: timestamp("replication_last_success_at", { withTimezone: true, mode: "string" }),
  replication_failure_count: integer("replication_failure_count").notNull().default(0),
  replication_next_retry_at: timestamp("replication_next_retry_at", { withTimezone: true, mode: "string" }),
  last_error: text("last_error"),
  created_at: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

/**
 * Removing idle regions (osm-admin/retention.ts). One row: whether the
 * daily sweep runs, after how many days without use a region goes, and
 * what the last sweep removed.
 */
export const osmRegionRetentionSettings = pgTable("osm_region_retention_settings", {
  id: integer("id").primaryKey().default(1),
  enabled: boolean("enabled").notNull().default(true),
  idle_days: integer("idle_days").notNull().default(180),
  last_run_at: timestamp("last_run_at", { withTimezone: true, mode: "string" }),
  last_removed: jsonb("last_removed").notNull().default(sql`'[]'::jsonb`).$type<string[]>(),
  updated_at: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// `poi_references` is the cached pool of POI metadata + DINOv2 reference
// embeddings used for image matching against user photos. The
// `embedding vector(768)` column and its HNSW index live in raw SQL
// (migration 0084) — drizzle has no native vector type, same approach as
// `document_embeddings`.

export const poiReferences = pgTable("poi_references", {
  qid: text("qid").primaryKey(),
  name: text("name").notNull(),
  name_de: text("name_de"),
  wikipedia_url: text("wikipedia_url"),
  commons_image_url: text("commons_image_url"),
  embedded_at: timestamp("embedded_at", { withTimezone: true, mode: "string" }),
  created_at: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ========== Rueckblicke (Recaps) ==========

export const recapKindEnum = pgEnum("recap_kind", [
  "on_this_day",
  "trip",
  "person",
  "place",
  "theme",
  "recent_highlights",
]);

export const recaps = pgTable("recaps", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  kind: recapKindEnum("kind").notNull(),
  title: text("title").notNull(),
  subtitle: text("subtitle"),
  cover_photo_id: integer("cover_photo_id").references(() => photos.id, { onDelete: "set null" }),
  period_start: timestamp("period_start", { mode: "string" }),
  period_end: timestamp("period_end", { mode: "string" }),
  score: real("score").notNull().default(0),
  dedup_key: text("dedup_key").notNull(),
  seed: jsonb("seed").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
  dismissed_at: timestamp("dismissed_at", { mode: "string" }),
  seen_at: timestamp("seen_at", { mode: "string" }),
});

export const recapPhotos = pgTable(
  "recap_photos",
  {
    recap_id: integer("recap_id")
      .notNull()
      .references(() => recaps.id, { onDelete: "cascade" }),
    photo_id: integer("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.recap_id, table.photo_id] })]
);

// Photos the user has explicitly removed from a recap. Persistent and keyed by
// recap_id (stable across the daily rebuild), so a rejected photo stays gone
// and the builder backfills its slot from the ranked reserve pool.
export const recapExcludedPhotos = pgTable(
  "recap_excluded_photos",
  {
    recap_id: integer("recap_id")
      .notNull()
      .references(() => recaps.id, { onDelete: "cascade" }),
    photo_id: integer("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    created_at: timestamp("created_at", { mode: "string" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.recap_id, table.photo_id] })]
);

// ========== Realtime Outbox ==========
//
// Every event published via realtime.publishEvent lands here before
// being forwarded to the PubSub topic. On reconnect, clients pass the
// last `seq` they processed via the `lastEventId` handshake parameter
// and the server replays everything they missed from this table.
//
// Retention is enforced by realtime/retention-cron.ts.

export const realtimeEvents = pgTable("realtime_events", {
  id: text("id").primaryKey(),
  // Monotonically increasing cursor, used as the resume anchor. Shared
  // across all users — simpler than per-user counters and the values
  // never leak between users anyway (queries are always user-scoped).
  seq: bigserial("seq", { mode: "number" }).notNull().unique(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  type: text("type").notNull(),
  resource_id: text("resource_id").notNull(),
  payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  version: integer("version").notNull().default(1),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ========== Social Feed ==========
//
// Activity timeline for album participants. Every feed-worthy action
// (a photo added to a shared album, an album being shared, a like, a
// comment) fans out into one `feed_items` row per recipient — the
// recipient is always the viewer, the actor is the user who performed
// the action. Fan-out is intentional so per-user state (seen_at) is
// cheap to maintain.
//
// Retention: none. Per product decision the feed is kept forever so
// users can scroll back through every shared moment.

export const feedItemKindEnum = pgEnum("feed_item_kind", [
  "photo_added",
  "album_shared",
  "photo_favorited",
  "photo_commented",
  "album_left",
]);

export const feedItems = pgTable("feed_items", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  actor_user_id: integer("actor_user_id")
    .references(() => users.id, { onDelete: "set null" }),
  kind: feedItemKindEnum("kind").notNull(),
  album_id: integer("album_id").references(() => albums.id, { onDelete: "cascade" }),
  photo_id: integer("photo_id").references(() => photos.id, { onDelete: "cascade" }),
  payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  seen_at: timestamp("seen_at", { mode: "string", withTimezone: true }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ========== Photo Feed Entries (content feed) ==========
//
// Materialized, per-viewer index for the Instagram-style content feed (see
// migration 0096). One row per (user, photo); `last_activity_at` is the
// monotonic "last relevant activity" sort key, fanned out on write so the
// ordering stays viewer-accurate and keyset-paginatable. Distinct from
// feed_items, which remains the notification/activity feed.

export const photoFeedEntries = pgTable(
  "photo_feed_entries",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    photo_id: integer("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    last_activity_at: timestamp("last_activity_at", { mode: "string", withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.photo_id] }),
    index("idx_photo_feed_entries_timeline").on(
      table.user_id,
      table.last_activity_at,
      table.photo_id,
    ),
  ]
);

// A shared album as one card in the content feed (migration 0288): sharing an
// album with someone is one act, so the new participant sees the album once
// instead of every photo in it. One row per (viewer, album), same monotonic
// sort key as photo_feed_entries; the read merges both streams.
export const albumFeedEntries = pgTable(
  "album_feed_entries",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    album_id: integer("album_id")
      .notNull()
      .references(() => albums.id, { onDelete: "cascade" }),
    last_activity_at: timestamp("last_activity_at", { mode: "string", withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.album_id] }),
    index("idx_album_feed_entries_timeline").on(
      table.user_id,
      table.last_activity_at,
    ),
  ]
);

// ========== Photo Comments ==========
//
// Audience for a comment is everyone with access to the photo — owner
// plus every user the photo has been shared to via an album (see
// getUsersWithPhotoAccess in photo.service.ts). Comments are
// individual rows; edit/delete is the author's own prerogative (plus
// photo owner can moderate — enforced in the service layer, not the
// DB).
//
// Note: the original "like" concept has been consolidated into the
// existing favorite curation state (`photo_curation.status =
// 'favorite'`). Migration 0041 drops the former `photo_likes` table.

// ========== Web Push Subscriptions ==========
//
// Each row is one browser subscription produced by the Push API. A
// single user can have many rows (multiple devices / browsers). The
// endpoint is globally unique so resubscribing from the same browser
// refreshes the same row via ON CONFLICT.

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  // Full PushSubscription.endpoint URL (browser-specific). Used as a
  // natural dedup key.
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  user_agent: text("user_agent"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  last_used_at: timestamp("last_used_at", { mode: "string", withTimezone: true }),
});

// iOS device tokens for APNs (#765) — the app's counterpart to
// push_subscriptions. One row per device; `token` is globally unique so a
// re-registration from the same phone upserts. `environment` is
// 'production' or 'sandbox' (an Xcode build registers against the sandbox
// gateway, and the two do not accept each other's tokens).
export const apnsDeviceTokens = pgTable("apns_device_tokens", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  environment: text("environment").notNull().default("production"),
  device_name: text("device_name"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  last_used_at: timestamp("last_used_at", { mode: "string", withTimezone: true }),
});

export const photoComments = pgTable("photo_comments", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  photo_id: integer("photo_id")
    .notNull()
    .references(() => photos.id, { onDelete: "cascade" }),
  // Album the comment was written in (migration 0093). A photo can live
  // in several albums; comments are bound to one album so they only
  // appear in that album's view and don't leak across shared albums.
  album_id: integer("album_id")
    .notNull()
    .references(() => albums.id, { onDelete: "cascade" }),
  // Author: exactly one of user_id or guest_id is set (CHECK constraint
  // photo_comments_author_chk, migration 0043).
  user_id: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  guest_id: integer("guest_id").references(() => guests.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  edited_at: timestamp("edited_at", { mode: "string", withTimezone: true }),
});

// ========== Shared Album Guests ==========
//
// Recipients of a public album link who don't have an account. The
// email is the natural global key: the same person is recognized across
// multiple albums / multiple share-links, so comments and digest mails
// can be consolidated even when one person has accessed several links.

export const guests = pgTable("guests", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  display_name: text("display_name").notNull(),
  // Set to a random token during registration, cleared to NULL on verify.
  verify_token: text("verify_token").unique(),
  verified_at: timestamp("verified_at", { mode: "string", withTimezone: true }),
  // Stable token for one-click unsubscribe links in outgoing mails.
  unsubscribe_token: text("unsubscribe_token").notNull().unique(),
  notify_opt_in: boolean("notify_opt_in").notNull().default(true),
  last_seen_at: timestamp("last_seen_at", { mode: "string", withTimezone: true }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Which public share-links a guest has been through. Lets the fan-out
// find all guests who can see a given album via any active link, and
// deduplicates a guest who has used several links for the same album.
export const guestLinkAccess = pgTable(
  "guest_link_access",
  {
    guest_id: integer("guest_id")
      .notNull()
      .references(() => guests.id, { onDelete: "cascade" }),
    public_link_id: integer("public_link_id")
      .notNull()
      .references(() => albumPublicLinks.id, { onDelete: "cascade" }),
    first_seen_at: timestamp("first_seen_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    last_seen_at: timestamp("last_seen_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.guest_id, table.public_link_id] })]
);

// Cookie-backed guest session. `id` is the opaque token placed in the
// HttpOnly share-cookie on the browser.
export const guestSessions = pgTable("guest_sessions", {
  id: text("id").primaryKey(),
  guest_id: integer("guest_id")
    .notNull()
    .references(() => guests.id, { onDelete: "cascade" }),
  // The public link this session was bootstrapped from. Used to credit
  // guest_link_access on first landing and for attribution.
  public_link_id: integer("public_link_id")
    .notNull()
    .references(() => albumPublicLinks.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  expires_at: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  // Whether THIS session proved possession of the mailbox, as opposed to
  // the guest having proved it once on some other device. register() hands
  // out a session before the magic link is opened, so the two are not the
  // same thing: keying the write gates on guests.verified_at let anyone
  // holding the share link register a known address and inherit that
  // guest's identity. Set only by verify(), on the session it issues.
  verified_at: timestamp("verified_at", { mode: "string", withTimezone: true }),
});

// Per-browser Web Push subscriptions for guests. Mirrors pushSubscriptions
// but keyed on guest_id instead of user_id.
export const guestPushSubscriptions = pgTable("guest_push_subscriptions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  guest_id: integer("guest_id")
    .notNull()
    .references(() => guests.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  user_agent: text("user_agent"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  last_used_at: timestamp("last_used_at", { mode: "string", withTimezone: true }),
});

// Pending notifications queue for guests. One row per (guest, event).
// `delivered_at` is set when the digest cron has sent the mail; Web
// Push is best-effort and doesn't gate delivery.
export const guestNotifications = pgTable("guest_notifications", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  guest_id: integer("guest_id")
    .notNull()
    .references(() => guests.id, { onDelete: "cascade" }),
  album_id: integer("album_id")
    .notNull()
    .references(() => albums.id, { onDelete: "cascade" }),
  // 'photo_added' | 'comment_added'
  kind: text("kind").notNull(),
  payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  delivered_at: timestamp("delivered_at", { mode: "string", withTimezone: true }),
});


// ========== Finance Module ==========
//
// Greenfield finance module (no legacy port). Classification uses flat
// multi-label tags — no category tree, no rule engine. Credentials are
// stored AES-GCM-encrypted (see finance/encryption.ts), never in plain
// text. The TAN flow is stateful in finance_tan_session (no in-memory
// singleton). See documentation/finance-data-model.md.

export const financeAccountLevelEnum = pgEnum("finance_account_level", [
  "read",
  "write",
]);

export const financeTagSourceEnum = pgEnum("finance_tag_source", [
  "user",
  "ai",
]);

export const financeAccountKindEnum = pgEnum("finance_account_kind", [
  "giro",
  "tagesgeld",
  "festgeld",
  "kredit",
  "depot",
  "bausparen",
  "kreditkarte",
  "bargeld",
  "sonstige",
]);

// ---------- Stammdaten ----------

export const financeCurrency = pgTable("finance_currency", {
  code: text("code").primaryKey(), // ISO 4217, e.g. "EUR", "USD"
  symbol: text("symbol").notNull(),
  decimals: integer("decimals").notNull().default(2),
});

export const financeAccountType = pgTable("finance_account_type", {
  id: serial("id").primaryKey(),
  kind: financeAccountKindEnum("kind").notNull().unique(),
  label: text("label").notNull(),
});

export const financeTimespan = pgTable("finance_timespan", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  label: text("label").notNull(),
  offset_days: integer("offset_days"),
  offset_months: integer("offset_months"),
});

// ---------- Bankkontakte ----------
//
// sync_times is an array of cron-like slots, e.g.
//   [{ weekdays: [1,2,3,4,5], time: "06:25", tz: "Europe/Berlin" }]
// The sync cron evaluates each slot against `now()` in the declared tz,
// so DST transitions Just Work without a separate UTC cache column.

export interface FinanceSyncSlot {
  weekdays: number[]; // 0 = Sunday … 6 = Saturday
  time: string;       // "HH:MM"
  tz: string;         // IANA time zone, e.g. "Europe/Berlin"
}

export const financeBankcontact = pgTable("finance_bankcontact", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  blz: text("blz").notNull(),
  login: text("login").notNull(),
  server_url: text("server_url").notNull(),
  tan_method: text("tan_method"),
  credentials_encrypted: text("credentials_encrypted"), // AES-GCM blob, base64
  // Last bank-advertised list of TAN methods, cached here so the UI's
  // "TAN-Verfahren"-picker has a populated select box after a page
  // reload without issuing a fresh FinTS dialog on every view open.
  // Refreshed by probeTanMethods; not authoritative — the bank can
  // change its offerings between probes.
  available_tan_methods: jsonb("available_tan_methods")
    .$type<{ id: number; name: string; isDecoupled: boolean }[]>(),
  // Persisted lib-fints bankingInformation (BPD + UPD + the bank-
  // assigned `systemId`) from the last successful FinTS dialog.
  // Reusing it via `FinTSConfig.fromBankingInformation` lets the bank
  // recognise the client across syncs and skip the TAN under PSD2's
  // 90-day rule. Cleared whenever credentials change so a stale
  // session doesn't haunt the next dialog. Untyped here so the file
  // stays ignorant of lib-fints' internal shape — fints-client casts
  // before handing it to FinTSConfig.
  banking_information: jsonb("banking_information").$type<Record<string, unknown>>(),
  sync_times: jsonb("sync_times")
    .notNull()
    .default(sql`'[]'::jsonb`)
    .$type<FinanceSyncSlot[]>(),
  last_sync_at: timestamp("last_sync_at", { mode: "string", withTimezone: true }),
  last_sync_status: text("last_sync_status"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const financeAccount = pgTable(
  "finance_account",
  {
    id: serial("id").primaryKey(),
    // Nullable: null = manual account (not linked to a bank). On
    // bankcontact-delete we SET NULL (unlink) rather than cascading,
    // so bookings survive if the bank connection is removed.
    bankcontact_id: integer("bankcontact_id").references(
      () => financeBankcontact.id,
      { onDelete: "set null" },
    ),
    // lib-fints' accountNumber for the linked bank-side account, used
    // by the statement-fetch path to match bank snapshots to fk-encore
    // accounts. NULL for manual accounts.
    fints_account_number: text("fints_account_number"),
    type_id: integer("type_id")
      .notNull()
      .references(() => financeAccountType.id, { onDelete: "restrict" }),
    currency_code: text("currency_code")
      .notNull()
      .references(() => financeCurrency.code, { onDelete: "restrict" }),
    iban: text("iban").unique(),
    account_number: text("account_number").notNull(),
    label: text("label").notNull(),
    // Interest rate entered by hand (basis points, 225 = 2.25 %), the
    // fallback when no statement reading states one (migration 0333).
    interest_rate_bp: integer("interest_rate_bp"),
    interest_rate_note: text("interest_rate_note"),
    // Who holds the account, seen from the user in `holder_set_by`:
    // 'self', 'spouse' or 'joint'; null = not said. A single exemption
    // order covers only its holder's accounts, a joint account only a
    // joint order (migration 0336, replaces `joint_account` of 0335).
    holder: text("holder"),
    holder_set_by: integer("holder_set_by").references(() => users.id, { onDelete: "set null" }),
    // Bank of an account without a bank connection (manual account).
    bank_name: text("bank_name"),
    // Interest expected for a year, entered by hand instead of balance and
    // rate (accounts without FinTS); statements found still count.
    expected_interest_cents: integer("expected_interest_cents"),
    // Non-null marks the account as closed: sync ignores it and the
    // manual booking endpoint refuses inserts. Stored as a timestamp
    // (rather than a boolean) so the UI can show *when* it happened
    // without a separate audit table.
    closed_at: timestamp("closed_at", { mode: "string", withTimezone: true }),
    // A depot is looked at from this day on: holdings and transactions
    // before it are neither read in nor counted (finance/depot-watch-from.ts).
    watch_from: date("watch_from", { mode: "string" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("finance_account_unique_bank_link").on(
      table.bankcontact_id,
      table.fints_account_number,
      table.type_id,
    ),
  ],
);

// ---------- ACL ----------
//
// Replaces the two legacy Finanzkraft roles Fk_AccountReader /
// Fk_AccountWriter with a row-level access list. fk-encore's role matrix
// (admin / user / photo user / …) stays untouched.

export const financeAccountAccess = pgTable(
  "finance_account_access",
  {
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    level: financeAccountLevelEnum("level").notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.account_id, table.user_id] })]
);

// ---------- Transaktionen + Salden ----------
//
// dedupe_hash = SHA-256 over (booking_date, value_date, amount, currency,
// purpose, counterparty_iban). When the bank provides a stable fints_id
// the importer prefers that for duplicate detection; the hash is the
// fallback for manual bookings and imports where fints_id is missing.

export const financeTransaction = pgTable(
  "finance_transaction",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "restrict" }),
    booking_date: timestamp("booking_date", { mode: "string" }).notNull(),
    value_date: timestamp("value_date", { mode: "string" }),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    currency_code: text("currency_code")
      .notNull()
      .references(() => financeCurrency.code, { onDelete: "restrict" }),
    purpose: text("purpose"),
    counterparty: text("counterparty"),
    counterparty_iban: text("counterparty_iban"),
    counterparty_bic: text("counterparty_bic"),
    counterparty_bank_id: text("counterparty_bank_id"),
    /** SEPA End-to-End reference (EREF). */
    end_to_end_ref: text("end_to_end_ref"),
    /** SEPA Mandate reference (MREF) for direct debits. */
    mandate_ref: text("mandate_ref"),
    /** SEPA Creditor identifier (CRED / CI). */
    creditor_id: text("creditor_id"),
    /** Bank-side reference (REF) — internal booking number, not E2E. */
    bank_ref: text("bank_ref"),
    /** Abweichender Auftraggeber (ABWA): the actual payer when
     *  different from the account-holder of the debiting account. */
    originator_name: text("originator_name"),
    /** Abweichender Zahlungsempfänger (ABWE): final beneficiary when
     *  different from the receiver-account holder. */
    recipient_name: text("recipient_name"),
    /** ISO Bank Transaction Code — Domain (MT940: funds-code char;
     *  CAMT: BkTxCd/Domn/Cd or credit/debit indicator). */
    funds_code: text("funds_code"),
    /** ISO Bank Transaction Code — Family (MT940: GVC / Geschäftsvorfall-
     *  Code e.g. "NTRF", "RCDT", "ICDT"; CAMT: BkTxCd/Domn/Fmly/Cd).
     *  Formerly stored as gv_code; renamed for consistency with the
     *  flanking ISO BTC columns. */
    transaction_type: text("transaction_type"),
    /** ISO Bank Transaction Code — SubFamily (MT940: sub-field 61 code;
     *  CAMT: BkTxCd/Domn/Fmly/SubFmlyCd). */
    transaction_code: text("transaction_code"),
    /** MT940 entry text ("Lastschrift", "Gutschrift", "Überweisung", …). */
    entry_text: text("entry_text"),
    /** Primanota number — bank-internal posting batch id. */
    prima_nota_no: text("prima_nota_no"),
    /** When the booking was settled in a different currency than the
     *  account, `original_amount` + `original_currency_code` carry the
     *  pre-conversion booking and `exchange_rate` records the rate
     *  applied. All three null for plain same-currency bookings. */
    original_amount: numeric("original_amount", { precision: 14, scale: 2 }),
    original_currency_code: text("original_currency_code"),
    exchange_rate: numeric("exchange_rate", { precision: 12, scale: 6 }),
    notice: text("notice"),
    reviewed_at: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
    is_tax_relevant: boolean("is_tax_relevant").notNull().default(false),
    receipt_document_id: integer("receipt_document_id").references(() => documents.id, { onDelete: "set null" }),
    dedupe_hash: text("dedupe_hash").notNull(),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("finance_transaction_dedupe_unique").on(
      table.account_id,
      table.dedupe_hash,
    ),
    index("finance_transaction_account_booking_idx").on(
      table.account_id,
      table.booking_date,
    ),
    index("finance_transaction_receipt_doc_idx").on(table.receipt_document_id),
  ]
);

export const financeTransactionSplit = pgTable("finance_transaction_split", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  transaction_id: bigint("transaction_id", { mode: "number" }).notNull().references(() => financeTransaction.id, { onDelete: "cascade" }),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  tags: jsonb("tags").notNull().default(sql`'[]'::jsonb`).$type<string[]>(),
  notice: text("notice"),
  is_tax_relevant: boolean("is_tax_relevant").notNull().default(false),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * Saved finance baskets before #1548. Copied into transaction collections by
 * migration 0243 and no longer written; kept as a backup of that copy.
 */
export const financeBasketSnapshot = pgTable("finance_basket_snapshot", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tx_ids: bigint("tx_ids", { mode: "number" }).array().notNull().default(sql`ARRAY[]::BIGINT[]`),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex("finance_basket_snapshot_user_name_unique").on(table.user_id, table.name)]);

export const financeTransactionDocument = pgTable("finance_transaction_document", { transaction_id: bigint("transaction_id", { mode: "number" }).notNull().references(() => financeTransaction.id, { onDelete: "cascade" }), document_id: integer("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }), share: numeric("share", { precision: 12, scale: 2 }), linked_by: text("linked_by").$type<"auto">(), created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow() }, (table) => [primaryKey({ columns: [table.transaction_id, table.document_id] })]);

export const financeDocumentMatchSuggestion = pgTable("finance_document_match_suggestion", { id: bigserial("id", { mode: "number" }).primaryKey(), transaction_id: bigint("transaction_id", { mode: "number" }).notNull().references(() => financeTransaction.id, { onDelete: "cascade" }), document_id: integer("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }), score: real("score").notNull(), amount_score: real("amount_score").notNull().default(0), date_score: real("date_score").notNull().default(0), text_score: real("text_score").notNull().default(0), outcome: text("outcome").notNull().default("pending"), created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(), decided_at: timestamp("decided_at", { mode: "string", withTimezone: true }) }, (table) => [uniqueIndex("finance_document_match_unique").on(table.transaction_id, table.document_id)]);

export const financeAccountBalance = pgTable(
  "finance_account_balance",
  {
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    as_of: timestamp("as_of", { mode: "string", withTimezone: true }).notNull(),
    balance: numeric("balance", { precision: 14, scale: 2 }).notNull(),
    source: text("source").notNull(), // "fints" | "manual" | "import"
  },
  (table) => [primaryKey({ columns: [table.account_id, table.as_of] })]
);

// ---------- Depot Holdings ----------

export const financeAccountHolding = pgTable(
  "finance_account_holding",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    as_of: timestamp("as_of", { mode: "string" }).notNull(),
    isin: text("isin"),
    wkn: text("wkn"),
    name: text("name"),
    amount: numeric("amount", { precision: 20, scale: 8 }),
    price: numeric("price", { precision: 20, scale: 6 }),
    value: numeric("value", { precision: 18, scale: 2 }),
    currency: text("currency"),
    acquisition_date: timestamp("acquisition_date", { mode: "string" }),
    acquisition_price: numeric("acquisition_price", { precision: 20, scale: 6 }),
    /** "bank": the FinTS holdings sync · "document": read from a depot statement or reporting (migration 0238). */
    source: text("source").$type<"bank" | "document">().notNull().default("bank"),
    /** The statement the row was read from, for source "document". */
    document_id: integer("document_id").references(() => documents.id, { onDelete: "cascade" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("finance_account_holding_account_asof_idx").on(
      table.account_id,
      table.as_of,
    ),
  ]
);

// ---------- Quotes ----------
//
// Prices of the securities the depots hold, fetched from a quote provider
// and kept here so the history outlives the provider. A position is keyed
// the way holdings and depot transactions key it: ISIN, else WKN.

export const financeQuoteSymbol = pgTable("finance_quote_symbol", {
  position_key: text("position_key").primaryKey(),
  isin: text("isin"),
  wkn: text("wkn"),
  /** The provider's own id for the security ("ABC.DE"); null when unresolved. */
  symbol: text("symbol"),
  provider: text("provider").notNull(),
  name: text("name"),
  exchange: text("exchange"),
  currency: text("currency"),
  resolved_at: timestamp("resolved_at", { mode: "string", withTimezone: true }),
  /** When the last resolution attempt failed; retried after a while. */
  failed_at: timestamp("failed_at", { mode: "string", withTimezone: true }),
  failure: text("failure"),
  /** The daily history was loaded once; afterwards only the recent days are refreshed. */
  backfilled_at: timestamp("backfilled_at", { mode: "string", withTimezone: true }),
  /** "equity" | "etf" | "fund" | "other" as the provider says; null when unknown. */
  security_type: text("security_type"),
});

/**
 * Where a position's news come from: the news provider's own symbol for
 * it, and when its news were last fetched (the scheduler asks the ones
 * longest unasked first).
 */
export const financeNewsSource = pgTable(
  "finance_news_source",
  {
    position_key: text("position_key").notNull(),
    provider: text("provider").notNull(),
    symbol: text("symbol"),
    resolved_at: timestamp("resolved_at", { mode: "string", withTimezone: true }),
    failed_at: timestamp("failed_at", { mode: "string", withTimezone: true }),
    checked_at: timestamp("checked_at", { mode: "string", withTimezone: true }),
  },
  // One row per security and news provider (migration 0240).
  (table) => [primaryKey({ columns: [table.position_key, table.provider] })],
);

/** News about the held securities, kept 90 days. */
export const financeQuoteNews = pgTable(
  "finance_quote_news",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    position_key: text("position_key").notNull(),
    provider: text("provider").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    source: text("source"),
    at: timestamp("at", { mode: "string", withTimezone: true }).notNull(),
    summary: text("summary"),
    sentiment: real("sentiment"),
    fetched_at: timestamp("fetched_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("finance_quote_news_key_url").on(table.position_key, table.url),
    index("finance_quote_news_key_at").on(table.position_key, table.at),
  ],
);

/** When a user last looked at the news of a security. */
export const financeNewsSeen = pgTable(
  "finance_news_seen",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    position_key: text("position_key").notNull(),
    seen_at: timestamp("seen_at", { mode: "string", withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.position_key] })],
);

/** Calls charged against a metered provider's daily allowance. */
export const financeProviderUsage = pgTable(
  "finance_provider_usage",
  {
    provider: text("provider").notNull(),
    /** The provider's day (UTC — allowances reset at midnight GMT). */
    day: date("day", { mode: "string" }).notNull(),
    calls: integer("calls").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.provider, table.day] })],
);

export const financeQuote = pgTable(
  "finance_quote",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    position_key: text("position_key")
      .notNull()
      .references(() => financeQuoteSymbol.position_key, { onDelete: "cascade" }),
    at: timestamp("at", { mode: "string", withTimezone: true }).notNull(),
    price: numeric("price", { precision: 20, scale: 6 }).notNull(),
    currency: text("currency"),
    /** "daily": a close; "intraday": a point of the day, pruned after a month. */
    kind: text("kind").notNull().$type<"daily" | "intraday">(),
    source: text("source").notNull(),
  },
  (table) => [
    uniqueIndex("finance_quote_key_at_kind").on(table.position_key, table.at, table.kind),
  ],
);

/**
 * Units of a currency per euro on a day (#1701), from the ECB's euro
 * reference rates (`finance/fx.ts`). The portfolio converts cost at the day
 * of each transaction and value at the valuation day.
 */
export const financeFxRate = pgTable(
  "finance_fx_rate",
  {
    currency: text("currency").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    per_eur: numeric("per_eur", { precision: 20, scale: 8 }).notNull(),
    source: text("source").notNull(),
    fetched_at: timestamp("fetched_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.currency, table.day] })],
);

// Exemption orders (Freistellungsaufträge) and the saver's allowance per
// tax year (documentation/plans/freistellungsauftraege.md, migration 0331).
// The allowance is data: the law changes it, the code never carries it.
export const financeSaverAllowance = pgTable("finance_saver_allowance", {
  valid_from_tax_year: integer("valid_from_tax_year").primaryKey(),
  single_cents: integer("single_cents").notNull(),
  joint_cents: integer("joint_cents").notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

export type ExemptionOrderOwner = "self" | "spouse" | "joint";

// One order at one bank. History is the rows themselves: a change for a new
// year is a new row, the old one closed at the year before.
export const financeExemptionOrder = pgTable("finance_exemption_order", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  bank_name: text("bank_name").notNull(),
  bankcontact_id: integer("bankcontact_id").references(() => financeBankcontact.id, { onDelete: "set null" }),
  owner: text("owner").$type<ExemptionOrderOwner>().notNull(),
  amount_cents: integer("amount_cents").notNull(),
  valid_from_tax_year: integer("valid_from_tax_year").notNull(),
  valid_to_tax_year: integer("valid_to_tax_year"),
  note: text("note"),
  document_id: integer("document_id").references(() => documents.id, { onDelete: "set null" }),
  // Shared with this (household) group: its members see the order and count
  // it in their allowance; null = only its creator (migration 0334).
  group_id: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

// The accounts at the order's bank whose income the order covers.
export const financeExemptionOrderAccount = pgTable(
  "finance_exemption_order_account",
  {
    order_id: integer("order_id").notNull().references(() => financeExemptionOrder.id, { onDelete: "cascade" }),
    account_id: integer("account_id").notNull().references(() => financeAccount.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.order_id, table.account_id] })],
);

export type InterestReadingMethod = "regex" | "llm" | "user";
export type InterestReadingStatus = "proposed" | "accepted" | "rejected";

// Interest read from a bank statement (migration 0332, stage 2 of the
// exemption-order plan). One reading per document. When FinTS booked the
// same credit, `transaction_id` points at it and the booking is the realised
// figure; the reading then only adds rate and period.
export const financeInterestReading = pgTable(
  "finance_interest_reading",
  {
    id: serial("id").primaryKey(),
    document_id: integer("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    account_id: integer("account_id").references(() => financeAccount.id, { onDelete: "set null" }),
    iban: text("iban"),
    bank_name: text("bank_name"),
    period_from: date("period_from", { mode: "string" }),
    period_to: date("period_to", { mode: "string" }),
    interest_cents: integer("interest_cents").notNull(),
    rate_bp: integer("rate_bp"),
    tax_withheld_cents: integer("tax_withheld_cents"),
    allowance_used_cents: integer("allowance_used_cents"),
    year_total_cents: integer("year_total_cents"),
    method: text("method").$type<InterestReadingMethod>().notNull(),
    status: text("status").$type<InterestReadingStatus>().notNull().default("proposed"),
    transaction_id: bigint("transaction_id", { mode: "number" }).references(() => financeTransaction.id, { onDelete: "set null" }),
    quote: text("quote"),
    page: integer("page"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("finance_interest_reading_document_unique").on(table.document_id),
    index("finance_interest_reading_account_idx").on(table.account_id, table.period_to),
  ],
);

// ---------- Depot Transactions ----------
//
// Per-position buys / sells / dividends / corporate actions. A position
// is identified the same way as in finance_account_holding:
// COALESCE(isin, wkn, name). `executed_at` is a DATE (stored as string).
// `linked_transaction_id` ties a derived row back to the giro/clearing
// booking it came from; manual rows leave it NULL. `dedupe_hash` enables
// idempotent imports (NULL for manual rows).

export const financeDepotTransaction = pgTable(
  "finance_depot_transaction",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    isin: text("isin"),
    wkn: text("wkn"),
    name: text("name"),
    /** buy | sell | in | out | dividend | split | corp_action */
    kind: text("kind").notNull(),
    executed_at: timestamp("executed_at", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 20, scale: 8 }),
    price: numeric("price", { precision: 20, scale: 6 }),
    gross_amount: numeric("gross_amount", { precision: 18, scale: 2 }),
    fees: numeric("fees", { precision: 18, scale: 2 }),
    tax: numeric("tax", { precision: 18, scale: 2 }),
    net_amount: numeric("net_amount", { precision: 18, scale: 2 }),
    currency: text("currency"),
    /** fints-mt536 | giro-derived | csv-import | manual */
    source: text("source").notNull().default("manual"),
    linked_transaction_id: bigint("linked_transaction_id", {
      mode: "number",
    }).references(() => financeTransaction.id, { onDelete: "set null" }),
    note: text("note"),
    dedupe_hash: text("dedupe_hash"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("finance_depot_transaction_account_idx").on(
      table.account_id,
      table.executed_at,
    ),
    index("finance_depot_transaction_position_idx").on(
      table.account_id,
      table.isin,
      table.wkn,
    ),
    uniqueIndex("finance_depot_transaction_dedupe_unique")
      .on(table.account_id, table.dedupe_hash)
      .where(sql`${table.dedupe_hash} IS NOT NULL`),
  ]
);

// What the language model read from a settlement document (#1336), kept
// once per document — see migration 0222.
export const financeDocumentSettlementLlm = pgTable("finance_document_settlement_llm", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  values: jsonb("values").$type<Record<string, unknown>>().notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// A settlement the model answered with nothing to use (cut off, not JSON):
// the hourly retry leaves it after three tries — see migration 0317.
export const financeDocumentSettlementLlmFailure = pgTable("finance_document_settlement_llm_failure", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  failures: integer("failures").notNull().default(0),
  error: text("error"),
  failed_at: timestamp("failed_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// What the language model read from a depot statement or reporting (the
// positions held on a day), kept once per document — see migration 0238.
export const financeDocumentStatementLlm = pgTable("finance_document_statement_llm", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  values: jsonb("values").$type<Record<string, unknown>>().notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// The kind of paper the model took a document for, when the rules
// recognised neither a settlement nor a statement in it — see migration 0239.
export const financeDocumentPaperLlm = pgTable(
  "finance_document_paper_llm",
  {
    document_id: integer("document_id")
      .primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    /** "trade" | "dividend" | "tax" | "statement" | "other" */
    paper_type: text("paper_type").notNull(),
    values: jsonb("values").$type<Record<string, unknown>>().notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("finance_document_paper_llm_type_idx").on(table.paper_type)],
);

// Documents the user marked as irrelevant to the depots (#1336): left out
// of "read documents" and the review page; the document itself stays.
/**
 * The securities master of a depot (documentation/plans/wertpapier-stamm.md):
 * a security is booked only once confirmed here. "bank" entries come from
 * the holdings; "booking" and "document" ones are proposals until the
 * user decides ("user").
 */
export const financeDepotSecurity = pgTable(
  "finance_depot_security",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    isin: text("isin"),
    wkn: text("wkn"),
    name: text("name"),
    status: text("status").notNull().default("proposed").$type<"confirmed" | "proposed" | "ignored">(),
    source: text("source").notNull().$type<"bank" | "booking" | "document" | "user">(),
    first_seen_at: timestamp("first_seen_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    decided_at: timestamp("decided_at", { mode: "string", withTimezone: true }),
    decided_by: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("finance_depot_security_isin").on(table.account_id, table.isin).where(sql`${table.isin} IS NOT NULL`),
    uniqueIndex("finance_depot_security_wkn").on(table.account_id, table.wkn).where(sql`${table.wkn} IS NOT NULL`),
  ],
);

/** Where a proposed security was met: a booking or a paper. */
export const financeDepotSecurityEvidence = pgTable(
  "finance_depot_security_evidence",
  {
    security_id: bigint("security_id", { mode: "number" })
      .notNull()
      .references(() => financeDepotSecurity.id, { onDelete: "cascade" }),
    transaction_id: bigint("transaction_id", { mode: "number" }).references(() => financeTransaction.id, { onDelete: "cascade" }),
    document_id: integer("document_id").references(() => documents.id, { onDelete: "cascade" }),
    seen_at: timestamp("seen_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("finance_depot_security_evidence_tx").on(table.security_id, table.transaction_id).where(sql`${table.transaction_id} IS NOT NULL`),
    uniqueIndex("finance_depot_security_evidence_doc").on(table.security_id, table.document_id).where(sql`${table.document_id} IS NOT NULL`),
  ],
);

export const financeDepotDocumentIgnore = pgTable("finance_depot_document_ignore", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  ignored_by: integer("ignored_by").references(() => users.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Which document(s) a depot transaction was read from or confirmed by
// (#1336, stage 4). Same pattern as finance_transaction_document.
export const financeDepotTransactionDocument = pgTable(
  "finance_depot_transaction_document",
  {
    depot_transaction_id: bigint("depot_transaction_id", { mode: "number" })
      .notNull()
      .references(() => financeDepotTransaction.id, { onDelete: "cascade" }),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.depot_transaction_id, table.document_id] }),
    index("finance_depot_transaction_document_document_idx").on(table.document_id),
  ]
);

// ---------- Tags ----------
//
// Same tag name can exist once as source='user' and once as source='ai'
// (the uniqueIndex is over the pair). Promotion = delete the 'ai' row
// and upsert the 'user' row. `confidence` is only meaningful for AI
// rows and stays NULL for user tags.

export const financeTag = pgTable(
  "finance_tag",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    source: financeTagSourceEnum("source").notNull().default("user"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("finance_tag_name_source_unique").on(table.name, table.source),
  ]
);

export const financeTagTransaction = pgTable(
  "finance_tag_transaction",
  {
    tag_id: integer("tag_id")
      .notNull()
      .references(() => financeTag.id, { onDelete: "cascade" }),
    transaction_id: integer("transaction_id")
      .notNull()
      .references(() => financeTransaction.id, { onDelete: "cascade" }),
    confidence: numeric("confidence", { precision: 4, scale: 3 }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tag_id, table.transaction_id] }),
    index("finance_tag_transaction_transaction_idx").on(table.transaction_id),
  ]
);

// ---------- TAN-Sessions + System-Preferences ----------

export const financeTanSession = pgTable(
  "finance_tan_session",
  {
    tan_reference: uuid("tan_reference").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bankcontact_id: integer("bankcontact_id")
      .notNull()
      .references(() => financeBankcontact.id, { onDelete: "cascade" }),
    banking_information: jsonb("banking_information")
      .notNull()
      .$type<Record<string, unknown>>(),
    challenge: text("challenge").notNull(),
    /**
     * photoTAN / Flicker-TAN matrix from the bank's last challenge,
     * if any. Persisted (rather than just held in-memory) so the
     * dialog survives a page reload — the user has to scan the
     * matrix on a separate device, and that takes a moment.
     */
    tan_photo_mime: text("tan_photo_mime"),
    tan_photo_base64: text("tan_photo_base64"),
    tan_media_name: text("tan_media_name"),
    /**
     * What kind of FinTS dialog this session resumes:
     *   "sync"       — initial synchronize() / synchronizeWithTan
     *   "statements" — getAccountStatements / …WithTan, mid-fetch
     * Drives the branch in tan-sessions.complete.
     */
    kind: text("kind").notNull().default("sync").$type<"sync" | "statements">(),
    /**
     * Mid-fetch resume state for kind="statements": which bank
     * accountNumber the dialog was waiting on, and which others are
     * still queued behind it. After the user submits the TAN we
     * continue the loop from there. `from` is the start date of a
     * manual "fetch from date" sync, so the resume keeps using it.
     */
    fetch_context: jsonb("fetch_context").$type<{
      currentAccountNumber: string;
      remainingAccountNumbers: string[];
      linkedAccountNumbers: string[];
      from?: string;
    } | null>(),
    expires_at: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("finance_tan_session_expires_idx").on(table.expires_at),
  ]
);

export const financeSystemPref = pgTable("finance_system_pref", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull().$type<unknown>(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---------- Per-user overview-page configuration ----------
//
// One JSONB blob per (user_id, key). The default key is "overview" and
// holds the user's groupings on the finance overview landing page —
// section names + account ids in display order. Surfaced as an opaque
// JSON document so adding more sections / fields later does not need a
// schema change. The shape is enforced at the API boundary in
// finance/overview.ts.

export interface FinanceOverviewSection {
  /** Display name, e.g. "Täglich", "Sparen". */
  name: string;
  /** Ordered list of finance_account ids that belong to this section. */
  account_ids: number[];
}

export interface FinanceOverviewConfig {
  sections: FinanceOverviewSection[];
}

export const financeUserPref = pgTable(
  "finance_user_pref",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull().$type<unknown>(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.key] })],
);

export const documentsUserPref = pgTable(
  "documents_user_pref",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull().$type<unknown>(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.key] })],
);

// ========== Finance Tag Queue ==========

export const financeTagQueue = pgTable(
  "finance_tag_queue",
  {
    id: serial("id").primaryKey(),
    transaction_id: integer("transaction_id")
      .notNull()
      .references(() => financeTransaction.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .references(() => users.id, { onDelete: "set null" }),
    status: scanStatusEnum("status").notNull().default("pending"),
    priority: integer("priority").notNull().default(2),
    attempts: integer("attempts").notNull().default(0),
    error_msg: text("error_msg"),
    enqueued_at: timestamp("enqueued_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    started_at: timestamp("started_at", { mode: "string", withTimezone: true }),
    finished_at: timestamp("finished_at", { mode: "string", withTimezone: true }),
  },
  (table) => [
    index("idx_finance_tag_queue_pickup").on(table.priority, table.enqueued_at),
    index("idx_finance_tag_queue_status").on(table.status),
  ]
);

// ========== Finance anomaly detection ==========

export const financeRecurringMandate = pgTable(
  "finance_recurring_mandate",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    mandate_ref: text("mandate_ref"),
    creditor_id: text("creditor_id"),
    counterparty_iban: text("counterparty_iban"),
    counterparty: text("counterparty"),
    payment_channel: text("payment_channel"),
    typical_amount: numeric("typical_amount", { precision: 12, scale: 2 }),
    typical_interval_days: integer("typical_interval_days"),
    transaction_count: integer("transaction_count").notNull().default(0),
    first_seen: text("first_seen"),
    last_seen: text("last_seen"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

export const financeAnomaly = pgTable(
  "finance_anomaly",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    transaction_id: bigserial("transaction_id", { mode: "number" })
      .references(() => financeTransaction.id, { onDelete: "set null" }),
    mandate_id: bigserial("mandate_id", { mode: "number" })
      .references(() => financeRecurringMandate.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    score: numeric("score", { precision: 5, scale: 4 }).notNull().default("1.0"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    acknowledged_at: timestamp("acknowledged_at", { mode: "string", withTimezone: true }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_finance_anomaly_unread").on(table.account_id, table.created_at),
  ]
);

// ---------- AI-tag block list ----------
// Records (account, counterparty, tag) tuples that the user has rejected
// from the AI suggestion list. The suggester consults this table before
// persisting new suggestions, so a once-rejected tag does not keep
// re-appearing on similar transactions of the same counterparty.
export const financeTagBlocklist = pgTable(
  "finance_tag_blocklist",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account_id: integer("account_id")
      .notNull()
      .references(() => financeAccount.id, { onDelete: "cascade" }),
    /** Lowercased + trimmed counterparty; empty string for cash transactions. */
    counterparty_norm: text("counterparty_norm").notNull(),
    tag_name: text("tag_name").notNull(),
    created_by_user_id: integer("created_by_user_id")
      .references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("finance_tag_blocklist_unique")
      .on(table.account_id, table.counterparty_norm, table.tag_name),
    index("idx_finance_tag_blocklist_lookup")
      .on(table.account_id, table.counterparty_norm),
  ]
);

// ========== Scheduled job state (lib/local-cron.ts) ==========

// ========== AI Model Slot Queue (ai-queue service) ==========

export const aiModelSlot = pgTable(
  "ai_model_slot",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    model_name: text("model_name").notNull(),
    priority: integer("priority").notNull().default(2),
    requester: text("requester").notNull(),
    status: text("status").notNull().default("waiting"),
    enqueued_at: timestamp("enqueued_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    activated_at: timestamp("activated_at", { mode: "string", withTimezone: true }),
  },
  (table) => [
    index("idx_model_slot_dequeue")
      .on(table.model_name, table.status, table.priority, table.enqueued_at),
  ]
);

// ========== LLM inference configurations (migration 0144) ==========

// Named, switchable llm_service setups — the same knobs compose passes as
// LLM_* environment variables, kept as rows so several model configurations
// can live side by side and be switched from the admin UI.
//
// The table is inert until a row is activated: llm_service prefers
// /models/.active_config.json and falls back to its environment when that
// file is absent, so a deployment that never activates anything keeps
// running on its compose/.env values.
export type LlmBackend = "inproc" | "server";
export type LlmAccelerator = "cpu" | "cuda";
export type LlmKvType = "f16" | "q8_0" | "q5_1" | "q5_0" | "q4_0";
export type LlmReasoning = "off" | "auto" | "think";

export const llmModelConfig = pgTable(
  "llm_model_config",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    label: text("label").notNull().unique(),
    description: text("description"),
    is_active: boolean("is_active").notNull().default(false),

    // Bare basename, resolved against the service's MODELS_DIR.
    model_filename: text("model_filename").notNull(),
    model_url: text("model_url"),
    model_sha256: text("model_sha256"),
    // Further shards of a split GGUF; model_filename points at the first.
    extra_urls: text("extra_urls").array().notNull().default(sql`'{}'::text[]`),

    backend: text("backend").$type<LlmBackend>().notNull().default("inproc"),
    accelerator: text("accelerator").$type<LlmAccelerator>().notNull().default("cpu"),
    ctx_size: integer("ctx_size").notNull().default(8192),
    gpu_layers: integer("gpu_layers").notNull().default(0),
    threads: integer("threads"),
    batch_size: integer("batch_size").notNull().default(512),
    ubatch_size: integer("ubatch_size").notNull().default(512),
    flash_attn: boolean("flash_attn").notNull().default(false),
    kv_type: text("kv_type").$type<LlmKvType>().notNull().default("f16"),

    // server backend only: leading layers whose MoE experts stay in system RAM.
    n_cpu_moe: integer("n_cpu_moe").notNull().default(0),
    reasoning: text("reasoning").$type<LlmReasoning>().notNull().default("off"),
    server_extra_args: text("server_extra_args"),
    ready_timeout_s: integer("ready_timeout_s").notNull().default(900),
    request_timeout_s: integer("request_timeout_s").notNull().default(900),

    // Caller-side budget for one /classify. Travels with the model because a
    // MoE split across RAM is minutes slower per document than a dense model.
    app_timeout_ms: integer("app_timeout_ms").notNull().default(120000),

    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Partial index over the flag itself: only true rows are indexed, so
    // uniqueness makes a second active row fail.
    uniqueIndex("llm_model_config_single_active")
      .on(table.is_active)
      .where(sql`${table.is_active}`),
  ]
);

// ========== Scheduled job state (lib/local-cron.ts) ==========

export const scheduledJobState = pgTable("scheduled_job_state", {
  name: text("name").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  last_run_at: timestamp("last_run_at", { mode: "string", withTimezone: true }),
  last_status: text("last_status"),
  last_duration_ms: integer("last_duration_ms"),
  last_error: text("last_error"),
  run_count: integer("run_count").notNull().default(0),
  error_count: integer("error_count").notNull().default(0),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ========== Utility meters (meter service, migration 0122) ==========

export type MeterType = "electricity" | "water" | "gas" | "operating_hours" | "other";
/** `counter` only grows (consumption = difference); `level` moves around a target (Haus › Anlagen, stage 4). */
export type MeterKind = "counter" | "level";
export type MeterRole =
  | "grid_import"
  | "grid_export"
  | "pv_production"
  | "heat_pump_total"
  | "heat_heating_total"
  | "heat_heating_pv"
  | "hot_water_total"
  | "hot_water_pv"
  | "ev_charger_total"
  | "ev_charger_pv"
  // Compressor hour meter, for the kWh-per-hour efficiency trend (0149).
  | "compressor_hours"
  // Water: the main meter carries the standing charge and sewage, a garden
  // meter neither (migration 0194).
  | "water_main"
  | "water_garden";
export type MeterReadingSource = "manual" | "ocr" | "api" | "mcp";
export type MeterElectricityTariffKind =
  | "grid_import"
  | "base_price"
  | "feed_in"
  | "self_consumption_value"
  | "pv_investment_net"
  | "pv_investment_vat"
  // Input VAT the tax office refunded on the investment (migration 0200).
  // Under Regelbesteuerung that VAT was paid and got back, so the money that
  // actually has to earn itself back is the net price — the amortization
  // subtracts these rows from the investment.
  | "pv_vat_refunded"
  // VAT rate owed on self-consumed electricity (unentgeltliche Wertabgabe)
  // while Regelbesteuerung applies (migration 0200). Dated: a row of 0 at the
  // switch to Kleinunternehmer ends it without rewriting the years before.
  | "self_consumption_vat_rate"
  // Return the invested money was expected to earn elsewhere, as a ratio per
  // year (0.05 = 5 %). Opportunity cost and amortization are derived from it
  // and the measured PV benefit, never stored (migration 0150).
  | "expected_return_rate"
  // Assumptions for the gas-heating / petrol-car comparisons (migration 0148).
  | "gas_price"
  | "gas_base_price"
  | "boiler_efficiency"
  | "heat_pump_scop"
  | "ev_consumption"
  | "petrol_consumption"
  | "petrol_price"
  | "grid_co2"
  | "gas_co2"
  | "petrol_co2"
  // PV yield and water cost assumptions (migration 0149).
  | "pv_capacity_kwp"
  | "water_price"
  | "water_base_price"
  | "sewage_price"
  // Monthly heating degree days for the weather-adjusted heating report
  // (migration 0192): valid_from = first of the month, unit 'kd'.
  | "heating_degree_days"
  // Share of the wallbox reading lost between meter and battery (0.1 = 10 %),
  // optional input of the petrol-car comparison (migration 0194).
  | "ev_charging_loss";

export type MeterAnomalyType =
  | "consumption_spike"
  | "consumption_drop"
  | "standstill"
  | "negative_consumption";
export type MeterAnomalyStatus = "pending" | "confirmed" | "dismissed";

// Logical metering point. Persists across physical device swaps; visibility
// is owner + members of group_id (same groups concept as documents).
export const meters = pgTable(
  "meters",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    // TEXT + CHECK in SQL (not a pg enum) so new types don't need a migration.
    type: text("type").$type<MeterType>().notNull(),
    unit: text("unit").notNull(),
    location: text("location"),
    notes: text("notes"),
    photo_path: text("photo_path"),
    role: text("role").$type<MeterRole>(),
    // Decimal places offered in entry forms / display (0..3, DB CHECK).
    decimals: integer("decimals").notNull().default(1),
    // A `level` meter has no role, no consumption and may carry a target range (DB CHECKs).
    kind: text("kind").$type<MeterKind>().notNull().default("counter"),
    target_min: numeric("target_min", { precision: 14, scale: 3 }),
    target_max: numeric("target_max", { precision: 14, scale: 3 }),
    home_system_id: integer("home_system_id").references((): AnyPgColumn => homeSystems.id, { onDelete: "set null" }),
    owner_user_id: integer("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    group_id: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
    /** The MCP client that created it (migration 0329); null = the app. */
    created_via: text("created_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("meters_owner_idx").on(table.owner_user_id),
    index("meters_group_idx").on(table.group_id),
    index("meters_home_system_idx").on(table.home_system_id),
  ]
);

// Physical device installed at a metering point for a period. The absolute
// total of the point is the sum over its devices of
// (end_value ?? latest reading) - start_value.
export const meterDevices = pgTable(
  "meter_devices",
  {
    id: serial("id").primaryKey(),
    meter_id: integer("meter_id")
      .notNull()
      .references(() => meters.id, { onDelete: "cascade" }),
    serial_number: text("serial_number"),
    installed_at: timestamp("installed_at", { mode: "string", withTimezone: true }).notNull(),
    // NULL = currently installed device (at most one per meter, partial
    // unique index meter_devices_one_active).
    removed_at: timestamp("removed_at", { mode: "string", withTimezone: true }),
    start_value: numeric("start_value", { precision: 14, scale: 3 }).notNull().default("0"),
    end_value: numeric("end_value", { precision: 14, scale: 3 }),
    notes: text("notes"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("meter_devices_one_active")
      .on(table.meter_id)
      .where(sql`${table.removed_at} IS NULL`),
    index("meter_devices_meter_idx").on(table.meter_id),
  ]
);

// Bearer tokens for external ingestion (POST /api/meters/ingest). Only the
// SHA-256 hex of the token is stored; plaintext is shown once on create.
export const meterApiKeys = pgTable(
  "meter_api_keys",
  {
    id: serial("id").primaryKey(),
    meter_id: integer("meter_id")
      .notNull()
      .references(() => meters.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    key_hash: text("key_hash").unique().notNull(),
    created_by: integer("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    last_used_at: timestamp("last_used_at", { mode: "string", withTimezone: true }),
    disabled_at: timestamp("disabled_at", { mode: "string", withTimezone: true }),
  },
  (table) => [index("meter_api_keys_meter_idx").on(table.meter_id)]
);

export const meterReadings = pgTable(
  "meter_readings",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    device_id: integer("device_id")
      .notNull()
      .references(() => meterDevices.id, { onDelete: "cascade" }),
    value: numeric("value", { precision: 14, scale: 3 }).notNull(),
    taken_at: timestamp("taken_at", { mode: "string", withTimezone: true }).notNull(),
    source: text("source").$type<MeterReadingSource>().notNull().default("manual"),
    photo_path: text("photo_path"),
    ocr_confidence: real("ocr_confidence"),
    notes: text("notes"),
    entered_by: integer("entered_by").references(() => users.id, { onDelete: "set null" }),
    api_key_id: integer("api_key_id").references(() => meterApiKeys.id, { onDelete: "set null" }),
    /** The MCP client that wrote it (migration 0327); null = the app. */
    created_via: text("created_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Idempotency anchor for API ingestion (devices re-send after outages).
    uniqueIndex("meter_readings_device_id_taken_at_key").on(table.device_id, table.taken_at),
    index("meter_readings_device_taken_idx").on(table.device_id, table.taken_at),
  ]
);

export const meterQuickEntryItems = pgTable(
  "meter_quick_entry_items",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    meter_id: integer("meter_id")
      .notNull()
      .references(() => meters.id, { onDelete: "cascade" }),
    sort_order: integer("sort_order").notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.meter_id] }),
    index("meter_quick_entry_items_user_order_idx").on(table.user_id, table.sort_order),
  ],
);

// Link payments (advance payments, annual settlement) to a reading.
// Same pattern as finance_transaction_document.
export const meterReadingTransactions = pgTable(
  "meter_reading_transactions",
  {
    reading_id: bigint("reading_id", { mode: "number" })
      .notNull()
      .references(() => meterReadings.id, { onDelete: "cascade" }),
    transaction_id: bigint("transaction_id", { mode: "number" })
      .notNull()
      .references(() => financeTransaction.id, { onDelete: "cascade" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.reading_id, table.transaction_id] })]
);

// Findings of the daily anomaly job (migration 0191). One row per flagged
// reading interval; (meter_id, type, interval_end) keeps daily re-runs
// idempotent. Worked through by the user: pending → confirmed | dismissed.
export const meterAnomalies = pgTable(
  "meter_anomalies",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    meter_id: integer("meter_id")
      .notNull()
      .references(() => meters.id, { onDelete: "cascade" }),
    reading_id: bigint("reading_id", { mode: "number" }).references(() => meterReadings.id, {
      onDelete: "set null",
    }),
    type: text("type").$type<MeterAnomalyType>().notNull(),
    status: text("status").$type<MeterAnomalyStatus>().notNull().default("pending"),
    score: numeric("score", { precision: 8, scale: 3 }),
    interval_start: timestamp("interval_start", { mode: "string", withTimezone: true }).notNull(),
    interval_end: timestamp("interval_end", { mode: "string", withTimezone: true }).notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    resolved_at: timestamp("resolved_at", { mode: "string", withTimezone: true }),
    resolved_by: integer("resolved_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("meter_anomalies_meter_type_end_key").on(
      table.meter_id,
      table.type,
      table.interval_end,
    ),
    index("meter_anomalies_meter_status_idx").on(table.meter_id, table.status, table.created_at),
  ],
);

// Home coordinate of a household, rounded to the ~5 km grid, for fetching
// heating degree days from the Open-Meteo archive (migration 0193).
// Either one person's (user_id) or one household's (group_id, #1647).
export const meterHomeLocations = pgTable("meter_home_locations", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .unique("meter_home_locations_user_key")
    .references(() => users.id, { onDelete: "cascade" }),
  group_id: integer("group_id")
    .unique("meter_home_locations_group_key")
    .references(() => groups.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  lat: real("lat").notNull(),
  lon: real("lon").notNull(),
  source: text("source").$type<"geocoded" | "manual">().notNull().default("geocoded"),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

// Time-versioned electricity prices and PV assumptions used by the energy report.
// `kind` + `valid_from` forms a tariff timeline per user. Feed-in tariffs may
// have multiple rows at the same date for different capacity tiers (`name` /
// `capacity_limit_kw`), so the unique key includes those fields.
export const meterElectricityTariffs = pgTable(
  "meter_electricity_tariffs",
  {
    id: serial("id").primaryKey(),
    owner_user_id: integer("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Set = the household's row (#1647), owner_user_id is who entered it;
    // NULL = a personal row of owner_user_id.
    group_id: integer("group_id").references(() => groups.id, { onDelete: "cascade" }),
    kind: text("kind").$type<MeterElectricityTariffKind>().notNull(),
    valid_from: timestamp("valid_from", { mode: "string", withTimezone: true }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 6 }).notNull(),
    unit: text("unit").notNull(),
    tax_status: text("tax_status"),
    name: text("name"),
    capacity_limit_kw: numeric("capacity_limit_kw", { precision: 10, scale: 3 }),
    source: jsonb("source"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("meter_electricity_tariffs_owner_kind_idx").on(
      table.owner_user_id,
      table.kind,
      table.valid_from,
    ),
    uniqueIndex("meter_electricity_tariffs_unique_idx")
      .on(table.owner_user_id, table.kind, table.valid_from, table.unit, table.name)
      .where(sql`${table.group_id} IS NULL`),
    uniqueIndex("meter_electricity_tariffs_group_unique_idx")
      .on(table.group_id, table.kind, table.valid_from, table.unit, table.name)
      .where(sql`${table.group_id} IS NOT NULL`),
  ],
);

// ========== Trip planner ==========
//
// A plan is the persisted form of what the solver produced: days, each
// holding an ordered list of blocks, each holding ordered stops — plus
// the pool of scored candidates that did not make it in.
//
// The pool is not a leftovers bin. Redistribution moves stops back into
// it and pulls replacements out of it, so it is the working set the
// whole mechanic turns on (documentation/ios-urlaubsplanung.md §5).

export const tripPlans = pgTable(
  "trip_plans",
  {
    id: serial("id").primaryKey(),
    owner_id: integer("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    // The request that produced this plan, kept so a replan can reuse it.
    // Anchor, region and mode live on the leg (§4.2), not here.
    constraints: jsonb("constraints").notNull().default({}),
    // Where the trip sets off from and returns to (migration 0217,
    // §22.7): the far end of the journey there and of the journey home.
    home_lat: doublePrecision("home_lat"),
    home_lon: doublePrecision("home_lon"),
    home_label: text("home_label"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("trip_plans_owner_idx").on(table.owner_id)]
);

// Where a person lives, once (migration 0220, §22.7): the home a new
// trip starts with, so nobody types their own town into every plan.
// A trip may still be given another home of its own.
export const tripUserHomes = pgTable("trip_user_homes", {
  user_id: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  label: text("label"),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * The level between the trip and the day (§4.2): its own period, anchor,
 * way of getting around, region database — and therefore its own pool.
 * Redistribution stays inside a leg.
 */
// Who else is on this trip (§6.2). The organiser is the plan's owner
// and is not a row here; everyone else is a participant, who may do
// everything except the organiser's three reserved rights.
export const tripPlanShares = pgTable(
  "trip_plan_shares",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // participant — the role column exists so a hand-over of the
    // organiser role has somewhere to write (§6.2, "übertragbar").
    role: text("role").notNull().default("participant"),
    invited_by: integer("invited_by").references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("trip_plan_shares_plan_user_key").on(table.plan_id, table.user_id),
    index("trip_plan_shares_user_idx").on(table.user_id),
  ]
);

export const tripPlanLegs = pgTable(
  "trip_plan_legs",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    // 0-based order along the trip.
    position: integer("position").notNull(),
    title: text("title"),
    // Where each day of this leg starts and the last block returns to.
    anchor_lat: doublePrecision("anchor_lat").notNull(),
    anchor_lon: doublePrecision("anchor_lon").notNull(),
    // Set when the anchor is a zone rather than an address: the anchor is
    // its centroid and this is how far the real base may sit from it.
    anchor_radius_m: integer("anchor_radius_m"),
    // What the anchor is called: the hotel, the campsite, the friends'
    // address. Distinct from `title`, which is the city (migration 0169).
    anchor_label: text("anchor_label"),
    // When the group reaches this city, in minutes past midnight — the
    // start of its *first* day only, unlike `day_starts_at`.
    arrive_minutes: integer("arrive_minutes"),
    // stay | transit (migration 0214, §22.7). A transit leg is the
    // journey between two others: it starts at origin_* at
    // depart_minutes on its first day and ends at its own anchor at
    // end_minutes on its last.
    kind: text("kind").notNull().default("stay"),
    origin_lat: doublePrecision("origin_lat"),
    origin_lon: doublePrecision("origin_lon"),
    origin_label: text("origin_label"),
    depart_minutes: integer("depart_minutes"),
    end_minutes: integer("end_minutes"),
    // foot | bike | transit | car — per leg, not per trip.
    mode: text("mode").notNull().default("foot"),
    region_db: text("region_db").notNull(),
    // True while this leg has its frame and no spots because its OSM
    // region was not imported yet (§4.3). Cleared the moment the days
    // are filled — see migration 0168 for why the flag has to exist
    // rather than being inferred from "has no stops".
    awaiting_region: boolean("awaiting_region").notNull().default(false),
    // The quarters travel along (§21.3, migration 0223): a port day on
    // a cruise, whose anchor is the pier and whose departure is "Alle
    // an Bord" with an hour in hand. A tender port adds the boat back.
    quarters_aboard: boolean("quarters_aboard").notNull().default(false),
    tender_port: boolean("tender_port").notNull().default(false),
    // A note on a journey, the flight number or the seat (migration
    // 0308): `departure_note` is the journey leaving this stay,
    // `arrival_note` the way there from home, read on the first stay.
    departure_note: text("departure_note"),
    arrival_note: text("arrival_note"),
    // Its mode while its times are open (migration 0318), on the same
    // stays as the notes; a journey with both times has its own row.
    departure_mode: text("departure_mode"),
    arrival_mode: text("arrival_mode"),
    // Optional real dates; absent means "day 1, day 2, …".
    start_date: date("start_date"),
    // A stay whose first day stays put whatever changes before it
    // (migration 0319): a booked hotel, a port of call. The journey
    // before it takes up the difference.
    start_pinned: boolean("start_pinned").notNull().default(false),
    // What this leg was searched with, so it can be searched again when
    // the settings change and the days are re-planned (migration 0165).
    // Null means "the planner default", which is what rows written
    // before that migration were planned with.
    radius_m: integer("radius_m"),
    day_starts_at: integer("day_starts_at"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("trip_plan_legs_plan_position_key").on(table.plan_id, table.position)]
);

export const tripPlanDays = pgTable(
  "trip_plan_days",
  {
    id: serial("id").primaryKey(),
    leg_id: integer("leg_id")
      .notNull()
      .references(() => tripPlanLegs.id, { onDelete: "cascade" }),
    // 0-based position within the leg, not within the whole trip.
    day_index: integer("day_index").notNull(),
    // False while the day is still only at trip resolution: it has its
    // frame — blocks with budgets, fixpoints — but no stops yet (§4.3).
    detailed: boolean("detailed").notNull().default(true),
    // Why this day was deliberately left empty (§7.2, migration 0186).
    // NULL for every ordinary day. The reason rather than a flag: an
    // empty day looks like a failure to fill one, and only the sentence
    // tells the two apart.
    buffer_reason: text("buffer_reason"),
    // The day anchor (§4.5, migration 0195): where *this* day happens,
    // when that is not the quarters. Null for every ordinary day, which
    // then inherits the leg's anchor and changes nothing.
    anchor_lat: doublePrecision("anchor_lat"),
    anchor_lon: doublePrecision("anchor_lon"),
    anchor_label: text("anchor_label"),
    // Null falls back to the leg's radius, which follows the mode.
    anchor_radius_m: integer("anchor_radius_m"),
    // When the group sets off and when they start back (migration
    // 0196). Minutes past midnight, both optional: the estimate fills
    // in for whichever is missing, and the traveller's own time wins
    // wherever it is given.
    anchor_depart_minutes: integer("anchor_depart_minutes"),
    anchor_return_minutes: integer("anchor_return_minutes"),
    // What the planner had to go around, and what it is called
    // (migration 0197). Null means nobody looked; zero means somebody
    // looked and the way was clear. Stored rather than recomputed: the
    // plan was built on this assumption, and the card must not drift
    // away from the day it describes.
    anchor_water_detour_m: integer("anchor_water_detour_m"),
    anchor_water_around: text("anchor_water_around"),
    // Breaks on a day of ideas (migration 0303): label, minutes and
    // where in the day's line they stand. No venue, no place on the map.
    breaks: jsonb("breaks").$type<{ id: string; label: string; minutes: number; blockId: string; position: number }[]>()
      .notNull().default([]),
    // Day trips with a time window inside the day (migration 0311,
    // `trip-planner/excursions.ts`). Each one is a block of the day.
    excursions: jsonb("excursions").$type<{
      id: string;
      lat: number;
      lon: number;
      label: string | null;
      radiusM: number | null;
      departMinutes: number;
      returnMinutes: number;
      // The excursion this one goes on from, without the way back
      // in between; absent or null leaves from the quarters.
      from?: string | null;
    }[]>().notNull().default([]),
  },
  (table) => [uniqueIndex("trip_plan_days_leg_index_key").on(table.leg_id, table.day_index)]
);

/**
 * Hard clock times that frame a day (§4.4). `kind` separates the two
 * shapes they come in: after an `appointment` the day goes on, after a
 * `departure` it is over.
 */
export const tripPlanFixpoints = pgTable(
  "trip_plan_fixpoints",
  {
    id: serial("id").primaryKey(),
    day_id: integer("day_id")
      .notNull()
      .references(() => tripPlanDays.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("appointment"),
    label: text("label").notNull(),
    // Minutes past midnight, local to the leg. 18:40 is 1120.
    start_minutes: integer("start_minutes").notNull(),
    duration_minutes: integer("duration_minutes").notNull().default(0),
    travel_minutes: integer("travel_minutes").notNull().default(0),
    buffer_minutes: integer("buffer_minutes").notNull().default(20),
    // Where it happens, when that is known.
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    // The block this fixpoint frames and the spot that block is for
    // (§7.3, migration 0202) — null for an ordinary appointment.
    block_id: text("block_id"),
    spot_ref: text("spot_ref"),
    // Why a booked visit has its time (migration 0305): ticket, light,
    // reservation, event, departure. Null for an ordinary appointment.
    pin_reason: text("pin_reason"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("trip_plan_fixpoints_day_idx").on(table.day_id, table.start_minutes)]
);

export const tripPlanBlocks = pgTable(
  "trip_plan_blocks",
  {
    id: serial("id").primaryKey(),
    day_id: integer("day_id")
      .notNull()
      .references(() => tripPlanDays.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    // The template id ("morning") and its label — a block is a label plus
    // a budget, not a fixed enumeration (§4.1).
    template_id: text("template_id").notNull(),
    label: text("label").notNull(),
    kind: text("kind").notNull(),
    budget_minutes: integer("budget_minutes").notNull(),
    // Where the block sits on the day's notional clock, in minutes past
    // midnight (§8.3). Null for plans written before the frame time was
    // kept — inventing one would put the traveller somewhere they were
    // never planned to be.
    start_minutes: integer("start_minutes"),
  },
  (table) => [uniqueIndex("trip_plan_blocks_day_position_key").on(table.day_id, table.position)]
);

export const tripPlanStops = pgTable(
  "trip_plan_stops",
  {
    id: serial("id").primaryKey(),
    block_id: integer("block_id")
      .notNull()
      .references(() => tripPlanBlocks.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    osm_ref: text("osm_ref").notNull(),
    name: text("name"),
    lat: doublePrecision("lat").notNull(),
    lon: doublePrecision("lon").notNull(),
    category: text("category").notNull(),
    dwell_minutes: integer("dwell_minutes").notNull(),
    // The walk from the previous position, as shown on the block card.
    travel_minutes: integer("travel_minutes").notNull().default(0),
    travel_distance_m: integer("travel_distance_m").notNull().default(0),
    // planned | done | skipped — what redistribution treats as past.
    status: text("status").notNull().default("planned"),
    // Pinned stops are fixed points: never moved automatically (§5).
    pinned: boolean("pinned").notNull().default(false),
    // When the stop was ticked off (migration 0212). A geofence tick
    // carries the arrival; a tick by hand the moment of the tap. Null
    // while the stop is not done.
    done_at: timestamp("done_at", { mode: "string", withTimezone: true }),
    // Which branch of a split this stop belongs to (§6.5, migration
    // 0184). NULL is the ordinary case: the group is together.
    branch_id: integer("branch_id"),
    // Whether this place was the machine's suggestion or somebody's own
    // find (§9.2). Kept here so provenance survives the trip through a
    // day: the pool row is deleted when a spot is placed and rebuilt
    // when it comes back.
    origin: text("origin").notNull().default("search"),
    // Carried over from the pool entry when a find is planned (§9.2):
    // "Herkunft und Link bleiben erhalten" has to survive the one
    // moment somebody acts on the find, which deletes the pool row.
    note: text("note"),
    source_url: text("source_url"),
    // How much the idea matters, and when it is open (ideas plan,
    // stage 3) — carried from the pool row like the note.
    priority: text("priority").notNull().default("want"),
    opening_hours: text("opening_hours"),
    // The name on the sign, when the readable name is not it (§10.4).
    // Null across most of Europe, where the two are the same and a
    // second identical line would be noise.
    local_name: text("local_name"),
    // The Wikipedia article, where OSM knows of one — built once in
    // spot-links.ts so the pool, the day and the search agree.
    wikipedia_url: text("wikipedia_url"),
    // Which way the building faces, in degrees clockwise from north in
    // [0, 180) — see geo/src/facade-azimuth.ts. Null for node POIs.
    facade_azimuth: real("facade_azimuth"),
    // The OSM tag behind the category ("building=church"), for the
    // indoor/outdoor derivation (§7.2). Null for a find brought in by
    // hand, which has no OSM entry.
    kind: text("kind"),
    // Where the spot finishes when that is not where it begins (§4.7,
    // migration 0205): a route along a lake, a way up a hill. The next
    // leg of the day sets off from its end. Null for the ordinary point,
    // which is every spot the region import knows.
    extent: jsonb("extent").$type<SpotExtentColumn>(),
    // "Warum hier?" (§8.3): the scoring's reasons, copied from the pool
    // entry the moment the spot is placed (migration 0198). The pool
    // row that knew them is deleted then, and the screen promises the
    // answer on every stop, not only on the ones still waiting.
    reasons: jsonb("reasons").notNull().default([]),
    // Who put it on this day (stage 8, migration 0309): "hand" stays,
    // "fill" ("Tag füllen") goes back to the open spots once the day is
    // over without it.
    placed_by: text("placed_by").notNull().default("hand"),
  },
  (table) => [
    uniqueIndex("trip_plan_stops_block_position_key").on(table.block_id, table.position),
    index("trip_plan_stops_block_idx").on(table.block_id),
  ]
);

/**
 * Live Activities the server keeps current (§8.5, migration 0213). One
 * row per Activity, addressed by the push token the Activity hands out.
 */
export const tripLiveActivities = pgTable(
  "trip_live_activities",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    environment: text("environment").notNull().default("production"),
    // The phone's IANA time zone: which block the day is in is a
    // question for the local clock.
    time_zone: text("time_zone").notNull(),
    // What was last sent, so a tick that would say the same says nothing.
    last_state: jsonb("last_state"),
    last_sent_at: timestamp("last_sent_at", { mode: "string", withTimezone: true }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("trip_live_activities_plan_idx").on(table.plan_id)],
);

/**
 * Where the travellers actually were (§6.4). Only the event ever leaves
 * the phone — the position itself stays on the device (§7.1).
 *
 * Per person, not per group: after a split the history would otherwise
 * not know who saw the temple.
 */
export const tripPlanVisits = pgTable(
  "trip_plan_visits",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // The planned stop this confirms, when it confirms one. Null for an
    // unplanned stay — the more valuable half of §6.4.
    stop_id: integer("stop_id").references(() => tripPlanStops.id, { onDelete: "set null" }),
    osm_ref: text("osm_ref"),
    name: text("name"),
    lat: doublePrecision("lat").notNull(),
    lon: doublePrecision("lon").notNull(),
    arrived_at: timestamp("arrived_at", { mode: "string", withTimezone: true }).notNull(),
    left_at: timestamp("left_at", { mode: "string", withTimezone: true }),
    // dwell | photo | payment | manual — the list, not a boolean, so the
    // row can say why it believes what it believes.
    sources: jsonb("sources").notNull().default([]),
    confirmed: boolean("confirmed").notNull().default(false),
    // Set when the traveller answered no, so the stay is not offered again.
    dismissed: boolean("dismissed").notNull().default(false),
    // The weather of the hour it began (reise-planen-und-unterwegs.md,
    // stage 5), from the cached forecast; null without one.
    weather: jsonb("weather"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("trip_plan_visits_plan_idx").on(table.plan_id, table.arrived_at),
    index("trip_plan_visits_stop_idx").on(table.stop_id),
    // The migration declares this one NULLS NOT DISTINCT, which this
    // drizzle version cannot express: two unplanned stays by the same
    // person at the same instant are the same stay, so a re-sync does
    // not double the diary. Declared here for the query builder, which
    // needs the columns to infer the upsert's conflict target.
    uniqueIndex("trip_plan_visits_person_place_arrival_key")
      .on(table.plan_id, table.user_id, table.osm_ref, table.arrived_at),
  ]
);

/**
 * What the router answered for one pair of points and one mode
 * (reise-planen-und-unterwegs.md, stage 6, migration 0307). A day map
 * fetches only the segments a reorder made new.
 */
export const tripRouteCache = pgTable("trip_route_cache", {
  /** `routeCacheKey` in trip-planner/ways.ts: both ends to ~1 m and the mode. */
  key: text("key").primaryKey(),
  mode: text("mode").notNull(),
  minutes: integer("minutes").notNull(),
  distance_m: integer("distance_m").notNull(),
  /** Encoded polyline (precision 6); null when the router gave none. */
  shape: text("shape"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * A mode picked in "Weg" for one segment of a day, from a spot (or the
 * start of the day, `from_ref = "start"`) to the next (migration 0307).
 * It holds only while the two stand next to each other.
 */
export const tripPlanSegments = pgTable(
  "trip_plan_segments",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    from_ref: text("from_ref").notNull(),
    to_ref: text("to_ref").notNull(),
    mode: text("mode").notNull(),
    minutes: integer("minutes").notNull(),
    distance_m: integer("distance_m").notNull(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("trip_plan_segments_pair_key").on(table.plan_id, table.from_ref, table.to_ref)]
);

export const tripPlanPool = pgTable(
  "trip_plan_pool",
  {
    id: serial("id").primaryKey(),
    // The pool is per leg: the candidates come from the leg's region.
    leg_id: integer("leg_id")
      .notNull()
      .references(() => tripPlanLegs.id, { onDelete: "cascade" }),
    osm_ref: text("osm_ref").notNull(),
    name: text("name"),
    lat: doublePrecision("lat").notNull(),
    lon: doublePrecision("lon").notNull(),
    category: text("category").notNull(),
    dwell_minutes: integer("dwell_minutes").notNull(),
    score: real("score").notNull(),
    reasons: jsonb("reasons").notNull().default([]),
    // Raised when a stop was displaced, so it comes back first on a
    // following day rather than sinking in the ranking (§5).
    priority_boost: real("priority_boost").notNull().default(0),
    // search | manual — a candidate the region search produced, or one a
    // person brought in (§9.2).
    origin: text("origin").notNull().default("search"),
    // Why it was saved, and where from. When planning, "beste Pastéis
    // laut Blog" matters more than the name (§9.2).
    note: text("note"),
    source_url: text("source_url"),
    // Muss / Will / Wenn Zeit (ideas plan, stage 3).
    priority: text("priority").notNull().default("want"),
    // OpenStreetMap's opening_hours, as the place had it when taken.
    opening_hours: text("opening_hours"),
    added_by: integer("added_by").references(() => users.id, { onDelete: "set null" }),
    // True when no OSM entry could be matched: opening hours and category
    // are unknown, and the planner says so rather than inventing them.
    unmatched: boolean("unmatched").notNull().default(false),
    /** See `trip_plan_stops.local_name`. */
    local_name: text("local_name"),
    /** See `trip_plan_stops.wikipedia_url`. */
    wikipedia_url: text("wikipedia_url"),
    /** See `trip_plan_stops.facade_azimuth`. */
    facade_azimuth: real("facade_azimuth"),
    /** See `trip_plan_stops.kind`. */
    kind: text("kind"),
    /** See `trip_plan_stops.extent`. */
    extent: jsonb("extent").$type<SpotExtentColumn>(),
    /**
     * What the scoring gave this entry before any vote and any curation
     * (candidate ranking plan, stage 3). Null for a manual entry and for
     * rows written before migration 0294. Kept so the curation can move
     * an entry without knowing what the votes added: the votes are
     * `score` minus the base (`curated_score ?? search_score`).
     */
    search_score: real("search_score"),
    /** The score the local model's order gave it; null while it has none. */
    curated_score: real("curated_score"),
    /** The model's one sentence about it, after the gate (`curation.ts`). */
    curated_reason: text("curated_reason"),
  },
  (table) => [uniqueIndex("trip_plan_pool_leg_ref_key").on(table.leg_id, table.osm_ref)]
);

/**
 * The local model's order of one stay's pool (candidate ranking plan,
 * stage 3).
 *
 * Per leg, not per pool row: the pool is rewritten on every re-plan,
 * and the order has to survive that to be used by it. `picks` is the
 * answer after the gate, best first; `signature` is what the pool and
 * the interests looked like when it was asked, so a pool that changed
 * by more than a handful of entries is asked again.
 */
export const tripLegCuration = pgTable("trip_leg_curation", {
  leg_id: integer("leg_id")
    .primaryKey()
    .references(() => tripPlanLegs.id, { onDelete: "cascade" }),
  /** pending | running | done | failed */
  status: text("status").notNull().default("pending"),
  /** Sorted pool refs and interests at the time of asking. */
  signature: jsonb("signature").$type<{ refs: string[]; interests: string[] }>(),
  /** [{ osmRef, reason }], best first. */
  picks: jsonb("picks").$type<Array<{ osmRef: string; reason: string | null }>>(),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  requested_at: timestamp("requested_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  started_at: timestamp("started_at", { mode: "string", withTimezone: true }),
  finished_at: timestamp("finished_at", { mode: "string", withTimezone: true }),
});

/**
 * The highlights of a stay (ideas plan, stage 2): the best-known places
 * around it, ordered by the local model in the background. Not part of
 * the trip — the list the travellers pick from.
 */
export const tripLegHighlights = pgTable("trip_leg_highlights", {
  leg_id: integer("leg_id")
    .primaryKey()
    .references(() => tripPlanLegs.id, { onDelete: "cascade" }),
  /** pending | running | done | failed */
  status: text("status").notNull().default("pending"),
  /** Sorted refs and interests at the time of asking. */
  signature: jsonb("signature").$type<{ refs: string[]; interests: string[] }>(),
  /** What the model is to be told: the entries, as the request saw them. */
  entries: jsonb("entries").$type<unknown[]>(),
  context: jsonb("context").$type<Record<string, unknown>>(),
  /** [{ osmRef, reason }], best first. */
  picks: jsonb("picks").$type<Array<{ osmRef: string; reason: string | null }>>(),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  requested_at: timestamp("requested_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  started_at: timestamp("started_at", { mode: "string", withTimezone: true }),
  finished_at: timestamp("finished_at", { mode: "string", withTimezone: true }),
});

/**
 * What a person has to say about one spot (§9.2, §10.4).
 *
 * Keyed on the leg and the OSM reference, never on the stop row: a
 * re-plan deletes the day's stops and writes them again, so a note
 * hanging off the row would last until the next settings change. The
 * pair (leg, place) is what a person means, and it holds whether the
 * place currently sits in the pool, on a day, or nowhere.
 */
/**
 * Spots this trip does not want to see again (§5, §20.5).
 *
 * A remembered "no" rather than a deletion: the row belongs to the
 * region database and comes back from every search, so the only thing
 * that can be kept is the answer. Per trip, because a place the family
 * turned down in Lisbon is not wanted on the second Lisbon day either.
 */
export const tripHiddenSpots = pgTable(
  "trip_hidden_spots",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    osm_ref: text("osm_ref").notNull(),
    // The name it had when it was hidden — the list has to say which
    // place it is offering to bring back.
    name: text("name"),
    hidden_by: integer("hidden_by").references(() => users.id, { onDelete: "set null" }),
    hidden_at: timestamp("hidden_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("trip_hidden_spots_plan_ref_key").on(table.plan_id, table.osm_ref)],
);

export const tripSpotNotes = pgTable(
  "trip_spot_notes",
  {
    id: serial("id").primaryKey(),
    leg_id: integer("leg_id")
      .notNull()
      .references(() => tripPlanLegs.id, { onDelete: "cascade" }),
    osm_ref: text("osm_ref").notNull(),
    // The group's own name for the place, not a correction of the map:
    // OpenStreetMap's name stays where it is.
    title: text("title"),
    note: text("note"),
    url: text("url"),
    dwell_minutes: integer("dwell_minutes"),
    // "The light matters here" — set by hand, per spot (§7.3). The
    // planner routes by distance; this is the exception that says the
    // sun may have a say about this one place.
    photo_stop: boolean("photo_stop").notNull().default(false),
    updated_by: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("trip_spot_notes_leg_ref_key").on(table.leg_id, table.osm_ref)]
);

/**
 * The forecast, kept per place and day (§7.2).
 *
 * A city forecast does not change between two people opening the same
 * trip, and re-asking for every screen would be rude to a service that
 * charges neither a key nor a fee. The coordinate here is the
 * **rounded** one — about five kilometres, the grid `weather-client.ts`
 * snaps to before anything leaves the house — which is what makes the
 * cache useful and what keeps this table from ever becoming a movement
 * profile.
 */
export const weatherForecastCache = pgTable(
  "weather_forecast_cache",
  {
    id: serial("id").primaryKey(),
    lat: real("lat").notNull(),
    lon: real("lon").notNull(),
    day: date("day").notNull(),
    /** The hours as fetched, already in the planner's shape. */
    hours: jsonb("hours").notNull(),
    fetched_at: timestamp("fetched_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("weather_forecast_cache_place_day_key").on(table.lat, table.lon, table.day),
    index("weather_forecast_cache_day_idx").on(table.day),
  ]
);

/**
 * The terrain horizon, kept per place (§7.3).
 *
 * The light window assumes a free horizon; in a valley or behind a
 * ridge the sun is gone long before astronomical sunset. Building a
 * profile costs a few hundred points from a height model, so it is done
 * once per place and shared — the ground does not move, which is also
 * why there is no expiry here. The grid is about a hundred metres, fine
 * enough that the ridge is the same ridge.
 */
export const horizonProfiles = pgTable(
  "horizon_profiles",
  {
    id: serial("id").primaryKey(),
    lat: real("lat").notNull(),
    lon: real("lon").notNull(),
    /** Ground height at the place itself; every angle is relative to it. */
    elevation_m: real("elevation_m").notNull(),
    /** `[{ azimuth, altitude }, …]`, clockwise from north. */
    profile: jsonb("profile").notNull(),
    computed_at: timestamp("computed_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("horizon_profiles_place_key").on(table.lat, table.lon)]
);

/**
 * A Wikipedia article as the app shows it (trip-planner/wiki-article.ts,
 * §25 stage C): the German text where German exists, otherwise the
 * local text and its translation by the llm-service. Kept per article
 * — not per trip or per person — because the Colosseum reads the same
 * for everybody, and a translation is the one answer here that costs
 * minutes.
 */
export const tripWikiArticles = pgTable(
  "trip_wiki_articles",
  {
    id: serial("id").primaryKey(),
    /** The edition the link named: "it" for it.wikipedia.org. */
    lang: text("lang").notNull(),
    title: text("title").notNull(),
    /** The `SpotArticle` the endpoint answers with, complete. */
    article: jsonb("article").notNull(),
    fetched_at: timestamp("fetched_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("trip_wiki_articles_key").on(table.lang, table.title)]
);

/**
 * What open data says about one place, for ranking and the card
 * (candidate ranking plan, stages 1–2): page views, language editions,
 * Commons pictures, a Wikivoyage listing.
 *
 * Per place, not per trip — the same cathedral is in every trip to its
 * city, and asking Wikimedia again for each would be rude and slow.
 * Keyed by the OSM reference, which every pool entry, stop and idea
 * has; the Wikidata id and article it was looked up under are kept
 * alongside. Valid for 90 days (`FAME_VALID_DAYS`). A row with no
 * `fetched_at` is waiting for the background refill.
 */
export const tripSpotFame = pgTable("trip_spot_fame", {
  osm_ref: text("osm_ref").primaryKey(),
  name: text("name"),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  wikidata_qid: text("wikidata_qid"),
  /** The map's `wikipedia` tag: "it:Duomo di Esempio". */
  wikipedia: text("wikipedia"),
  pageviews: integer("pageviews"),
  languages: integer("languages"),
  commons_category: text("commons_category"),
  commons_files: integer("commons_files"),
  /** The listing's one-line description, CC BY-SA, with the page it came from. */
  wikivoyage: text("wikivoyage"),
  wikivoyage_page: text("wikivoyage_page"),
  /**
   * The picture for the card (stage 2): Wikipedia's main image, else
   * Wikidata's chosen image (P18), else a photograph taken within 60 m.
   * `SpotImage` in `trip-planner/spot-fame.ts`; null when there is none.
   */
  image: jsonb("image"),
  /** The map's `website` tag, for a description where Wikipedia is thin (stage 4). */
  website: text("website"),
  /**
   * What the card says the place is, with its source (stage 4):
   * `SpotDescription` in `trip-planner/spot-description.ts`. Null while
   * none was found; a Wikivoyage line needs none, it is read directly.
   */
  description: jsonb("description"),
  /**
   * One short German sentence for the picker row and the day card,
   * `{ text, key }` with the key of the description it was made from
   * (`trip-planner/spot-summary.ts`); `text` null when it did not hold.
   */
  summary: jsonb("summary"),
  /** When a description was last looked for, found or not. */
  described_at: timestamp("described_at", { mode: "string", withTimezone: true }),
  fetched_at: timestamp("fetched_at", { mode: "string", withTimezone: true }),
  requested_at: timestamp("requested_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * The pool without a trip (§20).
 *
 * Everything else in the planner needs a trip. This is the list people
 * *collect* rather than plan — the beer garden somebody mentioned, the
 * exhibition in the next town — and it is the same scored list of
 * possibilities as `trip_plan_pool`, minus the leg.
 *
 * Three columns exist here that a leg's pool does not need: who put it
 * there (§20.1 — "Papa wollte da hin" is half the information), a
 * validity window for something that ends (§20.4), and the bookkeeping
 * that keeps "told you once" true (§20.5).
 */
export const ideaPool = pgTable(
  "idea_pool",
  {
    id: serial("id").primaryKey(),
    owner_id: integer("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    created_by: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    osm_ref: text("osm_ref").notNull(),
    name: text("name"),
    title: text("title"),
    local_name: text("local_name"),
    lat: doublePrecision("lat").notNull(),
    lon: doublePrecision("lon").notNull(),
    category: text("category").notNull(),
    kind: text("kind"),
    dwell_minutes: integer("dwell_minutes").notNull(),
    note: text("note"),
    source_url: text("source_url"),
    wikipedia_url: text("wikipedia_url"),
    facade_azimuth: real("facade_azimuth"),
    unmatched: boolean("unmatched").notNull().default(false),
    photo_stop: boolean("photo_stop").notNull().default(false),
    valid_from: date("valid_from"),
    valid_to: date("valid_to"),
    last_suggested_at: timestamp("last_suggested_at", { mode: "string", withTimezone: true }),
    dismissed_count: integer("dismissed_count").notNull().default(0),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("idea_pool_owner_ref_key").on(table.owner_id, table.osm_ref),
    index("idea_pool_owner_idx").on(table.owner_id),
  ]
);

/**
 * A day-trip suggestion somebody waved away (§4.6).
 *
 * The planner may say once that the city an hour away would carry one
 * of the days this leg's own pool cannot. Saying it every time the
 * screen opens is nagging, and both §6.4 and §7.1 are explicit that a
 * "no" is remembered rather than forgotten.
 *
 * On the leg, not the plan: a trip may be short of things to do in one
 * place and full in the next, and the answer was about one of them.
 * The leg row survives a re-plan — only its days and its pool are
 * rewritten — so the answer survives with it.
 */
export const tripPlanDayTripDismissals = pgTable(
  "trip_plan_day_trip_dismissals",
  {
    id: serial("id").primaryKey(),
    leg_id: integer("leg_id")
      .notNull()
      .references(() => tripPlanLegs.id, { onDelete: "cascade" }),
    // The area's OSM reference where a boundary named the destination,
    // its rounded position where it is a cluster no municipality is.
    // Both survive re-planning, which a row id would not.
    target_key: text("target_key").notNull(),
    name: text("name"),
    dismissed_by: integer("dismissed_by").references(() => users.id, { onDelete: "set null" }),
    dismissed_at: timestamp("dismissed_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("trip_day_trip_dismissals_leg_target_key").on(table.leg_id, table.target_key),
  ]
);

/** Who else writes into a collection — the same shape as a trip's shares (§6.2). */
export const ideaPoolShares = pgTable(
  "idea_pool_shares",
  {
    id: serial("id").primaryKey(),
    owner_id: integer("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    invited_by: integer("invited_by").references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("idea_pool_shares_owner_user_key").on(table.owner_id, table.user_id),
    index("idea_pool_shares_user_idx").on(table.user_id),
  ]
);

/**
 * Which documents belong to which trip (§3.4, migration 0180).
 *
 * A link and nothing else: the document keeps living in the documents
 * service under its own visibility rules, and this table stores no copy
 * of its text, title or file. `role` is what the paper does for the
 * trip — lodging | transport | rental | ticket — proposed by
 * trip-planner/doc-hints.ts and correctable by hand.
 */
export const tripPlanDocuments = pgTable(
  "trip_plan_documents",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("ticket"),
    note: text("note"),
    linked_by: integer("linked_by").references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("trip_plan_documents_plan_document_key").on(table.plan_id, table.document_id),
    index("trip_plan_documents_plan_idx").on(table.plan_id),
    index("trip_plan_documents_document_idx").on(table.document_id),
  ]
);

/**
 * Who is coming on a trip (§3.5, migration 0181).
 *
 * Most travellers are a reference to the household entry in
 * `user_subject_persons`, so their birth date stays right when it is
 * corrected there; `birth_date` here is only for people who are not in
 * that table. `short_walks` is set by a person and never derived —
 * age says how long a small child lasts, but "needs shorter distances"
 * is a statement about somebody, not a conclusion from their birth year
 * (see trip-planner/travel-group.ts).
 */
export const tripPlanTravellers = pgTable(
  "trip_plan_travellers",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    // What the trip calls them; for an account, the account's name at
    // the time it joined (the live name is read from `users`).
    label: text("label").notNull(),
    birth_date: text("birth_date"),
    short_walks: boolean("short_walks").notNull().default(false),
    // foot | wheelchair | pram — how this person gets about (§3.5).
    // Like `short_walks` it is set by a person and never derived; the
    // planner tells "on foot" from "on wheels" and no finer, which is
    // as far as what it can do with the answer reaches (§4.7).
    gets_about: text("gets_about").notNull().default("foot"),
    // Set for everybody who plans the trip: whoever plans is on it
    // (migration 0204). Null marks somebody entered by hand — a child,
    // a friend — who has no account.
    added_for_user_id: integer("added_for_user_id")
      .references(() => users.id, { onDelete: "set null" }),
    added_by: integer("added_by").references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("trip_plan_travellers_plan_idx").on(table.plan_id)]
);

/**
 * One person's rating of one spot on one leg (§6.1, migration 0182).
 *
 * Kept per person rather than averaged into the pool: a mean picks what
 * everybody finds mediocre and deletes what one person cares a great
 * deal about. The individual answers are what make the two correctives
 * of §6.1 possible — heart wishes with a quota, and a fairness account.
 *
 * Exactly one of `user_id` and `traveller_id` is set: a vote is either
 * an account's or a proxy voice held for somebody without one (a small
 * child), which is what the §3.5 traveller rows are.
 */
export const tripPlanVotes = pgTable(
  "trip_plan_votes",
  {
    id: serial("id").primaryKey(),
    leg_id: integer("leg_id")
      .notNull()
      .references(() => tripPlanLegs.id, { onDelete: "cascade" }),
    osm_ref: text("osm_ref").notNull(),
    user_id: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
    traveller_id: integer("traveller_id")
      .references(() => tripPlanTravellers.id, { onDelete: "cascade" }),
    value: text("value").notNull().default("meh"),
    heart: boolean("heart").notNull().default(false),
    cast_by: integer("cast_by").references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("trip_plan_votes_leg_idx").on(table.leg_id)]
);

/**
 * One fine-grained change to a trip (§6.3, migration 0183).
 *
 * The plan is never written as a whole; these are what get written and
 * merged. `client_op_id` makes a replayed offline batch idempotent, and
 * `previous` holds what the operation replaced so an undo is a real
 * inverse. Undoing writes a new row — the journal is what happened.
 */
export const tripPlanOps = pgTable(
  "trip_plan_ops",
  {
    id: serial("id").primaryKey(),
    plan_id: integer("plan_id")
      .notNull()
      .references(() => tripPlans.id, { onDelete: "cascade" }),
    client_op_id: text("client_op_id").notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull().default({}),
    previous: jsonb("previous"),
    actor_id: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    undone_at: timestamp("undone_at", { mode: "string", withTimezone: true }),
    undone_by: integer("undone_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("trip_plan_ops_plan_client_key").on(table.plan_id, table.client_op_id),
    index("trip_plan_ops_plan_idx").on(table.plan_id, table.created_at),
  ]
);

/**
 * One branch of a split block (§6.5, migration 0184).
 *
 * A split is an attribute of a block, not a second trip: the block gets
 * two or more branches, each with its own people, order and budget.
 * All of them start where the group separates and end at the meeting
 * point, which is a fixpoint with a clock time (§4.4) — the budget
 * follows backwards from it, and the solver runs once per branch.
 */
export const tripPlanBranches = pgTable(
  "trip_plan_branches",
  {
    id: serial("id").primaryKey(),
    block_id: integer("block_id")
      .notNull()
      .references(() => tripPlanBlocks.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    label: text("label").notNull(),
    meeting_label: text("meeting_label"),
    meeting_lat: doublePrecision("meeting_lat"),
    meeting_lon: doublePrecision("meeting_lon"),
    meeting_minutes: integer("meeting_minutes").notNull(),
    budget_minutes: integer("budget_minutes").notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("trip_plan_branches_block_position_key").on(table.block_id, table.position),
    index("trip_plan_branches_block_idx").on(table.block_id),
  ]
);

/** Who walks in which branch — an account or a traveller (§3.5, §6.1). */
export const tripPlanBranchMembers = pgTable(
  "trip_plan_branch_members",
  {
    id: serial("id").primaryKey(),
    branch_id: integer("branch_id")
      .notNull()
      .references(() => tripPlanBranches.id, { onDelete: "cascade" }),
    user_id: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
    traveller_id: integer("traveller_id")
      .references(() => tripPlanTravellers.id, { onDelete: "cascade" }),
  },
  (table) => [index("trip_plan_branch_members_branch_idx").on(table.branch_id)]
);

// ---------- Finance: retirement forecast (issue #1337) ----------
//
// A household of persons with milestones; items hang on milestones and
// scenarios override milestones. Item fields differ per type and live in
// a jsonb `data` column — the shape is `ForecastItem` in
// finance/forecast-engine.ts, minus id/label/personId/linkedAccountId,
// which are columns so they can be queried and joined.

export const financeForecastPerson = pgTable(
  "finance_forecast_person",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    birth_date: date("birth_date").notNull(),
    sort_order: integer("sort_order").notNull().default(0),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("idx_finance_forecast_person_user").on(table.user_id)]
);

export const financeForecastMilestone = pgTable(
  "finance_forecast_milestone",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    person_id: integer("person_id")
      .notNull()
      .references(() => financeForecastPerson.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<
      | "leave_work"
      | "statutory_pension"
      | "company_pension"
      | "private_pension"
      | "life_insurance_maturity"
      | "custom"
    >(),
    label: text("label").notNull(),
    // Exactly one of the two is set (CHECK in the migration).
    date: date("date"),
    age: integer("age"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("idx_finance_forecast_milestone_person").on(table.person_id)]
);

export const financeForecastItem = pgTable(
  "finance_forecast_item",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // null = household item.
    person_id: integer("person_id").references(() => financeForecastPerson.id, {
      onDelete: "cascade",
    }),
    type: text("type").notNull().$type<
      | "salary"
      | "income"
      | "expense"
      | "living_expense"
      | "health_insurance"
      | "asset"
      | "life_insurance"
      | "pension"
    >(),
    label: text("label").notNull(),
    data: jsonb("data").notNull().$type<Record<string, unknown>>(),
    // An asset can take its current value from a finance account.
    linked_account_id: integer("linked_account_id").references(() => financeAccount.id, {
      onDelete: "set null",
    }),
    sort_order: integer("sort_order").notNull().default(0),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("idx_finance_forecast_item_user").on(table.user_id)]
);

export const financeForecastScenario = pgTable(
  "finance_forecast_scenario",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // `ForecastScenario` from finance/forecast-engine.ts without id/name.
    config: jsonb("config").notNull().$type<Record<string, unknown>>(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("idx_finance_forecast_scenario_user").on(table.user_id)]
);

// ---------- Finance: forecast items ↔ statements (issue #1343) ----------
//
// A contract item (life insurance, pension, …) is linked to the documents
// that are its statements, found by contract number. Each statement that
// was read produces one row in finance_forecast_statement: the values it
// states, and whether the user took them over. Accepted rows are the
// item's history.

export const financeForecastDocumentLink = pgTable(
  "finance_forecast_document_link",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    item_id: integer("item_id")
      .notNull()
      .references(() => financeForecastItem.id, { onDelete: "cascade" }),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    // How it was found: the reference tag the documents pipeline writes, or the text.
    match_kind: text("match_kind").notNull().$type<"tag" | "text" | "user">(),
    status: text("status").notNull().$type<"suggested" | "confirmed" | "rejected">(),
    // statement | dynamic_increase | dynamic_declined | premium_invoice | policy | other (migrations 0210, 0218)
    doc_kind: text("doc_kind")
      .notNull()
      .default("statement")
      .$type<"statement" | "dynamic_increase" | "dynamic_declined" | "premium_invoice" | "policy" | "other">(),
    kind_by_user: boolean("kind_by_user").notNull().default(false),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    decided_at: timestamp("decided_at", { mode: "string", withTimezone: true }),
  },
  (table) => [
    uniqueIndex("finance_forecast_document_link_unique").on(table.item_id, table.document_id),
    index("idx_finance_forecast_document_link_document").on(table.document_id),
  ]
);

export interface ForecastStatementValues {
  referenceDate: string | null;
  surrenderValue: number | null;
  contractValue: number | null;
  guaranteedPayout: number | null;
  projectedPayout: number | null;
  premiumMonthly: number | null;
  premiumYearly: number | null;
  premiumEndDate: string | null;
  maturityDate: string | null;
  guaranteedMonthlyPension: number | null;
  projectedMonthlyPension: number | null;
  currentMonthlyPension: number | null;
  lumpSum: number | null;
  pensionStartDate: string | null;
}

export const financeForecastStatement = pgTable(
  "finance_forecast_statement",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    item_id: integer("item_id")
      .notNull()
      .references(() => financeForecastItem.id, { onDelete: "cascade" }),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    reference_date: date("reference_date"),
    values: jsonb("values").notNull().$type<ForecastStatementValues>(),
    // "regex" = read by the fixed patterns only, "llm" = the language model agreed or filled gaps.
    // "user" = corrected by hand after reading
    method: text("method").notNull().$type<"regex" | "llm" | "user">(),
    status: text("status").notNull().$type<"proposed" | "accepted" | "rejected" | "no_change">(),
    extracted_at: timestamp("extracted_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    decided_at: timestamp("decided_at", { mode: "string", withTimezone: true }),
  },
  (table) => [
    uniqueIndex("finance_forecast_statement_unique").on(table.item_id, table.document_id),
    index("idx_finance_forecast_statement_item").on(table.item_id, table.reference_date),
  ]
);

// ---------- Finance: sharing a forecast within a household (migration 0217) ----------

export const financeForecastShare = pgTable(
  "finance_forecast_share",
  {
    id: serial("id").primaryKey(),
    owner_user_id: integer("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Exactly one of the two targets is set.
    target_user_id: integer("target_user_id").references(() => users.id, { onDelete: "cascade" }),
    target_group_id: integer("target_group_id").references(() => groups.id, { onDelete: "cascade" }),
    level: text("level").notNull().default("edit").$type<"edit" | "view">(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_finance_forecast_share_target_user").on(table.target_user_id),
    index("idx_finance_forecast_share_target_group").on(table.target_group_id),
  ]
);

// ---------- Finance: forecast snapshots, plan vs. actual (migration 0219) ----------

export interface ForecastSeriesPoint {
  year: number;
  wealth: number;
  liquid: number;
}

export const financeForecastSnapshot = pgTable(
  "finance_forecast_snapshot",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scenario_id: integer("scenario_id").references(() => financeForecastScenario.id, { onDelete: "set null" }),
    scenario_name: text("scenario_name").notNull(),
    source: text("source").notNull().$type<"manual" | "cron">(),
    taken_at: timestamp("taken_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    start_liquid: numeric("start_liquid", { precision: 14, scale: 2 }).notNull(),
    start_wealth: numeric("start_wealth", { precision: 14, scale: 2 }).notNull(),
    series: jsonb("series").notNull().$type<ForecastSeriesPoint[]>(),
    config: jsonb("config").notNull().$type<Record<string, unknown>>(),
  },
  (table) => [index("idx_finance_forecast_snapshot_user").on(table.user_id, table.taken_at)]
);

// ---------- Finance: bookings that pay a forecast item's premium (migration 0216) ----------

export const financeForecastBookingLink = pgTable(
  "finance_forecast_booking_link",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    item_id: integer("item_id")
      .notNull()
      .references(() => financeForecastItem.id, { onDelete: "cascade" }),
    transaction_id: bigint("transaction_id", { mode: "number" })
      .notNull()
      .references(() => financeTransaction.id, { onDelete: "cascade" }),
    match_kind: text("match_kind").notNull().$type<"contract" | "document" | "counterparty" | "user">(),
    status: text("status").notNull().$type<"suggested" | "confirmed" | "rejected">(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    decided_at: timestamp("decided_at", { mode: "string", withTimezone: true }),
  },
  (table) => [
    uniqueIndex("finance_forecast_booking_link_unique").on(table.item_id, table.transaction_id),
    index("idx_finance_forecast_booking_link_transaction").on(table.transaction_id),
  ]
);

// ---------- Assistant (documentation/plans/ki-assistent.md, #1527) ----------

/** One chat of one user with the assistant (migration 0246). */
export const assistantConversation = pgTable(
  "assistant_conversation",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    /** The working set handed to the assistant (#1534): documents, photos, bookings. */
    context: jsonb("context").$type<Array<{ type: "photo" | "document" | "transaction"; id: number }>>().notNull().default([]),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("assistant_conversation_by_user").on(table.user_id, table.updated_at)],
);

/**
 * The collection of one conversation (migration 0338): what a list tool put
 * aside with `collect` over many calls — a loop over years or albums — for
 * one card at the end ("add the 812 collected photos to album X"). Putting
 * aside changes nothing the user sees outside the chat, so it needs no card.
 */
export const assistantCollected = pgTable(
  "assistant_collected",
  {
    conversation_id: integer("conversation_id")
      .notNull()
      .references(() => assistantConversation.id, { onDelete: "cascade" }),
    type: text("type").$type<"photo">().notNull(),
    item_id: integer("item_id").notNull(),
    collected_at: timestamp("collected_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.conversation_id, table.type, table.item_id] })],
);

/** Settings of the assistant per user (`assistant/settings.ts`). */
export const assistantUserPref = pgTable(
  "assistant_user_pref",
  {
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull().$type<unknown>(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.key] })],
);

/**
 * One turn in the OpenAI shape the agent loop replays: `user`, `assistant`
 * (text or `tool_calls`) and `tool` (a compact result for the model).
 * `blocks` are the typed rows shown beside an answer.
 */
export const assistantMessage = pgTable(
  "assistant_message",
  {
    id: serial("id").primaryKey(),
    conversation_id: integer("conversation_id")
      .notNull()
      .references(() => assistantConversation.id, { onDelete: "cascade" }),
    role: text("role").$type<"user" | "assistant" | "tool">().notNull(),
    content: text("content"),
    tool_calls: jsonb("tool_calls").$type<Array<{ id: string; name: string; arguments: string }>>(),
    tool_call_id: text("tool_call_id"),
    blocks: jsonb("blocks").$type<unknown[]>(),
    /** Tool rows: the one-line digest a later turn replays instead of the result. */
    digest: text("digest"),
    /** Tool rows: the ids the result held, for `from_previous_result`. */
    result_ref: jsonb("result_ref").$type<{ type: "photo" | "document" | "transaction" | "album"; ids: number[]; truncated?: boolean }>(),
    /** Answer rows: how full the model's window got in this turn (assistant/types.ts ContextUsage). */
    context_usage: jsonb("context_usage").$type<Record<string, unknown>>(),
    /**
     * Answer rows: the model's summary of the turn, written after the answer
     * (assistant/summary.ts). Older turns are replayed as question and
     * summary instead of their tool rounds. Null until written.
     */
    summary: text("summary"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("assistant_message_by_conversation").on(table.conversation_id, table.id)],
);

/**
 * A write action the assistant proposed (migration 0247, #1529). The stored
 * arguments are what "Ausführen" runs — resolved when the proposal was made,
 * so the user confirms exactly what the card showed.
 */
export const assistantProposal = pgTable(
  "assistant_proposal",
  {
    id: serial("id").primaryKey(),
    conversation_id: integer("conversation_id").references(() => assistantConversation.id, { onDelete: "cascade" }),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    summary: text("summary").notNull(),
    status: text("status").$type<"pending" | "executing" | "executed" | "discarded" | "undone">().notNull().default("pending"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    /** What the assistant does once the card ran: the rest of the question that needs its result. */
    continuation: text("continuation"),
    /** The plan steps behind the continuation, when the turn had a plan: the next turn follows them. */
    continuation_steps: jsonb("continuation_steps").$type<Array<{ tool: string; goal: string }>>(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    decided_at: timestamp("decided_at", { mode: "string", withTimezone: true }),
  },
  (table) => [index("assistant_proposal_by_user").on(table.user_id, table.created_at)],
);

/**
 * Where each word of a document stands, per page (#1531). Written by
 * text_extract in the same transaction as `documents.extracted_text`, so text
 * search and box search see the same words. `words` holds
 * `{text, left, top, right, bottom, confidence?}` in the page's `unit`:
 * pixels of the rasterized page for a scan, points for a born-digital page.
 */
export const documentPageWords = pgTable(
  "document_page_words",
  {
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    page: integer("page").notNull(),
    width: real("width").notNull(),
    height: real("height").notNull(),
    unit: text("unit").$type<"px" | "pt">().notNull(),
    rotation: integer("rotation").notNull().default(0),
    words: jsonb("words").$type<Array<{ text: string; left: number; top: number; right: number; bottom: number; confidence?: number }>>().notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.document_id, table.page] })],
);

/**
 * Values read off tax evidence, per form field (documentation/plans/
 * steuer-ausfuellhilfe.md, stage 2; `documents/tax-values.ts`). `value` is
 * cents for amounts and 0/1 for flags; `owner` is `self`, `spouse`, `joint`
 * or `child:<subject person id>`. A re-read replaces `read`/`rejected` rows
 * and keeps what the user confirmed or corrected.
 */
export const documentTaxValue = pgTable(
  "document_tax_value",
  {
    id: serial("id").primaryKey(),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    tax_year: integer("tax_year").notNull(),
    owner: text("owner").notNull(),
    evidence_kind: text("evidence_kind").notNull(),
    field_key: text("field_key").notNull(),
    value: bigint("value", { mode: "number" }).notNull(),
    printed: text("printed"),
    quote: text("quote"),
    page: integer("page"),
    status: text("status").$type<"read" | "rejected" | "confirmed" | "corrected">().notNull().default("read"),
    note: text("note"),
    corrected_by: integer("corrected_by").references(() => users.id, { onDelete: "set null" }),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("document_tax_value_document_id_field_key_owner_key").on(table.document_id, table.field_key, table.owner),
    index("idx_document_tax_value_year").on(table.tax_year),
  ],
);

/**
 * An answer of the guided tax return (documentation/plans/steuer-durchgang.md),
 * per year, return, question and whom it is about. Answers that need no Beleg
 * (distance to work, home office days) live here; an amount with a `formKey`
 * in `documents/tax-interview/questions.ts` feeds the worksheet as a value
 * of its own. `tax_return_person_id` is the Steuerakte of a subject person,
 * NULL for the user's own return.
 */
export const taxReturnAnswer = pgTable(
  "tax_return_answer",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tax_return_person_id: integer("tax_return_person_id").references(() => userSubjectPersons.id, { onDelete: "cascade" }),
    tax_year: integer("tax_year").notNull(),
    question_key: text("question_key").notNull(),
    /** `return`, `self`, `spouse` or `child:<subject person id>`. */
    scope: text("scope").notNull(),
    /** Null with source `later`: "Weiß ich noch nicht", the question waits in "Noch offen". */
    value: jsonb("value").$type<boolean | number | string | Record<string, unknown>[]>(),
    source: text("source").$type<"walk" | "later">().notNull().default("walk"),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("tax_return_answer_key").on(
      table.user_id,
      sql`coalesce(${table.tax_return_person_id}, 0)`,
      table.tax_year,
      table.question_key,
      table.scope,
    ),
  ],
);

/**
 * The check after the guided tax return (documentation/plans/
 * steuer-durchgang.md, stage 5), asked for per return and year. From then on
 * the values of that year are judged (`documents/tax-check/`).
 */
export const taxReturnCheck = pgTable(
  "tax_return_check",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tax_return_person_id: integer("tax_return_person_id").references(() => userSubjectPersons.id, { onDelete: "cascade" }),
    tax_year: integer("tax_year").notNull(),
    requested_at: timestamp("requested_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    evaluated_at: timestamp("evaluated_at", { mode: "string", withTimezone: true }),
  },
  (table) => [
    uniqueIndex("tax_return_check_key").on(table.user_id, sql`coalesce(${table.tax_return_person_id}, 0)`, table.tax_year),
  ],
);

/** The local model's judgement of one Beleg for the kind it was read as; never a number. */
export const documentTaxCheck = pgTable("document_tax_check", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  evidence_kind: text("evidence_kind").notNull(),
  verdict: text("verdict").$type<"schluessig" | "fraglich" | "fehlt">().notNull(),
  reason: text("reason").notNull(),
  checked_at: timestamp("checked_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * The outcome of the check per read value. `value` is the value it judged:
 * once the value changes, the outcome no longer holds.
 */
export const documentTaxValueCheck = pgTable("document_tax_value_check", {
  value_id: integer("value_id")
    .primaryKey()
    .references(() => documentTaxValue.id, { onDelete: "cascade" }),
  accepted: boolean("accepted").notNull(),
  findings: jsonb("findings").$type<string[]>().notNull().default([]),
  value: bigint("value", { mode: "number" }).notNull(),
  checked_at: timestamp("checked_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/** Which evidence kind a document was read as; NULL when none of the candidates fit. */
export const documentTaxReading = pgTable("document_tax_reading", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  evidence_kind: text("evidence_kind"),
  /**
   * `user` once the user chose the kind in the Beleg dialog: the next
   * reading takes it instead of asking the model, as long as the document is
   * still evidence of one of the kind's sections.
   */
  kind_source: text("kind_source").$type<"model" | "user">().notNull().default("model"),
  read_at: timestamp("read_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * A transaction report in groups (#1533): the definition only — groups of
 * booking ids or of one user tag, the bookings it covers, the yield's groups.
 * The numbers are computed on every run (`finance/grouped-report.ts`).
 */
export const financeGroupedReport = pgTable(
  "finance_grouped_report",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    definition: jsonb("definition").notNull().$type<{
      groups: Array<{ name: string; transaction_ids?: number[]; tag?: string }>;
      transaction_ids?: number[];
      yield?: { investment_group: string; income_groups: string[]; cost_groups: string[] } | null;
    }>(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("finance_grouped_report_by_user").on(table.user_id, table.created_at)],
);


/**
 * A letter the assistant drafted and the user confirmed (migration 0251,
 * #1534). The fields, not the PDF: the PDF is rendered from them on download.
 */
export const assistantLetter = pgTable(
  "assistant_letter",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversation_id: integer("conversation_id").references(() => assistantConversation.id, { onDelete: "set null" }),
    sender: text("sender").notNull(),
    recipient: text("recipient").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    letter_date: date("letter_date", { mode: "string" }).notNull(),
    /** The enclosures by id and the title they had when the letter was confirmed; photos carry `kind: "photo"`. */
    attachments: jsonb("attachments").$type<Array<{ id: number; title: string; kind?: "photo" }>>().notNull().default([]),
    /** Where the letter was filed, if it was; owned by the documents service, so no foreign key. */
    document_id: integer("document_id"),
    collection_id: integer("collection_id"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("assistant_letter_by_user").on(table.user_id, table.created_at)],
);

/**
 * A document that answers or encloses others (migration 0251, #1534): a
 * letter drafted about three invoices links to each of them, and the related
 * documents panel shows the link from both sides.
 */
export const documentLinks = pgTable(
  "document_links",
  {
    id: serial("id").primaryKey(),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    linked_document_id: integer("linked_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"reply">().notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("document_links_pair").on(table.document_id, table.linked_document_id),
    index("document_links_by_linked").on(table.linked_document_id),
  ],
);

/**
 * A run of the assistant benchmark (migration 0253). `results` grows by one
 * entry per finished case, so the page can show progress while it runs.
 */
export const assistantBenchmarkRun = pgTable(
  "assistant_benchmark_run",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    label: text("label").notNull(),
    model: jsonb("model").$type<Record<string, unknown>>(),
    status: text("status").$type<"running" | "done" | "failed" | "cancelled">().notNull().default("running"),
    case_ids: jsonb("case_ids").$type<string[]>().notNull().default([]),
    cases_total: integer("cases_total").notNull(),
    cases_done: integer("cases_done").notNull().default(0),
    current_case: text("current_case"),
    results: jsonb("results").$type<unknown[]>().notNull().default([]),
    summary: jsonb("summary").$type<Record<string, unknown>>(),
    error: text("error"),
    // What the tools read (migration 0282, stage 6 part 2 of
    // assistent-wegfindung.md): the canned results of bench/cases.ts, or the
    // synthetic rows the benchmark account owns, through the real services.
    data_source: text("data_source").$type<"canned" | "synthetic">().notNull().default("canned"),
    started_at: timestamp("started_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    finished_at: timestamp("finished_at", { mode: "string", withTimezone: true }),
  },
  (table) => [index("assistant_benchmark_run_by_start").on(table.started_at)],
);

/**
 * The top-level rows the synthetic benchmark seeded (migration 0282): one
 * entry per account, meter, document and created tag, so a run removes
 * exactly its own data again. Children fall with their parent.
 */
export const assistantBenchmarkSeed = pgTable("assistant_benchmark_seed", {
  id: serial("id").primaryKey(),
  table_name: text("table_name").notNull(),
  row_id: bigint("row_id", { mode: "number" }).notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/**
 * A thumbs-up or -down under an answer (migration 0276, stage 6 of
 * documentation/plans/assistent-wegfindung.md). The question, the tool
 * trace of that turn (tool, arguments, row count, error — never row
 * content) and the answer are copied in, so an entry outlives its
 * conversation and can become a benchmark case. One entry per answer; a
 * second thumbs replaces the first.
 */
export const assistantFeedback = pgTable(
  "assistant_feedback",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    conversation_id: integer("conversation_id").references(() => assistantConversation.id, { onDelete: "set null" }),
    message_id: integer("message_id").references(() => assistantMessage.id, { onDelete: "set null" }),
    verdict: text("verdict").$type<"up" | "down">().notNull(),
    comment: text("comment"),
    question: text("question").notNull(),
    trace: jsonb("trace").$type<Array<{ tool: string; arguments: Record<string, unknown>; rows: number | null; error: string | null }>>().notNull().default([]),
    answer: text("answer").notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("assistant_feedback_by_message").on(table.message_id),
    index("assistant_feedback_by_created").on(table.created_at),
  ],
);

// ========== Nightly aesthetic scoring (documentation/plans/foto-aesthetik.md) ==========

/** Whether the nightly job runs, and the local time window it may use the GPU in. One row. */
export const photoAestheticSettings = pgTable("photo_aesthetic_settings", {
  id: integer("id").primaryKey().default(1),
  enabled: boolean("enabled").notNull().default(false),
  window_start: text("window_start").notNull().default("01:00"),
  window_end: text("window_end").notNull().default("06:00"),
  /** Weights of the overall score for Q-Align photos, adopted after a replay; NULL keeps the original formula. */
  composite: jsonb("composite").$type<CompositeSetting>(),
  updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/** The adopted weights of the overall score for Q-Align photos and the replay that justified them. */
export interface CompositeSetting {
  weights: { aesthetics: number; quality: number; blur: number };
  groups: number;
  hit_rate_before: number;
  hit_rate_after: number;
  adopted_at: string;
}

export type AestheticRunTrigger = "window" | "manual";
export type AestheticRunStatus = "running" | "done" | "stopped" | "failed";

/** One night's run (or one manual start) of the aesthetic scorer. */
export const photoAestheticRun = pgTable(
  "photo_aesthetic_run",
  {
    id: serial("id").primaryKey(),
    trigger: text("trigger").$type<AestheticRunTrigger>().notNull(),
    status: text("status").$type<AestheticRunStatus>().notNull().default("running"),
    phase: text("phase"),
    model: text("model"),
    backlog: integer("backlog").notNull().default(0),
    scored: integer("scored").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    remaining: integer("remaining"),
    ended_reason: text("ended_reason"),
    error: text("error"),
    gpu_returned: boolean("gpu_returned").notNull().default(false),
    started_at: timestamp("started_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    ended_at: timestamp("ended_at", { mode: "string", withTimezone: true }),
  },
  (table) => [index("photo_aesthetic_run_by_start").on(table.started_at)],
);

/**
 * Gemma's critique of one photo in words (stage 6 of foto-aesthetik.md).
 * Asked for on request only, kept until someone asks again. It describes the
 * picture, never grades it: the score stays with the aesthetic scorer.
 */
export const photoCritique = pgTable("photo_critique", {
  photo_id: integer("photo_id")
    .primaryKey()
    .references(() => photos.id, { onDelete: "cascade" }),
  summary: text("summary").notNull(),
  strengths: jsonb("strengths").$type<string[]>().notNull().default([]),
  weaknesses: jsonb("weaknesses").$type<string[]>().notNull().default([]),
  model: text("model").notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

// ========== Businesses (documentation/plans/betriebe-euer.md) ==========

export type BusinessKind = "landwirtschaft" | "photovoltaik" | "gewerbe" | "vermietung";
export type BusinessTaxSection = "anlage-l" | "anlage-g" | "anlage-v";
export type BusinessAssetKind = "gebaeude" | "flaeche" | "maschine" | "pv_anlage" | "sonstiges";
export type ParcelUsage = "acker" | "gruenland" | "wald" | "hof" | "sonstiges";

/** A business in the tax sense: a leased farm, a PV system, a trade. */
export type EuerLineKind = "income" | "expense";
export type PvTaxOverride = "exempt" | "taxable";
export interface EuerLineDefinition {
  name: string;
  kind: EuerLineKind;
  /** User tags; a booking carrying one of them belongs to this line. */
  tags: string[];
  /** Free text from before the lines had a position ("Zeile 14"); printed while `position` is unset. */
  form_line?: string | null;
  /** The position of the Anlage EÜR (key of finance/euer-form.ts); null lets the app suggest one. */
  position?: string | null;
}

/** Who runs a business, as its owner sees the household: the tax return takes the profit there. */
export type BusinessOperator = "self" | "spouse" | "joint";

export const financeBusiness = pgTable(
  "finance_business",
  {
    id: serial("id").primaryKey(),
    owner_user_id: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<BusinessKind>().notNull(),
    tax_section: text("tax_section").$type<BusinessTaxSection>().notNull(),
    notes: text("notes"),
    /** The user tag that marks a booking as this business's (stage 2). */
    booking_tag: text("booking_tag"),
    /** The document category (slug) its receipts are classified into. */
    document_category: text("document_category"),
    /** The lines of the Anlage EÜR, in order; a booking goes to the first line one of its tags names. */
    euer_lines: jsonb("euer_lines").$type<EuerLineDefinition[]>().notNull().default([]),
    /** PV only (stage 3): installed capacity in kWp, the user's own figure. */
    pv_capacity_kwp: numeric("pv_capacity_kwp", { precision: 7, scale: 3 }),
    pv_commissioned_on: date("pv_commissioned_on", { mode: "string" }),
    /** Overrides the derived § 3 Nr. 72 EStG status; null derives it from capacity and year. */
    pv_tax_override: text("pv_tax_override").$type<PvTaxOverride>(),
    /** First month of the Wirtschaftsjahr (§ 4a EStG); 1 = the calendar year, 7 = July to June. */
    fiscal_year_start: integer("fiscal_year_start").notNull().default(1),
    operator: text("operator").$type<BusinessOperator>().notNull().default("self"),
    /** Kleinunternehmer (§ 19 UStG); null = not said yet. */
    small_business: boolean("small_business"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("finance_business_by_owner").on(table.owner_user_id)],
);

/** A fixed asset of a business; its depreciation is computed, never stored. */
export const financeBusinessAsset = pgTable(
  "finance_business_asset",
  {
    id: serial("id").primaryKey(),
    business_id: integer("business_id").notNull().references(() => financeBusiness.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<BusinessAssetKind>().notNull(),
    acquisition_date: date("acquisition_date", { mode: "string" }).notNull(),
    acquisition_cost: numeric("acquisition_cost", { precision: 14, scale: 2 }).notNull(),
    /** Linear rate per year in percent; 0 for land, 2 for a building, 5 for a PV system. */
    afa_rate_pct: numeric("afa_rate_pct", { precision: 6, scale: 3 }).notNull().default("0"),
    afa_start_date: date("afa_start_date", { mode: "string" }),
    disposal_date: date("disposal_date", { mode: "string" }),
    disposal_proceeds: numeric("disposal_proceeds", { precision: 14, scale: 2 }),
    notes: text("notes"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("finance_business_asset_by_business").on(table.business_id)],
);

/** A parcel of land (Flurstück) of a farm, with its lease. */
export const financeBusinessParcel = pgTable(
  "finance_business_parcel",
  {
    id: serial("id").primaryKey(),
    business_id: integer("business_id").notNull().references(() => financeBusiness.id, { onDelete: "cascade" }),
    asset_id: integer("asset_id").references(() => financeBusinessAsset.id, { onDelete: "set null" }),
    gemarkung: text("gemarkung").notNull(),
    flur: text("flur"),
    flurstueck: text("flurstueck").notNull(),
    area_m2: integer("area_m2"),
    usage: text("usage").$type<ParcelUsage>().notNull().default("acker"),
    lessee: text("lessee"),
    lease_from: date("lease_from", { mode: "string" }),
    lease_to: date("lease_to", { mode: "string" }),
    annual_rent: numeric("annual_rent", { precision: 14, scale: 2 }),
    notes: text("notes"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("finance_business_parcel_by_business").on(table.business_id)],
);

export type BusinessDocumentTarget = "business" | "asset" | "parcel";

/** A document linked to a business, one of its assets or one of its parcels (stage 4). */
export const financeBusinessDocument = pgTable(
  "finance_business_document",
  {
    id: serial("id").primaryKey(),
    business_id: integer("business_id").notNull().references(() => financeBusiness.id, { onDelete: "cascade" }),
    document_id: integer("document_id").notNull(),
    target_kind: text("target_kind").$type<BusinessDocumentTarget>().notNull(),
    target_id: integer("target_id"),
    note: text("note"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("finance_business_document_by_document").on(table.document_id)],
);

// ========== Photo books (documentation/plans/fotobuch.md, issue #1729) ==========

/** Export settings of a photo book; every field optional, defaults in photo/photo-book.service.ts. */
export interface PhotoBookSettings {
  bleed_mm?: number;
  crop_marks?: boolean;
  spreads?: boolean;
  paper_mm?: number;
  /** Captions under the photos (stage 2); a page may override it. */
  captions?: boolean;
  /**
   * Photos sit in their cells so their faces stay whole (photo-book-faces.ts).
   * New books start with it; older ones get it from "Gesichter einpassen".
   */
  face_framing?: boolean;
}

/** Weight of a subject when the book picks its photos (stage 4): -1 (fewer) .. 1 (more). */
export interface PhotoBookWeights {
  people?: number;
  landscape?: number;
  nature?: number;
  buildings?: number;
}

/** How the book was built, kept so "Neu verteilen" can build it again. */
export interface PhotoBookSource {
  kind: "photos" | "album" | "collection";
  /** The chosen photos before narrowing, for `kind: "photos"`. */
  photo_ids?: number[];
  album_id?: number;
  /** A collection (stage 5): its photos and the photos of its albums, read again on rebuild. */
  collection_id?: number;
  quality_min?: number | null;
  aesthetic_min?: number | null;
  without_recognisable_faces?: boolean;
  max_photos?: number | null;
  weights?: PhotoBookWeights | null;
  /** Near-duplicate groups contribute only their pick (stage 4). */
  group_picks_only?: boolean;
  /** Photos the user took out of the book for good: no rebuild or narrowing brings them back. */
  excluded_photo_ids?: number[];
}

export const photoBook = pgTable(
  "photo_book",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    format: text("format").notNull().default("a4-landscape"),
    cover_photo_id: integer("cover_photo_id").references(() => photos.id, { onDelete: "set null" }),
    settings: jsonb("settings").$type<PhotoBookSettings>().notNull().default(sql`'{}'::jsonb`),
    source: jsonb("source").$type<PhotoBookSource>().notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("photo_book_by_user").on(table.user_id)],
);

export const photoBookChapter = pgTable(
  "photo_book_chapter",
  {
    id: serial("id").primaryKey(),
    book_id: integer("book_id").notNull().references(() => photoBook.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    starts_at: timestamp("starts_at", { mode: "string" }),
    ends_at: timestamp("ends_at", { mode: "string" }),
    title_source: text("title_source").$type<PhotoBookTextSource>().notNull().default("rule"),
    title_suggestion: text("title_suggestion"),
  },
  (table) => [index("photo_book_chapter_by_book").on(table.book_id)],
);

export const photoBookPage = pgTable(
  "photo_book_page",
  {
    id: serial("id").primaryKey(),
    book_id: integer("book_id").notNull().references(() => photoBook.id, { onDelete: "cascade" }),
    chapter_id: integer("chapter_id").references(() => photoBookChapter.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    kind: text("kind").$type<"opener" | "photos">().notNull(),
    layout: text("layout").notNull(),
    /** Captions on this page; null follows the book. */
    captions: boolean("captions"),
    layout_source: text("layout_source").$type<PhotoBookTextSource>().notNull().default("rule"),
    /** Who picked the layout before the user changed it. */
    layout_origin: text("layout_origin").$type<PhotoBookTextSource>().notNull().default("rule"),
    rule_layout: text("rule_layout"),
    layout_reason: text("layout_reason"),
  },
  (table) => [index("photo_book_page_by_book").on(table.book_id)],
);

export const photoBookSlot = pgTable(
  "photo_book_slot",
  {
    page_id: integer("page_id").notNull().references(() => photoBookPage.id, { onDelete: "cascade" }),
    slot: integer("slot").notNull(),
    photo_id: integer("photo_id").notNull().references(() => photos.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.page_id, table.slot] }), index("photo_book_slot_by_photo").on(table.photo_id)],
);

/** Who wrote a title or caption, or picked a layout. */
export type PhotoBookTextSource = "rule" | "llm" | "user";

/** A photo's caption within one book (stage 2). */
export const photoBookCaption = pgTable(
  "photo_book_caption",
  {
    book_id: integer("book_id").notNull().references(() => photoBook.id, { onDelete: "cascade" }),
    photo_id: integer("photo_id").notNull().references(() => photos.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    source: text("source").$type<"llm" | "user">().notNull(),
    model: text("model"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.book_id, table.photo_id] }), index("photo_book_caption_by_photo").on(table.photo_id)],
);

// ========== Demo data (migration 0284, documentation/plans/demodaten.md) ==========

/** One demo run: who started it, with which seed and size, how far it got. */
export const demoRun = pgTable("demo_run", {
  id: serial("id").primaryKey(),
  owner_user_id: integer("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  seed: integer("seed").notNull(),
  size: text("size").$type<"full" | "small">().notNull(),
  text_source: text("text_source").$type<"template" | "llm">().notNull(),
  /**
   * `demo`: the demo of the system, on Admin › Systemstatus. `benchmark`: a
   * household laid for the assistant benchmark (demo/bench.ts), owned by its
   * account, never shown or counted as the demo.
   */
  purpose: text("purpose").$type<"demo" | "benchmark">().notNull().default("demo"),
  status: text("status")
    .$type<"running" | "cancelling" | "done" | "failed" | "cancelled" | "removing" | "removed">()
    .notNull(),
  stage: text("stage"),
  progress: jsonb("progress").$type<Record<string, { done: number; total: number }>>().notNull().default({}),
  summary: jsonb("summary").$type<Record<string, number>>().notNull().default({}),
  error: text("error"),
  started_at: timestamp("started_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  finished_at: timestamp("finished_at", { mode: "string", withTimezone: true }),
  removed_at: timestamp("removed_at", { mode: "string", withTimezone: true }),
});

/** Every row a run wrote, so removing the demo takes back exactly that. */
export const demoItem = pgTable(
  "demo_item",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    run_id: integer("run_id").notNull().references(() => demoRun.id, { onDelete: "cascade" }),
    table_name: text("table_name").notNull(),
    row_id: bigint("row_id", { mode: "number" }).notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("demo_item_run_table_idx").on(table.run_id, table.table_name),
    index("demo_item_table_row_idx").on(table.table_name, table.row_id),
  ],
);

/** Every file a run wrote. */
export const demoFile = pgTable("demo_file", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  run_id: integer("run_id").notNull().references(() => demoRun.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

/** A photo a run chose, with its source and licence (migration 0285); stays when the run is removed. */
export const demoPhoto = pgTable(
  "demo_photo",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    run_id: integer("run_id").notNull().references(() => demoRun.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    topic: text("topic").notNull(),
    source: text("source").$type<"openverse" | "drawn">().notNull(),
    openverse_id: text("openverse_id"),
    title: text("title"),
    creator: text("creator"),
    license: text("license"),
    license_version: text("license_version"),
    image_url: text("image_url"),
    landing_url: text("landing_url"),
    file_name: text("file_name").notNull(),
    photo_id: integer("photo_id"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("demo_photo_run_idx").on(table.run_id, table.position)],
);

/** What the generator knows about a document it made, to measure the classification against. */
export const demoTruth = pgTable("demo_truth", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  run_id: integer("run_id").notNull().references(() => demoRun.id, { onDelete: "cascade" }),
  document_id: integer("document_id"),
  kind: text("kind").notNull(),
  truth: jsonb("truth").$type<Record<string, unknown>>().notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

// ========== Reise (travel module) ==========

// A hotel price watch (documentation/plans/reise-hotelpreise.md): one hotel,
// fixed dates and guests, checked by the travel job until `end_date`, which
// is never more than two years ahead (migration 0296).
export const travelHotelWatches = pgTable(
  "travel_hotel_watch",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** What the user searched for: a hotel name, optionally with the city. */
    query: text("query").notNull(),
    /** The hotel Google Hotels matched, filled by the first check. */
    hotel_name: text("hotel_name"),
    property_token: text("property_token"),
    check_in: date("check_in", { mode: "string" }).notNull(),
    check_out: date("check_out", { mode: "string" }).notNull(),
    adults: integer("adults").notNull(),
    children_ages: jsonb("children_ages").$type<number[]>().notNull().default([]),
    currency: text("currency").notNull().default("EUR"),
    /** Per night including taxes; null records the history without a limit. */
    limit_per_night: doublePrecision("limit_per_night"),
    free_cancellation_only: boolean("free_cancellation_only").notNull().default(true),
    breakfast_required: boolean("breakfast_required").notNull().default(false),
    /** Also price the party in double rooms (two adults each): a second search per check. */
    split_rooms: boolean("split_rooms").notNull().default(false),
    /** 'hotel': one hotel; 'area': `query` is a place, narrowed by stars and rating (migration 0313). */
    kind: text("kind").$type<"hotel" | "area">().notNull().default("hotel"),
    min_stars: integer("min_stars"),
    /** Google's guest rating, 1–5 scale. */
    min_rating: doublePrecision("min_rating"),
    /** Any stay of `min_nights`–`max_nights` between `check_in` (earliest arrival) and `check_out` (latest departure). */
    flexible: boolean("flexible").notNull().default(false),
    min_nights: integer("min_nights"),
    max_nights: integer("max_nights"),
    /** The stay an area watch with flexible dates checked last; -1 before the first. */
    flex_rotation: integer("flex_rotation").notNull().default(-1),
    /** Last day the job checks this watch. */
    end_date: date("end_date", { mode: "string" }).notNull(),
    paused: boolean("paused").notNull().default(false),
    /** Report a price below the limit as a push notification and/or a mail. */
    notify_push: boolean("notify_push").notNull().default(true),
    notify_email: boolean("notify_email").notNull().default(true),
    /** The price last reported; cleared when the price rises above the limit again. */
    notified_per_night: doublePrecision("notified_per_night"),
    notified_at: timestamp("notified_at", { mode: "string", withTimezone: true }),
    last_checked_at: timestamp("last_checked_at", { mode: "string", withTimezone: true }),
    last_error: text("last_error"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("travel_hotel_watch_user_idx").on(table.user_id)],
);

/** One check of a watch: the summary the history chart reads. */
export const travelHotelChecks = pgTable(
  "travel_hotel_check",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    watch_id: integer("watch_id")
      .notNull()
      .references(() => travelHotelWatches.id, { onDelete: "cascade" }),
    checked_at: timestamp("checked_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    /** SerpApi searches this check used; counted against the monthly budget. */
    searches: integer("searches").notNull().default(0),
    offer_count: integer("offer_count").notNull().default(0),
    lowest_per_night: doublePrecision("lowest_per_night"),
    lowest_free_per_night: doublePrecision("lowest_free_per_night"),
    lowest_free_breakfast_per_night: doublePrecision("lowest_free_breakfast_per_night"),
    /** The cheapest offer that meets the watch's conditions. */
    matching_per_night: doublePrecision("matching_per_night"),
    matching_source: text("matching_source"),
    below_limit: boolean("below_limit").notNull().default(false),
    error: text("error"),
    /** The stay this check priced; null on checks before migration 0313 (the watch's dates). */
    check_in: date("check_in", { mode: "string" }),
    check_out: date("check_out", { mode: "string" }),
    /** Area watches: the hotel of the matching offer. */
    matching_hotel: text("matching_hotel"),
    /** Hotel with flexible dates: the cheapest stays the price calendar estimated. */
    stays: jsonb("stays").$type<{ start: string; end: string; perNight: number }[]>(),
  },
  (table) => [
    index("travel_hotel_check_watch_idx").on(table.watch_id, table.checked_at),
    index("travel_hotel_check_time_idx").on(table.checked_at),
  ],
);

/** Every rate a check saw: provider, room, price, cancellation, breakfast. */
export const travelHotelOffers = pgTable(
  "travel_hotel_offer",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    check_id: bigint("check_id", { mode: "number" })
      .notNull()
      .references(() => travelHotelChecks.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    room: text("room").notNull(),
    per_night: doublePrecision("per_night").notNull(),
    total: doublePrecision("total"),
    /** Null: the provider stands only with a price, Google names no cancellation terms. */
    free_cancellation: boolean("free_cancellation"),
    cancel_until: text("cancel_until"),
    breakfast: boolean("breakfast").notNull().default(false),
    guests: integer("guests"),
    /** Where to book the offer, as Google Hotels links it. */
    link: text("link"),
    /** Rooms the offer books; prices above are for all of them together. */
    rooms: integer("rooms").notNull().default(1),
    /** Area watches: the hotel of the offer. */
    hotel: text("hotel"),
  },
  (table) => [index("travel_hotel_offer_check_idx").on(table.check_id)],
);

// A flight price watch (documentation/plans/reise-flugpreise.md): airports,
// passengers and filters, either fixed dates or a flexible window walked one
// combination per check (`flex_rotation`), checked until `end_date`
// (migration 0312).
export const travelFlightWatches = pgTable(
  "travel_flight_watch",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** IATA codes, several separated by commas ("MUC,NUE"). */
    origin: text("origin").notNull(),
    destination: text("destination").notNull(),
    /** "round" or "oneway". */
    trip_type: text("trip_type").notNull().default("round"),
    /** Fixed dates; null on a flexible watch. */
    outbound_date: date("outbound_date", { mode: "string" }),
    return_date: date("return_date", { mode: "string" }),
    /** Flexible: earliest outbound, latest return (latest outbound one way), nights. */
    flexible: boolean("flexible").notNull().default(false),
    date_from: date("date_from", { mode: "string" }),
    date_until: date("date_until", { mode: "string" }),
    min_nights: integer("min_nights"),
    max_nights: integer("max_nights"),
    /** Index of the combination checked last; -1 before the first check. */
    flex_rotation: integer("flex_rotation").notNull().default(-1),
    adults: integer("adults").notNull().default(1),
    children: integer("children").notNull().default(0),
    infants_on_lap: integer("infants_on_lap").notNull().default(0),
    /** 1 economy, 2 premium economy, 3 business, 4 first. */
    travel_class: integer("travel_class").notNull().default(1),
    /** Null any; 0 nonstop, 1 or 2 at most that many stops. */
    max_stops: integer("max_stops"),
    /** Airline IATA codes or an alliance, comma separated; `airlines_mode` include/exclude. */
    airlines: text("airlines"),
    airlines_mode: text("airlines_mode"),
    /** Departure hours "from,to" for the outbound and the return flight. */
    outbound_times: text("outbound_times"),
    return_times: text("return_times"),
    currency: text("currency").notNull().default("EUR"),
    /** For all passengers and both ways; null records the history without a limit. */
    limit_total: doublePrecision("limit_total"),
    end_date: date("end_date", { mode: "string" }).notNull(),
    paused: boolean("paused").notNull().default(false),
    notify_push: boolean("notify_push").notNull().default(true),
    /** Only report a price that includes one checked bag per traveller with a seat. */
    checked_bag: boolean("checked_bag").notNull().default(true),
    notify_email: boolean("notify_email").notNull().default(true),
    notified_price: doublePrecision("notified_price"),
    notified_at: timestamp("notified_at", { mode: "string", withTimezone: true }),
    last_checked_at: timestamp("last_checked_at", { mode: "string", withTimezone: true }),
    last_error: text("last_error"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("travel_flight_watch_user_idx").on(table.user_id)],
);

/** One check of a flight watch: one date combination, its cheapest flight and Google's price insight. */
export const travelFlightChecks = pgTable(
  "travel_flight_check",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    watch_id: integer("watch_id")
      .notNull()
      .references(() => travelFlightWatches.id, { onDelete: "cascade" }),
    checked_at: timestamp("checked_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    searches: integer("searches").notNull().default(0),
    outbound_date: date("outbound_date", { mode: "string" }).notNull(),
    return_date: date("return_date", { mode: "string" }),
    flight_count: integer("flight_count").notNull().default(0),
    lowest_price: doublePrecision("lowest_price"),
    lowest_airlines: text("lowest_airlines"),
    lowest_stops: integer("lowest_stops"),
    /** Google's assessment: "low", "typical", "high". */
    price_level: text("price_level"),
    typical_low: doublePrecision("typical_low"),
    typical_high: doublePrecision("typical_high"),
    /** The cheapest price with one checked bag per seated traveller; null when not known. */
    bag_price: doublePrecision("bag_price"),
    below_limit: boolean("below_limit").notNull().default(false),
    error: text("error"),
  },
  (table) => [
    index("travel_flight_check_watch_idx").on(table.watch_id, table.checked_at),
    index("travel_flight_check_time_idx").on(table.checked_at),
  ],
);

/** The flights a check saw, cheapest first; no booking link is stored (Google's are redirects that expire). */
export const travelFlightOffers = pgTable(
  "travel_flight_offer",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    check_id: bigint("check_id", { mode: "number" })
      .notNull()
      .references(() => travelFlightChecks.id, { onDelete: "cascade" }),
    price: doublePrecision("price").notNull(),
    airlines: text("airlines").notNull(),
    flight_numbers: text("flight_numbers").notNull().default(""),
    departs_at: text("departs_at"),
    arrives_at: text("arrives_at"),
    duration_min: integer("duration_min"),
    stops: integer("stops").notNull().default(0),
    layovers: text("layovers").notNull().default(""),
    /** Listed by Google under "best flights". */
    best: boolean("best").notNull().default(false),
  },
  (table) => [index("travel_flight_offer_check_idx").on(table.check_id)],
);

/** Who sells the cheapest flight at what price; fetched only when a price is reported. */
export const travelFlightBookings = pgTable(
  "travel_flight_booking",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    check_id: bigint("check_id", { mode: "number" })
      .notNull()
      .references(() => travelFlightChecks.id, { onDelete: "cascade" }),
    book_with: text("book_with").notNull(),
    price: doublePrecision("price"),
    option_title: text("option_title"),
    extensions: text("extensions").notNull().default(""),
    /** Google's baggage lines of the option ("1st checked bag: 99"). */
    baggage: text("baggage").notNull().default(""),
  },
  (table) => [index("travel_flight_booking_check_idx").on(table.check_id)],
);

/** Google's price history of a date combination: one price per day, kept across checks. */
export const travelFlightPricePoints = pgTable(
  "travel_flight_price_point",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    watch_id: integer("watch_id")
      .notNull()
      .references(() => travelFlightWatches.id, { onDelete: "cascade" }),
    /** `comboKey` of the dates: "outbound|return". */
    combo: text("combo").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    price: doublePrecision("price").notNull(),
  },
  (table) => [uniqueIndex("travel_flight_price_point_uniq").on(table.watch_id, table.combo, table.day)],
);

// ========== Label ==========

// A generated sheet of scanner labels "#0001" … (label/scanner-sheet.ts,
// migration 0299). The PDF is rendered again from these values on download.
export const labelScannerSheets = pgTable(
  "label_scanner_sheet",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    first_number: integer("first_number").notNull(),
    pages: integer("pages").notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("label_scanner_sheet_user_idx").on(table.user_id, table.created_at)],
);

// A filled page of binder labels (label/binder-sheet.ts, migration 0321),
// saved under a name to be opened, changed and printed again. The PDF is
// rendered from these values on every download.
export const labelBinderPages = pgTable(
  "label_binder_page",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Markdown per label, top to bottom. */
    labels: jsonb("labels").$type<string[]>().notNull(),
    direction: text("direction").notNull().default("across"),
    align: text("align").notNull().default("center"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("label_binder_page_user_name_idx").on(table.user_id, sql`lower(${table.name})`)],
);

// ========== Home systems (Haus › Anlagen, documentation/plans/haus-anlagen.md) ==========

export type HomeSystemCategory =
  | "heating"
  | "water"
  | "ventilation"
  | "sanitary"
  | "electrical"
  | "garden"
  | "building"
  | "other";

/** One key/value pair of an item in place ("Gewinde": "M24"). */
export type HomeItemAttribute = { key: string; value: string };

// A technical system of the house (migration 0322). Visibility as for
// meters: the owner plus every member of `group_id`.
export const homeSystems = pgTable(
  "home_systems",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    category: text("category").$type<HomeSystemCategory>().notNull(),
    location: text("location"),
    manufacturer: text("manufacturer"),
    model: text("model"),
    installed_on: date("installed_on", { mode: "string" }),
    /** Markdown. */
    description: text("description"),
    owner_user_id: integer("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    group_id: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
    archived_at: timestamp("archived_at", { mode: "string", withTimezone: true }),
    /** The MCP client that created it (migration 0327); null = the app. */
    created_via: text("created_via"),
    /** The MCP client of the last change of its data (migration 0329); null = the app. */
    updated_via: text("updated_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("home_systems_owner_idx").on(table.owner_user_id),
    index("home_systems_group_idx").on(table.group_id),
  ],
);

// Instructions for a system, Markdown with warning callouts.
export const homeSystemGuides = pgTable(
  "home_system_guides",
  {
    id: serial("id").primaryKey(),
    system_id: integer("system_id")
      .notNull()
      .references(() => homeSystems.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    sort: integer("sort").notNull().default(0),
    updated_by: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    /** The MCP client of the last change (migration 0327); null = the app. */
    updated_via: text("updated_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("home_system_guides_system_idx").on(table.system_id, table.sort)],
);

// The state of a guide before each change, so an edit can be undone.
export const homeSystemGuideRevisions = pgTable(
  "home_system_guide_revisions",
  {
    id: serial("id").primaryKey(),
    guide_id: integer("guide_id")
      .notNull()
      .references(() => homeSystemGuides.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** Who wrote this version (the guide's `updated_by` at the time). */
    edited_by: integer("edited_by").references(() => users.id, { onDelete: "set null" }),
    /** When this version was written (the guide's `updated_at` at the time). */
    edited_at: timestamp("edited_at", { mode: "string", withTimezone: true }).notNull(),
    /** The guide's `updated_via` at the time. */
    edited_via: text("edited_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("home_system_guide_revisions_guide_idx").on(table.guide_id, table.created_at)],
);

// Identical units of a system at different places (aerators per tap).
export const homeSystemItems = pgTable(
  "home_system_items",
  {
    id: serial("id").primaryKey(),
    system_id: integer("system_id")
      .notNull()
      .references(() => homeSystems.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    location: text("location"),
    attributes: jsonb("attributes").$type<HomeItemAttribute[]>().notNull().default([]),
    /** The spare part this unit takes (migration 0324). */
    part_id: integer("part_id").references((): AnyPgColumn => homeParts.id, { onDelete: "set null" }),
    sort: integer("sort").notNull().default(0),
    /** The MCP client that created it, and that changed it last (migration 0329); null = the app. */
    created_via: text("created_via"),
    updated_via: text("updated_via"),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("home_system_items_system_idx").on(table.system_id, table.sort)],
);

// Dated entries, the history of a system.
export const homeSystemNotes = pgTable(
  "home_system_notes",
  {
    id: serial("id").primaryKey(),
    system_id: integer("system_id")
      .notNull()
      .references(() => homeSystems.id, { onDelete: "cascade" }),
    noted_on: date("noted_on", { mode: "string" }).notNull(),
    body: text("body").notNull(),
    author_id: integer("author_id").references(() => users.id, { onDelete: "set null" }),
    /** The MCP client that wrote it (migration 0327); null = the app. */
    created_via: text("created_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("home_system_notes_system_idx").on(table.system_id, table.noted_on)],
);

// A spare part or consumable of the household (migration 0324, stage 3).
// Visibility as for the systems: the owner plus every member of `group_id`.
export const homeParts = pgTable(
  "home_parts",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    manufacturer: text("manufacturer"),
    part_number: text("part_number"),
    ean: text("ean"),
    specification: text("specification"),
    supplier_url: text("supplier_url"),
    storage_location: text("storage_location"),
    /** null = not counted. */
    stock: integer("stock"),
    notes: text("notes"),
    owner_user_id: integer("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    group_id: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
    /** The MCP client that created it (migration 0327); null = the app. */
    created_via: text("created_via"),
    /** The MCP client of the last change of its data (migration 0329); null = the app. */
    updated_via: text("updated_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("home_parts_owner_idx").on(table.owner_user_id),
    index("home_parts_group_idx").on(table.group_id),
  ],
);

// Which parts fit which system (n:m).
export const homeSystemParts = pgTable(
  "home_system_parts",
  {
    system_id: integer("system_id")
      .notNull()
      .references(() => homeSystems.id, { onDelete: "cascade" }),
    part_id: integer("part_id")
      .notNull()
      .references(() => homeParts.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.system_id, table.part_id] }),
    index("home_system_parts_part_idx").on(table.part_id),
  ],
);

export type HomeSystemDocumentRole = "manual" | "invoice" | "service_report" | "other";

// Documents of the documents module that belong to a system (stage 4).
export const homeSystemDocuments = pgTable(
  "home_system_documents",
  {
    system_id: integer("system_id")
      .notNull()
      .references(() => homeSystems.id, { onDelete: "cascade" }),
    document_id: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    role: text("role").$type<HomeSystemDocumentRole>().notNull().default("other"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.system_id, table.document_id] }),
    index("home_system_documents_document_idx").on(table.document_id),
  ],
);

/** What a photo of the house handbook belongs to (`home_media.target_kind`). */
export type HomeMediaTargetKind = "system" | "guide" | "item" | "note" | "part";

/**
 * A photo of a home system, guide, item, note (stage 2) or spare part
 * (stage 3). The file lives under HOME_MEDIA_DIR at `object_key`;
 * `system_id` carries visibility and is empty exactly for a part's photo,
 * whose visibility comes from the part.
 */
export const homeMedia = pgTable(
  "home_media",
  {
    id: serial("id").primaryKey(),
    system_id: integer("system_id").references(() => homeSystems.id, { onDelete: "cascade" }),
    target_kind: text("target_kind").$type<HomeMediaTargetKind>().notNull(),
    target_id: integer("target_id").notNull(),
    object_key: text("object_key").notNull().unique(),
    caption: text("caption"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    uploaded_by: integer("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    /** The MCP client that uploaded it (migration 0329); null = the app. */
    created_via: text("created_via"),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("home_media_system_idx").on(table.system_id, table.id),
    index("home_media_target_idx").on(table.target_kind, table.target_id),
  ],
);

// ── MCP (Haus › Anlagen, stage 6, migration 0327) ───────────────────────────

/** What a personal access token may do; see mcp/scopes.ts. */
export type McpScope = "home:read" | "home:write" | "meters:read" | "meters:read_entry" | "meters:manage";

// A token an AI client sends as `Authorization: Bearer` to /mcp. Only the
// SHA-256 of the token is stored; it is shown once.
export type OAuthClientAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

// Clients that registered themselves for /mcp over OAuth (stage 7).
export const oauthClients = pgTable("oauth_clients", {
  id: serial("id").primaryKey(),
  client_id: text("client_id").unique().notNull(),
  client_secret_hash: text("client_secret_hash"),
  client_name: text("client_name").notNull(),
  redirect_uris: jsonb("redirect_uris").$type<string[]>().notNull().default([]),
  token_endpoint_auth_method: text("token_endpoint_auth_method").$type<OAuthClientAuthMethod>().notNull().default("none"),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  consented_at: timestamp("consented_at", { mode: "string", withTimezone: true }),
});

// One-time authorization codes (stage 7).
export const oauthCodes = pgTable("oauth_codes", {
  code_hash: text("code_hash").primaryKey(),
  client_id: integer("client_id")
    .notNull()
    .references(() => oauthClients.id, { onDelete: "cascade" }),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirect_uri: text("redirect_uri").notNull(),
  code_challenge: text("code_challenge").notNull(),
  scopes: jsonb("scopes").$type<McpScope[]>().notNull().default([]),
  resource: text("resource"),
  expires_at: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  used_at: timestamp("used_at", { mode: "string", withTimezone: true }),
});

export const personalAccessTokens = pgTable(
  "personal_access_tokens",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    token_hash: text("token_hash").unique().notNull(),
    scopes: jsonb("scopes").$type<McpScope[]>().notNull().default([]),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    expires_at: timestamp("expires_at", { mode: "string", withTimezone: true }),
    last_used_at: timestamp("last_used_at", { mode: "string", withTimezone: true }),
    revoked_at: timestamp("revoked_at", { mode: "string", withTimezone: true }),
    /** Set for a grant made through OAuth (stage 7). */
    oauth_client_id: integer("oauth_client_id").references(() => oauthClients.id, { onDelete: "cascade" }),
    refresh_hash: text("refresh_hash").unique(),
    access_expires_at: timestamp("access_expires_at", { mode: "string", withTimezone: true }),
  },
  (table) => [index("personal_access_tokens_user_idx").on(table.user_id)],
);

export type McpTargetKind = "note" | "reading" | "part" | "guide" | "system" | "item" | "meter" | "media";

// Every write through MCP with the state before it, for "Rückgängig".
export const mcpChanges = pgTable(
  "mcp_changes",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token_id: integer("token_id").references(() => personalAccessTokens.id, { onDelete: "set null" }),
    client_name: text("client_name").notNull(),
    tool: text("tool").notNull(),
    target_kind: text("target_kind").$type<McpTargetKind>().notNull(),
    target_id: integer("target_id").notNull(),
    summary: text("summary").notNull(),
    /** The state before; null when the change created the target. */
    previous: jsonb("previous").$type<Record<string, unknown> | null>(),
    /** The state the change left behind, to see whether it changed since. */
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
    undone_at: timestamp("undone_at", { mode: "string", withTimezone: true }),
  },
  (table) => [index("mcp_changes_user_idx").on(table.user_id, table.created_at)],
);

// Rented properties for the Anlage V (migration 0346): one Anlage V each.
export const taxProperty = pgTable("tax_property", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  // Details for the Vordruck and the AfA (migration 0347).
  street: text("street"),
  postal_city: text("postal_city"),
  acquired_on: date("acquired_on", { mode: "string" }),
  completed_year: integer("completed_year"),
  building_cost_cents: bigint("building_cost_cents", { mode: "number" }),
  afa_rate_bp: integer("afa_rate_bp"),
  // Incoming rent on an account: the tags those bookings all carry (migration 0349) and the monthly split.
  booking_tags: text("booking_tags").array().notNull().default(sql`'{}'::text[]`),
  rent_cold_cents: integer("rent_cold_cents"),
  rent_utilities_cents: integer("rent_utilities_cents"),
  relatives: boolean("relatives").notNull().default(false),
  // The address picked among those the documents name; "" for none of them (migration 0350).
  document_street: text("document_street"),
});

// Which rented property a Beleg is about (migration 0346).
export const documentTaxProperty = pgTable("document_tax_property", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  property_id: integer("property_id")
    .notNull()
    .references(() => taxProperty.id, { onDelete: "cascade" }),
});

// What a document says about rented properties, one entry per property (migration 0348).
export const documentPropertyReading = pgTable("document_property_reading", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  // Null: the document turned out to be none of the kinds read.
  source_kind: text("source_kind"),
  tax_year: integer("tax_year"),
  facts: jsonb("facts").$type<PropertyFacts[]>().notNull().default([]),
  read_at: timestamp("read_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

// What a document says about a farm, its assets and parcels (migration 0352).
export const documentBusinessReading = pgTable("document_business_reading", {
  document_id: integer("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  // Null: the document turned out to be none of the kinds read.
  source_kind: text("source_kind"),
  facts: jsonb("facts").$type<BusinessFacts>().notNull(),
  read_at: timestamp("read_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
});

// Proposed assets and parcels the user turned down (migration 0352).
export const financeBusinessDismissal = pgTable(
  "finance_business_dismissal",
  {
    user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"asset" | "parcel">().notNull(),
    key: text("key").notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "finance_business_dismissal_pk", columns: [table.user_id, table.kind, table.key] })],
);

// Proposals for a property the user turned down (migration 0348).
export const taxPropertyDismissal = pgTable(
  "tax_property_dismissal",
  {
    property_id: integer("property_id")
      .notNull()
      .references(() => taxProperty.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    value: text("value").notNull(),
    created_at: timestamp("created_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "tax_property_dismissal_pk", columns: [table.property_id, table.field, table.value] })],
);
