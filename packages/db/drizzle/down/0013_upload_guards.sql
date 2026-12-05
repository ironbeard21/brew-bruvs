-- Reverses 0013_upload_guards.sql. Hand-written; keep in step with the up migration.
DROP TRIGGER uploads_guard_delete ON uploads;
DROP FUNCTION app.guard_upload_delete();
-- 0012's version.
CREATE OR REPLACE FUNCTION app.guard_label_images() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'brew_app' AND EXISTS (
    SELECT 1 FROM unnest(NEW.image_ids) AS a(id)
    WHERE (TG_OP = 'INSERT' OR NOT a.id = ANY (OLD.image_ids)) AND NOT app.can_attach(a.id)
  ) THEN
    RAISE EXCEPTION 'only its owner can attach this image' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
DROP FUNCTION app.lock_uploads(uuid[]);
