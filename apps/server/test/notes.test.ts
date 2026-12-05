// SPDX-License-Identifier: AGPL-3.0-or-later
// Notes everywhere (R11-04): notes about every kind of object, about yourself and about a brewery,
// for each brewery role, through the API (as brew_app, under row-level security).
// Postgres tests need TEST_DATABASE_URL.
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import {
  call,
  invite,
  type Json,
  setupAdmin,
  TEST_DATABASE_URL,
  type TestApp,
  withApp,
} from "./helpers.ts";

const content = {
  schemaVersion: 1,
  fermentables: [{ name: "Pale malt", kind: "grain", amountKg: 4.5, potentialSg: 1.037 }],
  hops: [],
  yeasts: [{ name: "US-05", attenuationPct: 78 }],
  miscs: [],
  mash: [],
  fermentation: [],
};
const beer = { name: "House Pale", beverage: "beer", batchSizeL: 20, content };
const ROLES = ["brewer", "member", "viewer"] as const;
type Person = "owner" | (typeof ROLES)[number] | "outsider";

/** Each subject type: its note field and column, and its API path. */
const SUBJECTS = {
  recipe: { field: "recipeId", column: "recipe_id", path: "recipes" },
  batch: { field: "batchId", column: "batch_id", path: "batches" },
  inventory_item: { field: "inventoryItemId", column: "inventory_item_id", path: "inventory" },
  equipment_item: { field: "equipmentItemId", column: "equipment_item_id", path: "equipment" },
  equipment_profile: {
    field: "equipmentProfileId",
    column: "equipment_profile_id",
    path: "equipment-profiles",
  },
  // No label routes yet (#138): labels are made and deleted straight in Postgres.
  label: { field: "labelId", column: "label_id", path: null },
} as const;
type Kind = keyof typeof SUBJECTS;

const status = async (r: Promise<{ status: number }>) => (await r).status;

/** The admin owns the brewery "Hops Co"; brewer, member and viewer belong to it. */
async function fixture(app: TestApp, sql: Client) {
  const tokens = { owner: await setupAdmin(app) } as Record<Person, string>;
  for (const p of [...ROLES, "outsider"] as const) {
    const r = await call(app, "POST", "/api/auth/signup", {
      body: {
        email: `${p}@brew.test`,
        password: `${p}-password`,
        displayName: p,
        inviteCode: await invite(app, tokens.owner),
        client: "app",
      },
    });
    tokens[p] = r.json.token as string;
  }
  const as = (who: Person) => ({
    get: (path: string) => call(app, "GET", path, { token: tokens[who] }),
    post: (path: string, body: object) => call(app, "POST", path, { token: tokens[who], body }),
    patch: (path: string, body: object) => call(app, "PATCH", path, { token: tokens[who], body }),
    del: (path: string) => call(app, "DELETE", path, { token: tokens[who] }),
  });
  const made = async (r: { status: number; json: Json }) => {
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
    return r.json.id as string;
  };
  const brewery = await made(await as("owner").post("/api/breweries", { name: "Hops Co" }));
  for (const role of ROLES) {
    const sent = await as("owner").post(`/api/breweries/${brewery}/invites`, {
      role,
      email: `${role}@brew.test`,
    });
    await call(app, "POST", "/api/brewery-invites/accept", {
      token: tokens[role],
      body: { id: sent.json.id },
    });
  }
  const recipeId = await made(
    await as("owner").post("/api/recipes", { ...beer, breweryId: brewery }),
  );
  /** A new brewery-owned subject: every member can read it. */
  const subject = async (kind: Kind) => {
    if (kind === "label") {
      const { rows } = await sql.query<{ id: string }>(
        `INSERT INTO labels (uri, owner_brewery_id, recipe_id, beverage, template, size)
         VALUES ('https://brew.test/labels/' || uuidv7(), $1, $2, 'beer', 'classic', 'bottle_12oz')
         RETURNING id`,
        [brewery, recipeId],
      );
      return (rows[0] as { id: string }).id;
    }
    const b = { breweryId: brewery };
    const body = {
      recipe: { ...beer, ...b },
      batch: { recipeId, ...b },
      inventory_item: { name: "Oats", quantity: 1, quantityUnit: "kg", ...b },
      equipment_item: { name: "Kettle", ...b },
      equipment_profile: { name: "Kettle", ...b },
    }[kind];
    return made(await as("owner").post(`/api/${SUBJECTS[kind].path as string}`, body));
  };
  const ids = async (who: Person, query: string) => {
    const r = await as(who).get(`/api/notes${query}`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return (r.json.items as Json[]).map((n) => n.id);
  };
  /** The notes about one object that `who` can read straight from Postgres, as brew_app. */
  const dbIds = async (who: Person, kind: Kind, on: string) => {
    const me = (await as(who).get("/api/me")).json.id as string;
    await sql.query("BEGIN");
    try {
      await sql.query("SET LOCAL ROLE brew_app");
      await sql.query("SELECT set_config('app.user_id', $1, true)", [me]);
      const { rows } = await sql.query<{ id: string }>(
        `SELECT id FROM notes WHERE ${SUBJECTS[kind].column} = $1 ORDER BY created_at DESC, id DESC`,
        [on],
      );
      return rows.map((r) => r.id);
    } finally {
      await sql.query("ROLLBACK");
    }
  };
  /** Deletes a subject as the brewery's owner. */
  const drop = async (kind: Kind, on: string) => {
    const { path } = SUBJECTS[kind];
    if (path) return status(as("owner").del(`/api/${path}/${on}`));
    await sql.query("DELETE FROM labels WHERE id = $1", [on]);
    return 204;
  };
  return { as, made, brewery, subject, ids, dbIds, drop };
}

describe.skipIf(!TEST_DATABASE_URL)("notes everywhere on PostgreSQL", () => {
  it("handles notes about each kind of object for every brewery role", async () => {
    await withApp({}, async (app, sql) => {
      const { as, made, brewery, subject, ids, dbIds, drop } = await fixture(app, sql);
      for (const kind of Object.keys(SUBJECTS) as Kind[]) {
        const { field } = SUBJECTS[kind];
        const on = await subject(kind);
        const about = { [field]: on };
        const query = `?${field}=${on}`;

        // A private note on an object others can read stays private. A brewery batch is the
        // exception, as before 1.1: notes on it go in its log, which the brewery reads.
        const inLog = kind === "batch";
        const privateNote = await made(
          await as("owner").post("/api/notes", { body: "Mine", ...about }),
        );
        // Shown to the subject's readers only when asked for.
        const shown = await made(
          await as("owner").post("/api/notes", {
            body: "Shown",
            ...about,
            visibleToSubjectReaders: true,
          }),
        );
        const brewerys = await made(
          await as("brewer").post("/api/notes", { body: "Ours", ...about, breweryId: brewery }),
        );
        expect((await as("owner").get(`/api/notes/${shown}`)).json).toMatchObject({
          [field]: on,
          visibleToSubjectReaders: true,
        });
        expect((await as("owner").get(`/api/notes/${privateNote}`)).json).toMatchObject({
          visibleToSubjectReaders: false,
        });

        for (const role of ROLES) {
          const who = as(role);
          const privateStatus = await status(who.get(`/api/notes/${privateNote}`));
          expect(privateStatus, `${kind} ${role}`).toBe(inLog ? 200 : 404);
          const readable = inLog ? [brewerys, shown, privateNote] : [brewerys, shown];
          expect(await ids(role, query)).toEqual(readable);
          expect(await dbIds(role, kind, on), `${kind} ${role} in Postgres`).toEqual(readable);
          // Reading through the subject never lets you change the note.
          expect((await who.get(`/api/notes/${shown}`)).json.can).toEqual({
            contribute: false,
            edit: false,
            delete: false,
            share: false,
          });
          expect(await status(who.patch(`/api/notes/${shown}`, { body: "No" }))).toBe(403);
          expect(await status(who.del(`/api/notes/${shown}`))).toBe(403);
          // The brewery's note: brewers edit it, members and viewers only read it.
          const edit = await status(who.patch(`/api/notes/${brewerys}`, { body: `By ${role}` }));
          expect(edit, `${kind} ${role}`).toBe(role === "brewer" ? 200 : 403);
        }
        // An outsider can't read the subject, so not its notes either, nor write about it.
        expect(await status(as("outsider").get(`/api/notes/${shown}`))).toBe(404);
        expect(await ids("outsider", query)).toEqual([]);
        expect(await dbIds("outsider", kind, on)).toEqual([]);
        expect(await status(as("outsider").post("/api/notes", { body: "Hi", ...about }))).toBe(404);

        // An author edits their own note. A viewer can write about anything they can read,
        // except a brewery batch, whose notes go in its log and need "contribute".
        for (const role of ROLES) {
          const own = await as(role).post("/api/notes", { body: "Own", ...about });
          if (kind === "batch" && role === "viewer") {
            expect(own.status).toBe(403);
            continue;
          }
          expect(own.status, `${kind} ${role}`).toBe(201);
          const id = own.json.id as string;
          expect(await status(as(role).patch(`/api/notes/${id}`, { body: "Edited" }))).toBe(200);
          expect(await status(as("outsider").patch(`/api/notes/${id}`, { body: "No" }))).toBe(404);
        }

        // Showing a note to the subject's readers, or hiding it again, needs share.
        expect(
          await status(
            as("brewer").patch(`/api/notes/${brewerys}`, { visibleToSubjectReaders: true }),
          ),
        ).toBe(403);
        expect(
          await status(
            as("owner").patch(`/api/notes/${shown}`, { visibleToSubjectReaders: false }),
          ),
        ).toBe(200);
        expect(await status(as("viewer").get(`/api/notes/${shown}`))).toBe(inLog ? 200 : 404);

        // Deleting the subject deletes its notes, whoever wrote them.
        expect(await drop(kind, on)).toBe(204);
        for (const id of [privateNote, shown, brewerys]) {
          expect(await status(as("owner").get(`/api/notes/${id}`))).toBe(404);
        }
      }
    });
  });

  it("keeps notes about yourself to yourself, and a brewery's notes to its members", async () => {
    await withApp({}, async (app, sql) => {
      const { as, made, brewery, ids } = await fixture(app, sql);
      const self = await made(await as("member").post("/api/notes", { body: "About me" }));
      expect((await as("member").get(`/api/notes/${self}`)).json).toMatchObject({
        owner: { type: "user" },
        recipeId: null,
        visibleToSubjectReaders: false,
      });
      expect(await ids("member", "?mine=true&standalone=true")).toEqual([self]);
      for (const who of ["owner", "brewer", "viewer", "outsider"] as const) {
        expect(await status(as(who).get(`/api/notes/${self}`))).toBe(404);
        expect(await ids(who, "?standalone=true")).not.toContain(self);
      }

      // Owners and brewers write the brewery's notes; members and viewers read them.
      const ours = await made(
        await as("owner").post("/api/notes", { body: "Ours", breweryId: brewery }),
      );
      expect(
        await status(as("brewer").post("/api/notes", { body: "Ours", breweryId: brewery })),
      ).toBe(201);
      for (const role of ["member", "viewer"] as const) {
        expect(
          await status(as(role).post("/api/notes", { body: "Ours", breweryId: brewery })),
        ).toBe(403);
        expect(await ids(role, `?breweryId=${brewery}&standalone=true`)).toHaveLength(2);
        expect(await status(as(role).patch(`/api/notes/${ours}`, { body: "No" }))).toBe(403);
        expect(await status(as(role).del(`/api/notes/${ours}`))).toBe(403);
      }
      expect(await status(as("brewer").patch(`/api/notes/${ours}`, { body: "Edited" }))).toBe(200);
      expect(await status(as("brewer").del(`/api/notes/${ours}`))).toBe(403);
      expect(await status(as("outsider").get(`/api/notes/${ours}`))).toBe(404);
      expect(await status(as("outsider").get(`/api/notes?breweryId=${brewery}`))).toBe(404);
      expect(await status(as("owner").del(`/api/notes/${ours}`))).toBe(204);
    });
  });

  it("needs share on a brewery's note to show it to subject readers, also when writing it", async () => {
    await withApp({}, async (app, sql) => {
      const { as, brewery, subject } = await fixture(app, sql);
      const recipe = await subject("recipe");
      const shown = { body: "Shown", recipeId: recipe, visibleToSubjectReaders: true };
      // A brewer can write the brewery's notes but not share them, so not show one either.
      const brewers = await as("brewer").post("/api/notes", { ...shown, breweryId: brewery });
      expect(brewers.status).toBe(403);
      expect(brewers.json.error?.code).toBe("forbidden");
      expect(
        await status(
          as("brewer").post("/api/notes", {
            ...shown,
            visibleToSubjectReaders: false,
            breweryId: brewery,
          }),
        ),
      ).toBe(201);
      // The brewery's owner can; and anyone's own note stays their choice.
      expect(await status(as("owner").post("/api/notes", { ...shown, breweryId: brewery }))).toBe(
        201,
      );
      for (const who of ["brewer", "member", "viewer"] as const) {
        expect(await status(as(who).post("/api/notes", shown)), who).toBe(201);
      }
    });
  });

  it("refuses notes about two things, or shown to the readers of nothing", async () => {
    await withApp({}, async (app, sql) => {
      const { as, made, subject } = await fixture(app, sql);
      const recipe = await subject("recipe");
      const kit = await subject("equipment_item");
      const bad = [
        { body: "Two", recipeId: recipe, equipmentItemId: kit },
        { body: "Nothing", visibleToSubjectReaders: true },
        { body: "  " },
        { body: "Odd", visibleToSubjectReaders: "yes" },
      ];
      for (const body of bad) {
        const r = await as("owner").post("/api/notes", body);
        expect(r.status, JSON.stringify(body)).toBe(400);
        expect(r.json.error?.code).toBe("validation_error");
      }
      const self = await made(await as("owner").post("/api/notes", { body: "Me" }));
      const shown = await as("owner").patch(`/api/notes/${self}`, {
        visibleToSubjectReaders: true,
      });
      expect(shown.status).toBe(400);
      expect(await status(as("owner").get(`/api/notes?standalone=true&recipeId=${recipe}`))).toBe(
        400,
      );
      expect(await status(as("owner").get(`/api/notes?mine=true&breweryId=${recipe}`))).toBe(400);
    });
  });

  it("keeps a note shown to subject readers out of lists for people who can't read the subject", async () => {
    await withApp({}, async (app, sql) => {
      const { as, made, ids } = await fixture(app, sql);
      // The owner's private recipe, shared with nobody; a public one.
      const hidden = await made(await as("owner").post("/api/recipes", beer));
      const open = await made(await as("owner").post("/api/recipes", beer));
      expect(
        await status(as("owner").patch(`/api/recipes/${open}`, { visibility: "public" })),
      ).toBe(200);
      const onHidden = await made(
        await as("owner").post("/api/notes", {
          body: "H",
          recipeId: hidden,
          visibleToSubjectReaders: true,
        }),
      );
      const onOpen = await made(
        await as("owner").post("/api/notes", {
          body: "O",
          recipeId: open,
          visibleToSubjectReaders: true,
        }),
      );
      const seen = await ids("outsider", "");
      expect(seen).toContain(onOpen);
      expect(seen).not.toContain(onHidden);
      // Anonymous visitors read a public recipe, so its shown notes too.
      expect((await call(app, "GET", `/api/notes/${onOpen}`)).status).toBe(200);
      expect((await call(app, "GET", `/api/notes/${onHidden}`)).status).toBe(404);
    });
  });
});
