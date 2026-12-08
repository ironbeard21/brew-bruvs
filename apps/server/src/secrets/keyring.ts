// SPDX-License-Identifier: AGPL-3.0-or-later
// The server keyring (ADR-0012): SERVER_SECRET_KEYS=v2:<base64>,v1:<base64>. The first key seals
// new secrets; any listed key opens one. Every stored secret records the id of the key that
// sealed it, so a rotation can find it and seal it again under the new first key.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const NONCE = 12;
const TAG = 16;

export interface Sealed {
  keyId: string;
  /** Nonce, ciphertext and GCM tag. */
  blob: Buffer;
}

export interface Keyring {
  /** The id of the key that seals new secrets. */
  activeKeyId: string;
  has(keyId: string): boolean;
  /** AES-256-GCM under the active key. `aad` binds the secret to where it is stored. */
  seal(plaintext: string, aad: string): Sealed;
  /** Throws if the key isn't in the keyring or the secret doesn't verify. */
  open(sealed: Sealed, aad: string): string;
}

/** Parses SERVER_SECRET_KEYS. Unset or empty: undefined, and no secret can be saved. */
export function parseKeyring(value: string | undefined): Keyring | undefined {
  if (!value?.trim()) return undefined;
  const keys = new Map<string, Buffer>();
  for (const entry of value.split(",")) {
    const match = /^\s*([A-Za-z0-9_-]{1,32}):([A-Za-z0-9+/=]+)\s*$/.exec(entry);
    if (!match) throw new Error("SERVER_SECRET_KEYS: each entry is <id>:<base64 32-byte key>");
    const [, id, b64] = match as unknown as [string, string, string];
    const key = Buffer.from(b64, "base64");
    if (key.length !== 32) throw new Error(`SERVER_SECRET_KEYS: key ${id} isn't 32 bytes`);
    if (keys.has(id)) throw new Error(`SERVER_SECRET_KEYS: key id ${id} is listed twice`);
    keys.set(id, key);
  }
  const [activeKeyId] = keys.keys() as unknown as [string];
  const active = keys.get(activeKeyId) as Buffer;

  return {
    activeKeyId,
    has: (keyId) => keys.has(keyId),
    seal(plaintext, aad) {
      const nonce = randomBytes(NONCE);
      const cipher = createCipheriv("aes-256-gcm", active, nonce);
      cipher.setAAD(Buffer.from(aad));
      const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return { keyId: activeKeyId, blob: Buffer.concat([nonce, body, cipher.getAuthTag()]) };
    },
    open({ keyId, blob }, aad) {
      const key = keys.get(keyId);
      if (!key) throw new Error(`key ${keyId} isn't in SERVER_SECRET_KEYS`);
      if (blob.length < NONCE + TAG) throw new Error("sealed secret is too short");
      const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(0, NONCE));
      decipher.setAAD(Buffer.from(aad));
      decipher.setAuthTag(blob.subarray(blob.length - TAG));
      return Buffer.concat([
        decipher.update(blob.subarray(NONCE, blob.length - TAG)),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
