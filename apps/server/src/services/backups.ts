// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-user backups (ADR-0012): the user's backup keys, the passphrase bundle the server may keep,
// the recovery acknowledgement, backup runs, building an encrypted archive, and restoring one.
// Everything here belongs to one user: rows are looked up by the caller's id, checked with can()
// as owner-only objects, and row-level security (ADR-0011) refuses everyone else in Postgres too.
import { createHash } from "node:crypto";
import { type Db, schema } from "@brew-bruvs/db";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { strFromU8, strToU8 } from "fflate";
import {
  ACKNOWLEDGEMENT_TEXT_VERSION,
  type BackupData,
  type BackupFiles,
  checkPassphraseBundle,
  countsOf,
  encryptTo,
  FORMAT,
  FORMAT_VERSION,
  readZip,
  recipeFilePath,
  uploadFilePath,
  writeZip,
} from "../backups/format.ts";
import { RecipeContent } from "../contracts/recipe-content.ts";
import { ApiError, pgCode } from "../errors.ts";
import { exportBeerJson, importBeerJson } from "../importers/beerjson.ts";
import { can, type User } from "../permissions.ts";
import { newId, signedIn, type Tx } from "./access.ts";

const {
  backupAcknowledgements,
  backupKeys,
  backupRuns,
  batches,
  batchStatusChanges,
  breweries,
  equipment,
  equipmentItems,
  equipmentProfiles,
  inventoryItems,
  inventoryReservations,
  labels,
  memberships,
  notes,
  readings,
  recipes,
  recipeVersions,
  reminders,
  shares,
  styles,
  uploads,
  users,
} = schema;

/** Where uploaded images' bytes live (R11-09 provides the real store). */
export interface UploadFiles {
  read(storageKey: string): Promise<Uint8Array>;
  /** Stores new bytes and returns their storage key. */
  write(bytes: Uint8Array, contentType: string): Promise<string>;
  remove(storageKey: string): Promise<void>;
}

export type BackupTarget = (typeof backupRuns.$inferSelect)["target"];

const iso = (d: Date | null) => d?.toISOString() ?? null;
const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);

/** Backup rows are owner-only: a brewery role or a share never reaches them (ADR-0012). */
function ownOnly(user: User, ownerId: string) {
  return can(user, "read", {
    owner: { type: "user", id: ownerId },
    visibility: "private",
    shares: [],
  });
}

function viewRun(row: typeof backupRuns.$inferSelect) {
  return {
    id: row.id,
    target: row.target,
    state: row.state,
    sizeBytes: row.sizeBytes,
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  };
}

export function createBackupService(
  db: Db,
  opts: { baseUrl: string; serverVersion: string; files?: UploadFiles | undefined },
) {
  async function keySet(tx: Tx, userId: string) {
    return tx
      .select()
      .from(backupKeys)
      .where(eq(backupKeys.userId, userId))
      .orderBy(backupKeys.createdAt, backupKeys.id);
  }

  async function latestAck(tx: Tx, userId: string) {
    const [row] = await tx
      .select()
      .from(backupAcknowledgements)
      .where(eq(backupAcknowledgements.userId, userId))
      .orderBy(desc(backupAcknowledgements.at), desc(backupAcknowledgements.id))
      .limit(1);
    return row;
  }

  async function state(tx: Tx, user: User) {
    const keys = (await keySet(tx, user.id)).filter((k) => ownOnly(user, k.userId));
    const current = keys.find((k) => k.retiredAt === null);
    const ack = await latestAck(tx, user.id);
    // The acknowledgement must be this wording, given after the current key was made.
    const acknowledged = Boolean(
      current &&
        ack &&
        ack.textVersion === ACKNOWLEDGEMENT_TEXT_VERSION &&
        ack.at.getTime() >= current.createdAt.getTime(),
    );
    return { keys, current, ack, acknowledged };
  }

  function viewStatus(s: Awaited<ReturnType<typeof state>>) {
    return {
      keySetVersion: s.keys.length,
      currentKey: s.current
        ? {
            keyId: s.current.keyId,
            publicKey: s.current.publicKey,
            createdAt: s.current.createdAt.toISOString(),
            passphraseBundleStored: s.current.passphraseBundle !== null,
          }
        : null,
      keys: s.keys.map((k) => ({
        keyId: k.keyId,
        publicKey: k.publicKey,
        createdAt: k.createdAt.toISOString(),
        retiredAt: iso(k.retiredAt),
      })),
      acknowledgement: s.ack
        ? { textVersion: s.ack.textVersion, at: s.ack.at.toISOString() }
        : null,
      acknowledgementTextVersion: ACKNOWLEDGEMENT_TEXT_VERSION,
      ready: s.acknowledged,
      formatVersion: FORMAT_VERSION,
    };
  }

  /** Serialises key rotations and acknowledgements for one user. */
  async function lockKeySet(tx: Tx, userId: string) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('backup_keys:' || ${userId}))`);
  }

  async function currentKey(tx: Tx, user: User) {
    const s = await state(tx, user);
    if (!s.current) throw new ApiError(409, "no_backup_key", "Set up a backup key first");
    return s.current;
  }

  return {
    async status(viewer: User | null) {
      const user = signedIn(viewer);
      return db.transaction(async (tx) => viewStatus(await state(tx, user)));
    },

    /**
     * Adds the user's next key: the first one at set-up, or a rotation, which retires the current
     * key and keeps it in the key set. `keySetVersion` is the version the app made the key set
     * at, so two devices rotating at once can't both win. A new key needs the acknowledgement
     * again before the next backup.
     */
    async addKey(
      viewer: User | null,
      input: {
        publicKey: string;
        keyId: string;
        keySetVersion: number;
        passphraseBundle?: string | null | undefined;
      },
    ) {
      const user = signedIn(viewer);
      if (input.passphraseBundle) checkPassphraseBundle(input.passphraseBundle);
      return db.transaction(async (tx) => {
        // Under RLS only their own rows are seen.
        await lockKeySet(tx, user.id);
        const keys = await keySet(tx, user.id);
        if (input.keySetVersion !== keys.length + 1) {
          throw new ApiError(
            409,
            "key_set_conflict",
            `The key set is at version ${keys.length}; this key would make version ${input.keySetVersion}`,
          );
        }
        if (keys.some((k) => k.keyId === input.keyId || k.publicKey === input.publicKey)) {
          throw new ApiError(409, "key_exists", "This key is already in your key set");
        }
        // clock_timestamp(), not now(): taken under the lock, so an acknowledgement that got the
        // lock first is always older than this key.
        await tx
          .update(backupKeys)
          .set({ retiredAt: sql`clock_timestamp()` })
          .where(and(eq(backupKeys.userId, user.id), isNull(backupKeys.retiredAt)));
        await tx.insert(backupKeys).values({
          createdAt: sql`clock_timestamp()`,
          userId: user.id,
          publicKey: input.publicKey,
          keyId: input.keyId,
          passphraseBundle: input.passphraseBundle ?? null,
        });
        return viewStatus(await state(tx, user));
      });
    },

    async getPassphraseBundle(viewer: User | null) {
      const user = signedIn(viewer);
      return db.transaction(async (tx) => {
        const key = await currentKey(tx, user);
        if (key.passphraseBundle === null) throw notFound("Passphrase bundle");
        return { keyId: key.keyId, passphraseBundle: key.passphraseBundle };
      });
    },

    /** A new passphrase re-seals the bundle only; the key set doesn't change. */
    async setPassphraseBundle(viewer: User | null, bundle: string) {
      const user = signedIn(viewer);
      checkPassphraseBundle(bundle);
      await db.transaction(async (tx) => {
        const key = await currentKey(tx, user);
        await tx
          .update(backupKeys)
          .set({ passphraseBundle: bundle })
          .where(and(eq(backupKeys.id, key.id), eq(backupKeys.userId, user.id)));
      });
    },

    /** The user declines to keep the bundle on the server; earlier keys' copies go too. */
    async removePassphraseBundle(viewer: User | null) {
      const user = signedIn(viewer);
      await db
        .update(backupKeys)
        .set({ passphraseBundle: null })
        .where(eq(backupKeys.userId, user.id));
    },

    /**
     * Records the acknowledgement for the key set the device showed recovery material for. If
     * another device rotated since, it is refused and the new key stays unacknowledged.
     */
    async acknowledge(
      viewer: User | null,
      { textVersion, keySetVersion }: { textVersion: number; keySetVersion: number },
    ) {
      const user = signedIn(viewer);
      if (textVersion !== ACKNOWLEDGEMENT_TEXT_VERSION) {
        throw new ApiError(
          409,
          "acknowledgement_outdated",
          `Acknowledge the current wording (version ${ACKNOWLEDGEMENT_TEXT_VERSION})`,
        );
      }
      return db.transaction(async (tx) => {
        await lockKeySet(tx, user.id);
        await currentKey(tx, user);
        const keys = await keySet(tx, user.id);
        if (keySetVersion !== keys.length) {
          throw new ApiError(
            409,
            "key_set_conflict",
            `The key set is at version ${keys.length}; save its recovery material and acknowledge again`,
          );
        }
        const [row] = await tx
          .insert(backupAcknowledgements)
          .values({ userId: user.id, textVersion, at: sql`clock_timestamp()` })
          .returning();
        const ack = row as typeof backupAcknowledgements.$inferSelect;
        return { textVersion: ack.textVersion, at: ack.at.toISOString() };
      });
    },

    async listRuns(viewer: User | null, page: { limit: number; offset: number }) {
      const user = signedIn(viewer);
      const rows = await db
        .select()
        .from(backupRuns)
        .where(eq(backupRuns.userId, user.id))
        .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
        .limit(page.limit + 1)
        .offset(page.offset);
      return {
        items: rows.slice(0, page.limit).map(viewRun),
        nextOffset: rows.length > page.limit ? page.offset + page.limit : null,
      };
    },

    async getRun(viewer: User | null, id: string) {
      const user = signedIn(viewer);
      const [row] = await db.select().from(backupRuns).where(eq(backupRuns.id, id));
      if (!row || !ownOnly(user, row.userId)) throw notFound("Backup run");
      return viewRun(row);
    },

    /**
     * Builds the user's archive, encrypted to their current key, and records the run. Refused
     * until the user has a key and has acknowledged the recovery wording since making it.
     */
    async backup(viewer: User | null, target: BackupTarget = "device") {
      const user = signedIn(viewer);
      const key = await db.transaction(async (tx) => {
        const s = await state(tx, user);
        if (!s.current) throw new ApiError(409, "no_backup_key", "Set up a backup key first");
        if (!s.acknowledged) {
          throw new ApiError(
            409,
            "acknowledgement_required",
            "Save your recovery material and tick the acknowledgement first",
          );
        }
        return s.current;
      });
      const [run] = await db.insert(backupRuns).values({ userId: user.id, target }).returning();
      const runId = (run as typeof backupRuns.$inferSelect).id;
      try {
        const createdAt = new Date();
        const { data, files } = await db.transaction((tx) => collect(tx, user), {
          isolationLevel: "repeatable read",
          accessMode: "read only",
        });
        const zip = writeZip(
          {
            format: FORMAT,
            formatVersion: FORMAT_VERSION,
            serverVersion: opts.serverVersion,
            createdAt: createdAt.toISOString(),
            keyId: key.keyId,
            counts: countsOf(data),
          },
          data,
          files,
        );
        const bytes = await encryptTo(key.publicKey, zip);
        const [done] = await db
          .update(backupRuns)
          .set({ state: "succeeded", sizeBytes: bytes.byteLength, finishedAt: sql`now()` })
          .where(eq(backupRuns.id, runId))
          .returning();
        return {
          // ADR-0012's name plus the run id, so runs on one day don't overwrite each other.
          filename: `brew-bruvs-backup-${createdAt.toISOString().slice(0, 10)}-${runId}.zip.age`,
          bytes,
          run: viewRun(done as typeof backupRuns.$inferSelect),
        };
      } catch (err) {
        // Never any other error's message: it could quote archive contents.
        const error =
          err instanceof ApiError && err.code === "backup_too_large"
            ? err.message
            : "The backup couldn't be built";
        await db
          .update(backupRuns)
          .set({ state: "failed", error, finishedAt: sql`now()` })
          .where(eq(backupRuns.id, runId));
        throw err;
      }
    },

    /**
     * Restores a decrypted archive into the caller's account as new objects: fresh ids, nothing
     * existing changed. Breweries in it come back as new breweries with the caller as Owner.
     */
    async restore(viewer: User | null, zip: Uint8Array) {
      const user = signedIn(viewer);
      const { manifest, data, files } = readZip(zip);
      const stored: string[] = [];
      const uploadKeys = new Map<string, string>();
      try {
        for (const u of data.uploads) {
          const bytes = files.get(u.file);
          if (!bytes) throw new ApiError(400, "invalid_backup", `The backup has no ${u.file}`);
          if (createHash("sha256").update(bytes).digest("hex") !== u.sha256) {
            throw new ApiError(400, "invalid_backup", `${u.file} doesn't match its checksum`);
          }
          if (!opts.files) throw uploadsUnavailable();
          const key = await opts.files.write(bytes, u.contentType);
          stored.push(key);
          uploadKeys.set(u.id, key);
        }
        const restored = await db.transaction((tx) =>
          restoreInto(tx, user, data, files, uploadKeys),
        );
        return { formatVersion: manifest.formatVersion, ...restored };
      } catch (err) {
        await Promise.allSettled(stored.map((k) => opts.files?.remove(k)));
        const code = pgCode(err);
        // A check, enum or reference the archive breaks.
        if (code && ["23514", "22P02", "23502", "23503", "22007"].includes(code)) {
          throw new ApiError(400, "invalid_backup", "The backup has data this server can't accept");
        }
        throw err;
      }
    },
  };

  // ── Export ──────────────────────────────────────────────────────────

  async function collect(tx: Tx, user: User): Promise<{ data: BackupData; files: BackupFiles }> {
    const files: BackupFiles = new Map();
    const [me] = await tx.select().from(users).where(eq(users.id, user.id));
    if (!me) throw notFound("User");

    // Breweries where the user is an Owner: their objects come too (ADR-0012).
    const owned = await tx
      .select({ brewery: breweries })
      .from(memberships)
      .innerJoin(breweries, eq(breweries.id, memberships.breweryId))
      .where(and(eq(memberships.userId, user.id), eq(memberships.role, "owner")));
    const breweryIds = owned.map((o) => o.brewery.id);
    const ownedBy = (t: { ownerUserId: AnyPgColumn; ownerBreweryId: AnyPgColumn }) =>
      or(
        eq(t.ownerUserId, user.id),
        breweryIds.length ? inArray(t.ownerBreweryId, breweryIds) : undefined,
      );
    const owner = (row: { ownerUserId: string | null; ownerBreweryId: string | null }) =>
      row.ownerUserId === user.id
        ? ({ type: "user" } as const)
        : ({ type: "brewery", breweryId: row.ownerBreweryId as string } as const);
    const shareable = (row: {
      id: string;
      uri: string;
      ownerUserId: string | null;
      ownerBreweryId: string | null;
      visibility: "private" | "unlisted" | "server" | "public";
      createdAt: Date;
      updatedAt: Date;
    }) => ({
      id: row.id,
      uri: row.uri,
      owner: owner(row),
      visibility: row.visibility,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });

    // Other people appear by display name only.
    const names = new Map<string, string>();
    const author = (id: string | null) =>
      id === null ? null : { displayName: names.get(id) ?? "", self: id === user.id };

    const profileRows = await tx.select().from(equipmentProfiles).where(ownedBy(equipmentProfiles));
    const ownRecipes = await tx.select().from(recipes).where(ownedBy(recipes));
    const batchRows = await tx.select().from(batches).where(ownedBy(batches));
    const batchIds = batchRows.map((b) => b.id);
    const ownRecipeIds = new Set(ownRecipes.map((r) => r.id));

    // Versions: all of the user's recipes', plus any other recipe version a batch was brewed
    // from, so the batch can be restored; that recipe comes as a private copy.
    const versionRows = await tx
      .select()
      .from(recipeVersions)
      .where(
        or(
          ownRecipes.length ? inArray(recipeVersions.recipeId, [...ownRecipeIds]) : undefined,
          batchRows.length
            ? inArray(
                recipeVersions.id,
                batchRows.map((b) => b.recipeVersionId),
              )
            : undefined,
          sql`false`,
        ),
      )
      .orderBy(recipeVersions.recipeId, recipeVersions.version);
    const otherRecipeIds = [
      ...new Set(versionRows.map((v) => v.recipeId).filter((id) => !ownRecipeIds.has(id))),
    ];
    const statusRows = batchIds.length
      ? await tx
          .select()
          .from(batchStatusChanges)
          .where(inArray(batchStatusChanges.batchId, batchIds))
          .orderBy(batchStatusChanges.changedAt)
      : [];
    const readingRows = batchIds.length
      ? await tx
          .select()
          .from(readings)
          .where(inArray(readings.batchId, batchIds))
          .orderBy(readings.takenAt)
      : [];
    const reminderRows = batchIds.length
      ? await tx
          .select()
          .from(reminders)
          .where(inArray(reminders.batchId, batchIds))
          .orderBy(reminders.dueAt)
      : [];
    const itemRows = await tx.select().from(inventoryItems).where(ownedBy(inventoryItems));
    const reservationRows = batchIds.length
      ? await tx
          .select()
          .from(inventoryReservations)
          .where(inArray(inventoryReservations.batchId, batchIds))
      : [];
    const equipmentRows = await tx.select().from(equipmentItems).where(ownedBy(equipmentItems));
    // The user's notes and their breweries', plus notes members added to those breweries'
    // batches (shared to the brewery, so readable here). Others' notes on the user's own
    // batches stay theirs.
    const brewedByBreweries = batchRows.filter((b) => b.ownerBreweryId).map((b) => b.id);
    const noteRows = await tx
      .select()
      .from(notes)
      .where(
        or(
          ownedBy(notes),
          brewedByBreweries.length ? inArray(notes.batchId, brewedByBreweries) : undefined,
        ),
      )
      .orderBy(notes.createdAt);
    const uploadRows = await tx.select().from(uploads).where(ownedBy(uploads));
    const labelRows = await tx.select().from(labels).where(ownedBy(labels));

    const people = new Set<string>();
    for (const v of versionRows) if (v.createdByUserId) people.add(v.createdByUserId);
    for (const r of [...statusRows]) if (r.changedByUserId) people.add(r.changedByUserId);
    for (const r of [...readingRows, ...reminderRows])
      if (r.createdByUserId) people.add(r.createdByUserId);
    for (const e of equipmentRows) if (e.heldByUserId) people.add(e.heldByUserId);
    for (const n of noteRows) if (n.ownerUserId) people.add(n.ownerUserId);
    if (people.size) {
      const rows = await tx
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(inArray(users.id, [...people]));
      for (const r of rows) names.set(r.id, r.displayName);
    }

    // Recipes, each version as BeerJSON.
    const styleIds = [...new Set(versionRows.map((v) => v.styleId).filter((s) => s !== null))];
    const styleRows = styleIds.length
      ? await tx
          .select()
          .from(styles)
          .where(inArray(styles.id, styleIds as string[]))
      : [];
    const styleById = new Map(styleRows.map((s) => [s.id, s]));
    const otherById = new Map<string, typeof recipes.$inferSelect>();
    const batchOwnerVersion = new Set(batchRows.map((b) => b.recipeVersionId));
    if (otherRecipeIds.length) {
      // Someone else's recipe, readable or not (RLS): without it, the version's own name and
      // beverage are used and there is no credit to carry.
      const rows = await tx.select().from(recipes).where(inArray(recipes.id, otherRecipeIds));
      for (const r of rows) otherById.set(r.id, r);
    }
    // A hidden recipe's credit still comes, through the batch (hard rule 5).
    const hiddenCredit = new Map<string, Record<string, unknown>>();
    for (const id of otherRecipeIds.filter((id) => !otherById.has(id))) {
      const version = versionRows.find((v) => v.recipeId === id && batchOwnerVersion.has(v.id));
      if (!version) continue;
      const res = await tx.execute(sql`SELECT * FROM app.recipe_credit(${version.id})`);
      const row = (res as unknown as { rows: Record<string, unknown>[] }).rows[0];
      if (row) hiddenCredit.set(id, row);
    }
    const recipeList: BackupData["recipes"] = [];
    const versionsByRecipe = new Map<string, typeof versionRows>();
    for (const v of versionRows) {
      const list = versionsByRecipe.get(v.recipeId) ?? [];
      list.push(v);
      versionsByRecipe.set(v.recipeId, list);
    }
    const batchOwnerByVersion = new Map(batchRows.map((b) => [b.recipeVersionId, b]));
    const recipeRows = [
      ...ownRecipes.map((r) => ({ row: r as typeof r | undefined, id: r.id })),
      ...otherRecipeIds.map((id) => ({ row: otherById.get(id), id })),
    ];
    for (const { row, id } of recipeRows) {
      const versions = versionsByRecipe.get(id) ?? [];
      const first = versions[0];
      if (!first) continue;
      const reference = !ownRecipeIds.has(id);
      // Someone else's recipe comes as a private copy owned like the batch brewed from it.
      const ownerRow = reference ? batchOwnerByVersion.get(first.id) : row;
      const hidden = hiddenCredit.get(id);
      const credit = hidden
        ? {
            sourceUrl: (hidden.source_url as string | null) ?? null,
            site: (hidden.site as string | null) ?? null,
            author: (hidden.author as string | null) ?? null,
            importedAt: hidden.imported_at
              ? new Date(hidden.imported_at as string).toISOString()
              : null,
            license: (hidden.license as string | null) ?? null,
          }
        : {
            sourceUrl: row?.creditSourceUrl ?? null,
            site: row?.creditSite ?? null,
            author: row?.creditAuthor ?? null,
            importedAt: iso(row?.creditImportedAt ?? null),
            license: row?.creditLicense ?? null,
          };
      const blocked = row?.publicSharingBlocked ?? hidden?.public_sharing_blocked === true;
      const fileCredit =
        credit.sourceUrl !== null || credit.importedAt !== null
          ? {
              sourceUrl: credit.sourceUrl,
              ...(credit.site && { site: credit.site }),
              ...(credit.author && { author: credit.author }),
              ...(credit.license && { license: credit.license }),
              publicSharingBlocked: blocked,
            }
          : undefined;
      recipeList.push({
        id,
        uri: row?.uri ?? "",
        owner: owner(ownerRow as NonNullable<typeof ownerRow>),
        visibility: reference ? "private" : (row?.visibility ?? "private"),
        createdAt: (row?.createdAt ?? first.createdAt).toISOString(),
        updatedAt: (row?.updatedAt ?? first.createdAt).toISOString(),
        name: row?.name ?? first.name,
        beverage: row?.beverage ?? first.beverage,
        credit,
        forkedFromUri: reference ? (row?.uri ?? null) : (row?.forkedFromUri ?? null),
        forkedFromRecipeId: reference ? null : (row?.forkedFromRecipeId ?? null),
        publicSharingBlocked: blocked,
        cloudAiAllowed: reference ? false : (row?.cloudAiAllowed ?? false),
        versions: versions.map((v) => {
          const file = recipeFilePath(id, v.version);
          const style = v.styleId ? styleById.get(v.styleId) : undefined;
          files.set(
            file,
            strToU8(
              exportBeerJson(
                {
                  name: v.name,
                  beverage: v.beverage,
                  styleId: v.styleId,
                  batchSizeL: v.batchSizeL,
                  content: RecipeContent.parse(v.content),
                  ...(fileCredit && { credit: fileCredit }),
                },
                style,
              ),
            ),
          );
          return {
            id: v.id,
            version: v.version,
            styleId: v.styleId,
            equipmentProfileId: v.equipmentProfileId,
            createdBy: author(v.createdByUserId),
            createdAt: v.createdAt.toISOString(),
            file,
          };
        }),
      });
    }

    const uploadList: BackupData["uploads"] = [];
    for (const u of uploadRows) {
      if (!opts.files) throw uploadsUnavailable();
      const file = uploadFilePath(u.id, u.contentType);
      files.set(file, await opts.files.read(u.storageKey));
      uploadList.push({
        id: u.id,
        owner: owner(u),
        contentType: u.contentType as "image/png",
        sizeBytes: u.sizeBytes,
        sha256: u.sha256,
        createdAt: u.createdAt.toISOString(),
        file,
      });
    }

    const batchById = new Map(batchRows.map((b) => [b.id, b]));
    const data: BackupData = {
      profile: { displayName: me.displayName, city: me.city, state: me.state, units: me.units },
      breweries: owned.map(({ brewery: b }) => ({
        id: b.id,
        uri: b.uri,
        name: b.name,
        description: b.description,
        city: b.city,
        state: b.state,
        createdAt: b.createdAt.toISOString(),
      })),
      equipmentProfiles: profileRows.map((p) => ({
        ...shareable(p),
        catalogId: p.catalogId,
        name: p.name,
        ...equipmentOf(p),
        efficiencyPct: p.efficiencyPct,
        fermenterLossL: p.fermenterLossL,
      })),
      recipes: recipeList,
      batches: batchRows.map((b) => ({
        ...shareable(b),
        recipeVersionId: b.recipeVersionId,
        name: b.name,
        beverage: b.beverage,
        status: b.status,
        equipmentProfileId: b.equipmentProfileId,
        batchSizeL: b.batchSizeL,
        brewedAt: iso(b.brewedAt),
        completedAt: iso(b.completedAt),
        cloudAiAllowed: b.cloudAiAllowed,
      })),
      batchStatusChanges: statusRows.map((s) => ({
        id: s.id,
        batchId: s.batchId,
        status: s.status,
        changedAt: s.changedAt.toISOString(),
        changedBy: author(s.changedByUserId),
      })),
      readings: readingRows.map((r) => ({
        id: r.id,
        batchId: r.batchId,
        takenAt: r.takenAt.toISOString(),
        gravitySg: r.gravitySg,
        temperatureC: r.temperatureC,
        ph: r.ph,
        brix: r.brix,
        titratableAcidityGPerL: r.titratableAcidityGPerL,
        freeSo2MgPerL: r.freeSo2MgPerL,
        source: r.source,
        note: r.note,
        createdBy: author(r.createdByUserId),
        createdAt: r.createdAt.toISOString(),
      })),
      reminders: reminderRows.map((r) => ({
        id: r.id,
        batchId: r.batchId,
        kind: r.kind,
        dueAt: r.dueAt.toISOString(),
        note: r.note,
        doneAt: iso(r.doneAt),
        createdBy: author(r.createdByUserId),
        createdAt: r.createdAt.toISOString(),
      })),
      inventoryItems: itemRows.map((i) => ({
        ...shareable(i),
        catalogId: i.catalogId,
        name: i.name,
        quantity: i.quantity,
        quantityUnit: i.quantityUnit,
        lot: i.lot,
        location: i.location,
        alphaAcidPct: i.alphaAcidPct,
        purchasedOn: i.purchasedOn,
        bestBefore: i.bestBefore,
        lowStockThreshold: i.lowStockThreshold,
        tradeable: i.tradeable,
        tradeableQuantity: i.tradeableQuantity,
        notes: i.notes,
      })),
      inventoryReservations: reservationRows.map((r) => ({
        id: r.id,
        batchId: r.batchId,
        inventoryItemId: r.inventoryItemId,
        quantity: r.quantity,
        state: r.state,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      equipmentItems: equipmentRows.map((e) => ({
        ...shareable(e),
        catalogId: e.catalogId,
        name: e.name,
        type: e.type,
        condition: e.condition,
        heldBy: author(e.heldByUserId),
        ...equipmentOf(e),
        notes: e.notes,
      })),
      notes: noteRows.map((n) => {
        const subject = noteSubject(n);
        // A member's note on one of the user's breweries' batches is the brewery's record.
        const theirs = n.ownerUserId !== null && n.ownerUserId !== user.id;
        const batch = n.batchId ? batchById.get(n.batchId) : undefined;
        return {
          ...shareable(n),
          owner: theirs
            ? ({ type: "brewery", breweryId: batch?.ownerBreweryId as string } as const)
            : owner(n),
          visibility: theirs ? ("private" as const) : n.visibility,
          author: author(n.ownerUserId),
          subject,
          visibleToSubjectReaders: n.visibleToSubjectReaders,
          kind: n.kind,
          body: n.body,
          scores: {
            aroma: n.scoreAroma,
            appearance: n.scoreAppearance,
            flavor: n.scoreFlavor,
            mouthfeel: n.scoreMouthfeel,
            overall: n.scoreOverall,
          },
        };
      }),
      uploads: uploadList,
      labels: labelRows.map((l) => ({
        ...shareable(l),
        subject: l.batchId
          ? { type: "batch" as const, id: l.batchId }
          : { type: "recipe" as const, id: l.recipeId as string },
        beverage: l.beverage,
        template: l.template,
        size: l.size,
        fields: l.fields,
        imageIds: l.imageIds,
      })),
    };
    return { data, files };
  }

  // ── Restore ─────────────────────────────────────────────────────────

  async function restoreInto(
    tx: Tx,
    user: User,
    data: BackupData,
    files: BackupFiles,
    uploadKeys: Map<string, string>,
  ) {
    const base = opts.baseUrl;
    const skipped: Record<string, number> = {};
    const skip = (what: string) => {
      skipped[what] = (skipped[what] ?? 0) + 1;
    };
    const ids = {
      brewery: new Map<string, string>(),
      profile: new Map<string, string>(),
      recipe: new Map<string, string>(),
      version: new Map<string, string>(),
      batch: new Map<string, string>(),
      item: new Map<string, string>(),
      equipment: new Map<string, string>(),
      upload: new Map<string, string>(),
    };
    const ownerCols = (o: BackupData["recipes"][number]["owner"]) => {
      if (o.type === "user") return { ownerUserId: user.id, ownerBreweryId: null };
      const id = ids.brewery.get(o.breweryId);
      if (!id) throw new ApiError(400, "invalid_backup", "An object names a brewery not in it");
      return { ownerUserId: null, ownerBreweryId: id };
    };
    const who = (a: { self: boolean } | null) => (a?.self ? user.id : null);
    const at = (s: string | null) => (s === null ? null : new Date(s));
    // What the archive refers to in the catalog may not exist on this server.
    const known = async (table: typeof equipment | typeof styles, wanted: (string | null)[]) => {
      const list = [...new Set(wanted.filter((w): w is string => w !== null))];
      if (!list.length) return new Set<string>();
      const rows = await tx.select({ id: table.id }).from(table).where(inArray(table.id, list));
      return new Set(rows.map((r) => r.id));
    };
    const equipmentIds = await known(equipment, [
      ...data.equipmentProfiles.map((p) => p.catalogId),
      ...data.equipmentItems.map((e) => e.catalogId),
    ]);
    const styleIds = await known(
      styles,
      data.recipes.flatMap((r) => r.versions.map((v) => v.styleId)),
    );
    const catalog = (set: Set<string>, id: string | null) => (id && set.has(id) ? id : null);

    for (const b of data.breweries) {
      const id = await newId(tx);
      await tx.insert(breweries).values({
        id,
        uri: `${base}/breweries/${id}`,
        name: b.name,
        description: b.description,
        city: b.city,
        state: b.state,
      });
      await tx.insert(memberships).values({ breweryId: id, userId: user.id, role: "owner" });
      ids.brewery.set(b.id, id);
    }

    // Restored objects start private, without cloud AI: who sees them is the user's choice
    // again on this server. The archive keeps what they were.
    const fresh = async (path: string) => {
      const id = await newId(tx);
      return { id, uri: `${base}/${path}/${id}`, visibility: "private" as const };
    };

    for (const p of data.equipmentProfiles) {
      const row = await fresh("equipment-profiles");
      await tx.insert(equipmentProfiles).values({
        ...row,
        ...ownerCols(p.owner),
        catalogId: catalog(equipmentIds, p.catalogId),
        name: p.name,
        ...equipmentOf(p),
        efficiencyPct: p.efficiencyPct,
        fermenterLossL: p.fermenterLossL,
        createdAt: new Date(p.createdAt),
        updatedAt: new Date(p.updatedAt),
      });
      ids.profile.set(p.id, row.id);
    }

    for (const r of data.recipes) {
      const row = await fresh("recipes");
      await tx.insert(recipes).values({
        ...row,
        ...ownerCols(r.owner),
        name: r.name,
        beverage: r.beverage,
        creditSourceUrl: r.credit.sourceUrl,
        creditSite: r.credit.site,
        creditAuthor: r.credit.author,
        creditImportedAt: at(r.credit.importedAt),
        creditLicense: r.credit.license,
        forkedFromUri: r.forkedFromUri,
        publicSharingBlocked: r.publicSharingBlocked,
        createdAt: new Date(r.createdAt),
        updatedAt: new Date(r.updatedAt),
      });
      ids.recipe.set(r.id, row.id);
      for (const v of r.versions) {
        const bytes = files.get(v.file);
        if (!bytes) throw new ApiError(400, "invalid_backup", `The backup has no ${v.file}`);
        const { recipe } = importBeerJson(strFromU8(bytes));
        const id = await newId(tx);
        await tx.insert(recipeVersions).values({
          id,
          recipeId: row.id,
          version: v.version,
          name: recipe.name,
          beverage: recipe.beverage,
          styleId: catalog(styleIds, v.styleId),
          batchSizeL: recipe.batchSizeL,
          equipmentProfileId: v.equipmentProfileId
            ? (ids.profile.get(v.equipmentProfileId) ?? null)
            : null,
          content: recipe.content,
          createdByUserId: who(v.createdBy),
          createdAt: new Date(v.createdAt),
        });
        ids.version.set(v.id, id);
      }
    }
    for (const r of data.recipes) {
      const original = r.forkedFromRecipeId && ids.recipe.get(r.forkedFromRecipeId);
      if (original) {
        await tx
          .update(recipes)
          .set({ forkedFromRecipeId: original })
          .where(eq(recipes.id, ids.recipe.get(r.id) as string));
      }
    }

    for (const b of data.batches) {
      const version = ids.version.get(b.recipeVersionId);
      if (!version) {
        skip("batches");
        continue;
      }
      const row = await fresh("batches");
      await tx.insert(batches).values({
        ...row,
        ...ownerCols(b.owner),
        recipeVersionId: version,
        name: b.name,
        beverage: b.beverage,
        status: b.status as (typeof batches.$inferInsert)["status"],
        equipmentProfileId: b.equipmentProfileId
          ? (ids.profile.get(b.equipmentProfileId) ?? null)
          : null,
        batchSizeL: b.batchSizeL,
        brewedAt: at(b.brewedAt),
        completedAt: at(b.completedAt),
        createdAt: new Date(b.createdAt),
        updatedAt: new Date(b.updatedAt),
      });
      ids.batch.set(b.id, row.id);
    }
    const inBatch = <T extends { batchId: string }>(list: T[], what: string) =>
      list.flatMap((x) => {
        const batchId = ids.batch.get(x.batchId);
        if (!batchId) skip(what);
        return batchId ? [{ ...x, batchId }] : [];
      });

    const statusList = inBatch(data.batchStatusChanges, "batchStatusChanges");
    if (statusList.length) {
      await tx.insert(batchStatusChanges).values(
        statusList.map((s) => ({
          batchId: s.batchId,
          status: s.status as (typeof batchStatusChanges.$inferInsert)["status"],
          changedAt: new Date(s.changedAt),
          changedByUserId: who(s.changedBy),
        })),
      );
    }
    const readingList = inBatch(data.readings, "readings");
    if (readingList.length) {
      await tx.insert(readings).values(
        readingList.map((r) => ({
          batchId: r.batchId,
          takenAt: new Date(r.takenAt),
          gravitySg: r.gravitySg,
          temperatureC: r.temperatureC,
          ph: r.ph,
          brix: r.brix,
          titratableAcidityGPerL: r.titratableAcidityGPerL,
          freeSo2MgPerL: r.freeSo2MgPerL,
          source: r.source,
          note: r.note,
          createdByUserId: who(r.createdBy),
          createdAt: new Date(r.createdAt),
        })),
      );
    }
    const now = Date.now();
    const reminderList = inBatch(data.reminders, "reminders");
    if (reminderList.length) {
      await tx.insert(reminders).values(
        reminderList.map((r) => ({
          batchId: r.batchId,
          kind: r.kind,
          dueAt: new Date(r.dueAt),
          note: r.note,
          doneAt: at(r.doneAt),
          // Reminders already due don't fire webhooks again after a restore.
          webhookQueuedAt: new Date(r.dueAt).getTime() <= now ? new Date(now) : null,
          createdByUserId: who(r.createdBy),
          createdAt: new Date(r.createdAt),
        })),
      );
    }

    for (const i of data.inventoryItems) {
      const row = await fresh("inventory");
      await tx.insert(inventoryItems).values({
        ...row,
        ...ownerCols(i.owner),
        catalogId: i.catalogId,
        name: i.name,
        quantity: i.quantity,
        quantityUnit: i.quantityUnit,
        lot: i.lot,
        location: i.location,
        alphaAcidPct: i.alphaAcidPct,
        purchasedOn: i.purchasedOn,
        bestBefore: i.bestBefore,
        lowStockThreshold: i.lowStockThreshold,
        tradeable: i.tradeable,
        tradeableQuantity: i.tradeableQuantity,
        notes: i.notes,
        createdAt: new Date(i.createdAt),
        updatedAt: new Date(i.updatedAt),
      });
      ids.item.set(i.id, row.id);
    }
    for (const r of inBatch(data.inventoryReservations, "inventoryReservations")) {
      const item = ids.item.get(r.inventoryItemId);
      if (!item) {
        skip("inventoryReservations");
        continue;
      }
      await tx.insert(inventoryReservations).values({
        batchId: r.batchId,
        inventoryItemId: item,
        quantity: r.quantity,
        state: r.state,
        createdAt: new Date(r.createdAt),
        updatedAt: new Date(r.updatedAt),
      });
    }

    for (const e of data.equipmentItems) {
      const row = await fresh("equipment");
      await tx.insert(equipmentItems).values({
        ...row,
        ...ownerCols(e.owner),
        catalogId: catalog(equipmentIds, e.catalogId),
        name: e.name,
        type: e.type,
        condition: e.condition,
        heldByUserId: who(e.heldBy),
        ...equipmentOf(e),
        notes: e.notes,
        createdAt: new Date(e.createdAt),
        updatedAt: new Date(e.updatedAt),
      });
      ids.equipment.set(e.id, row.id);
    }

    for (const u of data.uploads) {
      const id = await newId(tx);
      await tx.insert(uploads).values({
        id,
        ...ownerCols(u.owner),
        contentType: u.contentType,
        sizeBytes: u.sizeBytes,
        sha256: u.sha256,
        storageKey: uploadKeys.get(u.id) as string,
        createdAt: new Date(u.createdAt),
      });
      ids.upload.set(u.id, id);
    }

    for (const n of data.notes) {
      const subjectIds = {
        recipe: ids.recipe,
        batch: ids.batch,
        inventory_item: ids.item,
        equipment_item: ids.equipment,
        equipment_profile: ids.profile,
      } as const;
      const subjectId = n.subject ? subjectIds[n.subject.type].get(n.subject.id) : undefined;
      const column = n.subject && subjectId ? NOTE_SUBJECT[n.subject.type] : undefined;
      const row = await fresh("notes");
      const cols = ownerCols(n.owner);
      await tx.insert(notes).values({
        ...row,
        ...cols,
        ...(column && { [column]: subjectId }),
        visibleToSubjectReaders: Boolean(column) && n.visibleToSubjectReaders,
        kind: n.kind,
        body: n.body,
        scoreAroma: n.scores.aroma,
        scoreAppearance: n.scores.appearance,
        scoreFlavor: n.scores.flavor,
        scoreMouthfeel: n.scores.mouthfeel,
        scoreOverall: n.scores.overall,
        createdAt: new Date(n.createdAt),
        updatedAt: new Date(n.updatedAt),
      });
      // The user's own note in a brewery batch's log stays readable by that brewery.
      if (column === "batchId" && cols.ownerUserId) {
        const [batch] = await tx
          .select({ breweryId: batches.ownerBreweryId })
          .from(batches)
          .where(eq(batches.id, subjectId as string));
        if (batch?.breweryId) {
          await tx.insert(shares).values({
            resourceType: "note",
            resourceId: row.id,
            toBreweryId: batch.breweryId,
            level: "read",
          });
        }
      }
    }

    for (const l of data.labels) {
      const subject = (l.subject.type === "batch" ? ids.batch : ids.recipe).get(l.subject.id);
      if (!subject) {
        skip("labels");
        continue;
      }
      const row = await fresh("labels");
      await tx.insert(labels).values({
        ...row,
        ...ownerCols(l.owner),
        ...(l.subject.type === "batch" ? { batchId: subject } : { recipeId: subject }),
        beverage: l.beverage,
        template: l.template,
        size: l.size,
        fields: l.fields,
        imageIds: l.imageIds.flatMap((i) => ids.upload.get(i) ?? []),
        createdAt: new Date(l.createdAt),
        updatedAt: new Date(l.updatedAt),
      });
    }

    const restored = countsOf(data);
    for (const [k, n] of Object.entries(skipped)) restored[k] = (restored[k] ?? 0) - n;
    return {
      restored,
      skipped,
      breweries: [...ids.brewery.values()],
    };
  }
}

const NOTE_SUBJECT = {
  recipe: "recipeId",
  batch: "batchId",
  inventory_item: "inventoryItemId",
  equipment_item: "equipmentItemId",
  equipment_profile: "equipmentProfileId",
} as const;

function noteSubject(n: typeof notes.$inferSelect) {
  for (const [type, column] of Object.entries(NOTE_SUBJECT)) {
    const id = n[column];
    if (id) return { type: type as keyof typeof NOTE_SUBJECT, id };
  }
  return null;
}

function equipmentOf(row: {
  batchSizeL: number | null;
  boilSizeL: number | null;
  kettleVolumeL: number | null;
  kettleLossL: number | null;
  boilRateLPerHr: number | null;
  mashTunVolumeL: number | null;
  grainAbsorptionLPerKg: number | null;
}) {
  return {
    batchSizeL: row.batchSizeL,
    boilSizeL: row.boilSizeL,
    kettleVolumeL: row.kettleVolumeL,
    kettleLossL: row.kettleLossL,
    boilRateLPerHr: row.boilRateLPerHr,
    mashTunVolumeL: row.mashTunVolumeL,
    grainAbsorptionLPerKg: row.grainAbsorptionLPerKg,
  };
}

function uploadsUnavailable() {
  return new ApiError(503, "uploads_unavailable", "Image storage isn't set up on this server");
}

export type BackupService = ReturnType<typeof createBackupService>;
