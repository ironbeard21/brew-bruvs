-- Hand-written. An image a label shows can't be deleted, whoever deletes it and whatever labels
-- they can see, and attaching an image can't race its deletion: attaching takes a key-share lock
-- on the upload, deleting waits for it and then looks at every label.

-- Locks the given uploads against deletion until the transaction ends and counts those that exist.
-- SECURITY DEFINER: the server's role has no UPDATE policy on uploads, so it can't lock them.
CREATE FUNCTION app.lock_uploads(p_ids uuid[]) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::integer FROM (SELECT 1 FROM uploads WHERE id = ANY (p_ids) FOR KEY SHARE) u
$$;--> statement-breakpoint
-- Same checks as 0012 for the server's role, then every newly attached image must still exist.
CREATE OR REPLACE FUNCTION app.guard_label_images() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  added uuid[] := ARRAY(
    SELECT DISTINCT a.id FROM unnest(NEW.image_ids) AS a(id)
    WHERE TG_OP = 'INSERT' OR NOT a.id = ANY (OLD.image_ids)
  );
BEGIN
  IF current_user = 'brew_app' AND EXISTS (
    SELECT 1 FROM unnest(added) AS a(id) WHERE NOT app.can_attach(a.id)
  ) THEN
    RAISE EXCEPTION 'only its owner can attach this image' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app.lock_uploads(added) <> cardinality(added) THEN
    RAISE EXCEPTION 'that image no longer exists' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
-- Looks at every label, not only those the deleting user can read. The row lock waits for a
-- label still attaching the image; the check after it then sees that label once it commits.
CREATE FUNCTION app.guard_upload_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM uploads WHERE id = OLD.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM labels WHERE OLD.id = ANY (image_ids)) THEN
    RAISE EXCEPTION 'this image is on a label' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN OLD;
END
$$;--> statement-breakpoint
CREATE TRIGGER uploads_guard_delete BEFORE DELETE ON uploads
  FOR EACH ROW EXECUTE FUNCTION app.guard_upload_delete();
