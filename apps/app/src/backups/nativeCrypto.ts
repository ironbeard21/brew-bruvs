// SPDX-License-Identifier: AGPL-3.0-or-later

export interface NativeScryptParams {
  N: number;
  r: number;
  p: number;
  dkLen: number;
  maxmem: number;
}

export interface NativeCryptoBackend {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
  sha256(bytes: Uint8Array): Promise<ArrayBuffer>;
  scrypt(password: Uint8Array, salt: Uint8Array, params: NativeScryptParams): Promise<Uint8Array>;
  chacha20Poly1305Encrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array;
  chacha20Poly1305Decrypt(
    key: Uint8Array,
    nonce: Uint8Array,
    ciphertextAndTag: Uint8Array,
  ): Uint8Array | null;
}

/**
 * Web / Node default: returns `null` so web keeps pure-JS `age-encryption` (fast in V8)
 * and uses native WebCrypto (`globalThis.crypto`). On iOS and Android, Metro resolves
 * `nativeCrypto.native.ts`, which provides off-thread native OpenSSL scrypt, CSPRNG,
 * SHA-256, and ChaCha20-Poly1305 via `react-native-quick-crypto`.
 */
export async function loadNativeCryptoBackend(): Promise<NativeCryptoBackend | null> {
  return null;
}
