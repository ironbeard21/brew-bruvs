// SPDX-License-Identifier: AGPL-3.0-or-later
import QuickCrypto, { Buffer as QuickBuffer } from "react-native-quick-crypto";
import type { NativeCryptoBackend, NativeScryptParams } from "./nativeCrypto";

function toExactUint8Array(buf: Uint8Array): Uint8Array {
  const out = new Uint8Array(buf.byteLength);
  out.set(buf);
  return out;
}

function toQuickBuffer(bytes: Uint8Array): QuickBuffer {
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return QuickBuffer.from(ab);
}

let cachedBackend: NativeCryptoBackend | null = null;

/**
 * Native iOS & Android crypto backend backed by `react-native-quick-crypto`
 * (OpenSSL 3 via Nitro Modules C++ JSI). `scrypt` runs asynchronously off the
 * JS thread on Nitro's native worker pool so the UI never freezes.
 */
export async function loadNativeCryptoBackend(): Promise<NativeCryptoBackend | null> {
  if (cachedBackend) return cachedBackend;

  cachedBackend = {
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      return QuickCrypto.getRandomValues(
        array as unknown as Parameters<typeof QuickCrypto.getRandomValues>[0],
      ) as unknown as T;
    },

    async sha256(bytes: Uint8Array): Promise<ArrayBuffer> {
      const digest = QuickCrypto.createHash("sha256").update(toQuickBuffer(bytes)).digest();
      const out = new ArrayBuffer(digest.byteLength);
      new Uint8Array(out).set(digest);
      return out;
    },

    scrypt(
      password: Uint8Array,
      salt: Uint8Array,
      params: NativeScryptParams,
    ): Promise<Uint8Array> {
      return new Promise<Uint8Array>((resolve, reject) => {
        QuickCrypto.scrypt(
          toQuickBuffer(password),
          toQuickBuffer(salt),
          params.dkLen,
          {
            N: params.N,
            r: params.r,
            p: params.p,
            maxmem: params.maxmem,
          },
          (err, derivedKey) => {
            if (err) {
              reject(err);
              return;
            }
            if (!derivedKey) {
              reject(new Error("Native scrypt returned an empty key."));
              return;
            }
            resolve(toExactUint8Array(derivedKey));
          },
        );
      });
    },

    chacha20Poly1305Encrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array {
      const cipher = QuickCrypto.createCipheriv(
        "chacha20-poly1305",
        toQuickBuffer(key),
        toQuickBuffer(nonce),
        { authTagLength: 16 },
      );
      const enc1 = cipher.update(toQuickBuffer(plaintext));
      const enc2 = cipher.final();
      const tag = cipher.getAuthTag();
      const out = new Uint8Array(enc1.byteLength + enc2.byteLength + tag.byteLength);
      out.set(enc1, 0);
      out.set(enc2, enc1.byteLength);
      out.set(tag, enc1.byteLength + enc2.byteLength);
      return out;
    },

    chacha20Poly1305Decrypt(
      key: Uint8Array,
      nonce: Uint8Array,
      ciphertextAndTag: Uint8Array,
    ): Uint8Array | null {
      if (ciphertextAndTag.byteLength < 16) return null;
      const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.byteLength - 16);
      const tag = ciphertextAndTag.subarray(ciphertextAndTag.byteLength - 16);
      try {
        const decipher = QuickCrypto.createDecipheriv(
          "chacha20-poly1305",
          toQuickBuffer(key),
          toQuickBuffer(nonce),
          { authTagLength: 16 },
        );
        decipher.setAuthTag(toQuickBuffer(tag));
        const dec1 = decipher.update(toQuickBuffer(ciphertext));
        const dec2 = decipher.final();
        const out = new Uint8Array(dec1.byteLength + dec2.byteLength);
        out.set(dec1, 0);
        out.set(dec2, dec1.byteLength);
        return out;
      } catch {
        return null;
      }
    },
  };

  return cachedBackend;
}
