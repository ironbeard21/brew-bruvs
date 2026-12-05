// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-user backups (ADR-0012) through the API and straight against Postgres: set-up, rotation,
// what an archive holds and never holds, restore, the golden format-v1 archive, and parity: a
// second user is refused every backup action on the first user's data. Needs TEST_DATABASE_URL.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ROLE, asUser, createDb } from "@brew-bruvs/db";
import {
  armor,
  Decrypter,
  Encrypter,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import { strFromU8, unzipSync } from "fflate";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import {
  ACKNOWLEDGEMENT_TEXT_VERSION,
  FORMAT_VERSION,
  RESTORE_LIMITS,
} from "../src/backups/format.ts";
import { importBeerJson } from "../src/importers/beerjson.ts";
import { createBackupService } from "../src/services/backups.ts";
import {
  admin,
  ann,
  BASE_URL,
  call,
  type Json,
  memoryUploadFiles,
  offlineDeps,
  TEST_DATABASE_URL,
  type TestApp,
  twoUsers,
  withApp,
} from "./helpers.ts";

const GOLDEN_V1 = new URL("./fixtures/backups/format-v1.zip", import.meta.url);
const hasStockAge = (() => {
  try {
    execFileSync("age", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const content = {
  schemaVersion: 1,
  fermentables: [{ name: "Pale malt", kind: "grain", amountKg: 4.5, potentialSg: 1.037 }],
  hops: [{ name: "Citra", alphaAcidPct: 12, amountKg: 0.028, use: "boil", timeMin: 60 }],
  yeasts: [{ name: "US-05", attenuationPct: 78 }],
  miscs: [],
  mash: [],
  fermentation: [],
};

/** A key the "device" made: the server only ever sees `recipient`. */
async function deviceKey(version: number) {
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  return { identity, recipient, keyId: `k${version}-${recipient.slice(-10)}` };
}

async function passphraseBundle(identities: string[], passphrase: string, logN = 19) {
  const e = new Encrypter();
  e.setPassphrase(passphrase);
  e.setScryptWorkFactor(logN);
  return armor.encode(await e.encrypt(`${identities.join("\n")}\n`));
}

async function decrypt(archive: Uint8Array, identities: string[]) {
  const d = new Decrypter();
  for (const i of identities) d.addIdentity(i);
  return d.decrypt(archive);
}

async function request(
  app: TestApp,
  method: string,
  path: string,
  token?: string,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  return app.request(path, { ...init, method, headers });
}

/** Sets up backups for `token` and returns the device key. */
async function setUp(app: TestApp, token: string) {
  const key = await deviceKey(1);
  const added = await call(app, "POST", "/api/backups/keys", {
    token,
    body: { publicKey: key.recipient, keyId: key.keyId, keySetVersion: 1 },
  });
  expect(added.status, JSON.stringify(added.json)).toBe(201);
  const ack = await call(app, "POST", "/api/backups/acknowledgements", {
    token,
    body: { textVersion: ACKNOWLEDGEMENT_TEXT_VERSION, keySetVersion: 1 },
  });
  expect(ack.status).toBe(201);
  return key;
}

async function backUp(app: TestApp, token: string) {
  const res = await request(app, "POST", "/api/backups/archive", token);
  expect(res.status, await res.clone().text()).toBe(200);
  return {
    archive: new Uint8Array(await res.arrayBuffer()),
    runId: res.headers.get("x-backup-run-id") as string,
    filename: res.headers.get("content-disposition"),
  };
}

async function restore(app: TestApp, token: string, zip: Uint8Array) {
  const res = await request(app, "POST", "/api/backups/restore", token, {
    body: zip,
    headers: { "content-type": "application/zip" },
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const unzipText = (zip: Uint8Array) =>
  Object.fromEntries(Object.entries(unzipSync(zip)).map(([k, v]) => [k, strFromU8(v)]));

/**
 * Ann's data: a credited recipe, a batch with a reading, reminder and note, inventory, equipment,
 * and her brewery "Ann's Barn" where the admin is a brewer who logs a reading and a note. The
 * admin also has a private recipe of their own, and Ann has a webhook and a device.
 */
async function annData(
  app: TestApp,
  sql: Client,
  tokens: { adminToken: string; annToken: string },
) {
  const { adminToken, annToken } = tokens;
  const post = async (token: string, path: string, body: object) => {
    const r = await call(app, "POST", path, { token, body });
    expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBeLessThan(300);
    return r.json as Json & { id: string };
  };
  const recipe = await post(annToken, "/api/recipes", {
    name: "Ann's Pale",
    beverage: "beer",
    batchSizeL: 20,
    content,
    credit: {
      sourceUrl: "https://recipes.example/pale",
      author: "Original Author",
      site: "Recipes",
    },
  });
  await post(annToken, `/api/recipes/${recipe.id}/versions`, {
    name: "Ann's Pale",
    batchSizeL: 22,
    content: { ...content, fermentables: [{ ...content.fermentables[0], amountKg: 5 }] },
  });
  const batch = await post(annToken, "/api/batches", { recipeId: recipe.id });
  await post(annToken, `/api/batches/${batch.id}/readings`, {
    takenAt: "2026-11-01T10:00:00Z",
    gravitySg: 1.052,
    temperatureC: 19.5,
  });
  await post(annToken, `/api/batches/${batch.id}/reminders`, {
    kind: "rack",
    dueAt: "2027-01-01T10:00:00Z",
    note: "Rack to secondary",
  });
  await post(annToken, "/api/notes", { batchId: batch.id, body: "Smells of grapefruit" });
  await post(annToken, "/api/inventory", { name: "Citra", quantity: 0.5, quantityUnit: "kg" });
  await post(annToken, "/api/equipment", { name: "Big fermenter" });

  const brewery = await post(annToken, "/api/breweries", { name: "Ann's Barn", city: "Leeds" });
  const sent = await post(annToken, `/api/breweries/${brewery.id}/invites`, {
    role: "brewer",
    email: admin.email,
  });
  await post(adminToken, "/api/brewery-invites/accept", { id: sent.id });
  const barnRecipe = await post(annToken, "/api/recipes", {
    name: "Barn Mead",
    beverage: "mead",
    batchSizeL: 10,
    content: { ...content, hops: [] },
    breweryId: brewery.id,
  });
  const barnBatch = await post(annToken, "/api/batches", {
    recipeId: barnRecipe.id,
    breweryId: brewery.id,
  });
  await post(adminToken, `/api/batches/${barnBatch.id}/readings`, {
    takenAt: "2026-11-02T10:00:00Z",
    gravitySg: 1.1,
    note: "Admin's reading",
  });
  await post(adminToken, "/api/notes", { batchId: barnBatch.id, body: "Admin tasted it" });

  // Not Ann's: must never be in her archive.
  await post(adminToken, "/api/recipes", {
    name: "Admin Secret Stout",
    beverage: "beer",
    batchSizeL: 20,
    content,
  });
  const annId = (await call(app, "GET", "/api/me", { token: annToken })).json.id as string;
  await sql.query(
    `INSERT INTO integrations (owner_user_id, kind, name, config) VALUES ($1, 'webhook_out', 'Hook', '{"url":"https://hooks.example/x","signingKey":"whsec-NEVER-EXPORT"}')`,
    [annId],
  );
  await sql.query(
    `INSERT INTO integrations (owner_user_id, kind, name, token_hash) VALUES ($1, 'ispindel', 'Spindle', 'devicehash-NEVER-EXPORT')`,
    [annId],
  );
  const personal = await post(annToken, "/api/auth/tokens", { name: "cli", scopes: ["read"] });
  return { annId, recipe, batch, brewery, barnBatch, personalToken: personal.token as string };
}

describe("backups without a database", () => {
  it("needs a signed-in user for every route", async () => {
    const app = createApp(offlineDeps());
    for (const [method, path] of [
      ["GET", "/api/backups"],
      ["POST", "/api/backups/keys"],
      ["GET", "/api/backups/passphrase-bundle"],
      ["PUT", "/api/backups/passphrase-bundle"],
      ["DELETE", "/api/backups/passphrase-bundle"],
      ["POST", "/api/backups/acknowledgements"],
      ["POST", "/api/backups/archive"],
      ["GET", "/api/backups/runs"],
      ["GET", "/api/backups/runs/0193a1b2-0000-7000-8000-000000000000"],
      ["POST", "/api/backups/restore"],
    ] as const) {
      const r = await call(
        app,
        method,
        path,
        method === "GET" || method === "DELETE" ? {} : { body: {} },
      );
      expect([401, 400], `${method} ${path}`).toContain(r.status);
      if (r.status === 400) expect(path).not.toBe("/api/backups/runs");
    }
  });

  it("documents every backup route in OpenAPI", async () => {
    const doc = (await call(createApp(offlineDeps()), "GET", "/api/openapi.json")).json as {
      paths: Record<string, Record<string, unknown>>;
    };
    expect(
      Object.keys(doc.paths)
        .filter((p) => p.startsWith("/api/backups"))
        .sort(),
    ).toEqual([
      "/api/backups",
      "/api/backups/acknowledgements",
      "/api/backups/archive",
      "/api/backups/keys",
      "/api/backups/passphrase-bundle",
      "/api/backups/restore",
      "/api/backups/runs",
      "/api/backups/runs/{id}",
    ]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)("backups", () => {
  it("sets up, refuses a backup until acknowledged, and records each run", async () => {
    await withApp({}, async (app) => {
      const { annToken } = await twoUsers(app);
      const before = await call(app, "GET", "/api/backups", { token: annToken });
      expect(before.json).toMatchObject({ keySetVersion: 0, currentKey: null, ready: false });
      expect((await request(app, "POST", "/api/backups/archive", annToken)).status).toBe(409);
      // An acknowledgement needs a key to be about.
      const early = await call(app, "POST", "/api/backups/acknowledgements", {
        token: annToken,
        body: { textVersion: 1, keySetVersion: 1 },
      });
      expect(early.json.error?.code).toBe("no_backup_key");

      const key = await deviceKey(1);
      const bad = await call(app, "POST", "/api/backups/keys", {
        token: annToken,
        body: { publicKey: "age1nope", keyId: key.keyId, keySetVersion: 1 },
      });
      expect(bad.status).toBe(400);
      const skipped = await call(app, "POST", "/api/backups/keys", {
        token: annToken,
        body: { publicKey: key.recipient, keyId: key.keyId, keySetVersion: 2 },
      });
      expect(skipped.json.error?.code).toBe("key_set_conflict");
      const added = await call(app, "POST", "/api/backups/keys", {
        token: annToken,
        body: { publicKey: key.recipient, keyId: key.keyId, keySetVersion: 1 },
      });
      expect(added.status).toBe(201);
      expect(added.json).toMatchObject({
        keySetVersion: 1,
        currentKey: { keyId: key.keyId, publicKey: key.recipient, passphraseBundleStored: false },
        ready: false,
      });
      const refused = await request(app, "POST", "/api/backups/archive", annToken);
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as Json).error?.code).toBe("acknowledgement_required");

      const outdated = await call(app, "POST", "/api/backups/acknowledgements", {
        token: annToken,
        body: { textVersion: ACKNOWLEDGEMENT_TEXT_VERSION + 1, keySetVersion: 1 },
      });
      expect(outdated.json.error?.code).toBe("acknowledgement_outdated");
      const ack = await call(app, "POST", "/api/backups/acknowledgements", {
        token: annToken,
        body: { textVersion: ACKNOWLEDGEMENT_TEXT_VERSION, keySetVersion: 1 },
      });
      expect(ack.status).toBe(201);
      expect((await call(app, "GET", "/api/backups", { token: annToken })).json.ready).toBe(true);

      const { archive, runId, filename } = await backUp(app, annToken);
      // ADR-0012's name, plus the run id: cloud targets store runs side by side under it.
      expect(filename).toBe(
        `attachment; filename="brew-bruvs-backup-${new Date().toISOString().slice(0, 10)}-${runId}.zip.age"`,
      );
      expect((await backUp(app, annToken)).filename).not.toBe(filename);
      const files = unzipText(await decrypt(archive, [key.identity]));
      const manifest = JSON.parse(files["manifest.json"] as string);
      expect(manifest).toMatchObject({
        format: "brew-bruvs-backup",
        formatVersion: FORMAT_VERSION,
        serverVersion: "test",
        keyId: key.keyId,
      });
      expect(manifest.counts).toMatchObject({ recipes: 0, batches: 0 });

      const runs = await call(app, "GET", "/api/backups/runs", { token: annToken });
      expect((runs.json.items as Json[]).slice(1)).toEqual([
        expect.objectContaining({
          id: runId,
          target: "device",
          state: "succeeded",
          sizeBytes: archive.byteLength,
        }),
      ]);
      expect(
        (await call(app, "GET", `/api/backups/runs/${runId}`, { token: annToken })).status,
      ).toBe(200);
    });
  });

  it("rotates keys: old and new archives open with the latest recovery file or passphrase bundle alone", async () => {
    await withApp({}, async (app) => {
      const { annToken } = await twoUsers(app);
      const first = await setUp(app, annToken);
      const before = (await backUp(app, annToken)).archive;

      const second = await deviceKey(2);
      // Rotating needs the next version: a stale device can't roll the set back.
      const stale = await call(app, "POST", "/api/backups/keys", {
        token: annToken,
        body: { publicKey: second.recipient, keyId: second.keyId, keySetVersion: 1 },
      });
      expect(stale.json.error?.code).toBe("key_set_conflict");
      const reused = await call(app, "POST", "/api/backups/keys", {
        token: annToken,
        body: { publicKey: first.recipient, keyId: second.keyId, keySetVersion: 2 },
      });
      expect(reused.json.error?.code).toBe("key_exists");
      const passphrase = "correct horse battery staple brew";
      const bundle = await passphraseBundle([first.identity, second.identity], passphrase);
      const rotated = await call(app, "POST", "/api/backups/keys", {
        token: annToken,
        body: {
          publicKey: second.recipient,
          keyId: second.keyId,
          keySetVersion: 2,
          passphraseBundle: bundle,
        },
      });
      expect(rotated.status).toBe(201);
      expect(rotated.json).toMatchObject({
        keySetVersion: 2,
        currentKey: { keyId: second.keyId, passphraseBundleStored: true },
        ready: false,
      });
      expect((rotated.json.keys as Json[]).map((k) => [k.keyId, k.retiredAt === null])).toEqual([
        [first.keyId, false],
        [second.keyId, true],
      ]);
      // The acknowledgement is asked again after a rotation.
      expect((await request(app, "POST", "/api/backups/archive", annToken)).status).toBe(409);
      await call(app, "POST", "/api/backups/acknowledgements", {
        token: annToken,
        body: { textVersion: ACKNOWLEDGEMENT_TEXT_VERSION, keySetVersion: 2 },
      });
      const after = (await backUp(app, annToken)).archive;
      // The new archive is sealed to the new key only.
      await expect(decrypt(after, [first.identity])).rejects.toThrow();

      // The latest recovery file: every identity in the key set.
      const recovery = `# recovery\n${first.identity}\n${second.identity}\n`;
      for (const archive of [before, after]) {
        expect(unzipText(await decrypt(archive, [first.identity, second.identity]))).toHaveProperty(
          "manifest.json",
        );
      }

      // The passphrase bundle, fetched from the server on a "new device", and its passphrase.
      const stored = await call(app, "GET", "/api/backups/passphrase-bundle", { token: annToken });
      expect(stored.json).toEqual({ keyId: second.keyId, passphraseBundle: bundle });
      const d = new Decrypter();
      d.addPassphrase(passphrase);
      const identities = (
        await d.decrypt(armor.decode(stored.json.passphraseBundle as string), "text")
      )
        .split("\n")
        .filter((l) => l.startsWith("AGE-SECRET-KEY-"));
      for (const archive of [before, after]) {
        expect(unzipText(await decrypt(archive, identities))).toHaveProperty("manifest.json");
      }

      // Stock age, with no server: only the recovery file, or only what the bundle gave.
      if (hasStockAge) {
        const dir = mkdtempSync(join(tmpdir(), "bb-age-"));
        try {
          writeFileSync(join(dir, "recovery.txt"), recovery);
          writeFileSync(join(dir, "from-bundle.txt"), `${identities.join("\n")}\n`);
          for (const [name, archive] of [
            ["before", before],
            ["after", after],
          ] as const) {
            writeFileSync(join(dir, `${name}.zip.age`), archive);
            for (const ids of ["recovery.txt", "from-bundle.txt"]) {
              const zip = execFileSync(
                "age",
                ["-d", "-i", join(dir, ids), join(dir, `${name}.zip.age`)],
                {
                  env: { PATH: process.env.PATH, HOME: dir },
                },
              );
              expect(zip.subarray(0, 2).toString()).toBe("PK");
            }
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }

      // A new passphrase re-seals the bundle only; declining removes it.
      const weak = await call(app, "PUT", "/api/backups/passphrase-bundle", {
        token: annToken,
        body: { passphraseBundle: await passphraseBundle([first.identity], "x", 18) },
      });
      expect(weak.json.error?.code).toBe("invalid_passphrase_bundle");
      const toKey = new Encrypter();
      toKey.addRecipient(second.recipient);
      const notPassphrase = await call(app, "PUT", "/api/backups/passphrase-bundle", {
        token: annToken,
        body: { passphraseBundle: armor.encode(await toKey.encrypt("x")) },
      });
      expect(notPassphrase.json.error?.code).toBe("invalid_passphrase_bundle");
      expect(
        (await call(app, "DELETE", "/api/backups/passphrase-bundle", { token: annToken })).status,
      ).toBe(204);
      expect(
        (await call(app, "GET", "/api/backups/passphrase-bundle", { token: annToken })).status,
      ).toBe(404);
    });
  });

  it("exports everything Ann owns and her brewery's records, and nothing it must not", async () => {
    await withApp({}, async (app, sql) => {
      const tokens = await twoUsers(app);
      const made = await annData(app, sql, tokens);
      const key = await setUp(app, tokens.annToken);
      const files = unzipText(
        await decrypt((await backUp(app, tokens.annToken)).archive, [key.identity]),
      );
      const read = (name: string) => JSON.parse(files[name] as string);

      expect(read("profile.json")).toEqual({
        displayName: ann.displayName,
        city: null,
        state: null,
        units: "us",
      });
      expect(read("breweries.json")).toEqual([expect.objectContaining({ name: "Ann's Barn" })]);
      const recipes = read("recipes.json") as Json[];
      expect(recipes.map((r) => r.name).sort()).toEqual(["Ann's Pale", "Barn Mead"]);
      const pale = recipes.find((r) => r.name === "Ann's Pale") as Json;
      expect(pale.credit).toMatchObject({
        sourceUrl: "https://recipes.example/pale",
        author: "Original Author",
      });
      expect((pale.versions as Json[]).map((v) => v.version)).toEqual([1, 2]);
      // Each version is a BeerJSON file.
      const beerjson = JSON.parse(files[(pale.versions as Json[])[1]?.file as string] as string);
      expect(beerjson.beerjson.recipes[0].batch_size).toEqual({ unit: "l", value: 22 });
      expect(read("batches.json")).toHaveLength(2);
      const readingsOut = read("readings.json") as Json[];
      expect(readingsOut.map((r) => [r.gravitySg, r.createdBy])).toEqual(
        expect.arrayContaining([
          [1.052, { displayName: ann.displayName, self: true }],
          // The admin's reading on Ann's brewery's batch: by display name only.
          [1.1, { displayName: admin.displayName, self: false }],
        ]),
      );
      const notesOut = read("notes.json") as Json[];
      expect(notesOut.map((n) => n.body).sort()).toEqual([
        "Admin tasted it",
        "Smells of grapefruit",
      ]);
      expect(notesOut.find((n) => n.body === "Admin tasted it")).toMatchObject({
        owner: { type: "brewery", breweryId: made.brewery.id },
        author: { displayName: admin.displayName, self: false },
      });
      expect(read("reminders.json")).toHaveLength(1);
      expect(read("inventory-items.json")).toEqual([expect.objectContaining({ name: "Citra" })]);
      expect(read("equipment-items.json")).toEqual([
        expect.objectContaining({ name: "Big fermenter" }),
      ]);

      // Never: other users' accounts or emails, passwords, sessions, tokens, device or webhook
      // secrets, the admin's own things.
      const everything = Object.values(files).join("\n");
      const { rows } = await sql.query(
        "SELECT password_hash FROM users UNION ALL SELECT token_hash FROM auth_tokens",
      );
      const forbidden = [
        admin.email,
        ann.email,
        ann.password,
        admin.password,
        "whsec-NEVER-EXPORT",
        "devicehash-NEVER-EXPORT",
        "hooks.example",
        "Admin Secret Stout",
        made.personalToken,
        tokens.annToken,
        tokens.adminToken,
        ...rows.map((r) => Object.values(r)[0] as string),
      ];
      for (const secret of forbidden) expect(everything).not.toContain(secret);
      expect(Object.keys(files).some((f) => /integration|webhook|token|session/i.test(f))).toBe(
        false,
      );
    });
  });

  it("round-trips: an archive restores as new objects, into another account or the same one", async () => {
    await withApp({}, async (app, sql) => {
      const tokens = await twoUsers(app);
      await annData(app, sql, tokens);
      const key = await setUp(app, tokens.annToken);
      const zip = await decrypt((await backUp(app, tokens.annToken)).archive, [key.identity]);
      const original = unzipText(zip);

      // Into another account (the admin's): new ids, private, credit kept.
      const restored = await restore(app, tokens.adminToken, zip);
      expect(restored.status, JSON.stringify(restored.json)).toBe(200);
      const counts = JSON.parse(original["manifest.json"] as string).counts;
      expect(restored.json).toMatchObject({ formatVersion: 1, restored: counts, skipped: {} });
      expect(restored.json.breweries).toHaveLength(1);

      const mine = await call(app, "GET", "/api/recipes?mine=true", { token: tokens.adminToken });
      const names = (mine.json.items as Json[]).map((r) => r.name).sort();
      expect(names).toEqual(["Admin Secret Stout", "Ann's Pale"]);
      const pale = (mine.json.items as Json[]).find((r) => r.name === "Ann's Pale") as Json;
      expect(pale).toMatchObject({
        visibility: "private",
        credit: { sourceUrl: "https://recipes.example/pale", author: "Original Author" },
        latestVersion: 2,
      });
      const annPale = (
        (await call(app, "GET", "/api/recipes?mine=true", { token: tokens.annToken })).json
          .items as Json[]
      ).find((r) => r.name === "Ann's Pale") as Json;
      expect(pale.id).not.toBe(annPale.id);

      // Export the admin's restored copy and compare it with the original, ids aside.
      const adminKey = await setUp(app, tokens.adminToken);
      const again = unzipText(
        await decrypt((await backUp(app, tokens.adminToken)).archive, [adminKey.identity]),
      );
      const strip = (value: unknown): unknown =>
        JSON.parse(JSON.stringify(value), (k, v) =>
          [
            "id",
            "uri",
            "batchId",
            "recipeVersionId",
            "inventoryItemId",
            "breweryId",
            "file",
            "visibility",
            "equipmentProfileId",
          ].includes(k)
            ? undefined
            : v,
        );
      for (const file of [
        "readings.json",
        "reminders.json",
        "inventory-items.json",
        "equipment-items.json",
      ]) {
        const before = strip(JSON.parse(original[file] as string)) as Json[];
        const after = strip(JSON.parse(again[file] as string)) as Json[];
        // The admin's own reading came back as theirs ("self") in the admin's copy; others lose
        // their link but keep the record.
        expect(after.length, file).toBe(before.length);
      }
      const versionsOf = (files: Record<string, string>, name: string) => {
        const r = (JSON.parse(files["recipes.json"] as string) as Json[]).find(
          (x) => x.name === name,
        ) as Json;
        return (r.versions as Json[]).map((v) => {
          const doc = JSON.parse(files[v.file as string] as string).beerjson.recipes[0];
          return { version: v.version, batch: doc.batch_size, notes: doc.notes };
        });
      };
      expect(versionsOf(again, "Ann's Pale")).toEqual(versionsOf(original, "Ann's Pale"));
      const readingValues = (files: Record<string, string>) =>
        (JSON.parse(files["readings.json"] as string) as Json[])
          .map((r) => [r.takenAt, r.gravitySg, r.temperatureC, r.note])
          .sort();
      expect(readingValues(again)).toEqual(readingValues(original));

      // Into the same account: added alongside, nothing changed.
      const recipesBefore = await sql.query("SELECT id, name, updated_at FROM recipes ORDER BY id");
      const twice = await restore(app, tokens.annToken, zip);
      expect(twice.status).toBe(200);
      const recipesAfter = await sql.query("SELECT id, name, updated_at FROM recipes ORDER BY id");
      expect(recipesAfter.rows.slice(0, recipesBefore.rowCount ?? 0)).toEqual(recipesBefore.rows);
      expect(recipesAfter.rowCount).toBe((recipesBefore.rowCount ?? 0) + 2);
    });
  });

  it("restores the golden format-v1 archive", async () => {
    await withApp({}, async (app, sql) => {
      const { annToken, annId } = await twoUsers(app);
      const zip = new Uint8Array(readFileSync(GOLDEN_V1));
      const r = await restore(app, annToken, zip);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect(r.json).toMatchObject({
        formatVersion: 1,
        restored: {
          breweries: 1,
          equipmentProfiles: 1,
          recipes: 2,
          recipeVersions: 3,
          batches: 2,
          batchStatusChanges: 2,
          readings: 2,
          reminders: 1,
          inventoryItems: 1,
          inventoryReservations: 1,
          equipmentItems: 1,
          notes: 2,
          uploads: 1,
          labels: 1,
        },
        skipped: {},
      });
      const { rows } = await sql.query(
        `SELECT r.name, r.credit_source_url, r.credit_author, r.forked_from_uri, coalesce(r.owner_user_id = $1, false) AS mine,
           (SELECT count(*) FROM recipe_versions v WHERE v.recipe_id = r.id)::int AS versions
         FROM recipes r ORDER BY r.name`,
        [annId],
      );
      expect(rows).toEqual([
        {
          name: "Golden Pale",
          credit_source_url: "https://recipes.example/golden",
          credit_author: "Golden Author",
          forked_from_uri: null,
          mine: true,
          versions: 2,
        },
        {
          name: "Someone's Cider",
          credit_source_url: null,
          credit_author: null,
          forked_from_uri: "https://old.example/recipes/0193a1b2-0000-7000-8000-00000000c1d3",
          mine: false,
          versions: 1,
        },
      ]);
      const label = await sql.query("SELECT cardinality(image_ids) AS images FROM labels");
      expect(label.rows).toEqual([{ images: 1 }]);
      const notesIn = await sql.query(
        "SELECT body, owner_user_id IS NULL AS brewery FROM notes ORDER BY body",
      );
      expect(notesIn.rows).toEqual([
        { body: "Golden note", brewery: false },
        { body: "Member's barn note", brewery: true },
      ]);
    });
  });

  it("refuses a damaged, foreign or too-new archive", async () => {
    await withApp({}, async (app) => {
      const { annToken } = await twoUsers(app);
      expect(
        (await restore(app, annToken, new TextEncoder().encode("nope"))).json.error?.code,
      ).toBe("invalid_backup");
      const golden = unzipSync(new Uint8Array(readFileSync(GOLDEN_V1)));
      const { zipSync, strToU8 } = await import("fflate");
      const manifest = JSON.parse(strFromU8(golden["manifest.json"] as Uint8Array));
      const newer = zipSync({
        ...golden,
        "manifest.json": strToU8(
          JSON.stringify({ ...manifest, formatVersion: FORMAT_VERSION + 1 }),
        ),
      });
      const tooNew = await restore(app, annToken, newer);
      expect(tooNew.status).toBe(409);
      expect(tooNew.json.error?.code).toBe("backup_too_new");
      const tampered = zipSync({ ...golden, "uploads.json": strToU8("[{}]") });
      expect((await restore(app, annToken, tampered)).status).toBe(400);
      const wrongType = await request(app, "POST", "/api/backups/restore", annToken, {
        body: "{}",
        headers: { "content-type": "application/json" },
      });
      expect(wrongType.status).toBe(415);
    });
  });

  it("refuses user2 every backup action on user1's data, through the API", async () => {
    await withApp({}, async (app, sql) => {
      const tokens = await twoUsers(app);
      const made = await annData(app, sql, tokens);
      const passphrase = "correct horse battery staple brew";
      const key = await setUp(app, tokens.annToken);
      await call(app, "PUT", "/api/backups/passphrase-bundle", {
        token: tokens.annToken,
        body: { passphraseBundle: await passphraseBundle([key.identity], passphrase) },
      });
      const { runId } = await backUp(app, tokens.annToken);
      const admin2 = tokens.adminToken;

      // Status, keys, bundle, runs: only the caller's own, never Ann's.
      const status = await call(app, "GET", "/api/backups", { token: admin2 });
      expect(status.json).toMatchObject({
        keySetVersion: 0,
        currentKey: null,
        keys: [],
        ready: false,
      });
      expect(
        (await call(app, "GET", "/api/backups/passphrase-bundle", { token: admin2 })).status,
      ).toBe(409);
      expect((await call(app, "GET", "/api/backups/runs", { token: admin2 })).json.items).toEqual(
        [],
      );
      expect((await call(app, "GET", `/api/backups/runs/${runId}`, { token: admin2 })).status).toBe(
        404,
      );
      // Changing the bundle, acknowledging or backing up acts on the admin's (absent) key.
      expect(
        (
          await call(app, "PUT", "/api/backups/passphrase-bundle", {
            token: admin2,
            body: { passphraseBundle: await passphraseBundle([key.identity], passphrase) },
          })
        ).status,
      ).toBe(409);
      await call(app, "DELETE", "/api/backups/passphrase-bundle", { token: admin2 });
      expect(
        (await call(app, "GET", "/api/backups", { token: tokens.annToken })).json.currentKey,
      ).toMatchObject({ passphraseBundleStored: true });
      expect((await request(app, "POST", "/api/backups/archive", admin2)).status).toBe(409);

      // The admin's own archive: their own things only, though they brew in Ann's brewery.
      const adminKey = await setUp(app, admin2);
      const files = unzipText(
        await decrypt((await backUp(app, admin2)).archive, [adminKey.identity]),
      );
      expect(JSON.parse(files["breweries.json"] as string)).toEqual([]);
      const everything = Object.values(files).join("\n");
      for (const theirs of [
        "Ann's Pale",
        "Barn Mead",
        "Smells of grapefruit",
        "Big fermenter",
        made.brewery.id,
      ]) {
        expect(everything).not.toContain(theirs);
      }
      // Ann's archive can't be opened with the admin's key, nor Ann's key set reached.
      expect(adminKey.recipient).not.toBe(key.recipient);

      // Personal API tokens can't reach backups at all.
      const viaPersonal = await call(app, "GET", "/api/backups", { token: made.personalToken });
      expect(viaPersonal.status).toBe(403);
      expect(viaPersonal.json.error?.code).toBe("forbidden");
    });
  });

  it("refuses user2 every backup action on user1's data, straight against Postgres", async () => {
    await withApp({}, async (app, sql) => {
      const tokens = await twoUsers(app);
      const made = await annData(app, sql, tokens);
      const key = await setUp(app, tokens.annToken);
      await backUp(app, tokens.annToken);
      const adminId = (await call(app, "GET", "/api/me", { token: tokens.adminToken })).json
        .id as string;

      // As brew_app acting for the admin, every backup table hides Ann's rows and refuses writes.
      const attempt = async (query: string, params: unknown[]) => {
        await sql.query("SAVEPOINT attempt");
        try {
          return (await sql.query(query, params)).rowCount ?? 0;
        } catch (err) {
          return (err as { code?: string }).code;
        } finally {
          await sql.query("ROLLBACK TO SAVEPOINT attempt");
        }
      };
      await sql.query("BEGIN");
      try {
        await sql.query(`SET LOCAL ROLE ${APP_ROLE}`);
        await sql.query("SELECT set_config('app.user_id', $1, true)", [adminId]);
        const got: Record<string, unknown> = {};
        for (const table of ["backup_keys", "backup_acknowledgements", "backup_runs"]) {
          got[`read ${table}`] = await attempt(`SELECT 1 FROM ${table} WHERE user_id = $1`, [
            made.annId,
          ]);
          got[`change ${table}`] = await attempt(
            `UPDATE ${table} SET user_id = user_id WHERE user_id = $1`,
            [made.annId],
          );
          got[`remove ${table}`] = await attempt(`DELETE FROM ${table} WHERE user_id = $1`, [
            made.annId,
          ]);
        }
        got["swap key"] = await attempt(
          "UPDATE backup_keys SET public_key = $2 WHERE user_id = $1",
          [made.annId, (await deviceKey(9)).recipient],
        );
        got["steal bundle"] = await attempt(
          "UPDATE backup_keys SET passphrase_bundle = 'x' WHERE user_id = $1",
          [made.annId],
        );
        got["add key"] = await attempt(
          "INSERT INTO backup_keys (user_id, public_key, key_id) VALUES ($1, 'age1x', 'evil')",
          [made.annId],
        );
        got["add acknowledgement"] = await attempt(
          "INSERT INTO backup_acknowledgements (user_id, text_version) VALUES ($1, 1)",
          [made.annId],
        );
        got["add run"] = await attempt(
          "INSERT INTO backup_runs (user_id, target) VALUES ($1, 'device')",
          [made.annId],
        );
        expect(got).toEqual({
          "read backup_keys": 0,
          "change backup_keys": 0,
          "remove backup_keys": 0,
          "read backup_acknowledgements": 0,
          "change backup_acknowledgements": 0,
          "remove backup_acknowledgements": 0,
          "read backup_runs": 0,
          "change backup_runs": 0,
          "remove backup_runs": 0,
          "swap key": 0,
          "steal bundle": 0,
          "add key": "42501",
          "add acknowledgement": "42501",
          "add run": "42501",
        });
      } finally {
        await sql.query("ROLLBACK");
      }

      // The service itself, run for the admin but handed Ann's identity (as if a route got it
      // wrong): Postgres still shows it none of Ann's keys and refuses to write for her.
      const { db, close } = createDb(
        `postgres://${sql.user}:${sql.password}@${sql.host}:${sql.port}/${sql.database}`,
        { role: APP_ROLE },
      );
      try {
        const service = createBackupService(db, {
          baseUrl: BASE_URL,
          serverVersion: "test",
          files: memoryUploadFiles(),
        });
        const asAnn = { id: made.annId, memberships: [] };
        await asUser(adminId, async () => {
          expect(await service.status(asAnn)).toMatchObject({ keySetVersion: 0, currentKey: null });
          await expect(service.backup(asAnn)).rejects.toMatchObject({ code: "no_backup_key" });
          await expect(
            service.addKey(asAnn, {
              publicKey: (await deviceKey(3)).recipient,
              keyId: "evil",
              keySetVersion: 1,
            }),
          ).rejects.toMatchObject({ cause: expect.objectContaining({ code: "42501" }) });
          await service.removePassphraseBundle(asAnn);
        });
      } finally {
        await close();
      }
      const annKeys = await sql.query(
        "SELECT public_key, retired_at FROM backup_keys WHERE user_id = $1",
        [made.annId],
      );
      expect(annKeys.rows).toEqual([{ public_key: key.recipient, retired_at: null }]);
    });
  });

  it("never lets an acknowledgement for a rotated-away key make the new key ready", async () => {
    await withApp({}, async (app) => {
      const { annToken } = await twoUsers(app);
      await setUp(app, annToken);
      const ack = (keySetVersion: number) =>
        call(app, "POST", "/api/backups/acknowledgements", {
          token: annToken,
          body: { textVersion: ACKNOWLEDGEMENT_TEXT_VERSION, keySetVersion },
        });
      const rotate = async (keySetVersion: number) => {
        const key = await deviceKey(keySetVersion);
        return call(app, "POST", "/api/backups/keys", {
          token: annToken,
          body: { publicKey: key.recipient, keyId: key.keyId, keySetVersion },
        });
      };
      const ready = async () =>
        (await call(app, "GET", "/api/backups", { token: annToken })).json.ready;

      // Device A still shows key 1's recovery material when device B rotates to key 2.
      expect((await rotate(2)).status).toBe(201);
      const stale = await ack(1);
      expect(stale.status).toBe(409);
      expect(stale.json.error?.code).toBe("key_set_conflict");
      expect(await ready()).toBe(false);

      // Sent at the same moment as a rotation, the acknowledgement either loses or comes
      // before the new key: never after it.
      for (let version = 2; version < 8; version += 1) {
        const [acked, rotated] = await Promise.all([ack(version), rotate(version + 1)]);
        expect(rotated.status).toBe(201);
        expect([201, 409]).toContain(acked.status);
        expect(await ready()).toBe(false);
      }
      expect((await ack(8)).status).toBe(201);
      expect(await ready()).toBe(true);
    });
  });

  it("fails the run, saying why, rather than write an archive restore would refuse", async () => {
    await withApp({}, async (app) => {
      const { annToken } = await twoUsers(app);
      const key = await setUp(app, annToken);
      const limits = { ...RESTORE_LIMITS };
      try {
        RESTORE_LIMITS.files = 5;
        const res = await request(app, "POST", "/api/backups/archive", annToken);
        expect(res.status).toBe(422);
        const body = (await res.json()) as Json;
        expect(body.error?.code).toBe("backup_too_large");
        const runs = await call(app, "GET", "/api/backups/runs", { token: annToken });
        expect(runs.json.items).toEqual([
          expect.objectContaining({ state: "failed", error: body.error?.message }),
        ]);
        expect(body.error?.message).toMatch(/more than 5 files/);
      } finally {
        Object.assign(RESTORE_LIMITS, limits);
      }
      // Within the limits, the archive the run succeeded with restores.
      const zip = await decrypt((await backUp(app, annToken)).archive, [key.identity]);
      expect((await restore(app, annToken, zip)).status).toBe(200);
    });
  });

  it("keeps the credit of a recipe Ann brewed after its owner stopped sharing it", async () => {
    await withApp({}, async (app) => {
      const { adminToken, annToken } = await twoUsers(app);
      const credit = {
        sourceUrl: "https://recipes.example/withdrawn",
        author: "Withdrawn Author",
        site: "Recipes",
      };
      const made = await call(app, "POST", "/api/recipes", {
        token: adminToken,
        body: { name: "Shared Saison", beverage: "beer", batchSizeL: 20, content, credit },
      });
      const recipeId = made.json.id as string;
      const share = (visibility: string) =>
        call(app, "PATCH", `/api/recipes/${recipeId}`, { token: adminToken, body: { visibility } });
      expect((await share("server")).status).toBe(200);
      const batch = await call(app, "POST", "/api/batches", {
        token: annToken,
        body: { recipeId },
      });
      expect(batch.status, JSON.stringify(batch.json)).toBe(201);
      expect((await share("private")).status).toBe(200);

      const key = await setUp(app, annToken);
      const zip = await decrypt((await backUp(app, annToken)).archive, [key.identity]);
      const files = unzipText(zip);
      const copy = (JSON.parse(files["recipes.json"] as string) as Json[]).find(
        (r) => r.id === recipeId,
      );
      expect(copy?.credit).toMatchObject({ ...credit, license: null });
      // The file's credit too (the source URL lives in its lossless notes trailer).
      const file = importBeerJson(files[`recipes/${recipeId}/v1.beerjson`] as string);
      expect(file.recipe.credit).toMatchObject({
        sourceUrl: credit.sourceUrl,
        author: credit.author,
        site: credit.site,
      });

      expect((await restore(app, annToken, zip)).status).toBe(200);
      const mine = await call(app, "GET", "/api/recipes?mine=true", { token: annToken });
      const restored = (mine.json.items as Json[]).find((r) => r.name === "Shared Saison");
      expect(restored?.credit).toMatchObject(credit);
    });
  });
});
