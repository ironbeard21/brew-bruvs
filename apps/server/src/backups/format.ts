// SPDX-License-Identifier: AGPL-3.0-or-later
// The per-user backup archive (ADR-0012): a zip of JSON files in SI units, recipes as BeerJSON and
// uploaded images as files, encrypted with age to the user's public key. Format versions are
// permanent: a new object type or field means a new version here, and restore keeps reading every
// earlier one (see `upgrade`).
import { armor, Encrypter } from "age-encryption";
import { strFromU8, strToU8, Unzip, UnzipInflate, zipSync } from "fflate";
import { z } from "zod";
import { ApiError } from "../errors.ts";

export const FORMAT = "brew-bruvs-backup";
export const FORMAT_VERSION = 1;
/** Wording version of ADR-0012's acknowledgement that this server shows. */
export const ACKNOWLEDGEMENT_TEXT_VERSION = 1;
/** ADR-0012: the passphrase bundle's scrypt work factor is above age's default (18). */
export const MIN_BUNDLE_SCRYPT_LOG_N = 19;
const MAX_BUNDLE_SCRYPT_LOG_N = 22;
export const MAX_BUNDLE_BYTES = 64 * 1024;

/**
 * Limits for an uploaded (decrypted) zip, checked before anything is inflated. The writer keeps to
 * the same limits, so every archive a run reports as succeeded can be restored.
 */
export const RESTORE_LIMITS = {
  zipBytes: 256 * 1024 * 1024,
  inflatedBytes: 512 * 1024 * 1024,
  files: 20_000,
};

// ── Format v1 ─────────────────────────────────────────────────────────

const Id = z.string().min(1).max(100);
const Time = z.iso.datetime({ offset: true });
const Num = z.number().finite();
const Visibility = z.enum(["private", "unlisted", "server", "public"]);
const Beverage = z.enum(["beer", "mead", "wine", "cider"]);
/** The owner in the source server: the user who made the backup, or one of their breweries. */
const Owner = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user") }),
  z.object({ type: z.literal("brewery"), breweryId: Id }),
]);
/** Who wrote a record, by display name only; `self` is the user who made the backup. */
const Author = z.object({ displayName: z.string(), self: z.boolean() }).nullable();

const shareable = {
  id: Id,
  uri: z.string(),
  owner: Owner,
  visibility: Visibility,
  createdAt: Time,
  updatedAt: Time,
};
const equipment = {
  batchSizeL: Num.nullable(),
  boilSizeL: Num.nullable(),
  kettleVolumeL: Num.nullable(),
  kettleLossL: Num.nullable(),
  boilRateLPerHr: Num.nullable(),
  mashTunVolumeL: Num.nullable(),
  grainAbsorptionLPerKg: Num.nullable(),
};

export const V1 = {
  manifest: z.object({
    format: z.literal(FORMAT),
    formatVersion: z.number().int().positive(),
    serverVersion: z.string(),
    createdAt: Time,
    keyId: z.string(),
    counts: z.record(z.string(), z.number().int().nonnegative()),
  }),
  profile: z.object({
    displayName: z.string(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    units: z.enum(["us", "metric"]),
  }),
  breweries: z.array(
    z.object({
      id: Id,
      uri: z.string(),
      name: z.string(),
      description: z.string().nullable(),
      city: z.string().nullable(),
      state: z.string().nullable(),
      createdAt: Time,
    }),
  ),
  equipmentProfiles: z.array(
    z.object({
      ...shareable,
      catalogId: z.string().nullable(),
      name: z.string(),
      ...equipment,
      efficiencyPct: Num.nullable(),
      fermenterLossL: Num.nullable(),
    }),
  ),
  recipes: z.array(
    z.object({
      ...shareable,
      name: z.string(),
      beverage: Beverage,
      credit: z.object({
        sourceUrl: z.string().nullable(),
        site: z.string().nullable(),
        author: z.string().nullable(),
        importedAt: Time.nullable(),
        license: z.string().nullable(),
      }),
      forkedFromUri: z.string().nullable(),
      forkedFromRecipeId: Id.nullable(),
      publicSharingBlocked: z.boolean(),
      cloudAiAllowed: z.boolean(),
      versions: z.array(
        z.object({
          id: Id,
          version: z.number().int().positive(),
          styleId: z.string().nullable(),
          equipmentProfileId: Id.nullable(),
          createdBy: Author,
          createdAt: Time,
          // The version itself: a BeerJSON file in the archive.
          file: z.string(),
        }),
      ),
    }),
  ),
  batches: z.array(
    z.object({
      ...shareable,
      recipeVersionId: Id,
      name: z.string(),
      beverage: Beverage,
      status: z.string(),
      equipmentProfileId: Id.nullable(),
      batchSizeL: Num.nullable(),
      brewedAt: Time.nullable(),
      completedAt: Time.nullable(),
      cloudAiAllowed: z.boolean(),
    }),
  ),
  batchStatusChanges: z.array(
    z.object({
      id: Id,
      batchId: Id,
      status: z.string(),
      changedAt: Time,
      changedBy: Author,
    }),
  ),
  readings: z.array(
    z.object({
      id: Id,
      batchId: Id,
      takenAt: Time,
      gravitySg: Num.nullable(),
      temperatureC: Num.nullable(),
      ph: Num.nullable(),
      brix: Num.nullable(),
      titratableAcidityGPerL: Num.nullable(),
      freeSo2MgPerL: Num.nullable(),
      source: z.enum(["manual", "device"]),
      note: z.string().nullable(),
      createdBy: Author,
      createdAt: Time,
    }),
  ),
  reminders: z.array(
    z.object({
      id: Id,
      batchId: Id,
      kind: z.enum(["nutrient", "rack", "sulfite", "taste", "ready", "custom"]),
      dueAt: Time,
      note: z.string().nullable(),
      doneAt: Time.nullable(),
      createdBy: Author,
      createdAt: Time,
    }),
  ),
  inventoryItems: z.array(
    z.object({
      ...shareable,
      catalogId: z.string().nullable(),
      name: z.string(),
      quantity: Num,
      quantityUnit: z.enum(["kg", "l", "each"]),
      lot: z.string().nullable(),
      location: z.string().nullable(),
      alphaAcidPct: Num.nullable(),
      purchasedOn: z.iso.date().nullable(),
      bestBefore: z.iso.date().nullable(),
      lowStockThreshold: Num.nullable(),
      tradeable: z.boolean(),
      tradeableQuantity: Num.nullable(),
      notes: z.string().nullable(),
    }),
  ),
  inventoryReservations: z.array(
    z.object({
      id: Id,
      batchId: Id,
      inventoryItemId: Id,
      quantity: Num,
      state: z.enum(["reserved", "used", "released"]),
      createdAt: Time,
      updatedAt: Time,
    }),
  ),
  equipmentItems: z.array(
    z.object({
      ...shareable,
      catalogId: z.string().nullable(),
      name: z.string(),
      type: z.string().nullable(),
      condition: z.enum(["new", "good", "worn", "needs_repair", "retired"]).nullable(),
      heldBy: Author,
      ...equipment,
      notes: z.string().nullable(),
    }),
  ),
  notes: z.array(
    z.object({
      ...shareable,
      author: Author,
      subject: z
        .object({
          type: z.enum([
            "recipe",
            "batch",
            "inventory_item",
            "equipment_item",
            "equipment_profile",
          ]),
          id: Id,
        })
        .nullable(),
      visibleToSubjectReaders: z.boolean(),
      kind: z.enum(["general", "tasting"]),
      body: z.string(),
      scores: z.object({
        aroma: z.number().int().nullable(),
        appearance: z.number().int().nullable(),
        flavor: z.number().int().nullable(),
        mouthfeel: z.number().int().nullable(),
        overall: z.number().int().nullable(),
      }),
    }),
  ),
  uploads: z.array(
    z.object({
      id: Id,
      owner: Owner,
      contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
      sizeBytes: z.number().int().positive(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      createdAt: Time,
      file: z.string(),
    }),
  ),
  labels: z.array(
    z.object({
      ...shareable,
      subject: z.object({ type: z.enum(["batch", "recipe"]), id: Id }),
      beverage: Beverage,
      template: z.string(),
      size: z.string(),
      fields: z.record(z.string(), z.unknown()),
      imageIds: z.array(Id),
    }),
  ),
};

/** The JSON file each part is stored in, per format version. */
const FILES_V1 = {
  manifest: "manifest.json",
  profile: "profile.json",
  breweries: "breweries.json",
  equipmentProfiles: "equipment-profiles.json",
  recipes: "recipes.json",
  batches: "batches.json",
  batchStatusChanges: "batch-status-changes.json",
  readings: "readings.json",
  reminders: "reminders.json",
  inventoryItems: "inventory-items.json",
  inventoryReservations: "inventory-reservations.json",
  equipmentItems: "equipment-items.json",
  notes: "notes.json",
  uploads: "uploads.json",
  labels: "labels.json",
} as const satisfies Record<keyof typeof V1, string>;

type Parts = { [K in keyof typeof V1]: z.infer<(typeof V1)[K]> };
export type Manifest = Parts["manifest"];
/** Everything in an archive of the current version, apart from the manifest. */
export type BackupData = Omit<Parts, "manifest">;
/** Recipe BeerJSON and image bytes, by path inside the zip. */
export type BackupFiles = Map<string, Uint8Array>;

export function recipeFilePath(recipeId: string, version: number) {
  return `recipes/${recipeId}/v${version}.beerjson`;
}

export function uploadFilePath(uploadId: string, contentType: string) {
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[contentType];
  return `uploads/${uploadId}.${ext ?? "bin"}`;
}

export function countsOf(data: BackupData): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) counts[key] = value.length;
  }
  counts.recipeVersions = data.recipes.reduce((n, r) => n + r.versions.length, 0);
  return counts;
}

// ── Writing ───────────────────────────────────────────────────────────

export function writeZip(manifest: Manifest, data: BackupData, files: BackupFiles): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  const json = (value: unknown) => strToU8(`${JSON.stringify(value, null, 2)}\n`);
  entries[FILES_V1.manifest] = json(manifest);
  for (const [key, name] of Object.entries(FILES_V1)) {
    if (key !== "manifest") entries[name] = json(data[key as keyof BackupData]);
  }
  for (const [path, bytes] of files) entries[path] = bytes;
  const tooLarge = (what: string) => {
    throw new ApiError(
      422,
      "backup_too_large",
      `This backup would have ${what}, more than a restore accepts`,
    );
  };
  const names = Object.keys(entries);
  if (names.length > RESTORE_LIMITS.files) tooLarge(`more than ${RESTORE_LIMITS.files} files`);
  const inflated = names.reduce((n, name) => n + (entries[name] as Uint8Array).byteLength, 0);
  if (inflated > RESTORE_LIMITS.inflatedBytes) {
    tooLarge(`more than ${mib(RESTORE_LIMITS.inflatedBytes)} of data`);
  }
  const zip = zipSync(entries, { level: 6 });
  if (zip.byteLength > RESTORE_LIMITS.zipBytes) {
    tooLarge(`more than ${mib(RESTORE_LIMITS.zipBytes)} zipped`);
  }
  return zip;
}

const mib = (bytes: number) => `${Math.floor(bytes / (1024 * 1024))} MiB`;

/** Encrypts to one age X25519 recipient, as stock `age -r` would. */
export async function encryptTo(publicKey: string, plaintext: Uint8Array): Promise<Uint8Array> {
  const e = new Encrypter();
  e.addRecipient(publicKey);
  return e.encrypt(plaintext);
}

// ── Reading ───────────────────────────────────────────────────────────

const invalid = (message: string): never => {
  throw new ApiError(400, "invalid_backup", message);
};

/**
 * Unzips, counting the bytes actually inflated: declared sizes can lie, so a zip bomb is stopped
 * as soon as it passes the limits.
 */
function unzip(zip: Uint8Array): Map<string, Uint8Array> {
  if (zip.byteLength > RESTORE_LIMITS.zipBytes) invalid("The backup is too large");
  const out = new Map<string, Uint8Array>();
  let count = 0;
  let inflated = 0;
  let failure: ApiError | undefined;
  const fail = (message: string) => {
    failure ??= new ApiError(400, "invalid_backup", message);
  };
  const reader = new Unzip((file) => {
    if (failure) return;
    count += 1;
    if (count > RESTORE_LIMITS.files) return fail("The backup has too many files");
    if (file.name.endsWith("/")) return;
    const chunks: Uint8Array[] = [];
    file.ondata = (err, chunk, final) => {
      if (failure) return;
      if (err) return fail("The backup's zip is damaged");
      inflated += chunk.byteLength;
      if (inflated > RESTORE_LIMITS.inflatedBytes) {
        file.terminate();
        return fail("The backup is too large");
      }
      chunks.push(chunk);
      if (final) out.set(file.name, concat(chunks));
    };
    file.start();
  });
  reader.register(UnzipInflate);
  try {
    reader.push(zip, true);
  } catch {
    fail("This isn't a zip file. Decrypt the .zip.age backup first");
  }
  if (failure) throw failure;
  if (out.size === 0) invalid("This isn't a zip file. Decrypt the .zip.age backup first");
  return out;
}

function concat(chunks: Uint8Array[]) {
  if (chunks.length === 1) return chunks[0] as Uint8Array;
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return all;
}

function readJson<T extends z.ZodType>(entries: Map<string, Uint8Array>, name: string, schema: T) {
  const bytes = entries.get(name);
  if (!bytes) return invalid(`The backup has no ${name}`);
  let value: unknown;
  try {
    value = JSON.parse(strFromU8(bytes));
  } catch {
    return invalid(`${name} isn't valid JSON`);
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    return invalid(`${name}: ${issue?.path.join(".") || "(root)"}: ${issue?.message}`);
  }
  return result.data as z.infer<T>;
}

/**
 * Reads a decrypted archive of any format version this server knows and brings it up to the
 * current one.
 */
export function readZip(zip: Uint8Array): {
  manifest: Manifest;
  data: BackupData;
  files: BackupFiles;
} {
  const entries = unzip(zip);
  const manifest = readJson(entries, FILES_V1.manifest, V1.manifest);
  if (manifest.formatVersion > FORMAT_VERSION) {
    throw new ApiError(
      409,
      "backup_too_new",
      `This backup is format ${manifest.formatVersion}; this server reads up to ${FORMAT_VERSION}. Update the server first`,
    );
  }
  return upgrade(manifest, entries);
}

/**
 * One reader per format version, each returning the current shape. Version 1 is the current
 * one; a version 2 adds its reader here and turns v1 data into v2.
 */
function upgrade(manifest: Manifest, entries: Map<string, Uint8Array>) {
  const data = {} as BackupData;
  for (const [key, name] of Object.entries(FILES_V1)) {
    if (key === "manifest") continue;
    const k = key as keyof BackupData;
    (data as Record<string, unknown>)[k] = readJson(entries, name, V1[k]);
  }
  const files: BackupFiles = new Map();
  for (const [name, bytes] of entries) {
    if (name.startsWith("recipes/") || name.startsWith("uploads/")) files.set(name, bytes);
  }
  return { manifest, data, files };
}

// ── Keys and passphrase bundles ───────────────────────────────────────

/** An age X25519 recipient: "age1" and 58 bech32 characters. */
export const AGE_RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;

/**
 * Checks a passphrase bundle without opening it: an armored age file whose only recipient is a
 * passphrase (scrypt) with at least ADR-0012's work factor. The server can't check the
 * passphrase itself; the app does that before sealing.
 */
export function checkPassphraseBundle(bundle: string) {
  const bad = (why: string) =>
    new ApiError(400, "invalid_passphrase_bundle", `The passphrase bundle ${why}`);
  if (bundle.length > MAX_BUNDLE_BYTES) throw bad("is too large");
  let bytes: Uint8Array;
  try {
    bytes = armor.decode(bundle);
  } catch {
    throw bad("isn't an armored age file");
  }
  const text = strFromU8(bytes.subarray(0, Math.min(bytes.length, 4096)), true);
  const lines = text.split("\n");
  if (lines[0] !== "age-encryption.org/v1") throw bad("isn't an age file");
  const stanzas = lines.filter((l) => l.startsWith("-> "));
  const scrypt = /^-> scrypt [A-Za-z0-9+/]{22} (\d{1,2})$/.exec(stanzas[0] ?? "");
  if (stanzas.length !== 1 || !scrypt) throw bad("must be encrypted with a passphrase only");
  const logN = Number(scrypt[1]);
  if (logN < MIN_BUNDLE_SCRYPT_LOG_N || logN > MAX_BUNDLE_SCRYPT_LOG_N) {
    throw bad(`needs an scrypt work factor of ${MIN_BUNDLE_SCRYPT_LOG_N} to 22 (it has ${logN})`);
  }
}
