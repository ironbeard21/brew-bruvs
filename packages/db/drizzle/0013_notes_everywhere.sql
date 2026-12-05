ALTER TABLE "notes" DROP CONSTRAINT "notes_one_subject";--> statement-breakpoint
ALTER TABLE "notes" DROP CONSTRAINT "notes_subject_readers_need_subject";--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "label_id" uuid;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_label_id_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notes_label_id_index" ON "notes" USING btree ("label_id");--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_one_subject" CHECK (num_nonnulls("notes"."recipe_id", "notes"."batch_id", "notes"."inventory_item_id", "notes"."equipment_item_id", "notes"."equipment_profile_id", "notes"."label_id") <= 1);--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_subject_readers_need_subject" CHECK (NOT "notes"."visible_to_subject_readers" OR num_nonnulls("notes"."recipe_id", "notes"."batch_id", "notes"."inventory_item_id", "notes"."equipment_item_id", "notes"."equipment_profile_id", "notes"."label_id") = 1);--> statement-breakpoint
-- Hand-written from here.

-- Labels are a note subject too.
DROP POLICY notes_subject_read ON notes;--> statement-breakpoint
CREATE POLICY notes_subject_read ON notes FOR SELECT USING (
  visible_to_subject_readers AND CASE
    WHEN recipe_id IS NOT NULL THEN app.can_on('read', 'recipe', recipe_id)
    WHEN batch_id IS NOT NULL THEN app.can_on('read', 'batch', batch_id)
    WHEN inventory_item_id IS NOT NULL THEN app.can_on('read', 'inventory_item', inventory_item_id)
    WHEN equipment_item_id IS NOT NULL THEN app.can_on('read', 'equipment_item', equipment_item_id)
    WHEN equipment_profile_id IS NOT NULL
      THEN app.can_on('read', 'equipment_profile', equipment_profile_id)
    WHEN label_id IS NOT NULL THEN app.can_on('read', 'label', label_id)
    ELSE false
  END
);--> statement-breakpoint

-- Showing a note to whoever can read its subject changes who can read it, like visibility: for the
-- server's role it needs "share" on the note, as it was for a change. That holds for a new note
-- too: your own note is always yours to share, but a brewery's needs the brewery's owner.
CREATE FUNCTION app.guard_note_subject_readers() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'brew_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.visible_to_subject_readers AND NOT app.can('share', 'note', NEW.id,
      NEW.owner_user_id, NEW.owner_brewery_id, NEW.visibility) THEN
      RAISE EXCEPTION 'showing this to its subject''s readers needs share'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.visible_to_subject_readers IS DISTINCT FROM OLD.visible_to_subject_readers
    AND NOT app.can('share', 'note', OLD.id,
      OLD.owner_user_id, OLD.owner_brewery_id, OLD.visibility) THEN
    RAISE EXCEPTION 'changing who can see this needs share' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER notes_guard_subject_readers
  BEFORE INSERT OR UPDATE OF visible_to_subject_readers ON notes
  FOR EACH ROW EXECUTE FUNCTION app.guard_note_subject_readers();--> statement-breakpoint
-- A deleted note takes its shares with it, also when deleting its subject deletes it. SECURITY
-- DEFINER: whoever deletes a recipe may not see the shares on other people's notes about it.
CREATE FUNCTION app.drop_note_shares() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM shares WHERE resource_type = 'note' AND resource_id = OLD.id;
  RETURN OLD;
END
$$;--> statement-breakpoint
CREATE TRIGGER notes_drop_shares AFTER DELETE ON notes
  FOR EACH ROW EXECUTE FUNCTION app.drop_note_shares();--> statement-breakpoint
-- Shares left behind by notes deleted with their recipe or batch before this.
DELETE FROM shares WHERE resource_type = 'note'
  AND NOT EXISTS (SELECT 1 FROM notes WHERE notes.id = shares.resource_id);
