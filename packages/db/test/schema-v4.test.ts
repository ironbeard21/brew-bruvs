// SPDX-License-Identifier: AGPL-3.0-or-later
// Schema v4 (Release 1.1): notes about more things, densities, labels and uploads, backups, AI.
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { migrateUp, rollbackLatest } from "../src/migrations.ts";
import { rollbackThrough, withTestDatabase } from "./test-database.ts";

const connectionString = process.env.TEST_DATABASE_URL;
const violates = (code: string) => expect.objectContaining({ code });

async function withClient(run: (client: Client) => Promise<void>) {
  if (!connectionString) throw new Error("unreachable");
  await withTestDatabase(connectionString, async (url) => {
    const client = new Client({ connectionString: url });
    try {
      await client.connect();
      await run(client);
    } finally {
      await client.end();
    }
  });
}

async function one<T = { id: string }>(client: Client, sql: string, params: unknown[] = []) {
  const { rows } = await client.query(sql, params);
  return rows[0] as T;
}

const user = (client: Client, n: number) =>
  one(
    client,
    `INSERT INTO users (uri, email, display_name) VALUES ('https://b.test/u/${n}', 'u${n}@b.test', 'U${n}') RETURNING id`,
  );
const recipe = (client: Client, owner: string, visibility = "private") =>
  one(
    client,
    `INSERT INTO recipes (uri, owner_user_id, name, beverage, visibility) VALUES ('https://b.test/r/' || uuidv7(), $1, 'Pale', 'beer', $2) RETURNING id`,
    [owner, visibility],
  );
const note = (client: Client, owner: string, subject: Record<string, string>, extra = "") => {
  const cols = Object.keys(subject);
  return one(
    client,
    `INSERT INTO notes (uri, owner_user_id, body${cols.map((c) => `, ${c}`).join("")}${extra ? ", visible_to_subject_readers" : ""})
     VALUES ('https://b.test/n/' || uuidv7(), $1, 'Note'${cols.map((_, i) => `, $${i + 2}`).join("")}${extra ? `, ${extra}` : ""}) RETURNING id`,
    [owner, ...Object.values(subject)],
  );
};

/** Runs `work` as brew_app acting for `userId`, inside a transaction that is rolled back. */
async function asApp<T>(client: Client, userId: string | null, work: () => Promise<T>) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL ROLE brew_app");
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId ?? ""]);
    return await work();
  } finally {
    await client.query("ROLLBACK");
  }
}

describe.skipIf(!connectionString)("schema v4 on Postgres (TEST_DATABASE_URL)", () => {
  it("keeps notes written before 1.1 readable by exactly the same people", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      await rollbackThrough(client, "0012_schema_v4");
      const ann = (await user(client, 1)).id;
      const bob = (await user(client, 2)).id;
      const pub = (await recipe(client, ann, "public")).id;
      const priv = (await note(client, ann, { recipe_id: pub })).id;
      const shared = (await note(client, ann, { recipe_id: pub })).id;
      await client.query(
        "INSERT INTO shares (resource_type, resource_id, to_user_id, level) VALUES ('note', $1, $2, 'read')",
        [shared, bob],
      );
      const readers = async () => {
        const seen: Record<string, string[]> = {};
        for (const [name, id] of [
          ["ann", ann],
          ["bob", bob],
          ["anonymous", null],
        ] as const) {
          seen[name] = await asApp(client, id, async () =>
            (await client.query<{ id: string }>("SELECT id FROM notes ORDER BY id")).rows.map(
              (r) => r.id,
            ),
          );
        }
        return seen;
      };
      const before = await readers();
      expect(before).toEqual({ ann: [priv, shared], bob: [shared], anonymous: [] });

      await migrateUp(client);
      expect(await readers()).toEqual(before);
      const { rows } = await client.query("SELECT visible_to_subject_readers AS v FROM notes");
      expect(rows).toEqual([{ v: false }, { v: false }]);
    });
  });

  it("lets a note be about one thing, and shown to the subject's readers only when chosen", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      const ann = (await user(client, 1)).id;
      const bob = (await user(client, 2)).id;
      const pub = (await recipe(client, ann, "public")).id;
      const item = await one(
        client,
        "INSERT INTO inventory_items (uri, owner_user_id, name, quantity, quantity_unit) VALUES ('https://b.test/i/1', $1, 'Oats', 1, 'kg') RETURNING id",
        [ann],
      );
      const kit = await one(
        client,
        "INSERT INTO equipment_items (uri, owner_user_id, name) VALUES ('https://b.test/e/1', $1, 'Kettle') RETURNING id",
        [ann],
      );
      const profile = await one(
        client,
        "INSERT INTO equipment_profiles (uri, owner_user_id, name) VALUES ('https://b.test/p/1', $1, 'Kettle') RETURNING id",
        [ann],
      );
      for (const subject of [
        { inventory_item_id: item.id },
        { equipment_item_id: kit.id },
        { equipment_profile_id: profile.id },
      ]) {
        await note(client, ann, subject);
      }
      await expect(
        note(client, ann, { recipe_id: pub, inventory_item_id: item.id }),
      ).rejects.toEqual(violates("23514"));
      // "Visible to the subject's readers" needs a subject.
      await expect(note(client, ann, {}, "true")).rejects.toEqual(violates("23514"));

      const hidden = (await note(client, ann, { recipe_id: pub })).id;
      const shown = (await note(client, ann, { recipe_id: pub }, "true")).id;
      const onPrivate = (await note(client, ann, { inventory_item_id: item.id }, "true")).id;
      const bobSees = await asApp(client, bob, async () =>
        (await client.query<{ id: string }>("SELECT id FROM notes")).rows.map((r) => r.id),
      );
      // A private note on a public recipe stays private; Bob can't read the inventory item.
      expect(bobSees).toEqual([shown]);
      expect(bobSees).not.toContain(hidden);
      expect(bobSees).not.toContain(onPrivate);

      // Deleting the subject deletes its notes.
      await client.query("DELETE FROM equipment_items WHERE id = $1", [kit.id]);
      const left = await client.query("SELECT 1 FROM notes WHERE equipment_item_id IS NOT NULL");
      expect(left.rowCount).toBe(0);
    });
  });

  it("keeps densities credited and in range", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      const add = (id: string, density: number | null, sources: string, licenses: string) =>
        client.query(
          "INSERT INTO fermentables (id, name, sources, licenses, density_kg_per_l, density_sources, density_licenses) VALUES ($1, 'Honey', '{starter}', '{CC0-1.0}', $2, $3, $4)",
          [id, density, sources, licenses],
        );
      await add("f-1", 1.42, "{usda-fdc}", "{CC0-1.0}");
      await add("f-2", null, "{}", "{}");
      await expect(add("f-3", 1.42, "{}", "{}")).rejects.toEqual(violates("23514"));
      await expect(add("f-4", 1.42, "{usda-fdc}", "{}")).rejects.toEqual(violates("23514"));
      await expect(add("f-5", null, "{usda-fdc}", "{CC0-1.0}")).rejects.toEqual(violates("23514"));
      await expect(add("f-6", 0, "{usda-fdc}", "{CC0-1.0}")).rejects.toEqual(violates("23514"));
      await expect(add("f-7", Number.NaN, "{usda-fdc}", "{CC0-1.0}")).rejects.toEqual(
        violates("23514"),
      );
      await client.query(
        "INSERT INTO miscs (id, name, sources, licenses, density_kg_per_l, density_sources, density_licenses) VALUES ('m-1', 'Salt', '{starter}', '{CC0-1.0}', 1.2, '{usda-fdc}', '{CC0-1.0}')",
      );
    });
  });

  it("checks labels, uploads, backup keys and AI provider prices", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      const ann = (await user(client, 1)).id;
      const r = (await recipe(client, ann)).id;
      const label = (subject: string) =>
        client.query(
          `INSERT INTO labels (uri, owner_user_id, ${subject} beverage, template, size) VALUES ('https://b.test/l/' || uuidv7(), $1, ${subject ? "$2, " : ""}'beer', 'classic', 'bottle_12oz')`,
          subject ? [ann, r] : [ann],
        );
      await label("recipe_id,");
      await expect(label("")).rejects.toEqual(violates("23514"));

      const upload = (type: string, sha: string) =>
        client.query(
          "INSERT INTO uploads (owner_user_id, content_type, size_bytes, sha256, storage_key) VALUES ($1, $2, 10, $3, uuidv7()::text)",
          [ann, type, sha],
        );
      await upload("image/png", "a".repeat(64));
      await expect(upload("image/svg+xml", "a".repeat(64))).rejects.toEqual(violates("23514"));
      await expect(upload("image/png", "nope")).rejects.toEqual(violates("23514"));

      const key = (keyId: string, retired: boolean) =>
        client.query(
          "INSERT INTO backup_keys (user_id, public_key, key_id, retired_at) VALUES ($1, 'age1x', $2, $3)",
          [ann, keyId, retired ? new Date() : null],
        );
      await key("k1", true);
      await key("k2", false);
      // One current key per user.
      await expect(key("k3", false)).rejects.toEqual(violates("23505"));

      const provider = (locality: string, enabled: boolean, prices: boolean) =>
        client.query(
          "INSERT INTO ai_providers (name, kind, locality, base_url, model, enabled, input_micros_per_million_tokens, output_micros_per_million_tokens) VALUES ('P', 'openai_compatible', $1, 'http://ai.lan', 'm', $2, $3, $3)",
          [locality, enabled, prices ? 3_000_000 : null],
        );
      await provider("local", true, false);
      await provider("cloud", false, false);
      await provider("cloud", true, true);
      // A cloud model without prices can't be turned on.
      await expect(provider("cloud", true, false)).rejects.toEqual(violates("23514"));
      await expect(
        client.query(
          "INSERT INTO ai_providers (name, kind, locality, base_url, model, encrypted_api_key) VALUES ('P', 'anthropic', 'cloud', 'https://api.test', 'm', '\\x00')",
        ),
      ).rejects.toEqual(violates("23514")); // a stored key records its keyring id
    });
  });

  it("lets only someone who may share a recipe allow cloud AI on it", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      const ann = (await user(client, 1)).id;
      const bob = (await user(client, 2)).id;
      const r = (await recipe(client, ann)).id;
      await client.query(
        "INSERT INTO shares (resource_type, resource_id, to_user_id, level) VALUES ('recipe', $1, $2, 'edit')",
        [r, bob],
      );
      const allow = (who: string) =>
        asApp(client, who, async () => {
          await client.query("SAVEPOINT s");
          try {
            const res = await client.query(
              "UPDATE recipes SET cloud_ai_allowed = true WHERE id = $1",
              [r],
            );
            return res.rowCount;
          } catch (err) {
            await client.query("ROLLBACK TO SAVEPOINT s");
            return (err as { code?: string }).code;
          }
        });
      expect(await allow(bob)).toBe("42501");
      expect(await allow(ann)).toBe(1);
    });
  });

  it("lets only an upload's owner, or its brewery's editors, attach it to a label", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      const ann = (await user(client, 1)).id;
      const bob = (await user(client, 2)).id;
      const cat = (await user(client, 3)).id;
      const brewery = await one(
        client,
        "INSERT INTO breweries (uri, name) VALUES ('https://b.test/b/1', 'Hops Co') RETURNING id",
      );
      await client.query(
        "INSERT INTO memberships (brewery_id, user_id, role) VALUES ($1, $2, 'brewer'), ($1, $3, 'viewer')",
        [brewery.id, bob, cat],
      );
      const upload = async (owner: string | null, ownerBrewery: string | null = null) =>
        (
          await one(
            client,
            `INSERT INTO uploads (owner_user_id, owner_brewery_id, content_type, size_bytes, sha256, storage_key) VALUES ($1, $2, 'image/png', 10, '${"a".repeat(64)}', uuidv7()::text) RETURNING id`,
            [owner, ownerBrewery],
          )
        ).id;
      const annsImage = await upload(ann);
      const bobsImage = await upload(bob);
      const brewerysImage = await upload(null, brewery.id);
      const annsRecipe = (await recipe(client, ann)).id;
      const bobsRecipe = (await recipe(client, bob)).id;

      const attempt = (who: string, query: string, params: unknown[]) =>
        asApp(client, who, async () => {
          await client.query("SAVEPOINT s");
          try {
            return (await client.query(query, params)).rowCount;
          } catch (err) {
            await client.query("ROLLBACK TO SAVEPOINT s");
            return (err as { code?: string }).code;
          }
        });
      const newLabel = (owner: string, r: string, images: string[], visibility = "private") =>
        `INSERT INTO labels (uri, owner_user_id, recipe_id, beverage, template, size, visibility, image_ids) VALUES ('https://b.test/l/' || uuidv7(), '${owner}', '${r}', 'beer', 'classic', 'bottle_12oz', '${visibility}', '{${images.join(",")}}')`;

      // Bob can't put Ann's private image on his own public label, new or existing.
      expect(await attempt(bob, newLabel(bob, bobsRecipe, [annsImage], "public"), [])).toBe(
        "42501",
      );
      const bobsLabel = await one(
        client,
        `${newLabel(bob, bobsRecipe, [bobsImage], "public")} RETURNING id`,
      );
      expect(
        await attempt(bob, "UPDATE labels SET image_ids = image_ids || $2::uuid WHERE id = $1", [
          bobsLabel.id,
          annsImage,
        ]),
      ).toBe("42501");
      // A brewery Viewer can't attach the brewery's image; its Brewer can.
      const catsRecipe = (await recipe(client, cat)).id;
      expect(await attempt(cat, newLabel(cat, catsRecipe, [brewerysImage]), [])).toBe("42501");
      expect(await attempt(bob, newLabel(bob, bobsRecipe, [brewerysImage]), [])).toBe(1);

      // Ann attaches her own image to a public label: that shares it, as she chose.
      expect(await attempt(ann, newLabel(ann, annsRecipe, [annsImage], "public"), [])).toBe(1);
      await client.query(newLabel(ann, annsRecipe, [annsImage], "public"));
      const seen = await asApp(client, cat, async () =>
        (await client.query<{ id: string }>("SELECT id FROM uploads")).rows.map((r) => r.id),
      );
      expect(seen).toContain(annsImage);

      // Someone Ann lets edit her label can change it without re-attaching her image.
      const annsLabel = await one(client, `${newLabel(ann, annsRecipe, [annsImage])} RETURNING id`);
      await client.query(
        "INSERT INTO shares (resource_type, resource_id, to_user_id, level) VALUES ('label', $1, $2, 'edit')",
        [annsLabel.id, bob],
      );
      expect(
        await attempt(bob, "UPDATE labels SET template = 'modern' WHERE id = $1", [annsLabel.id]),
      ).toBe(1);
      expect(
        await attempt(bob, "UPDATE labels SET image_ids = '{}' WHERE id = $1", [annsLabel.id]),
      ).toBe(1);
    });
  });

  it("lets users read their AI usage but only the accounting path write it", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      const ann = (await user(client, 1)).id;
      // The accounting path (the owning role here) reserves, then settles.
      const req = await one(
        client,
        "INSERT INTO ai_requests (user_id, feature, model, reserved_micros) VALUES ($1, 'question', 'm', 500) RETURNING id",
        [ann],
      );
      await client.query(
        "UPDATE ai_requests SET actual_micros = 120, input_tokens = 10, output_tokens = 5, finished_at = now() WHERE id = $1",
        [req.id],
      );
      const asAnn = (query: string, params: unknown[] = []) =>
        asApp(client, ann, async () => {
          await client.query("SAVEPOINT s");
          try {
            return (await client.query(query, params)).rowCount;
          } catch (err) {
            await client.query("ROLLBACK TO SAVEPOINT s");
            return (err as { code?: string }).code;
          }
        });
      expect(await asAnn("SELECT 1 FROM ai_requests WHERE id = $1", [req.id])).toBe(1);
      expect(await asAnn("UPDATE ai_requests SET actual_micros = 0 WHERE id = $1", [req.id])).toBe(
        0,
      );
      expect(await asAnn("UPDATE ai_requests SET at = now() - interval '40 days'")).toBe(0);
      expect(await asAnn("DELETE FROM ai_requests")).toBe(0);
      expect(
        await asAnn(
          "INSERT INTO ai_requests (user_id, feature, model) VALUES ($1, 'question', 'm')",
          [ann],
        ),
      ).toBe("42501");
      const row = await one<{ actual: string }>(
        client,
        "SELECT actual_micros AS actual FROM ai_requests WHERE id = $1",
        [req.id],
      );
      expect(Number(row.actual)).toBe(120);
    });
  });

  it("rolls back with data in place and applies again", async () => {
    await withClient(async (client) => {
      await migrateUp(client);
      const ann = (await user(client, 1)).id;
      const bob = (await user(client, 2)).id;
      const r = (await recipe(client, ann)).id;
      const l = await one(
        client,
        "INSERT INTO labels (uri, owner_user_id, recipe_id, beverage, template, size) VALUES ('https://b.test/l/1', $1, $2, 'beer', 'classic', 'bottle_12oz') RETURNING id",
        [ann, r],
      );
      await client.query(
        "INSERT INTO shares (resource_type, resource_id, to_user_id, level) VALUES ('label', $1, $2, 'read')",
        [l.id, bob],
      );
      const kit = await one(
        client,
        "INSERT INTO equipment_items (uri, owner_user_id, name) VALUES ('https://b.test/e/1', $1, 'Kettle') RETURNING id",
        [ann],
      );
      await note(client, ann, { equipment_item_id: kit.id });

      // Later migrations first, down to v4.
      expect(await rollbackLatest(client)).toBe("0013_ai_accounting");
      expect(await rollbackLatest(client)).toBe("0012_schema_v4");
      expect((await client.query("SELECT 1 FROM shares")).rowCount).toBe(0);
      // The note is kept, as a note about its owner.
      expect((await client.query("SELECT 1 FROM notes")).rowCount).toBe(1);

      await migrateUp(client);
      const can = await one<{ ok: boolean }>(
        client,
        "SELECT app.can_on('read', 'label', uuidv7()) AS ok",
      );
      expect(can.ok).toBe(false);
    });
  });
});
