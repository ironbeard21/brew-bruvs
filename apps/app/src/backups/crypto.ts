// SPDX-License-Identifier: AGPL-3.0-or-later
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

/**
 * Versioned acknowledgement text mandated by ADR-0012.
 * Displayed before enabling backups and again after every key rotation.
 */
export const BACKUP_ACKNOWLEDGEMENT_VERSION = "adr-0012-v1";

export const BACKUP_ACKNOWLEDGEMENT_TEXT =
  "Save your recovery file, or your passphrase bundle and its passphrase. You need one of them to restore if this server is lost. After you change your backup key, save the new one. Without them no one, including the server admin, can restore your data. Your backups are built by this server, so they keep your data safe from other people and from your cloud provider, but not from someone who controls the server while a backup is being made.";

export const WEB_APP_BACKUP_WARNING =
  "You are using the web app served by your server. An operator who changes the web app's code could capture a passphrase, recovery file, or restored data entered here. For the strongest protection against an active server operator, create keys and restore in the Brew-Bruvs app from the App Store or Play Store, or decrypt archives locally with stock age.";

/**
 * Default scrypt log2(N) work factor (r=8, p=1 => 2^16 * 1 KiB = 64 MiB RAM).
 * Pure-JS scrypt on Hermes requires 1024 * 2^logN bytes of contiguous memory:
 * logN=18 (256 MiB) and logN=19 (512 MiB) risk out-of-memory kills and multi-second
 * UI freezes on mid-range phones. Web and mobile share logN=16 so any bundle sealed
 * on web can always be restored on a phone, paired with strong passphrase enforcement.
 */
export const DEFAULT_SCRYPT_WORK_FACTOR = 16;
export const MIN_PASSPHRASE_LENGTH = 12;
export const MIN_PASSPHRASE_ENTROPY_BITS = 50;

export type PassphraseStrengthLabel = "Too weak" | "Weak" | "Fair" | "Strong" | "Very strong";

export interface PassphraseStrengthResult {
  ok: boolean;
  score: 0 | 1 | 2 | 3 | 4;
  label: PassphraseStrengthLabel;
  entropyBits: number;
  feedback: string;
}

export interface NativeCryptoShim {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
  sha256(bytes: Uint8Array): Promise<ArrayBuffer>;
}

let cachedNativeShim: NativeCryptoShim | null = null;

async function loadExpoCryptoShim(): Promise<NativeCryptoShim> {
  if (cachedNativeShim) return cachedNativeShim;
  const ExpoCrypto = await import("expo-crypto");
  cachedNativeShim = {
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      return ExpoCrypto.getRandomValues(
        array as unknown as Parameters<typeof ExpoCrypto.getRandomValues>[0],
      ) as unknown as T;
    },
    async sha256(bytes: Uint8Array): Promise<ArrayBuffer> {
      const buf = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      return ExpoCrypto.digest(ExpoCrypto.CryptoDigestAlgorithm.SHA256, new Uint8Array(buf));
    },
  };
  return cachedNativeShim;
}

/**
 * Ensures `globalThis.crypto.getRandomValues` is available on native runtimes (Hermes)
 * via `expo-crypto`, and ensures `age-encryption`'s X25519 WebCrypto detection cleanly
 * falls back to `@noble/curves/ed25519` instead of throwing TypeError when `crypto.subtle`
 * is missing.
 */
export async function ensureNativeCryptoRuntime(shimOverride?: NativeCryptoShim): Promise<void> {
  const g = globalThis as unknown as {
    crypto?: {
      getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
      subtle?: {
        importKey?: (...args: unknown[]) => Promise<unknown>;
        digest?: (algo: string, data: BufferSource) => Promise<ArrayBuffer>;
      };
    };
  };

  if (typeof g.crypto?.getRandomValues !== "function") {
    const shim = shimOverride ?? (await loadExpoCryptoShim());
    if (!g.crypto) {
      g.crypto = {};
    }
    g.crypto.getRandomValues = (array) => shim.getRandomValues(array);
  }

  // `age-encryption/dist/x25519.js` only falls back to `@noble/curves` on ReferenceError
  // or DOMException("NotSupportedError"). When `globalThis.crypto` exists without `.subtle`
  // (such as Hermes with a getRandomValues polyfill), calling `crypto.subtle.importKey`
  // throws TypeError and aborts unless `.subtle.importKey` rejects with NotSupportedError.
  if (g.crypto && typeof g.crypto.subtle?.importKey !== "function") {
    const existingSubtle = g.crypto.subtle ?? {};
    g.crypto.subtle = {
      ...existingSubtle,
      importKey: async () => {
        if (typeof DOMException !== "undefined") {
          throw new DOMException(
            "WebCrypto X25519 is not supported in this runtime",
            "NotSupportedError",
          );
        }
        throw new ReferenceError("crypto.subtle is not available");
      },
    };
  }
}

function bytesToReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function readStreamToBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Encrypts bytes through `age-encryption`'s `ReadableStream` path so React Native's
 * `whatwg-fetch` `Response` polyfill (which mangles `new Response(readableStream)` into
 * `"[object ReadableStream]"`) is never called.
 */
async function encryptViaStream(encrypter: Encrypter, plaintext: Uint8Array): Promise<Uint8Array> {
  const encryptedStream = await encrypter.encrypt(bytesToReadableStream(plaintext));
  return readStreamToBytes(encryptedStream);
}

/**
 * Decrypts bytes through `age-encryption`'s `ReadableStream` path, avoiding
 * `new Response(readableStream)` on React Native / Hermes.
 */
async function decryptViaStream(decrypter: Decrypter, ciphertext: Uint8Array): Promise<Uint8Array> {
  const decryptedStream = await decrypter.decrypt(bytesToReadableStream(ciphertext));
  return readStreamToBytes(decryptedStream);
}

const COMMON_WEAK_TOKENS = [
  "password",
  "passphrase",
  "123456",
  "qwerty",
  "letmein",
  "welcome",
  "admin",
  "brewbruvs",
  "brew-bruvs",
  "homebrew",
  "backup",
  "iloveyou",
  "abc123",
  "monkey",
  "dragon",
];

function hasLongSequentialRun(input: string): boolean {
  const lower = input.toLowerCase();
  const sequences = [
    "abcdefghijklmnopqrstuvwxyz",
    "zyxwvutsrqponmlkjihgfedcba",
    "01234567890",
    "09876543210",
    "qwertyuiop",
    "asdfghjkl",
    "zxcvbnm",
  ];
  for (const seq of sequences) {
    for (let i = 0; i <= seq.length - 5; i += 1) {
      if (lower.includes(seq.slice(i, i + 5))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Evaluates backup passphrase strength using length, character-pool entropy,
 * distinct-word structure, and pattern/common-word checks (ADR-0012).
 */
export function evaluatePassphraseStrength(raw: string): PassphraseStrengthResult {
  const value = raw.trim();
  if (value.length === 0) {
    return {
      ok: false,
      score: 0,
      label: "Too weak",
      entropyBits: 0,
      feedback: `Enter a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`,
    };
  }

  if (value.length < MIN_PASSPHRASE_LENGTH) {
    return {
      ok: false,
      score: 0,
      label: "Too weak",
      entropyBits: Math.round(value.length * 3.2),
      feedback: `Use at least ${MIN_PASSPHRASE_LENGTH} characters (4+ random words or a mix of letters, numbers, and symbols).`,
    };
  }

  const lower = value.toLowerCase();
  const uniqueChars = new Set(value).size;
  if (uniqueChars < 5 || /(.)\1{4,}/.test(value)) {
    return {
      ok: false,
      score: 0,
      label: "Too weak",
      entropyBits: Math.round(uniqueChars * 3),
      feedback: "Avoid repeated characters. Use several unrelated words or random characters.",
    };
  }

  if (hasLongSequentialRun(value)) {
    return {
      ok: false,
      score: 1,
      label: "Weak",
      entropyBits: 24,
      feedback: "Avoid keyboard or numeric sequences like 12345 or qwerty.",
    };
  }

  const strippedAlphaNum = lower.replace(/[^a-z0-9]/g, "");
  for (const weak of COMMON_WEAK_TOKENS) {
    if (strippedAlphaNum === weak || (strippedAlphaNum.includes(weak) && value.length < 18)) {
      return {
        ok: false,
        score: 1,
        label: "Weak",
        entropyBits: 28,
        feedback:
          "Avoid common passwords or brewing words on their own. Add more random words or symbols.",
      };
    }
  }

  let poolSize = 0;
  if (/[a-z]/.test(value)) poolSize += 26;
  if (/[A-Z]/.test(value)) poolSize += 26;
  if (/[0-9]/.test(value)) poolSize += 10;
  if (/[^a-zA-Z0-9\s]/.test(value)) poolSize += 32;
  if (/\s/.test(value)) poolSize += 1;

  const uniqueRatio = Math.min(1, uniqueChars / Math.min(value.length, 16));
  const charEntropy = Math.round(
    value.length * Math.log2(Math.max(poolSize, 2)) * (0.45 + 0.55 * uniqueRatio),
  );

  const distinctWords = new Set(
    lower
      .split(/[\s\-_.,/]+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 3),
  );
  const wordEntropy = distinctWords.size >= 4 && value.length >= 16 ? distinctWords.size * 13 : 0;

  const entropyBits = Math.max(charEntropy, wordEntropy);

  if (entropyBits < MIN_PASSPHRASE_ENTROPY_BITS) {
    return {
      ok: false,
      score: 1,
      label: "Weak",
      entropyBits,
      feedback:
        "Too easy to guess offline. Add more length, another unrelated word, or mix uppercase, numbers, and symbols.",
    };
  }

  if (entropyBits < 65) {
    return {
      ok: true,
      score: 2,
      label: "Fair",
      entropyBits,
      feedback: "Meets the minimum strength. Adding another random word makes it even stronger.",
    };
  }

  if (entropyBits < 85) {
    return {
      ok: true,
      score: 3,
      label: "Strong",
      entropyBits,
      feedback: "Strong passphrase.",
    };
  }

  return {
    ok: true,
    score: 4,
    label: "Very strong",
    entropyBits,
    feedback: "Very strong passphrase.",
  };
}

export interface BackupKeyEntry {
  /** Short non-secret key identifier derived from the public recipient. */
  id: string;
  /** Public age X25519 recipient (`age1...`). Safe to share with the server. */
  recipient: string;
  /** Secret age X25519 identity (`AGE-SECRET-KEY-1...`). Never sent to the server in plaintext. */
  identity: string;
  createdAt: string;
}

export interface BackupKeySet {
  /** Ordered oldest -> newest; the final entry is the active encryption recipient. */
  keys: readonly BackupKeyEntry[];
  version: number;
}

export interface BackupAcknowledgementRecord {
  version: typeof BACKUP_ACKNOWLEDGEMENT_VERSION;
  text: string;
  acknowledgedAt: string;
  keyVersion: number;
}

export interface SealedPassphraseBundle {
  bytes: Uint8Array;
  base64: string;
  scryptWorkFactor: number;
  keyVersion: number;
  createdAt: string;
}

export interface DecryptedArchiveSummary {
  bytes: Uint8Array;
  sizeBytes: number;
  isValidZip: boolean;
  sha256Hex: string | null;
}

function keyIdFromRecipient(recipient: string, version: number): string {
  const tail = recipient.slice(-10);
  return `k${version}-${tail}`;
}

export async function generateBackupKeyEntry(version: number): Promise<BackupKeyEntry> {
  await ensureNativeCryptoRuntime();
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  return {
    id: keyIdFromRecipient(recipient, version),
    recipient,
    identity,
    createdAt: new Date().toISOString(),
  };
}

/** Creates a brand-new v1 backup key set with a fresh X25519 identity. */
export async function createBackupKeySet(): Promise<BackupKeySet> {
  const first = await generateBackupKeyEntry(1);
  return {
    keys: [first],
    version: 1,
  };
}

/**
 * Rotates the backup key set by generating a new X25519 identity and appending it
 * while keeping every previous identity so earlier archives still decrypt (ADR-0012).
 */
export async function rotateBackupKeySet(existing: BackupKeySet): Promise<BackupKeySet> {
  const nextVersion = existing.version + 1;
  const nextKey = await generateBackupKeyEntry(nextVersion);
  return {
    keys: [...existing.keys, nextKey],
    version: nextVersion,
  };
}

export function getActiveBackupKey(keySet: BackupKeySet): BackupKeyEntry {
  const active = keySet.keys[keySet.keys.length - 1];
  if (!active) {
    throw new Error("Backup key set contains no identities.");
  }
  return active;
}

export function createAcknowledgementRecord(keyVersion: number): BackupAcknowledgementRecord {
  return {
    version: BACKUP_ACKNOWLEDGEMENT_VERSION,
    text: BACKUP_ACKNOWLEDGEMENT_TEXT,
    acknowledgedAt: new Date().toISOString(),
    keyVersion,
  };
}

/**
 * Formats the complete key set as a stock `age` identity file (`age -d -i recovery.txt`).
 * Every identity ever generated for this user is listed one per line.
 */
export function formatRecoveryFile(keySet: BackupKeySet): string {
  const lines: string[] = [
    `# Brew-Bruvs backup recovery file (key set v${keySet.version})`,
    "# Keep this file private. Store it offline or print it.",
    "# Decrypt any backup archive on any machine with stock age:",
    "#   age -d -i brew-bruvs-recovery.txt brew-bruvs-backup-YYYY-MM-DD.zip.age > backup.zip",
  ];

  keySet.keys.forEach((entry, idx) => {
    lines.push(
      `# key ${idx + 1} (${entry.id}, created ${entry.createdAt}): public key: ${entry.recipient}`,
    );
    lines.push(entry.identity);
  });

  return `${lines.join("\n")}\n`;
}

const AGE_IDENTITY_LINE_RE = /^AGE-SECRET-KEY-(?:PQ-)?1[0-9A-Z]+$/;

/**
 * Parses all valid `age` secret identities from a recovery file (ignoring comments & blank lines).
 */
export function parseRecoveryFile(text: string): string[] {
  const seen = new Set<string>();
  const identities: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!AGE_IDENTITY_LINE_RE.test(line)) {
      throw new Error(
        "Recovery file contains an invalid line. Expected a standard age identity file (AGE-SECRET-KEY-1...).",
      );
    }
    if (!seen.has(line)) {
      seen.add(line);
      identities.push(line);
    }
  }
  if (identities.length === 0) {
    throw new Error("No age secret keys were found in the recovery file.");
  }
  return identities;
}

/** Rebuilds a BackupKeySet from an imported recovery file (e.g. when rotating on a new device). */
export async function importKeySetFromRecoveryFile(text: string): Promise<BackupKeySet> {
  await ensureNativeCryptoRuntime();
  const identities = parseRecoveryFile(text);
  const createdAt = new Date().toISOString();
  const keys: BackupKeyEntry[] = [];
  for (let i = 0; i < identities.length; i += 1) {
    const identity = identities[i] as string;
    const recipient = await identityToRecipient(identity);
    keys.push({
      id: keyIdFromRecipient(recipient, i + 1),
      recipient,
      identity,
      createdAt,
    });
  }
  return {
    keys,
    version: keys.length,
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >> 18) & 63];
    out += alphabet[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? alphabet[(triple >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? alphabet[triple & 63] : "=";
  }
  return out;
}

/**
 * Encrypts the user's recovery file into an `age` scrypt passphrase bundle.
 * Refuses weak passphrases per ADR-0012.
 */
export async function sealPassphraseBundle(
  keySet: BackupKeySet,
  passphrase: string,
  opts: { scryptWorkFactor?: number } = {},
): Promise<SealedPassphraseBundle> {
  const strength = evaluatePassphraseStrength(passphrase);
  if (!strength.ok) {
    throw new Error(strength.feedback);
  }
  await ensureNativeCryptoRuntime();

  const scryptWorkFactor = opts.scryptWorkFactor ?? DEFAULT_SCRYPT_WORK_FACTOR;
  const recoveryText = formatRecoveryFile(keySet);
  const encrypter = new Encrypter();
  encrypter.setPassphrase(passphrase);
  encrypter.setScryptWorkFactor(scryptWorkFactor);
  const bytes = await encryptViaStream(encrypter, new TextEncoder().encode(recoveryText));

  return {
    bytes,
    base64: bytesToBase64(bytes),
    scryptWorkFactor,
    keyVersion: keySet.version,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Opens an `age` scrypt passphrase bundle and returns the recovery file text.
 */
export async function openPassphraseBundle(
  bundleBytes: Uint8Array,
  passphrase: string,
): Promise<string> {
  if (!passphrase) {
    throw new Error("Enter your backup passphrase to unlock the passphrase bundle.");
  }
  await ensureNativeCryptoRuntime();
  const decrypter = new Decrypter();
  decrypter.addPassphrase(passphrase);
  try {
    const plainBytes = await decryptViaStream(decrypter, bundleBytes);
    const recoveryText = new TextDecoder("utf-8").decode(plainBytes);
    parseRecoveryFile(recoveryText);
    return recoveryText;
  } catch (err) {
    if (err instanceof Error && err.message.includes("age secret keys")) {
      throw err;
    }
    throw new Error(
      "Could not unlock passphrase bundle. Check that the file is a valid Brew-Bruvs passphrase bundle and the passphrase is correct.",
    );
  }
}

/**
 * Encrypts raw bytes to a public `age1...` recipient (used for local test archives
 * and round-trip verification without requiring a server).
 */
export async function encryptBytesToRecipient(
  plaintext: Uint8Array,
  recipient: string,
): Promise<Uint8Array> {
  await ensureNativeCryptoRuntime();
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encryptViaStream(encrypter, plaintext);
}

/**
 * Decrypts a `.zip.age` archive using every identity present in a recovery file.
 * Works for both pre-rotation and post-rotation archives with zero server involvement.
 */
export async function decryptArchiveWithRecoveryFile(
  archiveBytes: Uint8Array,
  recoveryFileText: string,
): Promise<Uint8Array> {
  await ensureNativeCryptoRuntime();
  const identities = parseRecoveryFile(recoveryFileText);
  const decrypter = new Decrypter();
  for (const identity of identities) {
    decrypter.addIdentity(identity);
  }
  try {
    return await decryptViaStream(decrypter, archiveBytes);
  } catch {
    throw new Error(
      "Could not decrypt archive with this recovery file. If the archive was made after a key rotation, use your newer recovery file.",
    );
  }
}

/**
 * Decrypts a `.zip.age` archive using a passphrase bundle + passphrase with zero server involvement.
 */
export async function decryptArchiveWithPassphraseBundle(
  archiveBytes: Uint8Array,
  bundleBytes: Uint8Array,
  passphrase: string,
): Promise<Uint8Array> {
  const recoveryText = await openPassphraseBundle(bundleBytes, passphrase);
  return decryptArchiveWithRecoveryFile(archiveBytes, recoveryText);
}

/** Checks ZIP magic header (`PK\x03\x04` or empty-archive `PK\x05\x06`). */
export function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const isLocalFile =
    bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  const isEmptyZip =
    bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x05 && bytes[3] === 0x06;
  return isLocalFile || isEmptyZip;
}

function bufferToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function inspectDecryptedArchive(
  bytes: Uint8Array,
  shimOverride?: NativeCryptoShim,
): Promise<DecryptedArchiveSummary> {
  let sha256Hex: string | null = null;
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    try {
      const buf = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      const digest = await globalThis.crypto.subtle.digest("SHA-256", buf);
      sha256Hex = bufferToHex(digest);
    } catch {
      sha256Hex = null;
    }
  }
  if (sha256Hex === null) {
    try {
      const shim = shimOverride ?? (await loadExpoCryptoShim());
      const digest = await shim.sha256(bytes);
      sha256Hex = bufferToHex(digest);
    } catch {
      sha256Hex = null;
    }
  }
  return {
    bytes,
    sizeBytes: bytes.byteLength,
    isValidZip: hasZipSignature(bytes),
    sha256Hex,
  };
}
