-- Reverses 0014_notes_everywhere.sql. Hand-written; keep in step with the up migration.
-- Lossy: shares removed with their notes are not brought back (their notes are gone), and notes
-- about a label are kept as notes about their owner, to their own readers only.
DROP TRIGGER notes_drop_shares ON notes;
DROP FUNCTION app.drop_note_shares();
DROP TRIGGER notes_guard_subject_readers ON notes;
DROP FUNCTION app.guard_note_subject_readers();
DROP POLICY notes_subject_read ON notes;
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
);
UPDATE notes SET visible_to_subject_readers = false WHERE label_id IS NOT NULL;
ALTER TABLE "notes" DROP CONSTRAINT "notes_one_subject";
ALTER TABLE "notes" DROP CONSTRAINT "notes_subject_readers_need_subject";
ALTER TABLE "notes" DROP COLUMN "label_id";
ALTER TABLE "notes" ADD CONSTRAINT "notes_one_subject" CHECK (num_nonnulls("notes"."recipe_id", "notes"."batch_id", "notes"."inventory_item_id", "notes"."equipment_item_id", "notes"."equipment_profile_id") <= 1);
ALTER TABLE "notes" ADD CONSTRAINT "notes_subject_readers_need_subject" CHECK (NOT "notes"."visible_to_subject_readers" OR num_nonnulls("notes"."recipe_id", "notes"."batch_id", "notes"."inventory_item_id", "notes"."equipment_item_id", "notes"."equipment_profile_id") = 1);
