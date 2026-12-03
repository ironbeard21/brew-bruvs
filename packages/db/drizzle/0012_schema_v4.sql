CREATE TYPE "public"."ai_feature" AS ENUM('ingredient_help', 'import_check', 'question', 'research');--> statement-breakpoint
CREATE TYPE "public"."ai_locality" AS ENUM('cloud', 'local');--> statement-breakpoint
CREATE TYPE "public"."ai_provider_kind" AS ENUM('anthropic', 'openai_compatible');--> statement-breakpoint
CREATE TYPE "public"."backup_run_state" AS ENUM('running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."backup_target" AS ENUM('device', 'icloud_drive', 'google_drive', 'dropbox', 'onedrive');--> statement-breakpoint
CREATE TYPE "public"."cloud_provider" AS ENUM('google_drive', 'dropbox', 'onedrive');--> statement-breakpoint
-- IF NOT EXISTS: Postgres can't drop an enum value without rebuilding the type and the functions
-- and policies that use it, so the down file leaves 'label' in place.
ALTER TYPE "public"."shareable_type" ADD VALUE IF NOT EXISTS 'label';--> statement-breakpoint
CREATE TABLE "ai_consents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider_id" uuid NOT NULL,
	"locality" "ai_locality" NOT NULL,
	"data_categories" text[] NOT NULL,
	"web_search" boolean NOT NULL,
	"consent_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ai_providers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"kind" "ai_provider_kind" NOT NULL,
	"locality" "ai_locality" NOT NULL,
	"base_url" text NOT NULL,
	"model" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"features" "ai_feature"[] DEFAULT '{}' NOT NULL,
	"web_search_allowed" boolean DEFAULT false NOT NULL,
	"encrypted_api_key" "bytea",
	"api_key_master_key_id" text,
	"api_key_unreadable_at" timestamp with time zone,
	"input_micros_per_million_tokens" bigint,
	"output_micros_per_million_tokens" bigint,
	"search_micros" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_providers_key_wrapped" CHECK (("ai_providers"."encrypted_api_key" IS NULL) = ("ai_providers"."api_key_master_key_id" IS NULL)),
	CONSTRAINT "ai_providers_prices_nonneg" CHECK ("ai_providers"."input_micros_per_million_tokens" >= 0 AND "ai_providers"."output_micros_per_million_tokens" >= 0 AND "ai_providers"."search_micros" >= 0),
	CONSTRAINT "ai_providers_cloud_priced" CHECK (NOT "ai_providers"."enabled" OR "ai_providers"."locality" = 'local' OR ("ai_providers"."input_micros_per_million_tokens" IS NOT NULL AND "ai_providers"."output_micros_per_million_tokens" IS NOT NULL AND (NOT "ai_providers"."web_search_allowed" OR "ai_providers"."search_micros" IS NOT NULL)))
);
--> statement-breakpoint
CREATE TABLE "ai_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid,
	"provider_id" uuid,
	"feature" "ai_feature" NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"searches" integer,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"actual_micros" bigint,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "ai_requests_counts_nonneg" CHECK ("ai_requests"."input_tokens" >= 0 AND "ai_requests"."output_tokens" >= 0 AND "ai_requests"."searches" >= 0 AND "ai_requests"."reserved_micros" >= 0 AND "ai_requests"."actual_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "backup_acknowledgements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"text_version" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_acknowledgements_version_positive" CHECK ("backup_acknowledgements"."text_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "backup_keys" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"public_key" text NOT NULL,
	"key_id" text NOT NULL,
	"passphrase_bundle" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "backup_keys_key_id_key" UNIQUE("user_id","key_id")
);
--> statement-breakpoint
CREATE TABLE "backup_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"target" "backup_target" NOT NULL,
	"cloud_connection_id" uuid,
	"state" "backup_run_state" DEFAULT 'running' NOT NULL,
	"size_bytes" bigint,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "backup_runs_size_nonneg" CHECK ("backup_runs"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cloud_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "cloud_provider" NOT NULL,
	"encrypted_token" "bytea" NOT NULL,
	"data_key_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "cloud_connections_provider_key" UNIQUE("user_id","provider")
);
--> statement-breakpoint
CREATE TABLE "labels" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"uri" text NOT NULL,
	"owner_user_id" uuid,
	"owner_brewery_id" uuid,
	"visibility" "visibility" DEFAULT 'private' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"batch_id" uuid,
	"recipe_id" uuid,
	"beverage" "beverage" NOT NULL,
	"template" text NOT NULL,
	"size" text NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"image_ids" uuid[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "labels_uri_unique" UNIQUE("uri"),
	CONSTRAINT "labels_one_owner" CHECK (num_nonnulls("labels"."owner_user_id", "labels"."owner_brewery_id") = 1),
	CONSTRAINT "labels_one_subject" CHECK (num_nonnulls("labels"."batch_id", "labels"."recipe_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_user_id" uuid,
	"owner_brewery_id" uuid,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uploads_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "uploads_one_owner" CHECK (num_nonnulls("uploads"."owner_user_id", "uploads"."owner_brewery_id") = 1),
	CONSTRAINT "uploads_image_type" CHECK ("uploads"."content_type" IN ('image/png', 'image/jpeg', 'image/webp')),
	CONSTRAINT "uploads_size_positive" CHECK ("uploads"."size_bytes" > 0),
	CONSTRAINT "uploads_sha256_hex" CHECK ("uploads"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "user_data_keys" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"wrapped_key" "bytea" NOT NULL,
	"master_key_id" text NOT NULL,
	"unreadable_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "notes" DROP CONSTRAINT "notes_one_subject";--> statement-breakpoint
ALTER TABLE "batches" ADD COLUMN "cloud_ai_allowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "breweries" ADD COLUMN "cloud_ai_allowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fermentables" ADD COLUMN "density_kg_per_l" double precision;--> statement-breakpoint
ALTER TABLE "fermentables" ADD COLUMN "density_sources" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "fermentables" ADD COLUMN "density_licenses" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "miscs" ADD COLUMN "density_kg_per_l" double precision;--> statement-breakpoint
ALTER TABLE "miscs" ADD COLUMN "density_sources" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "miscs" ADD COLUMN "density_licenses" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "inventory_item_id" uuid;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "equipment_item_id" uuid;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "equipment_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "visible_to_subject_readers" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "recipes" ADD COLUMN "cloud_ai_allowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_consents" ADD CONSTRAINT "ai_consents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_consents" ADD CONSTRAINT "ai_consents_provider_id_ai_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."ai_providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_provider_id_ai_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."ai_providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_acknowledgements" ADD CONSTRAINT "backup_acknowledgements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_keys" ADD CONSTRAINT "backup_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_cloud_connection_id_cloud_connections_id_fk" FOREIGN KEY ("cloud_connection_id") REFERENCES "public"."cloud_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_connections" ADD CONSTRAINT "cloud_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_connections" ADD CONSTRAINT "cloud_connections_data_key_id_user_data_keys_id_fk" FOREIGN KEY ("data_key_id") REFERENCES "public"."user_data_keys"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_owner_brewery_id_breweries_id_fk" FOREIGN KEY ("owner_brewery_id") REFERENCES "public"."breweries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_brewery_id_breweries_id_fk" FOREIGN KEY ("owner_brewery_id") REFERENCES "public"."breweries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_data_keys" ADD CONSTRAINT "user_data_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_consents_one_current" ON "ai_consents" USING btree ("user_id","provider_id") WHERE "ai_consents"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ai_consents_provider_id_index" ON "ai_consents" USING btree ("provider_id");--> statement-breakpoint
CREATE INDEX "ai_providers_api_key_master_key_id_index" ON "ai_providers" USING btree ("api_key_master_key_id");--> statement-breakpoint
CREATE INDEX "ai_requests_user_id_at_index" ON "ai_requests" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "ai_requests_at_index" ON "ai_requests" USING btree ("at");--> statement-breakpoint
CREATE INDEX "ai_requests_provider_id_index" ON "ai_requests" USING btree ("provider_id");--> statement-breakpoint
CREATE INDEX "backup_acknowledgements_user_id_at_index" ON "backup_acknowledgements" USING btree ("user_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "backup_keys_one_current" ON "backup_keys" USING btree ("user_id") WHERE "backup_keys"."retired_at" IS NULL;--> statement-breakpoint
CREATE INDEX "backup_runs_user_id_started_at_index" ON "backup_runs" USING btree ("user_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "cloud_connections_data_key_id_index" ON "cloud_connections" USING btree ("data_key_id");--> statement-breakpoint
CREATE INDEX "labels_owner_user_idx" ON "labels" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "labels_owner_brewery_idx" ON "labels" USING btree ("owner_brewery_id");--> statement-breakpoint
CREATE INDEX "labels_batch_id_index" ON "labels" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "labels_recipe_id_index" ON "labels" USING btree ("recipe_id");--> statement-breakpoint
CREATE INDEX "labels_image_ids_idx" ON "labels" USING gin ("image_ids");--> statement-breakpoint
CREATE INDEX "uploads_owner_user_idx" ON "uploads" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "uploads_owner_brewery_idx" ON "uploads" USING btree ("owner_brewery_id");--> statement-breakpoint
CREATE INDEX "user_data_keys_user_id_index" ON "user_data_keys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "user_data_keys_master_key_id_index" ON "user_data_keys" USING btree ("master_key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_data_keys_one_current" ON "user_data_keys" USING btree ("user_id") WHERE "user_data_keys"."retired_at" IS NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_inventory_item_id_inventory_items_id_fk" FOREIGN KEY ("inventory_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_equipment_item_id_equipment_items_id_fk" FOREIGN KEY ("equipment_item_id") REFERENCES "public"."equipment_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_equipment_profile_id_equipment_profiles_id_fk" FOREIGN KEY ("equipment_profile_id") REFERENCES "public"."equipment_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notes_inventory_item_id_index" ON "notes" USING btree ("inventory_item_id");--> statement-breakpoint
CREATE INDEX "notes_equipment_item_id_index" ON "notes" USING btree ("equipment_item_id");--> statement-breakpoint
CREATE INDEX "notes_equipment_profile_id_index" ON "notes" USING btree ("equipment_profile_id");--> statement-breakpoint
ALTER TABLE "fermentables" ADD CONSTRAINT "fermentables_density_range" CHECK ("fermentables"."density_kg_per_l" > 0 AND "fermentables"."density_kg_per_l" < 'Infinity'::float8);--> statement-breakpoint
ALTER TABLE "fermentables" ADD CONSTRAINT "fermentables_density_credited" CHECK (("fermentables"."density_kg_per_l" IS NULL) = (cardinality("fermentables"."density_sources") = 0) AND ("fermentables"."density_kg_per_l" IS NULL) = (cardinality("fermentables"."density_licenses") = 0));--> statement-breakpoint
ALTER TABLE "miscs" ADD CONSTRAINT "miscs_density_range" CHECK ("miscs"."density_kg_per_l" > 0 AND "miscs"."density_kg_per_l" < 'Infinity'::float8);--> statement-breakpoint
ALTER TABLE "miscs" ADD CONSTRAINT "miscs_density_credited" CHECK (("miscs"."density_kg_per_l" IS NULL) = (cardinality("miscs"."density_sources") = 0) AND ("miscs"."density_kg_per_l" IS NULL) = (cardinality("miscs"."density_licenses") = 0));--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_subject_readers_need_subject" CHECK (NOT "notes"."visible_to_subject_readers" OR num_nonnulls("notes"."recipe_id", "notes"."batch_id", "notes"."inventory_item_id", "notes"."equipment_item_id", "notes"."equipment_profile_id") = 1);--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_one_subject" CHECK (num_nonnulls("notes"."recipe_id", "notes"."batch_id", "notes"."inventory_item_id", "notes"."equipment_item_id", "notes"."equipment_profile_id") <= 1);;--> statement-breakpoint
-- Hand-written from here: row-level security for the new tables (ADR-0011, ADR-0012, ADR-0013).
-- Drizzle applies every pending migration in one transaction, and a new enum value can't be
-- parsed until it commits, so policies name the label type as 'label'::text::shareable_type.

-- ── Labels: shareable like the other owned objects ──────────────────────

CREATE OR REPLACE FUNCTION app.can_on(p_action text, p_kind shareable_type, p_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
  n integer;
BEGIN
  EXECUTE format(
    'SELECT owner_user_id, owner_brewery_id, visibility FROM %I WHERE id = $1',
    CASE p_kind
      WHEN 'recipe' THEN 'recipes'
      WHEN 'batch' THEN 'batches'
      WHEN 'note' THEN 'notes'
      WHEN 'inventory_item' THEN 'inventory_items'
      WHEN 'equipment_item' THEN 'equipment_items'
      WHEN 'equipment_profile' THEN 'equipment_profiles'
      WHEN 'label' THEN 'labels'
    END
  ) INTO r USING p_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN false; END IF;
  RETURN app.can(p_action, p_kind, p_id, r.owner_user_id, r.owner_brewery_id, r.visibility);
END
$$;--> statement-breakpoint
ALTER TABLE labels ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY labels_read ON labels FOR SELECT USING (
  app.can('read', 'label'::text::shareable_type, id, owner_user_id, owner_brewery_id, visibility)
);--> statement-breakpoint
CREATE POLICY labels_add ON labels FOR INSERT WITH CHECK (
  owner_user_id = app.user_id() OR app.role_allows(app.role_in(owner_brewery_id), 'edit')
);--> statement-breakpoint
-- Visibility changes need "share"; everything else needs "edit".
CREATE POLICY labels_change ON labels FOR UPDATE
  USING (
    app.can('edit', 'label'::text::shareable_type, id, owner_user_id, owner_brewery_id, visibility)
    OR app.can('share', 'label'::text::shareable_type, id, owner_user_id, owner_brewery_id, visibility)
  )
  WITH CHECK (
    app.can('edit', 'label'::text::shareable_type, id, owner_user_id, owner_brewery_id, visibility)
    OR app.can('share', 'label'::text::shareable_type, id, owner_user_id, owner_brewery_id, visibility)
  );--> statement-breakpoint
CREATE POLICY labels_remove ON labels FOR DELETE USING (
  app.can('delete', 'label'::text::shareable_type, id, owner_user_id, owner_brewery_id, visibility)
);--> statement-breakpoint
CREATE TRIGGER labels_guard_change BEFORE UPDATE OF owner_user_id, owner_brewery_id, visibility
  ON labels FOR EACH ROW EXECUTE FUNCTION app.guard_change('label');--> statement-breakpoint

-- Images: their owner and the owner's brewery manage them; anyone who can read a label that shows
-- one can read it (the subquery is held to the labels policies). That makes attaching an image to
-- a label a way to share it, so the label trigger below checks every newly attached image.
ALTER TABLE uploads ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY uploads_read ON uploads FOR SELECT USING (
  owner_user_id = app.user_id()
  OR app.role_in(owner_brewery_id) IS NOT NULL
  OR EXISTS (SELECT 1 FROM labels l WHERE uploads.id = ANY (l.image_ids))
);--> statement-breakpoint
CREATE POLICY uploads_add ON uploads FOR INSERT WITH CHECK (
  owner_user_id = app.user_id() OR app.role_allows(app.role_in(owner_brewery_id), 'edit')
);--> statement-breakpoint
CREATE POLICY uploads_remove ON uploads FOR DELETE USING (
  owner_user_id = app.user_id() OR app.role_allows(app.role_in(owner_brewery_id), 'edit')
);--> statement-breakpoint
-- Only an upload's owner, or someone who may edit its brewery's things, may attach it to a label.
-- SECURITY DEFINER: it must see uploads the caller can't read.
CREATE FUNCTION app.can_attach(p_upload uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM uploads u WHERE u.id = p_upload
      AND (u.owner_user_id = app.user_id()
        OR app.role_allows(app.role_in(u.owner_brewery_id), 'edit'))
  )
$$;--> statement-breakpoint
-- Checks every image newly attached to a label for the server's role. Images already on the label
-- stay, so an editor can change the rest of it. Policies can't see the old row, hence a trigger.
CREATE FUNCTION app.guard_label_images() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'brew_app' AND EXISTS (
    SELECT 1 FROM unnest(NEW.image_ids) AS a(id)
    WHERE (TG_OP = 'INSERT' OR NOT a.id = ANY (OLD.image_ids)) AND NOT app.can_attach(a.id)
  ) THEN
    RAISE EXCEPTION 'only its owner can attach this image' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER labels_guard_images BEFORE INSERT OR UPDATE OF image_ids ON labels
  FOR EACH ROW EXECUTE FUNCTION app.guard_label_images();--> statement-breakpoint

-- ── Notes about more things ───────────────────────────────────────────

-- A note stays private to its own readers unless its writer chose to show it to whoever can read
-- its subject. Existing notes default to false, so their readers don't change.
CREATE POLICY notes_subject_read ON notes FOR SELECT USING (
  visible_to_subject_readers AND CASE
    WHEN recipe_id IS NOT NULL THEN app.can_on('read', 'recipe', recipe_id)
    WHEN batch_id IS NOT NULL THEN app.can_on('read', 'batch', batch_id)
    WHEN inventory_item_id IS NOT NULL THEN app.can_on('read', 'inventory_item', inventory_item_id)
    WHEN equipment_item_id IS NOT NULL THEN app.can_on('read', 'equipment_item', equipment_item_id)
    WHEN equipment_profile_id IS NOT NULL
      THEN app.can_on('read', 'equipment_profile', equipment_profile_id)
    ELSE false
  END
);--> statement-breakpoint

-- ── Cloud AI on shared data (ADR-0013) ────────────────────────────────

-- Allowing cloud AI on a recipe or batch decides who may send it out, like visibility: it needs
-- "share" on the row as it was. TG_ARGV[0] is the shareable type.
CREATE FUNCTION app.guard_cloud_ai() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'brew_app'
    AND NEW.cloud_ai_allowed IS DISTINCT FROM OLD.cloud_ai_allowed
    AND NOT app.can('share', TG_ARGV[0]::shareable_type, OLD.id,
      OLD.owner_user_id, OLD.owner_brewery_id, OLD.visibility) THEN
    RAISE EXCEPTION 'allowing cloud AI on this needs share' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER recipes_guard_cloud_ai BEFORE UPDATE OF cloud_ai_allowed ON recipes
  FOR EACH ROW EXECUTE FUNCTION app.guard_cloud_ai('recipe');--> statement-breakpoint
CREATE TRIGGER batches_guard_cloud_ai BEFORE UPDATE OF cloud_ai_allowed ON batches
  FOR EACH ROW EXECUTE FUNCTION app.guard_cloud_ai('batch');--> statement-breakpoint

-- ── Owner only: backups, cloud connections, AI consents and requests ──

-- Only the user they belong to sees or changes them; a brewery role grants nothing (ADR-0012).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'backup_keys', 'backup_acknowledgements', 'user_data_keys', 'cloud_connections',
    'backup_runs', 'ai_consents'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (user_id = app.user_id()) WITH CHECK (user_id = app.user_id())',
      t || '_own', t);
  END LOOP;
END $$;--> statement-breakpoint
-- AI requests are the spending cap's ledger: users read their own, and only the accounting path
-- (the owning role, or a SECURITY DEFINER function R11-12 adds) reserves and settles them.
ALTER TABLE ai_requests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY ai_requests_read ON ai_requests FOR SELECT USING (user_id = app.user_id());--> statement-breakpoint

-- ── Admin only: AI providers ──────────────────────────────────────────

CREATE FUNCTION app.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(
    (SELECT u.is_admin AND u.disabled_at IS NULL FROM users u WHERE u.id = app.user_id()), false)
$$;--> statement-breakpoint
ALTER TABLE ai_providers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY ai_providers_admin ON ai_providers
  USING (app.is_admin()) WITH CHECK (app.is_admin());
