// SPDX-License-Identifier: AGPL-3.0-or-later
// Notes everywhere (R11-04): who may show a note to its subject's readers, and a deleted note's
// shares going with it.
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { migrateUp } from "../src/migrations.ts";
import { rollbackThrough, withTestDatabase } from "./test-database.ts";

const connectionString = process.env.TEST_DATABASE_URL;

async function withClient(run: (client: Client) => Promise<void>) {
  if (!connectionString) throw new Error("unreachable");
  await withTestDatabase(connectionString, async (url) => {
    const client = new Client({ connectionString: url });
    try {
      await client.connect();
      await migrateUp(client);
      await run(client);
    } finally {
      await client.end();
    }
  });
}

async function id(client: Client, sql: string, params: unknown[] = []) {
  return ((await client.query(sql, params)).rows[0] as { id: string }).id;
}

const user = (client: Client, n: number) =>
  id(
    client,
    `INSERT INTO users (uri, email, display_name) VALUES ('https://b.test/u/${n}', 'u${n}@b.test', 'U${n}') RETURNING id`,
  );

async function asApp<T>(client: Client, userId: string, work: () => Promise<T>) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL ROLE brew_app");
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return await work();
  } finally {
    await client.query("ROLLBACK");
  }
}

describe.skipIf(!connectionString)("notes everywhere on Postgres (TEST_DATABASE_URL)", () => {
  it("needs share to show a note to its subject's readers, or hide it again", async () => {
    await withClient(async (client) => {
      const ann = await user(client, 1);
      const bob = await user(client, 2);
      const recipe = await id(
        client,
        "INSERT INTO recipes (uri, owner_user_id, name, beverage, visibility) VALUES ('https://b.test/r/1', $1, 'Pale', 'beer', 'public') RETURNING id",
        [ann],
      );
      const note = await id(
        client,
        "INSERT INTO notes (uri, owner_user_id, body, recipe_id) VALUES ('https://b.test/n/1', $1, 'Note', $2) RETURNING id",
        [ann, recipe],
      );
      // Bob may edit the note's text, but not change who can read it.
      await client.query(
        "INSERT INTO shares (resource_type, resource_id, to_user_id, level) VALUES ('note', $1, $2, 'edit')",
        [note, bob],
      );
      const flip = "UPDATE notes SET visible_to_subject_readers = true WHERE id = $1";
      await asApp(client, bob, async () => {
        await client.query("UPDATE notes SET body = 'Edited' WHERE id = $1", [note]);
        await expect(client.query(flip, [note])).rejects.toEqual(
          expect.objectContaining({ code: "42501" }),
        );
      });
      await asApp(client, ann, async () => {
        expect((await client.query(flip, [note])).rowCount).toBe(1);
      });
    });
  });

  it("removes a note's shares with it, also when its subject is deleted", async () => {
    await withClient(async (client) => {
      const ann = await user(client, 1);
      const bob = await user(client, 2);
      const kit = await id(
        client,
        "INSERT INTO equipment_items (uri, owner_user_id, name) VALUES ('https://b.test/e/1', $1, 'Kettle') RETURNING id",
        [ann],
      );
      const note = await id(
        client,
        "INSERT INTO notes (uri, owner_user_id, body, equipment_item_id) VALUES ('https://b.test/n/1', $1, 'Note', $2) RETURNING id",
        [ann, kit],
      );
      await client.query(
        "INSERT INTO shares (resource_type, resource_id, to_user_id, level) VALUES ('note', $1, $2, 'read')",
        [note, bob],
      );
      await client.query("DELETE FROM equipment_items WHERE id = $1", [kit]);
      expect((await client.query("SELECT 1 FROM notes")).rowCount).toBe(0);
      expect((await client.query("SELECT 1 FROM shares")).rowCount).toBe(0);
    });
  });

  it("rolls back and applies again", async () => {
    await withClient(async (client) => {
      await rollbackThrough(client, "0013_notes_everywhere");
      const { rows } = await client.query(
        "SELECT tgname FROM pg_trigger WHERE tgname IN ('notes_drop_shares', 'notes_guard_subject_readers')",
      );
      expect(rows).toEqual([]);
      await migrateUp(client);
    });
  });
});
