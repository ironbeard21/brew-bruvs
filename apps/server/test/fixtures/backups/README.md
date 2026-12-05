# Golden backup archives

One decrypted archive per backup format version (ADR-0012). Restore must keep accepting every
one of them, so **never regenerate or edit these files**: when the format changes, add a new
version's archive next to them and keep the old ones.

- `format-v1.zip`: format 1, as written by server 0.1.0. One of every object type: a brewery,
  an equipment profile, a credited recipe with two versions, another person's recipe copied for a
  brewery batch (with `forkedFromUri`), two batches with status changes, readings (one by another
  member, named by display name only), a reminder, an inventory item and a reservation, an
  equipment item, a tasting note and a member's note on a brewery batch, and a label with one
  uploaded PNG. Catalog ids that don't exist on a fresh server are included on purpose.
