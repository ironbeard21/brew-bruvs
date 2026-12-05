// SPDX-License-Identifier: AGPL-3.0-or-later
// Notes about an object, or with no subject about their owner (a user or brewery); tasting notes
// add optional BJCP scores. A note keeps its own owner, visibility and shares: reading its subject
// only lets you read it when its writer chose that (visibleToSubjectReaders).
import { type Db, schema } from "@brew-bruvs/db";
import { and, desc, eq, exists, isNull, or, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import type { NoteInput, NotePatch, TastingScores } from "../contracts/batches.ts";
import { ApiError } from "../errors.ts";
import { type Action, can, type User } from "../permissions.ts";
import {
  allowedActions,
  authorizeRow,
  canOn,
  loadOwned,
  newId,
  newOwner,
  OWNED,
  ownedBy,
  ownerOf,
  readableBy,
  type ShareableType,
  signedIn,
  type Tx,
} from "./access.ts";

const {
  notes,
  recipes,
  batches,
  inventoryItems,
  equipmentItems,
  equipmentProfiles,
  labels,
  shares,
} = schema;
type NoteRow = typeof notes.$inferSelect;

/** What a note can be about: its field, the object's type, and the object's table. */
const SUBJECTS = [
  ["recipeId", "recipe", recipes],
  ["batchId", "batch", batches],
  ["inventoryItemId", "inventory_item", inventoryItems],
  ["equipmentItemId", "equipment_item", equipmentItems],
  ["equipmentProfileId", "equipment_profile", equipmentProfiles],
  ["labelId", "label", labels],
] as const;
type SubjectKey = (typeof SUBJECTS)[number][0];

/** The one subject set in `fields`, if any. */
function subjectIn(fields: Partial<Record<SubjectKey, string | null | undefined>>) {
  for (const [key, type] of SUBJECTS) {
    const id = fields[key];
    if (id) return { key, type: type as ShareableType, id };
  }
  return null;
}

/** Whether `user` can read the note only because its writer showed it to its subject's readers. */
async function readableViaSubject(tx: Tx, user: User | null, row: NoteRow) {
  const subject = row.visibleToSubjectReaders ? subjectIn(row) : null;
  if (!subject) return false;
  const found = await loadOwned(tx, subject.type, subject.id);
  return found !== null && (await canOn(tx, user, "read", subject.type, found));
}

/** SQL for "shown to its subject's readers, and `viewer` can read the subject", for lists. */
function subjectReadableBy(tx: Tx, viewer: User | null): SQL | undefined {
  return and(
    eq(notes.visibleToSubjectReaders, true),
    or(
      ...SUBJECTS.map(([key, type, table]) =>
        exists(
          tx
            .select({ one: sql`1` })
            .from(table)
            .where(and(eq(table.id, notes[key]), readableBy(tx, viewer, type, table))),
        ),
      ),
    ),
  );
}
type Scores = z.infer<typeof TastingScores>;

const SCORE_COLUMNS = {
  aroma: "scoreAroma",
  appearance: "scoreAppearance",
  flavor: "scoreFlavor",
  mouthfeel: "scoreMouthfeel",
  overall: "scoreOverall",
} as const;

/** Score fields as columns; keys left out of `scores` are left out here too. */
function scoreColumns(scores: Scores | undefined) {
  const out: Partial<Record<(typeof SCORE_COLUMNS)[keyof Scores], number | null>> = {};
  for (const [key, column] of Object.entries(SCORE_COLUMNS) as [keyof Scores, string][]) {
    const value = scores?.[key];
    if (value !== undefined) out[column as (typeof SCORE_COLUMNS)[keyof Scores]] = value;
  }
  return out;
}

function view(row: NoteRow) {
  const owner = ownerOf(row);
  let scores = null;
  if (row.kind === "tasting") {
    const values = {
      aroma: row.scoreAroma,
      appearance: row.scoreAppearance,
      flavor: row.scoreFlavor,
      mouthfeel: row.scoreMouthfeel,
      overall: row.scoreOverall,
    };
    const given = Object.values(values).filter((v) => v !== null);
    scores = { ...values, total: given.length ? given.reduce((a, b) => a + b, 0) : null };
  }
  return {
    id: row.id,
    uri: row.uri,
    kind: row.kind,
    body: row.body,
    recipeId: row.recipeId,
    batchId: row.batchId,
    inventoryItemId: row.inventoryItemId,
    equipmentItemId: row.equipmentItemId,
    equipmentProfileId: row.equipmentProfileId,
    labelId: row.labelId,
    visibleToSubjectReaders: row.visibleToSubjectReaders,
    scores,
    visibility: row.visibility,
    owner: owner as NonNullable<typeof owner>,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createNoteService(db: Db, opts: { baseUrl: string }) {
  /**
   * Checks `action` on a note: through its own owner, shares and visibility, or, for reading only,
   * through its subject when shown to its readers. Throws 404 or 403.
   */
  async function authorize(tx: Tx, user: User | null, action: Action, id: string) {
    const [row] = await tx.select().from(notes).where(eq(notes.id, id));
    if (!row) throw new ApiError(404, "not_found", "Note not found");
    if (await canOn(tx, user, "read", "note", row)) {
      await authorizeRow(tx, user, action, "note", row, "Note");
      return row;
    }
    if (!(await readableViaSubject(tx, user, row))) {
      throw new ApiError(404, "not_found", "Note not found");
    }
    if (action !== "read") throw new ApiError(403, "forbidden", `You can't ${action} this note`);
    return row;
  }

  return {
    /**
     * Readable notes, newest first. Filter to one subject's notes, to notes about no object
     * (`standalone`), or to your own (`mine`) or a brewery's (`breweryId`).
     */
    async list(
      viewer: User | null,
      page: Partial<Record<SubjectKey, string | undefined>> & {
        standalone: boolean;
        mine: boolean;
        breweryId?: string | undefined;
        limit: number;
        offset: number;
      },
    ) {
      const subject = subjectIn(page);
      if (page.standalone && subject) {
        throw new ApiError(400, "validation_error", "Use either standalone or a subject");
      }
      // Notes shown to one subject's readers: that subject is checked as a single object, so a
      // reader of an unlisted recipe sees them too.
      let viaSubject: SQL | undefined;
      if (subject) {
        const found = await loadOwned(db, subject.type, subject.id);
        if (found && (await canOn(db, viewer, "read", subject.type, found))) {
          viaSubject = eq(notes.visibleToSubjectReaders, true);
        }
      } else if (!page.standalone) {
        viaSubject = subjectReadableBy(db, viewer);
      }
      const access =
        ownedBy(viewer, notes, page) ?? or(readableBy(db, viewer, "note", notes), viaSubject);
      const rows = await db
        .select()
        .from(notes)
        .where(
          and(
            access,
            ...SUBJECTS.map(([key]) => (page[key] ? eq(notes[key], page[key]) : undefined)),
            ...(page.standalone ? SUBJECTS.map(([key]) => isNull(notes[key])) : []),
          ),
        )
        .orderBy(desc(notes.createdAt), desc(notes.id))
        .limit(page.limit + 1)
        .offset(page.offset);
      return {
        items: rows.slice(0, page.limit).map(view),
        nextOffset: rows.length > page.limit ? page.offset + page.limit : null,
      };
    },

    /**
     * A note about something needs read access to it, and the note is yours and private. A note on
     * a brewery's batch goes in the batch log instead: it needs "contribute" (so not viewers),
     * stays yours to edit, and the brewery can read it. Showing a note to its subject's readers
     * needs share on it, so only the brewery's owners can show a brewery's note.
     */
    async create(viewer: User | null, input: z.infer<typeof NoteInput>) {
      const user = signedIn(viewer);
      const owner = newOwner(user, input.breweryId);
      return db.transaction(async (tx) => {
        const subject = subjectIn(input);
        let batchLog: string | null = null;
        if (subject) {
          const { what } = OWNED[subject.type];
          const found = await loadOwned(tx, subject.type, subject.id);
          if (!found) throw new ApiError(404, "not_found", `${what} not found`);
          if (subject.type === "batch") batchLog = found.ownerBreweryId;
          const action = batchLog ? "contribute" : "read";
          await authorizeRow(tx, user, action, subject.type, found, what);
        }
        const shown = input.visibleToSubjectReaders ?? false;
        if (shown) {
          // A new note has no shares yet: only its owner counts.
          if (!can(user, "share", { owner: ownerOf(owner), visibility: "private", shares: [] })) {
            throw new ApiError(403, "forbidden", "Only the brewery's owners can show its notes");
          }
        }
        const id = await newId(tx);
        const [row] = await tx
          .insert(notes)
          .values({
            id,
            uri: `${opts.baseUrl}/notes/${id}`,
            ...owner,
            kind: input.kind,
            body: input.body,
            ...(subject ? { [subject.key]: subject.id } : {}),
            visibleToSubjectReaders: shown,
            ...scoreColumns(input.scores),
          })
          .returning();
        if (batchLog && owner.ownerBreweryId !== batchLog) {
          await tx
            .insert(shares)
            .values({ resourceType: "note", resourceId: id, toBreweryId: batchLog, level: "read" });
        }
        return view(row as NoteRow);
      });
    },

    async get(viewer: User | null, id: string) {
      const row = await authorize(db, viewer, "read", id);
      return { ...view(row), can: await allowedActions(db, viewer, "note", row) };
    },

    async update(viewer: User | null, id: string, patch: z.infer<typeof NotePatch>) {
      return db.transaction(async (tx) => {
        const current = await authorize(tx, viewer, "edit", id);
        if (patch.scores && current.kind !== "tasting") {
          throw new ApiError(400, "validation_error", "Only tasting notes have scores");
        }
        const shown = patch.visibleToSubjectReaders;
        if (shown !== undefined && shown !== current.visibleToSubjectReaders) {
          if (shown && !subjectIn(current)) {
            throw new ApiError(
              400,
              "validation_error",
              "Only a note about something can be shown to its readers",
            );
          }
          if (!(await canOn(tx, viewer, "share", "note", current))) {
            throw new ApiError(403, "forbidden", "You can't share this note");
          }
        }
        const set = {
          ...(patch.body === undefined ? {} : { body: patch.body }),
          ...(shown === undefined ? {} : { visibleToSubjectReaders: shown }),
          ...scoreColumns(patch.scores),
        };
        if (Object.keys(set).length === 0) return view(current);
        const [row] = await tx.update(notes).set(set).where(eq(notes.id, id)).returning();
        return view(row as NoteRow);
      });
    },

    async remove(viewer: User | null, id: string) {
      await db.transaction(async (tx) => {
        await authorize(tx, viewer, "delete", id);
        // Lock the row first: sharing holds it while adding a share, so one can't slip in
        // between removing the shares and removing the row.
        await tx.select({ id: notes.id }).from(notes).where(eq(notes.id, id)).for("update");
        await tx
          .delete(shares)
          .where(and(eq(shares.resourceType, "note"), eq(shares.resourceId, id)));
        await tx.delete(notes).where(eq(notes.id, id));
      });
    },
  };
}

export type NoteService = ReturnType<typeof createNoteService>;
