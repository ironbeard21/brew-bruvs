// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared access helpers for owned objects (recipes, batches, notes, equipment profiles):
// the per-object check through can(), and the SQL filter that mirrors it for lists.
import { type Db, schema } from "@brew-bruvs/db";
import { and, eq, exists, inArray, or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { ApiError } from "../errors.ts";
import { type Action, can, type Resource, type User } from "../permissions.ts";

const { shares } = schema;

export type Tx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];
export type ShareableType = (typeof shares.$inferSelect)["resourceType"];

export const newId = async (tx: Tx) =>
  (await tx.execute<{ id: string }>(sql`SELECT uuidv7() AS id`)).rows[0]?.id as string;

export function ownerOf(row: {
  ownerUserId: string | null;
  ownerBreweryId: string | null;
}): Resource["owner"] {
  if (row.ownerUserId) return { type: "user", id: row.ownerUserId };
  return row.ownerBreweryId ? { type: "brewery", id: row.ownerBreweryId } : null;
}

export function signedIn(user: User | null): User {
  if (!user) throw new ApiError(401, "unauthorized", "Sign in first");
  return user;
}

/** Reading something you can't see is "not found", so private objects don't leak. */
export function denied(user: User | null, action: Action, resource: Resource, what: string) {
  if (!can(user, "read", resource)) return new ApiError(404, "not_found", `${what} not found`);
  if (!can(user, action, resource)) {
    return new ApiError(403, "forbidden", `You can't ${action} this ${what.toLowerCase()}`);
  }
  return null;
}

type OwnedRow = { id: string; ownerUserId: string | null; ownerBreweryId: string | null } & {
  visibility: Resource["visibility"];
};

/** A loaded row as can() sees it, with its shares. */
async function resourceOf(tx: Tx, type: ShareableType, row: OwnedRow): Promise<Resource> {
  const grants = await tx
    .select()
    .from(shares)
    .where(and(eq(shares.resourceType, type), eq(shares.resourceId, row.id)));
  return {
    owner: ownerOf(row),
    visibility: row.visibility,
    shares: grants.map((s) => ({
      to: s.toUserId
        ? { type: "user", id: s.toUserId }
        : { type: "brewery", id: s.toBreweryId as string },
      level: s.level,
    })),
  };
}

/** Checks `action` on a loaded row with its shares; throws 404 or 403. */
export async function authorizeRow(
  tx: Tx,
  user: User | null,
  action: Action,
  type: ShareableType,
  row: OwnedRow,
  what: string,
) {
  const err = denied(user, action, await resourceOf(tx, type, row), what);
  if (err) throw err;
}

/** Whether `user` may do `action` with a loaded row, with its shares. */
export async function canOn(
  tx: Tx,
  user: User | null,
  action: Action,
  type: ShareableType,
  row: OwnedRow,
) {
  return can(user, action, await resourceOf(tx, type, row));
}

/** What `user` may do with a row they can read, for detail responses (`can`). */
export async function allowedActions(
  tx: Tx,
  user: User | null,
  type: ShareableType,
  row: OwnedRow,
) {
  const resource = await resourceOf(tx, type, row);
  return {
    contribute: can(user, "contribute", resource),
    edit: can(user, "edit", resource),
    delete: can(user, "delete", resource),
    share: can(user, "share", resource),
  };
}

/**
 * SQL for "rows `viewer` can read", mirroring can() for lists. Unlisted rows only show to their
 * owner, brewery and shares. With `visibility: false`, server and public rows from other people
 * are left out too: only what is the viewer's own or was shared with them.
 */
export function readableBy(
  tx: Tx,
  viewer: User | null,
  type: ShareableType,
  table: {
    id: AnyPgColumn;
    ownerUserId: AnyPgColumn;
    ownerBreweryId: AnyPgColumn;
    visibility: AnyPgColumn;
  },
  opts: { visibility: boolean } = { visibility: true },
): SQL | undefined {
  if (!viewer) return opts.visibility ? eq(table.visibility, "public") : sql`false`;
  const breweryIds = viewer.memberships.map((m) => m.breweryId);
  const shared = exists(
    tx
      .select({ one: sql`1` })
      .from(shares)
      .where(
        and(
          eq(shares.resourceType, type),
          eq(shares.resourceId, table.id),
          or(
            eq(shares.toUserId, viewer.id),
            breweryIds.length ? inArray(shares.toBreweryId, breweryIds) : undefined,
          ),
        ),
      ),
  );
  return or(
    eq(table.ownerUserId, viewer.id),
    breweryIds.length ? inArray(table.ownerBreweryId, breweryIds) : undefined,
    shared,
    opts.visibility ? inArray(table.visibility, ["server", "public"]) : undefined,
  );
}

const forbidden = (message: string) => new ApiError(403, "forbidden", message);

/** The owner columns for a new object: the user, or a brewery where they are an owner or brewer. */
export function newOwner(user: User, breweryId: string | null | undefined) {
  if (!breweryId) return { ownerUserId: user.id, ownerBreweryId: null };
  if (!user.memberships.some((m) => m.breweryId === breweryId)) {
    throw new ApiError(404, "not_found", "Brewery not found");
  }
  const brewery: Resource = {
    owner: { type: "brewery", id: breweryId },
    visibility: "private",
    shares: [],
  };
  if (!can(user, "edit", brewery)) {
    throw forbidden("Only the brewery's owners and brewers can add to it");
  }
  return { ownerUserId: null, ownerBreweryId: breweryId };
}

/** Every owned type, with its table and the name errors use for it. */
export const OWNED = {
  recipe: { table: "recipes", what: "Recipe" },
  batch: { table: "batches", what: "Batch" },
  note: { table: "notes", what: "Note" },
  inventory_item: { table: "inventory_items", what: "Inventory item" },
  equipment_item: { table: "equipment_items", what: "Equipment item" },
  equipment_profile: { table: "equipment_profiles", what: "Equipment profile" },
  label: { table: "labels", what: "Label" },
} as const satisfies Record<ShareableType, { table: string; what: string }>;

/** Any owned row's owner and visibility; null when it doesn't exist or can't be seen. */
export async function loadOwned(tx: Tx, type: ShareableType, id: string): Promise<OwnedRow | null> {
  const { rows } = await tx.execute<{
    id: string;
    owner_user_id: string | null;
    owner_brewery_id: string | null;
    visibility: Resource["visibility"];
  }>(
    sql`SELECT id, owner_user_id, owner_brewery_id, visibility FROM ${sql.identifier(OWNED[type].table)} WHERE id = ${id}`,
  );
  const found = rows[0];
  if (!found) return null;
  return {
    id: found.id,
    ownerUserId: found.owner_user_id,
    ownerBreweryId: found.owner_brewery_id,
    visibility: found.visibility,
  };
}

/** Loads any owned row, checks `action` on it (throws 404 or 403), then locks it for update. */
export async function ownedRow(
  tx: Tx,
  user: User | null,
  action: Action,
  type: ShareableType,
  id: string,
) {
  const { table, what } = OWNED[type];
  const row = await loadOwned(tx, type, id);
  if (!row) throw new ApiError(404, "not_found", `${what} not found`);
  await authorizeRow(tx, user, action, type, row, what);
  // Locked only after the check: under row-level security a locking read skips rows the user can
  // read but not change, which would turn a 403 into a 404.
  await tx.execute(sql`SELECT 1 FROM ${sql.identifier(table)} WHERE id = ${id} FOR UPDATE`);
  return { row, table, what };
}

/** Moves something the user owns into a brewery where they are an owner or brewer. */
export async function moveToBrewery(
  tx: Tx,
  viewer: User | null,
  type: "recipe" | "batch" | "note" | "equipment_profile",
  id: string,
  breweryId: string,
) {
  const user = signedIn(viewer);
  const { row, table, what } = await ownedRow(tx, user, "read", type, id);
  if (row.ownerUserId !== user.id) {
    throw forbidden(`Only its owner can move this ${what.toLowerCase()}`);
  }
  newOwner(user, breweryId);
  await tx.execute(
    sql`UPDATE ${sql.identifier(table)} SET owner_user_id = NULL, owner_brewery_id = ${breweryId}, updated_at = now() WHERE id = ${id}`,
  );
  return { type: "brewery" as const, id: breweryId };
}

/**
 * List filter for one owner: yours (`mine`), or a brewery you belong to (`breweryId`, 404 for
 * anyone else). Undefined when neither is asked for.
 */
export function ownedBy(
  viewer: User | null,
  table: { ownerUserId: AnyPgColumn; ownerBreweryId: AnyPgColumn },
  filter: { mine: boolean; breweryId?: string | undefined },
): SQL | undefined {
  if (filter.mine && filter.breweryId) {
    throw new ApiError(400, "validation_error", "Use either mine or breweryId");
  }
  if (!filter.mine && !filter.breweryId) return undefined;
  const user = signedIn(viewer);
  if (filter.mine) return eq(table.ownerUserId, user.id);
  if (!user.memberships.some((m) => m.breweryId === filter.breweryId)) {
    throw new ApiError(404, "not_found", "Brewery not found");
  }
  return eq(table.ownerBreweryId, filter.breweryId as string);
}
