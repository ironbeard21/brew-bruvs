// SPDX-License-Identifier: AGPL-3.0-or-later
// The backup archive format without a database: reading the golden v1 archive, zip limits, and
// passphrase bundle checks.
import { readFileSync } from "node:fs";
import { armor, Encrypter } from "age-encryption";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkPassphraseBundle,
  countsOf,
  FORMAT_VERSION,
  RESTORE_LIMITS,
  readZip,
  writeZip,
} from "../src/backups/format.ts";

const golden = new Uint8Array(
  readFileSync(new URL("./fixtures/backups/format-v1.zip", import.meta.url)),
);
const limits = { ...RESTORE_LIMITS };
afterEach(() => Object.assign(RESTORE_LIMITS, limits));

describe("backup archive format", () => {
  it("reads the golden v1 archive, with counts matching its manifest", () => {
    const { manifest, data, files } = readZip(golden);
    expect(manifest.formatVersion).toBe(1);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(1);
    expect(countsOf(data)).toEqual(manifest.counts);
    expect([...files.keys()].sort()).toEqual([
      "recipes/0193a1b2-0000-7000-8000-00000000c1d1/v1.beerjson",
      "recipes/0193a1b2-0000-7000-8000-00000000c1d1/v2.beerjson",
      "recipes/0193a1b2-0000-7000-8000-00000000c1d3/v3.beerjson",
      "uploads/0193a1b2-0000-7000-8000-0000000000d1.png",
    ]);
  });

  it("stops inflating once a zip passes the size or file limits", () => {
    const bomb = zipSync({ ...unzipGolden(), "big.bin": new Uint8Array(4 * 1024 * 1024) });
    RESTORE_LIMITS.inflatedBytes = 1024 * 1024;
    expect(() => readZip(bomb)).toThrow("too large");
    Object.assign(RESTORE_LIMITS, limits);
    RESTORE_LIMITS.files = 5;
    expect(() => readZip(golden)).toThrow("too many files");
    Object.assign(RESTORE_LIMITS, limits);
    RESTORE_LIMITS.zipBytes = 100;
    expect(() => readZip(golden)).toThrow("too large");
  });

  it("writes only what restore reads back: the writer refuses exactly what the reader would", () => {
    const { manifest, data, files } = readZip(golden);
    const zip = writeZip(manifest, data, files);
    const count = 15 + files.size;
    const cases: [keyof typeof RESTORE_LIMITS, number][] = [
      ["files", count],
      ["files", count - 1],
      ["zipBytes", zip.byteLength],
      ["zipBytes", zip.byteLength - 1],
      ["inflatedBytes", 1024 * 1024],
      ["inflatedBytes", 1024],
    ];
    for (const [limit, value] of cases) {
      Object.assign(RESTORE_LIMITS, limits, { [limit]: value });
      let written: Uint8Array | undefined;
      try {
        written = writeZip(manifest, data, files);
      } catch (err) {
        expect(err).toMatchObject({ status: 422, code: "backup_too_large" });
      }
      if (written) expect(() => readZip(written)).not.toThrow();
      else expect(() => readZip(zip)).toThrow();
    }
  });

  it("names what is missing or wrong", () => {
    const parts = unzipGolden();
    delete parts["readings.json"];
    expect(() => readZip(zipSync(parts))).toThrow("The backup has no readings.json");
    expect(() =>
      readZip(zipSync({ ...unzipGolden(), "notes.json": strToU8('[{"body": 1}]') })),
    ).toThrow(/^notes\.json: 0\./);
    expect(() => readZip(strToU8("not a zip"))).toThrow("Decrypt the .zip.age backup first");
  });

  it("accepts only an armored, passphrase-only bundle with enough scrypt work", async () => {
    const sealed = async (logN: number) => {
      const e = new Encrypter();
      e.setPassphrase("correct horse battery staple brew");
      // Each bundle here is sealed once; log N 19 takes about a second.
      e.setScryptWorkFactor(logN);
      return armor.encode(await e.encrypt("AGE-SECRET-KEY-1...\n"));
    };
    expect(() => checkPassphraseBundle("x".repeat(70_000))).toThrow("too large");
    expect(() => checkPassphraseBundle("hello")).toThrow("isn't an armored age file");
    const low = await sealed(10);
    expect(() => checkPassphraseBundle(low)).toThrow("work factor of 19 to 22 (it has 10)");
    const strong = await sealed(19);
    expect(() => checkPassphraseBundle(strong)).not.toThrow();
  });
});

function unzipGolden() {
  const { data, manifest, files } = readZip(golden);
  const json = (v: unknown) => strToU8(JSON.stringify(v));
  return {
    "manifest.json": json(manifest),
    "profile.json": json(data.profile),
    "breweries.json": json(data.breweries),
    "equipment-profiles.json": json(data.equipmentProfiles),
    "recipes.json": json(data.recipes),
    "batches.json": json(data.batches),
    "batch-status-changes.json": json(data.batchStatusChanges),
    "readings.json": json(data.readings),
    "reminders.json": json(data.reminders),
    "inventory-items.json": json(data.inventoryItems),
    "inventory-reservations.json": json(data.inventoryReservations),
    "equipment-items.json": json(data.equipmentItems),
    "notes.json": json(data.notes),
    "uploads.json": json(data.uploads),
    "labels.json": json(data.labels),
    ...Object.fromEntries(files),
  } as Record<string, Uint8Array>;
}
