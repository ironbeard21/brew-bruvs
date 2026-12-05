-- Hand-written. A recipe's credit for a backup (hard rule 5): when a batch you can read was brewed
-- from a version of someone else's recipe that is no longer shared with you, the backup's copy
-- still carries its credit. SECURITY DEFINER, so it returns only the credit fields, and only
-- through a batch the caller can read.
CREATE FUNCTION app.recipe_credit(p_version uuid)
RETURNS TABLE (
  source_url text, site text, author text, imported_at timestamptz, license text,
  public_sharing_blocked boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.credit_source_url, r.credit_site, r.credit_author, r.credit_imported_at,
    r.credit_license, r.public_sharing_blocked
  FROM recipe_versions v JOIN recipes r ON r.id = v.recipe_id
  WHERE v.id = p_version
    AND EXISTS (
      SELECT 1 FROM batches b
      WHERE b.recipe_version_id = v.id AND app.can_on('read', 'batch', b.id)
    )
$$;
