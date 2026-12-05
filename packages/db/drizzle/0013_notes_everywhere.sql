-- Notes everywhere (R11-04). Hand-written: two triggers on notes.

-- Showing a note to whoever can read its subject changes who can read it, like visibility: for the
-- server's role it needs "share" on the note as it was. Writing a new note with it is the writer's
-- own choice, so only changes are checked.
CREATE FUNCTION app.guard_note_subject_readers() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'brew_app'
    AND NEW.visible_to_subject_readers IS DISTINCT FROM OLD.visible_to_subject_readers
    AND NOT app.can('share', 'note', OLD.id,
      OLD.owner_user_id, OLD.owner_brewery_id, OLD.visibility) THEN
    RAISE EXCEPTION 'changing who can see this needs share' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER notes_guard_subject_readers BEFORE UPDATE OF visible_to_subject_readers ON notes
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
