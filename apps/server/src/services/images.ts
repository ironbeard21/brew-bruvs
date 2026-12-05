// SPDX-License-Identifier: AGPL-3.0-or-later
// Uploaded images: the type is read from the bytes, never the file name or the request's
// Content-Type, and EXIF, XMP, comments and text are cut out before anything is stored. Pure
// byte walking, no decoding: files that don't parse as their container are refused.

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export type ImageType = "image/png" | "image/jpeg" | "image/webp";
export const EXTENSIONS: Record<ImageType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export type CleanImage =
  | { ok: true; contentType: ImageType; bytes: Uint8Array }
  | { ok: false; error: "unsupported_type" | "invalid_image" };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n));

export function sniffImage(b: Uint8Array): ImageType | null {
  if (b.length >= 8 && PNG_SIGNATURE.every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    return "image/webp";
  }
  return null;
}

/** Sniffs the type and returns the image without its metadata. */
export function cleanImage(bytes: Uint8Array): CleanImage {
  const contentType = sniffImage(bytes);
  if (!contentType) return { ok: false, error: "unsupported_type" };
  const strip = { "image/png": stripPng, "image/jpeg": stripJpeg, "image/webp": stripWebp };
  const out = strip[contentType](bytes);
  return out ? { ok: true, contentType, bytes: out } : { ok: false, error: "invalid_image" };
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// PNG: image data, colour and animation chunks stay; text (tEXt, zTXt, iTXt), eXIf, tIME and
// anything private go. Everything after IEND goes too.
const PNG_KEEP = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "cHRM",
  "gAMA",
  "iCCP",
  "sBIT",
  "sRGB",
  "bKGD",
  "pHYs",
  "acTL",
  "fcTL",
  "fdAT",
]);

function stripPng(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts = [b.subarray(0, 8)];
  let at = 8;
  let first = true;
  while (at + 12 <= b.length) {
    const length = view.getUint32(at);
    const type = ascii(b, at + 4, 4);
    const end = at + 12 + length;
    if (end > b.length) return null;
    if (first && type !== "IHDR") return null;
    first = false;
    if (PNG_KEEP.has(type)) parts.push(b.subarray(at, end));
    at = end;
    if (type === "IEND") return parts.length > 2 ? concat(parts) : null;
  }
  return null;
}

// JPEG: APP0 (JFIF), APP2 ICC profiles and APP14 (Adobe colour transform) stay; the other APPn
// segments (EXIF, XMP, maker notes) and comments go. Scan data is copied as is, and the walk
// picks up again at the next marker, so progressive files keep every scan. Stops at EOI.
function keepJpegSegment(marker: number, b: Uint8Array, dataAt: number): boolean {
  if (marker === 0xfe) return false; // COM
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0 || marker === 0xee) return true;
  return marker === 0xe2 && ascii(b, dataAt, 12) === "ICC_PROFILE\0";
}

function stripJpeg(b: Uint8Array): Uint8Array | null {
  const parts = [b.subarray(0, 2)];
  let at = 2;
  while (at < b.length) {
    if (b[at] !== 0xff) return null;
    while (b[at] === 0xff) at++; // fill bytes
    const marker = b[at++];
    if (marker === undefined) return null;
    if (marker === 0xd9) {
      parts.push(new Uint8Array([0xff, 0xd9]));
      return concat(parts);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(new Uint8Array([0xff, marker]));
      continue;
    }
    if (at + 2 > b.length) return null;
    const length = ((b[at] as number) << 8) | (b[at + 1] as number);
    const end = at + length;
    if (length < 2 || end > b.length) return null;
    if (keepJpegSegment(marker, b, at + 2)) parts.push(b.subarray(at - 2, end));
    at = end;
    if (marker === 0xda) {
      // Entropy-coded data runs to the next marker that isn't a stuffed 0xFF00 or a restart.
      const start = at;
      while (at < b.length) {
        if (b[at] === 0xff) {
          const next = b[at + 1];
          if (next === undefined) return null;
          if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break;
        }
        at++;
      }
      parts.push(b.subarray(start, at));
    }
  }
  return null;
}

// WebP: image, alpha, animation and ICC chunks stay; EXIF, XMP and unknown chunks go, and the
// VP8X header stops announcing them.
const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function stripWebp(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const riffEnd = 8 + view.getUint32(4, true);
  if (riffEnd > b.length) return null;
  const parts: Uint8Array[] = [];
  let at = 12;
  let image = false;
  while (at + 8 <= riffEnd) {
    const type = ascii(b, at, 4);
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    if (end > riffEnd) return null;
    if (WEBP_KEEP.has(type)) {
      const chunk = b.slice(at, end);
      if (type === "VP8X" && size >= 1) chunk[8] = (chunk[8] as number) & ~(VP8X_EXIF | VP8X_XMP);
      if (type === "VP8 " || type === "VP8L" || type === "ANMF") image = true;
      parts.push(chunk);
    }
    at = end;
  }
  if (at !== riffEnd || !image) return null;
  const body = concat(parts);
  const header = new Uint8Array(12);
  header.set(b.subarray(0, 12));
  new DataView(header.buffer).setUint32(4, body.length + 4, true);
  return concat([header, body]);
}
