// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawnSync } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  scrypt as nodeScrypt,
  randomFillSync,
} from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKUP_ACKNOWLEDGEMENT_TEXT,
  BACKUP_ACKNOWLEDGEMENT_VERSION,
  createBackupKeySet,
  createNativeScryptIdentity,
  DEFAULT_SCRYPT_WORK_FACTOR,
  decryptArchiveWithPassphraseBundle,
  decryptArchiveWithRecoveryFile,
  encryptBytesToRecipient,
  ensureNativeCryptoRuntime,
  evaluatePassphraseStrength,
  formatRecoveryFile,
  getActiveBackupKey,
  importKeySetFromRecoveryFile,
  inspectDecryptedArchive,
  type NativeCryptoBackend,
  openPassphraseBundle,
  parseRecoveryFile,
  rotateBackupKeySet,
  sealPassphraseBundle,
  WEB_APP_BACKUP_WARNING,
} from "../src/backups/crypto";
import {
  type BackupNativeShareAdapter,
  exportBinaryFile,
  exportTextFile,
  pickTextFile,
  printRecoveryFile,
  unlockedArchiveFilename,
} from "../src/backups/fileIO";
import { BackupSetupWizard } from "../src/components/backups/BackupSetupWizard";
import { LocalRestoreVerifier } from "../src/components/backups/LocalRestoreVerifier";
import type { KeyValueStorage } from "../src/state/storage";
import { ThemeProvider } from "../src/state/theme";

const APP_ROOT = resolve(import.meta.dirname, "..");
// Fast scrypt factor for unit tests (production default DEFAULT_SCRYPT_WORK_FACTOR = 19).
const TEST_SCRYPT_WORK_FACTOR = 10;

afterEach(() => {
  cleanup();
});

function createMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    async getItem(key) {
      return map.get(key) ?? null;
    },
    async setItem(key, value) {
      map.set(key, value);
    },
    async removeItem(key) {
      map.delete(key);
    },
  };
}

function makeFakeZipBytes(payloadText: string): Uint8Array {
  const body = new TextEncoder().encode(payloadText);
  const out = new Uint8Array(4 + body.byteLength);
  // ZIP local file header magic: PK\x03\x04
  out[0] = 0x50;
  out[1] = 0x4b;
  out[2] = 0x03;
  out[3] = 0x04;
  out.set(body, 4);
  return out;
}

function createNodeOpenSslBackend(): NativeCryptoBackend {
  return {
    getRandomValues<T extends ArrayBufferView>(arr: T): T {
      randomFillSync(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
      return arr;
    },
    async sha256(bytes: Uint8Array): Promise<ArrayBuffer> {
      const digest = createHash("sha256").update(bytes).digest();
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
    },
    scrypt(password, salt, params): Promise<Uint8Array> {
      return new Promise((resolveKey, rejectKey) => {
        nodeScrypt(
          password,
          salt,
          params.dkLen,
          { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem },
          (err, derived) => {
            if (err) {
              rejectKey(err);
              return;
            }
            resolveKey(new Uint8Array(derived));
          },
        );
      });
    },
    chacha20Poly1305Encrypt(key, nonce, plaintext): Uint8Array {
      const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
      const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      const out = new Uint8Array(enc.byteLength + tag.byteLength);
      out.set(enc, 0);
      out.set(tag, enc.byteLength);
      return out;
    },
    chacha20Poly1305Decrypt(key, nonce, ciphertextAndTag): Uint8Array | null {
      if (ciphertextAndTag.byteLength < 16) return null;
      const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.byteLength - 16);
      const tag = ciphertextAndTag.subarray(ciphertextAndTag.byteLength - 16);
      try {
        const decipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
        decipher.setAuthTag(tag);
        const dec = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return new Uint8Array(dec);
      } catch {
        return null;
      }
    },
  };
}

// Golden fixtures generated with stock `age v1.4.0` (`age-keygen -pq=false` + `age -p` + `age -r`).
const STOCK_AGE_GOLDEN_PASSPHRASE = "copper-kettle-wildflower-stout";
const STOCK_AGE_GOLDEN_IDENTITY =
  "AGE-SECRET-KEY-1E9WUL70AKWYQWRZ439MDYCNGQ5MT2EDEKYEZCDRPXRJ8GF0U3QNQ8XGX8D";
const STOCK_AGE_GOLDEN_BUNDLE_B64 =
  "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHNjcnlwdCBUQ3BxZ2EyNHY1RFN2Y0xmVjJOMXF3IDE4CnFZZllWQ251aUJVUGNwdEdaMlBnamlhWDhMS3ZRTnJTVnJzM2V3ay9oT0EKLS0tIFFObUNzYnJ5anRqbStJM0NZMjRrK3N0ZnJzSTUvK1JQVCtwMFdqZ2hYNVUKlakR7wlbKDpQMp241GRJIMZPpmm9ipgoypmWG9TRxIA+oOIhrlL3W1hJJfpikiKfxKWvq4J4Y3Pk+/vOCuU1mHUhNrPICJK7aGwBwnX1577eTM6kaAVNO6fcjr2/1uWYMhTdJZuEkIGtn7lI3L+RvcRkRHYkFh9gKi57cae8okd2ZqSjGF0MIO/MU4aZ4xXc/a7AJd6VoDOYNe1u3WvpNOXXlCbL9+NSNL9BGRrW7xBhTYAXltH9w7LU2lYT7nxLlwAmny6AD1mj1PJ2cVIQUPxyF1ZuwrXKCXtnvSI=";
const STOCK_AGE_GOLDEN_ARCHIVE_B64 =
  "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSBBSW9pZkRMeFBMRnNrdURnT1kvSlc3S0JGVEE5T3hSNGxTc2pYMXlPOGtrClA3amx0QkdyRTVhK0xxMzAyL0RBenNYOURHS0M5T3lxZ0c2M0g4a1N5S1kKLS0tIEZrbStIUmRCcDJQZ09ueWNXTWZIbWNSVCt4cEJBd3lqUytSYTVnT2o4QUkKId8uyfNTeT84w5+Ah6fs6ZKBWDnaqkdgc+0lOOXZkT6Fo5/TeshgLRxli2GLW0RCEuZHKHB1yVaXN8QbdtR7KXyFmYGKWE2m2XM=";

describe("Backup passphrase strength & ADR-0012 crypto", () => {
  it("keeps DEFAULT_SCRYPT_WORK_FACTOR above age's default (19 > 18) per ADR-0012", () => {
    expect(DEFAULT_SCRYPT_WORK_FACTOR).toBe(19);
  });

  it("interoperates bidirectionally between native OpenSSL scrypt, web pure-JS age-encryption, and stock age CLI", async () => {
    const nativeBackend = createNodeOpenSslBackend();

    // 1. Stock Go `age v1.4.0` bundle + archive -> unlocked by native OpenSSL scrypt backend
    const stockBundleBytes = new Uint8Array(Buffer.from(STOCK_AGE_GOLDEN_BUNDLE_B64, "base64"));
    const stockArchiveBytes = new Uint8Array(Buffer.from(STOCK_AGE_GOLDEN_ARCHIVE_B64, "base64"));
    const openedStockRecovery = await openPassphraseBundle(
      stockBundleBytes,
      STOCK_AGE_GOLDEN_PASSPHRASE,
      { nativeBackend },
    );
    expect(parseRecoveryFile(openedStockRecovery)).toEqual([STOCK_AGE_GOLDEN_IDENTITY]);

    const decryptedStockZip = await decryptArchiveWithPassphraseBundle(
      stockArchiveBytes,
      stockBundleBytes,
      STOCK_AGE_GOLDEN_PASSPHRASE,
      { nativeBackend },
    );
    expect(new TextDecoder().decode(decryptedStockZip)).toBe(
      'PK\x03\x04{"manifest":"stock-age-v1.4.0-golden"}',
    );

    // 2. Native OpenSSL scrypt bundle (sealed as on a phone) -> opened by web pure-JS age-encryption
    const keySet = await createBackupKeySet();
    const expectedRecovery = formatRecoveryFile(keySet);
    const phoneSealed = await sealPassphraseBundle(keySet, STOCK_AGE_GOLDEN_PASSPHRASE, {
      scryptWorkFactor: 18,
      nativeBackend,
    });
    const headerPreview = new TextDecoder().decode(phoneSealed.bytes.subarray(0, 64));
    expect(headerPreview).toMatch(/^age-encryption\.org\/v1\n-> scrypt [A-Za-z0-9+/]{22} 18\n/);

    const openedOnWeb = await openPassphraseBundle(phoneSealed.bytes, STOCK_AGE_GOLDEN_PASSPHRASE, {
      nativeBackend: null,
    });
    expect(openedOnWeb).toBe(expectedRecovery);

    // 3. Web pure-JS bundle -> opened by native OpenSSL scrypt backend
    const webSealed = await sealPassphraseBundle(keySet, STOCK_AGE_GOLDEN_PASSPHRASE, {
      scryptWorkFactor: TEST_SCRYPT_WORK_FACTOR,
      nativeBackend: null,
    });
    const openedOnPhone = await openPassphraseBundle(webSealed.bytes, STOCK_AGE_GOLDEN_PASSPHRASE, {
      nativeBackend,
    });
    expect(openedOnPhone).toBe(expectedRecovery);

    // 4. Rejects invalid scrypt stanzas per age v1 specification
    const nativeIdentity = createNativeScryptIdentity(STOCK_AGE_GOLDEN_PASSPHRASE, nativeBackend);
    await expect(
      nativeIdentity.unwrapFileKey([
        { args: ["scrypt", "TCpqga24v5DSvcLfV2N1qw", "18"], body: new Uint8Array(32) },
        {
          args: ["X25519", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
          body: new Uint8Array(32),
        },
      ]),
    ).rejects.toThrow(/only one/);
    await expect(
      nativeIdentity.unwrapFileKey([
        { args: ["scrypt", "TCpqga24v5DSvcLfV2N1qw", "21"], body: new Uint8Array(32) },
      ]),
    ).rejects.toThrow(/too high/);
    await expect(
      nativeIdentity.unwrapFileKey([
        { args: ["scrypt", "TCpqga24v5DSvcLfV2N1qw==", "18"], body: new Uint8Array(32) },
      ]),
    ).rejects.toThrow(/invalid scrypt stanza/);

    // 5. When stock `age` CLI is available on PATH, also verify live `age -d` opens our phone-sealed bundle
    const hasAgeCli = spawnSync("age", ["--version"], { encoding: "utf8" }).status === 0;
    const hasExpect = spawnSync("expect", ["-v"], { encoding: "utf8" }).status === 0;
    if (hasAgeCli && hasExpect) {
      const workDir = mkdtempSync(join(tmpdir(), "brew-bruvs-age-interop-"));
      try {
        const bundlePath = join(workDir, "phone-bundle.txt.age");
        const outPath = join(workDir, "decrypted.txt");
        writeFileSync(bundlePath, phoneSealed.bytes);
        const res = spawnSync(
          "expect",
          [
            "-c",
            `set timeout 20; spawn age -d -o "${outPath}" "${bundlePath}"; expect "Enter passphrase"; send "${STOCK_AGE_GOLDEN_PASSPHRASE}\\r"; expect eof`,
          ],
          { encoding: "utf8" },
        );
        expect(res.status).toBe(0);
        expect(readFileSync(outPath, "utf8")).toBe(expectedRecovery);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    }
  }, 20_000);

  it("works in a simulated Hermes native runtime without crypto.subtle, getRandomValues, or ReadableStream-capable Response", async () => {
    const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    const originalResponse = globalThis.Response;
    const nativeBackend = createNodeOpenSslBackend();

    try {
      // Simulate Hermes: no crypto.getRandomValues, no crypto.subtle
      Object.defineProperty(globalThis, "crypto", {
        value: {},
        configurable: true,
        writable: true,
      });
      // Simulate React Native's whatwg-fetch Response that fails on ReadableStream
      globalThis.Response = class BrokenNativeResponse {
        constructor(body: unknown) {
          if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) {
            throw new Error("whatwg-fetch Response cannot consume ReadableStream");
          }
        }
      } as unknown as typeof Response;

      await ensureNativeCryptoRuntime(nativeBackend);

      const passphrase = "copper-kettle-wildflower-stout";
      const keySet = await createBackupKeySet();
      const active = getActiveBackupKey(keySet);
      const bundle = await sealPassphraseBundle(keySet, passphrase, {
        scryptWorkFactor: TEST_SCRYPT_WORK_FACTOR,
        nativeBackend,
      });
      const plainZip = makeFakeZipBytes('{"manifest":"hermes-sim"}');
      const encrypted = await encryptBytesToRecipient(plainZip, active.recipient);
      const decrypted = await decryptArchiveWithPassphraseBundle(
        encrypted,
        bundle.bytes,
        passphrase,
        { nativeBackend },
      );
      expect(decrypted).toEqual(plainZip);

      const summary = await inspectDecryptedArchive(decrypted, nativeBackend);
      expect(summary.isValidZip).toBe(true);
      expect(summary.sha256Hex).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      if (originalCrypto) {
        Object.defineProperty(globalThis, "crypto", originalCrypto);
      }
      globalThis.Response = originalResponse;
    }
  });

  it("refuses weak passphrases and accepts strong random or multi-word passphrases", () => {
    const weakSamples = [
      "",
      "short1!",
      "aaaaaaaaaaaa",
      "123456789012",
      "password1234",
      "homebrew2026",
      "qwertyuiop12",
    ];
    for (const sample of weakSamples) {
      expect(evaluatePassphraseStrength(sample).ok, `expected weak: ${sample}`).toBe(false);
    }

    expect(evaluatePassphraseStrength("K9!mP2$vL8@qR4").ok).toBe(true);
    expect(evaluatePassphraseStrength("copper-kettle-wildflower-stout").ok).toBe(true);
  });

  it("refuses sealing a passphrase bundle with a weak passphrase", async () => {
    const keySet = await createBackupKeySet();
    await expect(
      sealPassphraseBundle(keySet, "password1234", { scryptWorkFactor: TEST_SCRYPT_WORK_FACTOR }),
    ).rejects.toThrow();
  });

  it("decrypts BOTH pre-rotation and post-rotation archives using ONLY the latest recovery file or passphrase bundle with zero server", async () => {
    const passphraseV1 = "copper-kettle-wildflower-stout";
    const passphraseV2 = "amber-carboy-orchard-meadow-9";

    // 1. Create v1 key set and encrypt archive #1 to its public recipient
    const keySetV1 = await createBackupKeySet();
    const activeV1 = getActiveBackupKey(keySetV1);
    expect(activeV1.recipient.startsWith("age1")).toBe(true);
    expect(activeV1.identity.startsWith("AGE-SECRET-KEY-1")).toBe(true);

    const recoveryV1 = formatRecoveryFile(keySetV1);
    expect(parseRecoveryFile(recoveryV1)).toEqual([activeV1.identity]);

    const plainZip1 = makeFakeZipBytes('{"manifest":"v1","recipes":3}');
    const encryptedArchive1 = await encryptBytesToRecipient(plainZip1, activeV1.recipient);

    // 2. Rotate key set to v2 (keeps v1 identity + adds v2 identity) and encrypt archive #2 to v2 recipient
    const keySetV2 = await rotateBackupKeySet(keySetV1);
    expect(keySetV2.version).toBe(2);
    expect(keySetV2.keys).toHaveLength(2);
    const activeV2 = getActiveBackupKey(keySetV2);
    expect(activeV2.recipient).not.toBe(activeV1.recipient);

    const recoveryV2 = formatRecoveryFile(keySetV2);
    expect(parseRecoveryFile(recoveryV2)).toEqual([activeV1.identity, activeV2.identity]);

    const plainZip2 = makeFakeZipBytes('{"manifest":"v2","recipes":7}');
    const encryptedArchive2 = await encryptBytesToRecipient(plainZip2, activeV2.recipient);

    // 3. Earlier recovery file opens archive #1 ONLY and cannot open post-rotation archive #2
    const dec1Old = await decryptArchiveWithRecoveryFile(encryptedArchive1, recoveryV1);
    expect(dec1Old).toEqual(plainZip1);
    await expect(decryptArchiveWithRecoveryFile(encryptedArchive2, recoveryV1)).rejects.toThrow();

    // 4. Latest recovery file opens BOTH archive #1 and archive #2
    const dec1Latest = await decryptArchiveWithRecoveryFile(encryptedArchive1, recoveryV2);
    const dec2Latest = await decryptArchiveWithRecoveryFile(encryptedArchive2, recoveryV2);
    expect(dec1Latest).toEqual(plainZip1);
    expect(dec2Latest).toEqual(plainZip2);

    // 5. Latest passphrase bundle + passphrase opens BOTH archive #1 and archive #2
    const bundleV2 = await sealPassphraseBundle(keySetV2, passphraseV1, {
      scryptWorkFactor: TEST_SCRYPT_WORK_FACTOR,
    });
    expect(
      await decryptArchiveWithPassphraseBundle(encryptedArchive1, bundleV2.bytes, passphraseV1),
    ).toEqual(plainZip1);
    expect(
      await decryptArchiveWithPassphraseBundle(encryptedArchive2, bundleV2.bytes, passphraseV1),
    ).toEqual(plainZip2);

    // Wrong passphrase fails cleanly
    await expect(
      decryptArchiveWithPassphraseBundle(
        encryptedArchive2,
        bundleV2.bytes,
        "wrong-passphrase-value",
      ),
    ).rejects.toThrow();

    // 6. Changing passphrase re-encrypts ONLY the bundle; key set & recovery file stay unchanged
    const reencryptedBundle = await sealPassphraseBundle(keySetV2, passphraseV2, {
      scryptWorkFactor: TEST_SCRYPT_WORK_FACTOR,
    });
    const openedRecovery = await openPassphraseBundle(reencryptedBundle.bytes, passphraseV2);
    expect(openedRecovery).toBe(recoveryV2);
    const reimported = await importKeySetFromRecoveryFile(openedRecovery);
    expect(reimported.keys.map((k) => k.recipient)).toEqual([
      activeV1.recipient,
      activeV2.recipient,
    ]);

    // 7. Archive inspector validates ZIP magic signature and filename stripping
    const summary = await inspectDecryptedArchive(dec2Latest);
    expect(summary.isValidZip).toBe(true);
    expect(summary.sizeBytes).toBe(plainZip2.byteLength);
    expect(unlockedArchiveFilename("brew-bruvs-backup-2026-12-03.zip.age")).toBe(
      "brew-bruvs-backup-2026-12-03.zip",
    );
  });
});

describe("iOS iCloud Drive backup entitlements (app.json)", () => {
  it("declares iCloud Drive container entitlements while keeping export compliance intact", () => {
    const appJson = JSON.parse(readFileSync(resolve(APP_ROOT, "app.json"), "utf8")) as {
      expo: {
        ios: {
          usesIcloudStorage: boolean;
          entitlements: Record<string, unknown>;
          infoPlist: Record<string, unknown>;
        };
      };
    };

    expect(appJson.expo.ios.usesIcloudStorage).toBe(true);
    expect(
      appJson.expo.ios.entitlements["com.apple.developer.icloud-container-identifiers"],
    ).toEqual(["iCloud.org.brewbruvs.app"]);
    expect(appJson.expo.ios.entitlements["com.apple.developer.icloud-services"]).toEqual([
      "CloudDocuments",
    ]);
    expect(
      appJson.expo.ios.entitlements["com.apple.developer.ubiquity-container-identifiers"],
    ).toEqual(["iCloud.org.brewbruvs.app"]);
    expect(appJson.expo.ios.infoPlist.ITSAppUsesNonExemptEncryption).toBe(false);
    expect(appJson.expo.ios.infoPlist.NSUbiquitousContainers).toBeDefined();
  });
});

describe("BackupSetupWizard UI", () => {
  it("shows web security warning, enforces passphrase strength & acknowledgement, allows server-bundle opt-out, and resets acknowledgement on rotation", async () => {
    const onReadyChange = vi.fn();
    const onExportRecovery = vi.fn(async () => "download" as const);
    const onExportBundle = vi.fn(async () => "download" as const);

    render(
      <ThemeProvider storage={createMemoryStorage()}>
        <BackupSetupWizard
          scryptWorkFactor={TEST_SCRYPT_WORK_FACTOR}
          isWebOverride={true}
          onExportRecoveryFile={onExportRecovery}
          onExportBundleFile={onExportBundle}
          onReadyChange={onReadyChange}
        />
      </ThemeProvider>,
    );

    // Web warning is prominently rendered on web
    expect(screen.getByTestId("backup-web-security-warning").textContent).toContain(
      WEB_APP_BACKUP_WARNING,
    );

    const generateBtn = screen.getByTestId("backup-generate-button") as HTMLButtonElement;
    expect(generateBtn.getAttribute("aria-disabled")).toBe("true");

    // Weak passphrase keeps generate disabled
    fireEvent.change(screen.getByTestId("backup-passphrase-input"), {
      target: { value: "password1234" },
    });
    fireEvent.change(screen.getByTestId("backup-passphrase-confirm-input"), {
      target: { value: "password1234" },
    });
    expect(screen.getByTestId("backup-passphrase-strength-label").textContent).toContain("Weak");
    expect(generateBtn.getAttribute("aria-disabled")).toBe("true");

    // Opt out of storing encrypted passphrase bundle on server
    fireEvent.click(screen.getByTestId("backup-store-bundle-checkbox"));

    // Enter strong matching passphrase
    fireEvent.change(screen.getByTestId("backup-passphrase-input"), {
      target: { value: "copper-kettle-wildflower-stout" },
    });
    fireEvent.change(screen.getByTestId("backup-passphrase-confirm-input"), {
      target: { value: "copper-kettle-wildflower-stout" },
    });
    expect(generateBtn.getAttribute("aria-disabled")).not.toBe("true");

    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(screen.getByTestId("backup-recovery-material-card")).toBeTruthy();
    });

    const v1Recipient = screen.getByTestId("backup-active-recipient").textContent ?? "";
    expect(v1Recipient.startsWith("age1")).toBe(true);

    // Verbatim ADR-0012 acknowledgement text must be present and must block confirm until ticked
    expect(screen.getByTestId("backup-acknowledgement-text").textContent).toBe(
      BACKUP_ACKNOWLEDGEMENT_TEXT,
    );
    const confirmBtn = screen.getByTestId("backup-confirm-ready-button");
    expect(confirmBtn.getAttribute("aria-disabled")).toBe("true");

    // Export recovery & bundle files
    fireEvent.click(screen.getByTestId("backup-download-recovery-button"));
    fireEvent.click(screen.getByTestId("backup-download-bundle-button"));
    await waitFor(() => {
      expect(onExportRecovery).toHaveBeenCalledTimes(1);
      expect(onExportBundle).toHaveBeenCalledTimes(1);
    });

    // Tick acknowledgement and confirm
    fireEvent.click(screen.getByTestId("backup-acknowledgement-checkbox"));
    expect(confirmBtn.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(confirmBtn);

    expect(onReadyChange).toHaveBeenCalledTimes(1);
    const firstPayload = onReadyChange.mock.calls[0]?.[0];
    expect(firstPayload?.keyVersion).toBe(1);
    expect(firstPayload?.storeBundleOnServer).toBe(false);
    expect(firstPayload?.sealedBundle).toBeNull();
    expect(firstPayload?.acknowledgement.version).toBe(BACKUP_ACKNOWLEDGEMENT_VERSION);
    expect(screen.getByTestId("backup-ready-banner")).toBeTruthy();

    // Rotate key -> shows post-rotation warning, updates recipient, and RESETS acknowledgement checkbox
    fireEvent.click(screen.getByTestId("backup-rotate-toggle-button"));
    fireEvent.change(screen.getByTestId("backup-rotate-passphrase-input"), {
      target: { value: "amber-carboy-orchard-meadow-9" },
    });
    fireEvent.change(screen.getByTestId("backup-rotate-confirm-input"), {
      target: { value: "amber-carboy-orchard-meadow-9" },
    });
    fireEvent.click(screen.getByTestId("backup-rotate-submit-button"));

    await waitFor(() => {
      expect(screen.getByTestId("backup-rotation-warning")).toBeTruthy();
      expect(screen.getByTestId("backup-keyset-history-note").textContent).toContain(
        "2 identities",
      );
    });

    const v2Recipient = screen.getByTestId("backup-active-recipient").textContent ?? "";
    expect(v2Recipient).not.toBe(v1Recipient);
    // Acknowledgement MUST be reset after rotation
    expect(screen.getByTestId("backup-confirm-ready-button").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(screen.queryByTestId("backup-ready-banner")).toBeNull();
  });

  it("hides the web security warning when running in the native store app", () => {
    render(
      <ThemeProvider storage={createMemoryStorage()}>
        <BackupSetupWizard isWebOverride={false} />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId("backup-web-security-warning")).toBeNull();
  });

  it("shares real recovery & bundle files on Android/iOS via expo-sharing, surfaces failures without marking saved, and saved files reopen archives", async () => {
    const passphrase = "copper-kettle-wildflower-stout";
    const keySet = await createBackupKeySet();
    const recoveryText = formatRecoveryFile(keySet);
    const bundle = await sealPassphraseBundle(keySet, passphrase, {
      scryptWorkFactor: TEST_SCRYPT_WORK_FACTOR,
    });
    const plainZip = makeFakeZipBytes('{"manifest":"native-share-roundtrip"}');
    const encrypted = await encryptBytesToRecipient(plainZip, getActiveBackupKey(keySet).recipient);

    const originalOS = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    try {
      const savedFiles = new Map<string, Uint8Array>();
      const sharedCalls: Array<{ uri: string; mimeType: string; uti: string }> = [];
      const adapter: BackupNativeShareAdapter = {
        async writeCacheFile(filename, bytes) {
          savedFiles.set(filename, bytes);
          return `file:///cache/${filename}`;
        },
        async isSharingAvailable() {
          return true;
        },
        async shareFile(uri, opts) {
          sharedCalls.push({ uri, mimeType: opts.mimeType, uti: opts.uti });
        },
      };

      const recOutcome = await exportTextFile(
        { filename: "recovery-v1.txt", contents: recoveryText },
        adapter,
      );
      const bundleOutcome = await exportBinaryFile(
        { filename: "bundle-v1.txt.age", bytes: bundle.bytes },
        adapter,
      );
      expect(recOutcome).toBe("share");
      expect(bundleOutcome).toBe("share");
      expect(sharedCalls[0]).toEqual({
        uri: "file:///cache/recovery-v1.txt",
        mimeType: "text/plain",
        uti: "public.plain-text",
      });
      expect(sharedCalls[1]).toEqual({
        uri: "file:///cache/bundle-v1.txt.age",
        mimeType: "application/octet-stream",
        uti: "public.data",
      });

      // Reopen the exact saved files and verify BOTH decrypt the archive
      const reopenedRecovery = new TextDecoder().decode(savedFiles.get("recovery-v1.txt"));
      const reopenedBundle = savedFiles.get("bundle-v1.txt.age") ?? new Uint8Array();
      expect(await decryptArchiveWithRecoveryFile(encrypted, reopenedRecovery)).toEqual(plainZip);
      expect(
        await decryptArchiveWithPassphraseBundle(encrypted, reopenedBundle, passphrase),
      ).toEqual(plainZip);

      // When native sharing is unavailable, export MUST fail loudly
      await expect(
        exportBinaryFile(
          { filename: "bundle-v1.txt.age", bytes: bundle.bytes },
          { ...adapter, isSharingAvailable: async () => false },
        ),
      ).rejects.toThrow(/NOT saved/i);
    } finally {
      Object.defineProperty(Platform, "OS", { value: originalOS, configurable: true });
    }

    // In the wizard UI, a failed export shows an error and does NOT mark the button saved
    render(
      <ThemeProvider storage={createMemoryStorage()}>
        <BackupSetupWizard
          scryptWorkFactor={TEST_SCRYPT_WORK_FACTOR}
          isWebOverride={false}
          onExportRecoveryFile={async () => {
            throw new Error("Share sheet failed");
          }}
        />
      </ThemeProvider>,
    );
    fireEvent.change(screen.getByTestId("backup-passphrase-input"), {
      target: { value: passphrase },
    });
    fireEvent.change(screen.getByTestId("backup-passphrase-confirm-input"), {
      target: { value: passphrase },
    });
    fireEvent.click(screen.getByTestId("backup-generate-button"));
    await waitFor(() => {
      expect(screen.getByTestId("backup-download-recovery-button")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("backup-download-recovery-button"));
    await waitFor(() => {
      expect(screen.getByTestId("backup-setup-error").textContent).toContain("Share sheet failed");
    });
    expect(screen.getByTestId("backup-download-recovery-button").textContent).not.toContain("✓");
  });

  it("opens a real print dialog via iframe on web and clears import busy state when file picker is canceled", async () => {
    // 1. Test iframe-based web print action
    const printSpy = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === "iframe") {
        const iframeEl = el as HTMLIFrameElement;
        const fakeDoc = {
          written: "",
          open() {},
          write(html: string) {
            this.written += html;
          },
          close() {},
        };
        Object.defineProperty(iframeEl, "contentDocument", { value: fakeDoc, configurable: true });
        Object.defineProperty(iframeEl, "contentWindow", {
          value: {
            document: fakeDoc,
            focus() {},
            print: printSpy,
            addEventListener() {},
          },
          configurable: true,
        });
      }
      return el;
    }) as typeof document.createElement);

    try {
      const outcome = await printRecoveryFile("AGE-SECRET-KEY-1TEST", "recovery.txt");
      expect(outcome).toBe("print");
      expect(printSpy).toHaveBeenCalledTimes(1);
    } finally {
      createSpy.mockRestore();
    }

    // 2. Test canceling the web file picker resolves null, clears busy state, and allows reopening a second time
    const createdInputs: HTMLInputElement[] = [];
    const inputCreateSpy = vi.spyOn(document, "createElement").mockImplementation(((
      tagName: string,
    ) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === "input") {
        const inputEl = el as HTMLInputElement;
        inputEl.click = () => {
          createdInputs.push(inputEl);
        };
      }
      return el;
    }) as typeof document.createElement);

    try {
      const firstPick = pickTextFile();
      expect(createdInputs).toHaveLength(1);
      createdInputs[0]?.dispatchEvent(new Event("cancel"));
      expect(await firstPick).toBeNull();

      // Now verify the wizard clears busy state on cancel and can open the picker a second time
      render(
        <ThemeProvider storage={createMemoryStorage()}>
          <BackupSetupWizard
            scryptWorkFactor={TEST_SCRYPT_WORK_FACTOR}
            onPickRecoveryFile={pickTextFile}
          />
        </ThemeProvider>,
      );

      const importBtn = screen.getByTestId("backup-import-existing-button");
      fireEvent.click(importBtn);
      await waitFor(() => {
        expect(createdInputs).toHaveLength(2);
      });
      // Cancel first click in wizard
      createdInputs[1]?.dispatchEvent(new Event("cancel"));
      await waitFor(() => {
        expect(importBtn.getAttribute("aria-disabled")).not.toBe("true");
        expect(importBtn.textContent).toContain("Load existing recovery file");
      });

      // Click import a second time — picker opens cleanly again!
      fireEvent.click(importBtn);
      await waitFor(() => {
        expect(createdInputs).toHaveLength(3);
      });
      createdInputs[2]?.dispatchEvent(new Event("cancel"));
      await waitFor(() => {
        expect(importBtn.getAttribute("aria-disabled")).not.toBe("true");
      });
    } finally {
      inputCreateSpy.mockRestore();
    }
  });
});

describe("LocalRestoreVerifier UI", () => {
  it("decrypts a real age-encrypted ZIP archive locally using a passphrase bundle and reports ZIP validity", async () => {
    const passphrase = "copper-kettle-wildflower-stout";
    const keySet = await createBackupKeySet();
    const bundle = await sealPassphraseBundle(keySet, passphrase, {
      scryptWorkFactor: TEST_SCRYPT_WORK_FACTOR,
    });
    const plainZip = makeFakeZipBytes('{"manifest":"local-test"}');
    const encrypted = await encryptBytesToRecipient(plainZip, getActiveBackupKey(keySet).recipient);
    const onExportZip = vi.fn(async (_opts: { filename: string; bytes: Uint8Array }) => "download");

    render(
      <ThemeProvider storage={createMemoryStorage()}>
        <LocalRestoreVerifier
          isWebOverride={true}
          onPickArchiveFile={async () => ({
            name: "brew-bruvs-backup-2026-12-03.zip.age",
            bytes: encrypted,
          })}
          onPickBundleFile={async () => ({
            name: "brew-bruvs-recovery-bundle-v1.txt.age",
            bytes: bundle.bytes,
          })}
          onExportDecryptedZip={onExportZip}
        />
      </ThemeProvider>,
    );

    expect(screen.getByTestId("restore-web-security-warning")).toBeTruthy();

    fireEvent.click(screen.getByTestId("restore-pick-archive-button"));
    await waitFor(() => {
      expect(screen.getByTestId("restore-selected-archive").textContent).toContain(
        "brew-bruvs-backup-2026-12-03.zip.age",
      );
    });

    fireEvent.click(screen.getByText("Passphrase Bundle (.txt.age)"));
    fireEvent.click(screen.getByTestId("restore-pick-bundle-button"));
    await waitFor(() => {
      expect(screen.getByTestId("restore-selected-bundle").textContent).toContain(
        "brew-bruvs-recovery-bundle-v1.txt.age",
      );
    });

    // Wrong passphrase shows clean error
    fireEvent.change(screen.getByTestId("restore-passphrase-input"), {
      target: { value: "not-the-right-passphrase" },
    });
    fireEvent.click(screen.getByTestId("restore-decrypt-button"));
    await waitFor(() => {
      expect(screen.getByTestId("restore-error-banner").textContent).toContain(
        "Could not unlock passphrase bundle",
      );
    });

    // Right passphrase decrypts and validates ZIP signature
    fireEvent.change(screen.getByTestId("restore-passphrase-input"), {
      target: { value: passphrase },
    });
    fireEvent.click(screen.getByTestId("restore-decrypt-button"));
    await waitFor(() => {
      expect(screen.getByTestId("restore-result-format").textContent).toBe("Valid ZIP archive");
    });

    // Passphrase input cleared from memory after unlock
    expect((screen.getByTestId("restore-passphrase-input") as HTMLInputElement).value).toBe("");

    fireEvent.click(screen.getByTestId("restore-download-zip-button"));
    await waitFor(() => {
      expect(onExportZip).toHaveBeenCalledTimes(1);
    });
    expect(onExportZip.mock.calls[0]?.[0]).toEqual({
      filename: "brew-bruvs-backup-2026-12-03.zip",
      bytes: plainZip,
    });
  });
});
