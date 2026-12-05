// SPDX-License-Identifier: AGPL-3.0-or-later
// Saved labels for a batch or a recipe. Stats are filled in from the batch (or the recipe's latest
// version) by brew-math, through the same stats code the batch and recipe routes use; the user's
// fields override them. An imported recipe's credit is copied onto the label when it is made and
// kept on every edit: no request can change or remove it (hard rule 5).
import { type Db, schema } from "@brew-bruvs/db";
import { and, desc, eq, sql } from "drizzle-orm";
import type { LabelFields, LabelInput, LabelPatch } from "../contracts/labels.ts";
import { ApiError, pgCode } from "../errors.ts";
import type { Action, User } from "../permissions.ts";
import {
  allowedActions,
  authorizeRow,
  newId,
  newOwner,
  ownerOf,
  readableBy,
  signedIn,
  type Tx,
} from "./access.ts";
import { batchStats } from "./inventory.ts";
import type { Computed } from "./recipe-stats.ts";
import { versionStats } from "./recipe-stats.ts";

const { batches, labels, recipes, recipeVersions, shares } = schema;
type LabelRow = typeof labels.$inferSelect;
type RecipeRow = typeof recipes.$inferSelect;
type Credit = {
  sourceUrl: string | null;
  site: string | null;
  author: string | null;
  importedAt: string | null;
  license: string | null;
};
/** What is stored in labels.fields: the user's fields plus the server-set credit. */
type StoredFields = LabelFields & { credit?: Credit };

function view(row: LabelRow) {
  const owner = ownerOf(row);
  if (!owner) throw new Error("Label has no owner");
  const { credit, ...fields } = row.fields as StoredFields;
  return {
    id: row.id,
    uri: row.uri,
    owner,
    visibility: row.visibility,
    beverage: row.beverage,
    batchId: row.batchId,
    recipeId: row.recipeId,
    template: row.template as NonNullable<LabelInput["template"]>,
    size: row.size as NonNullable<LabelInput["size"]>,
    fields,
    imageIds: row.imageIds,
    credit: credit ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function creditOf(recipe: RecipeRow): Credit | undefined {
  if (recipe.creditSourceUrl === null && recipe.creditImportedAt === null) return undefined;
  return {
    sourceUrl: recipe.creditSourceUrl,
    site: recipe.creditSite,
    author: recipe.creditAuthor,
    importedAt: recipe.creditImportedAt?.toISOString() ?? null,
    license: recipe.creditLicense,
  };
}

function statFields(computed: Computed, beverage: LabelRow["beverage"]): LabelFields {
  const s = computed.stats;
  if (!s) return {};
  return {
    og: s.og,
    fg: s.fg,
    abvPct: s.abvPct,
    ...(beverage === "beer" && { ibu: s.ibu, colorSrm: s.colorSrm }),
  };
}

/** The recipe a batch was brewed from. Its credit must carry over, so it must be readable. */
async function recipeOfVersion(tx: Tx, recipeId: string) {
  const [recipe] = await tx.select().from(recipes).where(eq(recipes.id, recipeId));
  if (!recipe) {
    throw new ApiError(
      403,
      "recipe_unreadable",
      "You need to be able to read this batch's recipe to label it, so its credit carries over",
    );
  }
  return recipe;
}

/** Checks the user can read the label's batch or recipe; returns what the label takes from it. */
async function subjectOf(tx: Tx, user: User, input: LabelInput) {
  if (input.batchId) {
    const [batch] = await tx.select().from(batches).where(eq(batches.id, input.batchId));
    if (!batch) throw new ApiError(404, "not_found", "Batch not found");
    await authorizeRow(tx, user, "read", "batch", batch, "Batch");
    const [version] = await tx
      .select({ recipeId: recipeVersions.recipeId })
      .from(recipeVersions)
      .where(eq(recipeVersions.id, batch.recipeVersionId));
    if (!version) throw new ApiError(404, "not_found", "Recipe version not found");
    const recipe = await recipeOfVersion(tx, version.recipeId);
    return {
      beverage: batch.beverage,
      name: batch.name,
      credit: creditOf(recipe),
      stats: statFields(await batchStats(tx, batch), batch.beverage),
    };
  }
  const recipeId = input.recipeId as string;
  const [recipe] = await tx.select().from(recipes).where(eq(recipes.id, recipeId));
  if (!recipe) throw new ApiError(404, "not_found", "Recipe not found");
  await authorizeRow(tx, user, "read", "recipe", recipe, "Recipe");
  const [latest] = await tx
    .select()
    .from(recipeVersions)
    .where(eq(recipeVersions.recipeId, recipeId))
    .orderBy(desc(recipeVersions.version))
    .limit(1);
  return {
    beverage: recipe.beverage,
    name: recipe.name,
    credit: creditOf(recipe),
    stats: latest ? statFields(await versionStats(tx, latest), recipe.beverage) : {},
  };
}

/**
 * The attach trigger (migrations 0012 and 0014) refuses images the user doesn't own, and images
 * deleted while being attached: a clean 403 or 404.
 */
async function attaching<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (pgCode(err) === "42501") {
      throw new ApiError(403, "image_not_yours", "Only an image's owner can put it on a label");
    }
    if (pgCode(err) === "23503") throw new ApiError(404, "not_found", "Image not found");
    throw err;
  }
}

const unique = (ids: string[] | undefined) => (ids ? [...new Set(ids)] : undefined);

async function authorizeLabel(tx: Tx, user: User | null, action: Action, id: string) {
  const query = tx.select().from(labels).where(eq(labels.id, id));
  // Check first, then lock: under row-level security a locking read skips rows the user can read
  // but not change, which would turn a 403 into a 404.
  const [found] = await query;
  if (!found) throw new ApiError(404, "not_found", "Label not found");
  await authorizeRow(tx, user, action, "label", found, "Label");
  if (action === "read") return found;
  const [row] = await query.for("update");
  if (!row) throw new ApiError(404, "not_found", "Label not found");
  return row;
}

export function createLabelService(db: Db, { baseUrl }: { baseUrl: string }) {
  return {
    async list(
      viewer: User | null,
      q: {
        batchId?: string | undefined;
        recipeId?: string | undefined;
        breweryId?: string | undefined;
        limit: number;
        offset: number;
      },
    ) {
      const user = signedIn(viewer);
      const rows = await db
        .select()
        .from(labels)
        .where(
          and(
            readableBy(db, user, "label", labels, { visibility: false }),
            q.batchId ? eq(labels.batchId, q.batchId) : undefined,
            q.recipeId ? eq(labels.recipeId, q.recipeId) : undefined,
            q.breweryId ? eq(labels.ownerBreweryId, q.breweryId) : undefined,
          ),
        )
        .orderBy(desc(labels.updatedAt), desc(labels.id))
        .limit(q.limit + 1)
        .offset(q.offset);
      return {
        items: rows.slice(0, q.limit).map(view),
        nextOffset: rows.length > q.limit ? q.offset + q.limit : null,
      };
    },

    async create(viewer: User | null, input: LabelInput) {
      const user = signedIn(viewer);
      const owner = newOwner(user, input.breweryId);
      return db.transaction(async (tx) => {
        const subject = await subjectOf(tx, user, input);
        const fields: StoredFields = {
          title: subject.name,
          ...subject.stats,
          ...input.fields,
          ...(subject.credit && { credit: subject.credit }),
        };
        const id = await newId(tx);
        const [row] = await attaching(() =>
          tx
            .insert(labels)
            .values({
              id,
              uri: `${baseUrl}/labels/${id}`,
              ...owner,
              batchId: input.batchId ?? null,
              recipeId: input.recipeId ?? null,
              beverage: subject.beverage,
              template: input.template,
              size: input.size,
              fields,
              imageIds: unique(input.imageIds) ?? [],
            })
            .returning(),
        );
        return view(row as LabelRow);
      });
    },

    /** Anyone can read a public label, signed in or not. */
    async get(viewer: User | null, id: string) {
      const row = await authorizeLabel(db, viewer, "read", id);
      return { ...view(row), can: await allowedActions(db, viewer, "label", row) };
    },

    async update(viewer: User | null, id: string, patch: LabelPatch) {
      const user = signedIn(viewer);
      return db.transaction(async (tx) => {
        const row = await authorizeLabel(tx, user, "edit", id);
        if (Object.keys(patch).length === 0) return view(row);
        const old = row.fields as StoredFields;
        const [updated] = await attaching(() =>
          tx
            .update(labels)
            .set({
              template: patch.template,
              size: patch.size,
              imageIds: unique(patch.imageIds),
              // The keys sent replace those keys; the credit always stays as it was.
              fields: patch.fields && { ...old, ...patch.fields, credit: old.credit },
              updatedAt: sql`now()`,
            })
            .where(eq(labels.id, id))
            .returning(),
        );
        return view(updated as LabelRow);
      });
    },

    async remove(viewer: User | null, id: string) {
      const user = signedIn(viewer);
      await db.transaction(async (tx) => {
        await authorizeLabel(tx, user, "delete", id);
        await tx
          .delete(shares)
          .where(and(eq(shares.resourceType, "label"), eq(shares.resourceId, id)));
        await tx.delete(labels).where(eq(labels.id, id));
      });
    },
  };
}

export type LabelService = ReturnType<typeof createLabelService>;
