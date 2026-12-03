-- Reverses 0012_schema_v4.sql. Hand-written; keep in step with the up migration.
-- Lossy: labels, uploads, backups, cloud connections and AI settings, consents and requests are
-- dropped, with shares of labels and catalog densities. Notes about an inventory item, equipment
-- item or equipment profile are kept as notes about their owner, and every note goes back to its
-- own readers only. The 'label' value stays in shareable_type: Postgres can't drop an enum value
-- without rebuilding the type and the functions and policies that use it, and nothing uses it.
DROP POLICY ai_providers_admin ON ai_providers;
DROP FUNCTION app.is_admin();
DROP TRIGGER batches_guard_cloud_ai ON batches;
DROP TRIGGER recipes_guard_cloud_ai ON recipes;
DROP FUNCTION app.guard_cloud_ai();
DROP POLICY notes_subject_read ON notes;
DROP TRIGGER labels_guard_images ON labels;
DROP FUNCTION app.guard_label_images();
DROP FUNCTION app.can_attach(uuid);
DELETE FROM shares WHERE resource_type::text = 'label';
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
    END
  ) INTO r USING p_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN false; END IF;
  RETURN app.can(p_action, p_kind, p_id, r.owner_user_id, r.owner_brewery_id, r.visibility);
END
$$;
ALTER TABLE "notes" DROP CONSTRAINT "notes_one_subject";
ALTER TABLE "notes" DROP CONSTRAINT "notes_subject_readers_need_subject";
ALTER TABLE "miscs" DROP CONSTRAINT "miscs_density_credited";
ALTER TABLE "miscs" DROP CONSTRAINT "miscs_density_range";
ALTER TABLE "fermentables" DROP CONSTRAINT "fermentables_density_credited";
ALTER TABLE "fermentables" DROP CONSTRAINT "fermentables_density_range";
ALTER TABLE "recipes" DROP COLUMN "cloud_ai_allowed";
ALTER TABLE "notes" DROP COLUMN "visible_to_subject_readers";
ALTER TABLE "notes" DROP COLUMN "equipment_profile_id";
ALTER TABLE "notes" DROP COLUMN "equipment_item_id";
ALTER TABLE "notes" DROP COLUMN "inventory_item_id";
ALTER TABLE "miscs" DROP COLUMN "density_licenses";
ALTER TABLE "miscs" DROP COLUMN "density_sources";
ALTER TABLE "miscs" DROP COLUMN "density_kg_per_l";
ALTER TABLE "fermentables" DROP COLUMN "density_licenses";
ALTER TABLE "fermentables" DROP COLUMN "density_sources";
ALTER TABLE "fermentables" DROP COLUMN "density_kg_per_l";
ALTER TABLE "breweries" DROP COLUMN "cloud_ai_allowed";
ALTER TABLE "batches" DROP COLUMN "cloud_ai_allowed";
ALTER TABLE "notes" ADD CONSTRAINT "notes_one_subject" CHECK (num_nonnulls("notes"."recipe_id", "notes"."batch_id") <= 1);
DROP TABLE "ai_requests";
DROP TABLE "ai_consents";
DROP TABLE "ai_providers";
DROP TABLE "backup_runs";
DROP TABLE "cloud_connections";
DROP TABLE "user_data_keys";
DROP TABLE "backup_acknowledgements";
DROP TABLE "backup_keys";
-- uploads first: its read policy looks at labels.
DROP TABLE "uploads";
DROP TABLE "labels";
DROP TYPE "public"."cloud_provider";
DROP TYPE "public"."backup_target";
DROP TYPE "public"."backup_run_state";
DROP TYPE "public"."ai_provider_kind";
DROP TYPE "public"."ai_locality";
DROP TYPE "public"."ai_feature";
