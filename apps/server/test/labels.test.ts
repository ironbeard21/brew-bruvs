// SPDX-License-Identifier: AGPL-3.0-or-later
// Labels and image uploads (R11-09): CRUD, sharing, row-level security parity, upload limits and
// the import credit that can't be removed. Postgres tests need TEST_DATABASE_URL.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { call, type Json, TEST_DATABASE_URL, type TestApp, twoUsers, withApp } from "./helpers.ts";
import { jpeg, png, SECRET, webp } from "./image-fixtures.ts";

const beerContent = {
  schemaVersion: 1,
  efficiencyPct: 72,
  fermentables: [{ name: "Pale malt", kind: "grain", amountKg: 4.5, potentialSg: 1.037 }],
  hops: [{ name: "Cascade", amountKg: 0.028, alphaAcidPct: 5.5, use: "boil", timeMin: 60 }],
  yeasts: [{ name: "US-05", attenuationPct: 78 }],
  miscs: [],
  mash: [],
  fermentation: [],
};
const credit = { sourceUrl: "https://recipes.example/pale", site: "Example", author: "Robin" };
const code = (r: { json: Json }) => r.json.error?.code;

async function upload(
  app: TestApp,
  token: string | undefined,
  body: Uint8Array,
  opts: { type?: string; breweryId?: string } = {},
) {
  const headers: Record<string, string> = { "content-type": opts.type ?? "image/png" };
  if (token) headers.authorization = `Bearer ${token}`;
  const query = opts.breweryId ? `?breweryId=${opts.breweryId}` : "";
  const res = await app.request(`/api/uploads${query}`, {
    method: "POST",
    headers,
    body: Buffer.from(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function content(app: TestApp, id: string, token?: string) {
  const res = await app.request(`/api/uploads/${id}/content`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.status, type: res.headers.get("content-type"), bytes: await res.bytes() };
}

/** Admin's credited (imported) recipe and a batch of it. */
async function creditedBatch(app: TestApp, token: string) {
  const recipe = await call(app, "POST", "/api/recipes", {
    token,
    body: { name: "Pale", beverage: "beer", batchSizeL: 20, content: beerContent, credit },
  });
  expect(recipe.status).toBe(201);
  const batch = await call(app, "POST", "/api/batches", {
    token,
    body: { recipeId: recipe.json.id, name: "Pale #1" },
  });
  expect(batch.status).toBe(201);
  return { recipeId: recipe.json.id as string, batchId: batch.json.id as string };
}

const share = (app: TestApp, token: string, path: string, level: string) =>
  call(app, "POST", `${path}/shares`, { token, body: { email: "ann@brew.test", level } });

describe.skipIf(!TEST_DATABASE_URL)("labels and uploads on PostgreSQL", () => {
  it("uploads images by content, strips metadata, and enforces the limits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "brew-uploads-"));
    await withApp({ uploadDir: dir }, async (app) => {
      const { adminToken: admin, annToken: ann, annId } = await twoUsers(app);

      expect((await upload(app, undefined, png().raw)).status).toBe(401);
      for (const [image, type] of [
        [png(), "image/png"],
        [jpeg(), "image/jpeg"],
        [webp(), "image/webp"],
      ] as const) {
        // The declared type is ignored: the bytes decide.
        const r = await upload(app, admin, image.raw, { type: "application/octet-stream" });
        expect(r.status).toBe(201);
        expect(r.json).toMatchObject({ contentType: type, sizeBytes: image.clean.length });
        const got = await content(app, r.json.id as string, admin);
        expect(got.status).toBe(200);
        expect(got.type).toBe(type);
        expect(Buffer.from(got.bytes).equals(image.clean)).toBe(true);
        expect(Buffer.from(got.bytes).toString("latin1")).not.toContain(SECRET);
      }

      // Bad types and sizes.
      const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>");
      expect(code(await upload(app, admin, svg, { type: "image/png" }))).toBe("unsupported_type");
      expect((await upload(app, admin, svg)).status).toBe(415);
      const broken = png().clean.subarray(0, 20);
      expect(code(await upload(app, admin, broken))).toBe("invalid_image");
      expect((await upload(app, admin, new Uint8Array())).status).toBe(400);
      const huge = new Uint8Array(5 * 1024 * 1024 + 1);
      huge.set(png().clean);
      const tooBig = await upload(app, admin, huge);
      expect(tooBig.status).toBe(413);
      expect(code(tooBig)).toBe("request_too_large");

      // Listing is per owner; the files sit in the owner's folder for backups.
      const mine = await call(app, "GET", "/api/uploads", { token: admin });
      expect(mine.json.items).toHaveLength(3);
      expect((await call(app, "GET", "/api/uploads", { token: ann })).json.items).toEqual([]);
      const own = await upload(app, ann, png().raw);
      expect(existsSync(join(dir, "users", annId, `${own.json.id}.png`))).toBe(true);
      expect(
        (
          await call(app, "GET", "/api/uploads?breweryId=00000000-0000-0000-0000-000000000000", {
            token: ann,
          })
        ).status,
      ).toBe(404);
    });
  }, 20_000);

  it("keeps a private image from other users: no read, attach or delete", async () => {
    await withApp({}, async (app) => {
      const { adminToken: admin, annToken: ann } = await twoUsers(app);
      const image = (await upload(app, admin, png().raw)).json.id as string;

      expect((await call(app, "GET", `/api/uploads/${image}`, { token: ann })).status).toBe(404);
      expect((await content(app, image, ann)).status).toBe(404);
      expect((await content(app, image)).status).toBe(404);
      expect((await call(app, "DELETE", `/api/uploads/${image}`, { token: ann })).status).toBe(404);

      // Ann's own recipe: she can't put Admin's image on its label, at creation or later.
      const recipe = await call(app, "POST", "/api/recipes", {
        token: ann,
        body: { name: "Ann's", beverage: "beer", batchSizeL: 20, content: beerContent },
      });
      const base = { recipeId: recipe.json.id, template: "modern-band", size: "can-16oz" };
      const denied = await call(app, "POST", "/api/labels", {
        token: ann,
        body: { ...base, imageIds: [image] },
      });
      expect(denied.status).toBe(403);
      expect(code(denied)).toBe("image_not_yours");
      const label = await call(app, "POST", "/api/labels", { token: ann, body: base });
      expect(label.status).toBe(201);
      const patched = await call(app, "PATCH", `/api/labels/${label.json.id}`, {
        token: ann,
        body: { imageIds: [image] },
      });
      expect(patched.status).toBe(403);
      expect(code(patched)).toBe("image_not_yours");
      expect((await content(app, image, ann)).status).toBe(404);
    });
  }, 20_000);

  it("labels a batch: stats filled in, overrides kept, credit carried and never removed", async () => {
    await withApp({}, async (app, sql) => {
      const { adminToken: admin, annToken: ann } = await twoUsers(app);
      const { recipeId, batchId } = await creditedBatch(app, admin);
      const stats = await call(app, "GET", `/api/batches/${batchId}/stats`, { token: admin });
      const s = stats.json.stats as Record<string, number>;

      const create = (body: object, token = admin) =>
        call(app, "POST", "/api/labels", { token, body });
      const base = { batchId, template: "classic-crest", size: "bottle-12oz" };
      expect((await call(app, "POST", "/api/labels", { body: base })).status).toBe(401);
      expect((await create({ ...base, recipeId })).status).toBe(400);
      expect((await create({ template: "classic-crest", size: "bottle-12oz" })).status).toBe(400);
      expect((await create({ ...base, template: "comic-sans" })).status).toBe(400);
      expect((await create({ ...base, fields: { credit: null } })).status).toBe(400);
      expect((await create({ ...base, fields: { og: 2 } })).status).toBe(400);
      expect((await create(base, ann)).status).toBe(404);

      const made = await create({ ...base, fields: { abvPct: 6.1, subtitle: "American Pale" } });
      expect(made.status).toBe(201);
      expect(made.json).toMatchObject({
        beverage: "beer",
        batchId,
        recipeId: null,
        visibility: "private",
        owner: { type: "user" },
        fields: {
          title: "Pale #1",
          subtitle: "American Pale",
          og: s.og,
          fg: s.fg,
          ibu: s.ibu,
          colorSrm: s.colorSrm,
          abvPct: 6.1,
        },
        credit: { ...credit, license: null, importedAt: expect.any(String) },
      });
      const path = `/api/labels/${made.json.id}`;

      // Credit can't be sent, so it can't be changed or removed; other edits keep it.
      for (const fields of [{ credit: null }, { credit: { author: "Me" } }]) {
        expect((await call(app, "PATCH", path, { token: admin, body: { fields } })).status).toBe(
          400,
        );
      }
      expect(
        (await call(app, "PATCH", path, { token: admin, body: { credit: null } })).status,
      ).toBe(400);
      const edited = await call(app, "PATCH", path, {
        token: admin,
        body: { size: "bomber-22oz", fields: { title: "Renamed", ibu: null } },
      });
      expect(edited.status).toBe(200);
      expect(edited.json).toMatchObject({
        size: "bomber-22oz",
        fields: { title: "Renamed", subtitle: "American Pale", ibu: null, abvPct: 6.1 },
        credit: made.json.credit,
      });
      const { rows } = await sql.query("SELECT fields->'credit' AS credit FROM labels");
      expect(rows[0].credit).toMatchObject(credit);

      const got = await call(app, "GET", path, { token: admin });
      expect(got.json).toEqual({
        ...edited.json,
        can: { contribute: true, edit: true, delete: true, share: true },
      });
      const list = await call(app, "GET", `/api/labels?batchId=${batchId}`, { token: admin });
      expect(list.json).toEqual({ items: [edited.json], nextOffset: null });

      // A label of the recipe itself takes its latest version's stats and the same credit.
      const ofRecipe = await create({ recipeId, template: "cellar-reserve", size: "wine-750ml" });
      expect(ofRecipe.status).toBe(201);
      expect(ofRecipe.json).toMatchObject({ batchId: null, recipeId, credit: made.json.credit });
      expect((ofRecipe.json.fields as Record<string, unknown>).og).toEqual(expect.any(Number));

      expect((await call(app, "DELETE", path, { token: ann })).status).toBe(404);
      expect((await call(app, "DELETE", path, { token: admin })).status).toBe(204);
      expect((await call(app, "GET", path, { token: admin })).status).toBe(404);
    });
  }, 20_000);

  it("shares a label and its images, and keeps the credit rule for shared batches", async () => {
    await withApp({}, async (app) => {
      const { adminToken: admin, annToken: ann } = await twoUsers(app);
      const { batchId } = await creditedBatch(app, admin);
      const image = (await upload(app, admin, jpeg().raw)).json.id as string;
      const made = await call(app, "POST", "/api/labels", {
        token: admin,
        body: { batchId, template: "classic-crest", size: "bottle-12oz", imageIds: [image, image] },
      });
      expect(made.status).toBe(201);
      expect(made.json.imageIds).toEqual([image]);
      const path = `/api/labels/${made.json.id}`;

      // Private: Ann sees neither the label nor its image.
      expect((await call(app, "GET", path, { token: ann })).status).toBe(404);
      expect((await call(app, "GET", "/api/labels", { token: ann })).json.items).toEqual([]);
      expect((await share(app, ann, path, "read")).status).toBe(404);

      // Shared to read: she sees both, and can't edit or delete.
      expect((await share(app, admin, path, "read")).status).toBe(201);
      const seen = await call(app, "GET", path, { token: ann });
      expect(seen.status).toBe(200);
      expect(seen.json.can).toEqual({
        contribute: false,
        edit: false,
        delete: false,
        share: false,
      });
      expect(seen.json.credit).toEqual(made.json.credit);
      expect((await content(app, image, ann)).status).toBe(200);
      expect((await call(app, "GET", `/api/uploads/${image}`, { token: ann })).status).toBe(200);
      expect(
        (await call(app, "PATCH", path, { token: ann, body: { fields: { title: "x" } } })).status,
      ).toBe(403);
      expect((await call(app, "DELETE", path, { token: ann })).status).toBe(403);
      expect((await call(app, "DELETE", `/api/uploads/${image}`, { token: ann })).status).toBe(403);
      const visibility = `${path}/visibility`;
      expect(
        (await call(app, "PUT", visibility, { token: ann, body: { visibility: "public" } })).status,
      ).toBe(403);

      // Shared to edit: she can change it and add her own image, and Admin's stays.
      expect((await share(app, admin, path, "edit")).status).toBe(201);
      const hers = (await upload(app, ann, webp().raw)).json.id as string;
      const edited = await call(app, "PATCH", path, {
        token: ann,
        body: { fields: { title: "Ann's pour" }, imageIds: [image, hers] },
      });
      expect(edited.status).toBe(200);
      expect(edited.json.credit).toEqual(made.json.credit);

      // Public: anyone can see the label's images, without signing in.
      expect((await content(app, image)).status).toBe(404);
      expect(
        (await call(app, "PUT", visibility, { token: admin, body: { visibility: "public" } }))
          .status,
      ).toBe(200);
      expect((await content(app, image)).status).toBe(200);

      // An image on a label can't be deleted until it comes off.
      const inUse = await call(app, "DELETE", `/api/uploads/${image}`, { token: admin });
      expect(inUse.status).toBe(409);
      expect(code(inUse)).toBe("image_in_use");
      await call(app, "PATCH", path, { token: admin, body: { imageIds: [hers] } });
      expect((await call(app, "DELETE", `/api/uploads/${image}`, { token: admin })).status).toBe(
        204,
      );
      expect((await content(app, image, admin)).status).toBe(404);

      // Shared a batch but not its credited recipe: no label, since the credit couldn't carry.
      expect((await share(app, admin, `/api/batches/${batchId}`, "read")).status).toBe(201);
      const unreadable = await call(app, "POST", "/api/labels", {
        token: ann,
        body: { batchId, template: "classic-crest", size: "bottle-12oz" },
      });
      expect(unreadable.status).toBe(403);
      expect(code(unreadable)).toBe("recipe_unreadable");
    });
  }, 20_000);
  it("opens a public label without signing in, and hides a private one", async () => {
    await withApp({}, async (app) => {
      const { adminToken: admin } = await twoUsers(app);
      const { batchId } = await creditedBatch(app, admin);
      const made = await call(app, "POST", "/api/labels", {
        token: admin,
        body: { batchId, template: "classic-crest", size: "bottle-12oz" },
      });
      const path = `/api/labels/${made.json.id}`;
      expect((await call(app, "GET", path)).status).toBe(404);
      await call(app, "PUT", `${path}/visibility`, {
        token: admin,
        body: { visibility: "public" },
      });
      const seen = await call(app, "GET", path);
      expect(seen.status).toBe(200);
      expect(seen.json).toMatchObject({ id: made.json.id, credit: made.json.credit });
      expect(seen.json.can).toEqual({
        contribute: false,
        edit: false,
        delete: false,
        share: false,
      });
    });
  }, 20_000);

  it("keeps an image on any label, even one its owner can no longer see", async () => {
    await withApp({}, async (app) => {
      const { adminToken: admin, annToken: ann } = await twoUsers(app);
      const { batchId } = await creditedBatch(app, admin);
      const made = await call(app, "POST", "/api/labels", {
        token: admin,
        body: { batchId, template: "classic-crest", size: "bottle-12oz" },
      });
      const path = `/api/labels/${made.json.id}`;
      const given = await share(app, admin, path, "edit");
      const hers = (await upload(app, ann, png().raw)).json.id as string;
      const put = await call(app, "PATCH", path, { token: ann, body: { imageIds: [hers] } });
      expect(put.status).toBe(200);
      await call(app, "DELETE", `${path}/shares/${given.json.id}`, { token: admin });
      expect((await call(app, "GET", path, { token: ann })).status).toBe(404);

      const inUse = await call(app, "DELETE", `/api/uploads/${hers}`, { token: ann });
      expect(inUse.status).toBe(409);
      expect(inUse.json.error).toEqual({
        code: "image_in_use",
        message: "Take the image off its labels first",
      });
      expect((await call(app, "GET", path, { token: admin })).json.imageIds).toEqual([hers]);
    });
  }, 20_000);

  it("never lets attaching and deleting an image race", async () => {
    await withApp({}, async (app, sql) => {
      const { adminToken: admin } = await twoUsers(app);
      const { batchId } = await creditedBatch(app, admin);
      const label = (
        await call(app, "POST", "/api/labels", {
          token: admin,
          body: { batchId, template: "classic-crest", size: "bottle-12oz" },
        })
      ).json.id as string;
      const image = async () => (await upload(app, admin, png().raw)).json.id as string;
      const connect = async () => {
        const c = new Client({
          host: sql.host,
          port: sql.port,
          database: sql.database,
          user: sql.user,
          password: sql.password as string,
        });
        await c.connect();
        return c;
      };
      const other = await connect();
      const watch = await connect();
      // Waits until a statement is blocked on a row lock, so the race really happens.
      const blocked = async () => {
        for (let i = 0; i < 100; i++) {
          const { rowCount } = await watch.query(
            "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'",
          );
          if (rowCount) return;
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error("nothing waited for the lock");
      };
      const attach = (c: Client, id: string) =>
        c.query("UPDATE labels SET image_ids = ARRAY[$1::uuid] WHERE id = $2", [id, label]);
      const remove = (c: Client, id: string) => c.query("DELETE FROM uploads WHERE id = $1", [id]);
      try {
        // Attach first: the delete waits for it, then sees the label.
        const first = await image();
        await sql.query("BEGIN");
        await attach(sql, first);
        const deleting = remove(other, first);
        await blocked();
        await sql.query("COMMIT");
        await expect(deleting).rejects.toMatchObject({ code: "23503" });

        // Delete first: the attach waits for it, then finds the image gone.
        await sql.query("UPDATE labels SET image_ids = '{}' WHERE id = $1", [label]);
        const second = await image();
        await other.query("BEGIN");
        await remove(other, second);
        const attaching = attach(sql, second);
        await blocked();
        await other.query("COMMIT");
        await expect(attaching).rejects.toMatchObject({ code: "23503" });
        const { rows } = await sql.query("SELECT image_ids FROM labels WHERE id = $1", [label]);
        expect(rows[0].image_ids).toEqual([]);
      } finally {
        await other.end();
        await watch.end();
      }
    });
  }, 20_000);
});
