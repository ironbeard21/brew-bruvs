-- Reverses 0013_notes_everywhere.sql. Hand-written; keep in step with the up migration.
-- Shares removed with their notes are not brought back: their notes are gone.
DROP TRIGGER notes_drop_shares ON notes;
DROP FUNCTION app.drop_note_shares();
DROP TRIGGER notes_guard_subject_readers ON notes;
DROP FUNCTION app.guard_note_subject_readers();
