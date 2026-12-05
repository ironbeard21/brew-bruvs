// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-user backups (ADR-0012). The server stores only public keys and, if the user lets it, the
// passphrase bundle; it never holds a private key or a passphrase.
import { z } from "@hono/zod-openapi";
import { AGE_RECIPIENT, MAX_BUNDLE_BYTES } from "../backups/format.ts";

const PassphraseBundle = z.string().min(1).max(MAX_BUNDLE_BYTES).openapi({
  description:
    "The whole key set as an age identity file, encrypted with the user's passphrase (age scrypt, work factor 19 or more), ASCII-armored",
  example: "-----BEGIN AGE ENCRYPTED FILE-----\n…\n-----END AGE ENCRYPTED FILE-----\n",
});

export const BackupKeyInput = z
  .strictObject({
    publicKey: z
      .string()
      .regex(AGE_RECIPIENT, "Expected an age X25519 recipient (age1…)")
      .openapi({ description: "The age X25519 recipient the server encrypts archives to" }),
    keyId: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .openapi({ description: "The app's id for this key, written into each archive's manifest" }),
    keySetVersion: z.int().min(1).openapi({
      description:
        "The key set's version with this key added: 1 at set-up, then one more per rotation. Refused if it isn't the next one",
    }),
    passphraseBundle: PassphraseBundle.nullable()
      .optional()
      .openapi({ description: "Omit or null to decline keeping it on the server" }),
  })
  .openapi("BackupKeyInput");

export const BackupStatus = z
  .object({
    keySetVersion: z
      .int()
      .openapi({ description: "How many keys the user has had; 0 before set-up" }),
    currentKey: z
      .object({
        keyId: z.string(),
        publicKey: z.string(),
        createdAt: z.iso.datetime(),
        passphraseBundleStored: z.boolean(),
      })
      .nullable(),
    keys: z.array(
      z.object({
        keyId: z.string(),
        publicKey: z.string(),
        createdAt: z.iso.datetime(),
        retiredAt: z.iso.datetime().nullable(),
      }),
    ),
    acknowledgement: z
      .object({ textVersion: z.int(), at: z.iso.datetime() })
      .nullable()
      .openapi({ description: "The latest recovery acknowledgement" }),
    acknowledgementTextVersion: z
      .int()
      .openapi({ description: "The wording version this server asks the user to acknowledge" }),
    ready: z.boolean().openapi({
      description:
        "True once there is a key and the current wording was acknowledged after it was made; backups are refused until then",
    }),
    formatVersion: z
      .int()
      .openapi({ description: "The archive format version this server writes" }),
  })
  .openapi("BackupStatus");

export const PassphraseBundleInput = z
  .strictObject({ passphraseBundle: PassphraseBundle })
  .openapi("PassphraseBundleInput");

export const StoredPassphraseBundle = z
  .object({ keyId: z.string(), passphraseBundle: z.string() })
  .openapi("StoredPassphraseBundle");

export const AcknowledgementInput = z
  .strictObject({
    textVersion: z.int().min(1).openapi({
      description: "The wording version the user ticked; must be the server's current one",
    }),
    keySetVersion: z.int().min(1).openapi({
      description:
        "The key set version whose recovery material the user saved; refused if another device has rotated since",
    }),
  })
  .openapi("BackupAcknowledgementInput");

export const Acknowledgement = z
  .object({ textVersion: z.int(), at: z.iso.datetime() })
  .openapi("BackupAcknowledgement");

export const BackupTarget = z.enum([
  "device",
  "icloud_drive",
  "google_drive",
  "dropbox",
  "onedrive",
]);

export const BackupRun = z
  .object({
    id: z.uuid(),
    target: BackupTarget,
    state: z.enum(["running", "succeeded", "failed"]),
    sizeBytes: z.int().nullable(),
    error: z.string().nullable(),
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .openapi("BackupRun");

export const BackupRunPage = z
  .object({ items: z.array(BackupRun), nextOffset: z.int().nullable() })
  .openapi("BackupRunPage");

export const RestoreResult = z
  .object({
    formatVersion: z.int(),
    restored: z
      .record(z.string(), z.int())
      .openapi({ description: "Objects restored, by type (as in the manifest's counts)" }),
    skipped: z.record(z.string(), z.int()).openapi({
      description: "Objects left out because what they belong to isn't in the archive",
    }),
    breweries: z
      .array(z.uuid())
      .openapi({ description: "New breweries made for the archive's, with you as Owner" }),
  })
  .openapi("BackupRestoreResult");
