// SPDX-License-Identifier: AGPL-3.0-or-later
// Small hand-built images with metadata in them, for the upload tests.
import { crc32 } from "node:zlib";

const bytes = (...parts: (number[] | Uint8Array | string)[]) =>
  Buffer.concat(
    parts.map((p) =>
      typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p as Uint8Array),
    ),
  );
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

export const SECRET = "GPS 51.5N Ann's kitchen";

function pngChunk(type: string, data: Uint8Array | string) {
  const body = bytes(type, data);
  return bytes(u32be(body.length - 4), body, u32be(crc32(body)));
}

/** A 1×1 PNG with tEXt, eXIf and trailing bytes; `clean` is what should be stored. */
export function png() {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = pngChunk("IHDR", bytes(u32be(1), u32be(1), [8, 2, 0, 0, 0]));
  const idat = pngChunk("IDAT", bytes([0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00]));
  const iend = pngChunk("IEND", "");
  return {
    raw: bytes(
      sig,
      ihdr,
      pngChunk("tEXt", `Author\0${SECRET}`),
      pngChunk("eXIf", SECRET),
      idat,
      iend,
      SECRET,
    ),
    clean: bytes(sig, ihdr, idat, iend),
  };
}

const seg = (marker: number, data: Uint8Array | string) => {
  const body = bytes(data);
  return bytes([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255], body);
};

/** A JPEG skeleton with EXIF, XMP and a comment, and a progressive second scan. */
export function jpeg() {
  const app0 = seg(0xe0, bytes("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0]));
  const icc = seg(0xe2, bytes("ICC_PROFILE\0", [1, 1, 9, 9]));
  const dqt = seg(0xdb, bytes([0], new Array(64).fill(1)));
  const sof = seg(0xc2, bytes([8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
  const sos = seg(0xda, bytes([1, 1, 0, 0, 63, 0]));
  const scan1 = bytes([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]);
  const dht = seg(0xc4, bytes([0], new Array(16).fill(0)));
  const scan2 = bytes([0x78, 0x9a]);
  const eoi = [0xff, 0xd9];
  return {
    raw: bytes(
      [0xff, 0xd8],
      app0,
      seg(0xe1, `Exif\0\0${SECRET}`),
      seg(0xe1, `http://ns.adobe.com/xap/1.0/\0${SECRET}`),
      icc,
      seg(0xfe, SECRET),
      dqt,
      sof,
      sos,
      scan1,
      dht,
      seg(0xfe, SECRET),
      sos,
      scan2,
      eoi,
      SECRET,
    ),
    clean: bytes([0xff, 0xd8], app0, icc, dqt, sof, sos, scan1, dht, sos, scan2, eoi),
  };
}

function riffChunk(type: string, data: Uint8Array | string) {
  const body = bytes(data);
  return bytes(type, u32le(body.length), body, body.length % 2 ? [0] : []);
}

/** A WebP with VP8X announcing EXIF and XMP, and both chunks present. */
export function webp() {
  const vp8x = (flags: number) => riffChunk("VP8X", bytes([flags, 0, 0, 0], [0, 0, 0, 0, 0, 0]));
  const vp8l = riffChunk("VP8L", bytes([0x2f, 0, 0, 0, 0x10, 0x07]));
  const riff = (...chunks: Uint8Array[]) => {
    const body = bytes("WEBP", ...chunks);
    return bytes("RIFF", u32le(body.length), body);
  };
  return {
    raw: riff(vp8x(0x10 | 0x08 | 0x04), vp8l, riffChunk("EXIF", SECRET), riffChunk("XMP ", SECRET)),
    clean: riff(vp8x(0x10), vp8l),
  };
}
