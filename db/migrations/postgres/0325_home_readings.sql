-- Haus › Anlagen, stage 4 (documentation/plans/haus-anlagen.md): maintenance
-- readings are meters of a second kind, and a system links its meters and
-- documents.
--
-- A `level` meter holds a value that moves around a target (water hardness,
-- system pressure, salt level): no monotony, no consumption, and no role in
-- the energy picture. Its optional target range is only for levels.
ALTER TABLE meters ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'counter';--> statement-breakpoint
ALTER TABLE meters DROP CONSTRAINT IF EXISTS meters_kind_check;--> statement-breakpoint
ALTER TABLE meters ADD CONSTRAINT meters_kind_check CHECK (kind IN ('counter', 'level'));--> statement-breakpoint
ALTER TABLE meters ADD COLUMN IF NOT EXISTS target_min NUMERIC(14, 3);--> statement-breakpoint
ALTER TABLE meters ADD COLUMN IF NOT EXISTS target_max NUMERIC(14, 3);--> statement-breakpoint
ALTER TABLE meters DROP CONSTRAINT IF EXISTS meters_target_check;--> statement-breakpoint
ALTER TABLE meters ADD CONSTRAINT meters_target_check CHECK (
  (kind = 'level' OR (target_min IS NULL AND target_max IS NULL))
  AND (target_min IS NULL OR target_max IS NULL OR target_min <= target_max)
);--> statement-breakpoint
ALTER TABLE meters DROP CONSTRAINT IF EXISTS meters_level_without_role;--> statement-breakpoint
ALTER TABLE meters ADD CONSTRAINT meters_level_without_role CHECK (kind = 'counter' OR role IS NULL);--> statement-breakpoint
-- A value that is none of the existing types (°dH, bar, %) is `other` with a free unit.
ALTER TABLE meters DROP CONSTRAINT IF EXISTS meters_type_check;--> statement-breakpoint
ALTER TABLE meters ADD CONSTRAINT meters_type_check CHECK (
  type IN ('electricity', 'water', 'gas', 'operating_hours', 'other')
);--> statement-breakpoint
ALTER TABLE meters ADD COLUMN IF NOT EXISTS home_system_id INTEGER REFERENCES home_systems(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS meters_home_system_idx ON meters (home_system_id);--> statement-breakpoint
-- Documents of the documents module that belong to a system: the manual,
-- the invoice, a service report.
CREATE TABLE IF NOT EXISTS home_system_documents (
  system_id INTEGER NOT NULL REFERENCES home_systems(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'other' CHECK (role IN ('manual', 'invoice', 'service_report', 'other')),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  PRIMARY KEY (system_id, document_id)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS home_system_documents_document_idx ON home_system_documents (document_id);
