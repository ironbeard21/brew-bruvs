// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  BEVERAGE_LABELS,
  formatCreditLine,
  getLabelSize,
  type LabelDraft,
  type LabelPalette,
  mmToPixels,
  PRINT_DPI,
} from "./labelModel";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const METERS_PER_INCH = 0.0254;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const idx = (c ^ (bytes[i] ?? 0)) & 0xff;
    c = (CRC_TABLE[idx] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + (bytes[i] ?? 0)) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) |
      ((buf[offset + 1] ?? 0) << 16) |
      ((buf[offset + 2] ?? 0) << 8) |
      (buf[offset + 3] ?? 0)) >>>
    0
  );
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  writeU32BE(out, 0, data.byteLength);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i) & 0xff;
  }
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.byteLength));
  writeU32BE(out, 8 + data.byteLength, crc);
  return out;
}

function buildPhysChunk(dpi: number): Uint8Array {
  const ppm = Math.max(1, Math.round(dpi / METERS_PER_INCH));
  const data = new Uint8Array(9);
  writeU32BE(data, 0, ppm);
  writeU32BE(data, 4, ppm);
  data[8] = 1; // unit specifier: meters
  return makeChunk("pHYs", data);
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Injects (or replaces) a PNG `pHYs` chunk right after `IHDR` encoding the physical
 * print density in pixels-per-meter (e.g. 300 DPI -> 11811 px/m).
 */
export function injectPngDpi(pngBytes: Uint8Array, dpi = PRINT_DPI): Uint8Array {
  if (!hasPngSignature(pngBytes)) {
    throw new Error("Invalid PNG data: missing PNG signature.");
  }
  const chunks: Uint8Array[] = [PNG_SIGNATURE];
  const physChunk = buildPhysChunk(dpi);
  let insertedPhys = false;
  let offset = 8;

  while (offset + 12 <= pngBytes.byteLength) {
    const length = readU32BE(pngBytes, offset);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > pngBytes.byteLength) {
      throw new Error("Invalid PNG data: truncated chunk.");
    }
    const type = String.fromCharCode(
      pngBytes[offset + 4] ?? 0,
      pngBytes[offset + 5] ?? 0,
      pngBytes[offset + 6] ?? 0,
      pngBytes[offset + 7] ?? 0,
    );
    if (type !== "pHYs") {
      chunks.push(pngBytes.subarray(offset, chunkEnd));
      if (type === "IHDR") {
        chunks.push(physChunk);
        insertedPhys = true;
      }
    }
    offset = chunkEnd;
  }

  if (!insertedPhys) {
    throw new Error("Invalid PNG data: missing IHDR chunk.");
  }

  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.byteLength;
  }
  return out;
}

export interface PngPhysicalDensity {
  xPpm: number;
  yPpm: number;
  unit: number;
  dpi: number;
}

/** Reads the `pHYs` chunk from a PNG byte buffer if present. */
export function readPngDpi(pngBytes: Uint8Array): PngPhysicalDensity | null {
  if (!hasPngSignature(pngBytes)) return null;
  let offset = 8;
  while (offset + 12 <= pngBytes.byteLength) {
    const length = readU32BE(pngBytes, offset);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > pngBytes.byteLength) return null;
    const type = String.fromCharCode(
      pngBytes[offset + 4] ?? 0,
      pngBytes[offset + 5] ?? 0,
      pngBytes[offset + 6] ?? 0,
      pngBytes[offset + 7] ?? 0,
    );
    if (type === "pHYs" && length === 9) {
      const xPpm = readU32BE(pngBytes, offset + 8);
      const yPpm = readU32BE(pngBytes, offset + 12);
      const unit = pngBytes[offset + 16] ?? 0;
      return {
        xPpm,
        yPpm,
        unit,
        dpi: unit === 1 ? Math.round(xPpm * METERS_PER_INCH) : 0,
      };
    }
    offset = chunkEnd;
  }
  return null;
}

// ── Pure-TypeScript 4-bit indexed 300-DPI PNG renderer for native phones ──────

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) return [0, 0, 0];
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return [0, 0, 0];
  return [r, g, b];
}

// 5x7 uppercase/ASCII bitmap glyphs (7 rows of 5-bit masks).
const FONT_5X7: Record<string, readonly number[]> = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  "!": [4, 4, 4, 4, 4, 0, 4],
  '"': [10, 10, 0, 0, 0, 0, 0],
  "#": [10, 31, 10, 10, 31, 10, 0],
  "%": [25, 26, 2, 4, 8, 11, 19],
  "&": [12, 18, 20, 8, 21, 18, 13],
  "'": [4, 4, 0, 0, 0, 0, 0],
  "(": [2, 4, 8, 8, 8, 4, 2],
  ")": [8, 4, 2, 2, 2, 4, 8],
  "*": [0, 4, 21, 14, 21, 4, 0],
  "+": [0, 4, 4, 31, 4, 4, 0],
  ",": [0, 0, 0, 0, 0, 4, 8],
  "-": [0, 0, 0, 14, 0, 0, 0],
  ".": [0, 0, 0, 0, 0, 0, 4],
  "/": [1, 2, 2, 4, 8, 8, 16],
  "0": [14, 17, 19, 21, 25, 17, 14],
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 6, 8, 16, 31],
  "3": [30, 1, 1, 14, 1, 1, 30],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  ":": [0, 4, 0, 0, 0, 4, 0],
  ";": [0, 4, 0, 0, 0, 4, 8],
  "<": [2, 4, 8, 16, 8, 4, 2],
  "=": [0, 0, 31, 0, 31, 0, 0],
  ">": [8, 4, 2, 1, 2, 4, 8],
  "?": [14, 17, 1, 2, 4, 0, 4],
  "@": [14, 17, 23, 21, 23, 16, 14],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 18, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  "[": [14, 8, 8, 8, 8, 8, 14],
  "]": [14, 2, 2, 2, 2, 2, 14],
  _: [0, 0, 0, 0, 0, 0, 31],
  "·": [0, 0, 0, 4, 0, 0, 0],
};

function glyphForChar(ch: string): readonly number[] {
  if (ch === "·" || ch === "•") return FONT_5X7["·"] ?? [0, 0, 0, 4, 0, 0, 0];
  if (ch === "–" || ch === "—") return FONT_5X7["-"] ?? [0, 0, 0, 14, 0, 0, 0];
  const base = ch
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  return FONT_5X7[base] ?? FONT_5X7[ch.toUpperCase()] ?? FONT_5X7[" "] ?? [0, 0, 0, 0, 0, 0, 0];
}

/**
 * Returns true only when every character in `value` can be drawn accurately by the
 * built-in ASCII bitmap font (without stripping diacritics or dropping non-Latin scripts).
 */
export function canRenderBitmapText(value: string): boolean {
  for (const ch of value.normalize("NFC")) {
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") continue;
    if (ch === "·" || ch === "•" || ch === "–" || ch === "—") continue;
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code > 0x7e) {
      return false;
    }
    if (!FONT_5X7[ch.toUpperCase()]) {
      return false;
    }
  }
  return true;
}

function wrapAllText(value: string, maxCharsPerLine: number): string[] {
  const clean = value.trim().replace(/\s+/g, " ");
  if (!clean) return [];
  const limit = Math.max(8, maxCharsPerLine);
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > limit) {
      if (current) {
        lines.push(current);
        current = "";
      }
      for (let i = 0; i < word.length; i += limit) {
        lines.push(word.slice(i, i + limit));
      }
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= limit) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function zlibStored(raw: Uint8Array): Uint8Array {
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.byteLength / MAX_BLOCK));
  const out = new Uint8Array(2 + raw.byteLength + blockCount * 5 + 4);
  // zlib header (CM=8 deflate, CINFO=7 32K window, FCHECK makes header % 31 === 0)
  out[0] = 0x78;
  out[1] = 0x01;
  let inOff = 0;
  let outOff = 2;
  for (let b = 0; b < blockCount; b += 1) {
    const remaining = raw.byteLength - inOff;
    const len = Math.min(MAX_BLOCK, remaining);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    out[outOff] = isFinal; // BFINAL | BTYPE=00 (stored)
    out[outOff + 1] = len & 0xff;
    out[outOff + 2] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    out[outOff + 3] = nlen & 0xff;
    out[outOff + 4] = (nlen >>> 8) & 0xff;
    outOff += 5;
    out.set(raw.subarray(inOff, inOff + len), outOff);
    inOff += len;
    outOff += len;
  }
  writeU32BE(out, outOff, adler32(raw));
  return out;
}

/**
 * Pure-TypeScript 4-bit indexed 300-DPI PNG renderer for native iOS/Android
 * (and fallback when HTML5 canvas is unavailable). Embeds exact `pHYs` print density
 * and wraps the full recipe credit without truncation.
 */
export function renderLabelPngBytes(
  draft: LabelDraft,
  palette: LabelPalette,
  dpi = PRINT_DPI,
): Uint8Array {
  if (draft.credit && !canRenderBitmapText(formatCreditLine(draft.credit))) {
    throw new Error(
      "Native PNG export cannot faithfully draw accented or non-Latin characters in this recipe's attribution. Export as Print-ready PDF instead (full Unicode font support), or export PNG from the web app.",
    );
  }
  const size = getLabelSize(draft.sizeId);
  const w = mmToPixels(size.widthMm, dpi);
  const h = mmToPixels(size.heightMm, dpi);

  // Palette indices 0..6
  const BG = 0;
  const SURFACE = 1;
  const BORDER = 2;
  const ACCENT = 3;
  const ACCENT_TEXT = 4;
  const TEXT = 5;
  const MUTED = 6;

  const paletteColors = [
    palette.background,
    palette.surface,
    palette.border,
    palette.accent,
    palette.accentText,
    palette.text,
    palette.textMuted,
  ];

  // 4-bit packed scanlines: 1 filter byte (0) + ceil(w / 2) bytes per row
  const rowBytes = 1 + Math.ceil(w / 2);
  const raw = new Uint8Array(rowBytes * h);

  const setPixel = (x: number, y: number, colorIdx: number) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const rowStart = y * rowBytes + 1;
    const byteIdx = rowStart + (x >>> 1);
    const cur = raw[byteIdx] ?? 0;
    if ((x & 1) === 0) {
      raw[byteIdx] = (colorIdx << 4) | (cur & 0x0f);
    } else {
      raw[byteIdx] = (cur & 0xf0) | (colorIdx & 0x0f);
    }
  };

  const fillRect = (x: number, y: number, rw: number, rh: number, colorIdx: number) => {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(w, Math.round(x + rw));
    const y1 = Math.min(h, Math.round(y + rh));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        setPixel(px, py, colorIdx);
      }
    }
  };

  const strokeRect = (
    x: number,
    y: number,
    rw: number,
    rh: number,
    thickness: number,
    colorIdx: number,
  ) => {
    fillRect(x, y, rw, thickness, colorIdx);
    fillRect(x, y + rh - thickness, rw, thickness, colorIdx);
    fillRect(x, y, thickness, rh, colorIdx);
    fillRect(x + rw - thickness, y, thickness, rh, colorIdx);
  };

  const drawCenteredText = (
    text: string,
    centerX: number,
    topY: number,
    scale: number,
    colorIdx: number,
  ) => {
    const chars = Array.from(text);
    if (chars.length === 0) return;
    const charStep = 6 * scale;
    const totalW = chars.length * charStep - scale;
    let cursorX = Math.round(centerX - totalW / 2);
    for (const ch of chars) {
      const glyph = glyphForChar(ch);
      for (let gy = 0; gy < 7; gy += 1) {
        const rowMask = glyph[gy] ?? 0;
        if (rowMask === 0) continue;
        for (let gx = 0; gx < 5; gx += 1) {
          if ((rowMask & (1 << (4 - gx))) !== 0) {
            fillRect(cursorX + gx * scale, topY + gy * scale, scale, scale, colorIdx);
          }
        }
      }
      cursorX += charStep;
    }
  };

  const pad = Math.round(Math.min(w, h) * 0.055);
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const cx = Math.round(w / 2);

  // Background is index 0 (raw starts zero-filled -> already BG!)
  const isModern = draft.templateId === "modern-band";
  const isCellar = draft.templateId === "cellar-reserve";

  if (isModern) {
    const bandH = Math.round(h * 0.19);
    fillRect(0, 0, w, bandH, ACCENT);
    fillRect(
      pad,
      bandH + Math.round(pad * 0.5),
      innerW,
      h - bandH - Math.round(pad * 1.5),
      SURFACE,
    );
    strokeRect(
      pad,
      bandH + Math.round(pad * 0.5),
      innerW,
      h - bandH - Math.round(pad * 1.5),
      4,
      BORDER,
    );
    const bandScale = Math.max(3, Math.round(Math.min(w, h) / 260));
    drawCenteredText(
      `${(draft.producer || "HOMEBREWED").toUpperCase()} · ${BEVERAGE_LABELS[draft.beverage].toUpperCase()}`,
      cx,
      Math.round(bandH / 2 - (7 * bandScale) / 2),
      bandScale,
      ACCENT_TEXT,
    );
  } else {
    fillRect(pad, pad, innerW, innerH, SURFACE);
    strokeRect(pad, pad, innerW, innerH, isCellar ? 4 : 7, isCellar ? BORDER : ACCENT);
    strokeRect(pad + 14, pad + 14, innerW - 28, innerH - 28, 3, isCellar ? ACCENT : BORDER);
    const headerScale = Math.max(3, Math.round(Math.min(w, h) / 280));
    drawCenteredText(
      `${(draft.producer || "HOMEBREWED").toUpperCase()} · ${BEVERAGE_LABELS[draft.beverage].toUpperCase()}`,
      cx,
      pad + Math.round(innerH * 0.08),
      headerScale,
      isCellar ? MUTED : ACCENT,
    );
  }

  // Title & subtitle
  const titleScale = Math.max(6, Math.round(Math.min(w, h) / 115));
  const subScale = Math.max(3, Math.round(titleScale * 0.52));
  const maxTitleChars = Math.max(12, Math.floor((innerW * 0.86) / (6 * titleScale)));
  const titleLines = wrapAllText(draft.title || "Untitled Brew", maxTitleChars).slice(0, 2);
  let yCursor = Math.round(h * 0.3);
  for (const line of titleLines) {
    drawCenteredText(line, cx, yCursor, titleScale, TEXT);
    yCursor += titleScale * 9;
  }
  if (draft.subtitle.trim()) {
    const subLines = wrapAllText(
      draft.subtitle,
      Math.floor((innerW * 0.86) / (6 * subScale)),
    ).slice(0, 2);
    for (const line of subLines) {
      drawCenteredText(line, cx, yCursor + subScale, subScale, MUTED);
      yCursor += subScale * 9;
    }
  }

  // Stats boxes
  const statItems: Array<{ label: string; value: string }> = [];
  if (draft.abv.trim()) statItems.push({ label: "ABV", value: draft.abv.trim() });
  if (draft.og.trim()) statItems.push({ label: "OG", value: draft.og.trim() });
  if (draft.fg.trim()) statItems.push({ label: "FG", value: draft.fg.trim() });
  if (draft.ibu.trim()) statItems.push({ label: "IBU", value: draft.ibu.trim() });
  if (draft.srm.trim()) {
    statItems.push({
      label: draft.srm.toUpperCase().includes("EBC") ? "COLOR" : "SRM",
      value: draft.srm.trim(),
    });
  }

  const statsY = Math.round(h * 0.58);
  const statLabelScale = Math.max(2, Math.round(Math.min(w, h) / 360));
  const statValScale = Math.max(3, Math.round(Math.min(w, h) / 240));
  if (statItems.length > 0) {
    const gap = Math.round(innerW * 0.02);
    const rowW = Math.round(innerW * 0.86);
    const boxW = Math.floor((rowW - gap * (statItems.length - 1)) / statItems.length);
    const boxH = Math.round(statValScale * 18);
    const startX = Math.round(cx - rowW / 2);
    statItems.forEach((stat, idx) => {
      const bx = startX + idx * (boxW + gap);
      const hi = isModern && idx === 0;
      fillRect(bx, statsY, boxW, boxH, hi ? ACCENT : BG);
      strokeRect(bx, statsY, boxW, boxH, 2, BORDER);
      drawCenteredText(
        stat.label,
        bx + Math.round(boxW / 2),
        statsY + statValScale * 2,
        statLabelScale,
        hi ? ACCENT_TEXT : MUTED,
      );
      drawCenteredText(
        stat.value,
        bx + Math.round(boxW / 2),
        statsY + statValScale * 8,
        statValScale,
        hi ? ACCENT_TEXT : TEXT,
      );
    });
  }

  // Footer: full un-truncated wrapped credit + volume/date
  const creditScale = Math.max(2, Math.round(Math.min(w, h) / 420));
  const creditCharsPerLine = Math.max(18, Math.floor((innerW * 0.86) / (6 * creditScale)));
  const creditLines = draft.credit
    ? wrapAllText(formatCreditLine(draft.credit), creditCharsPerLine)
    : [];
  const creditLineH = creditScale * 9;
  const creditBlockH = creditLines.length * creditLineH;
  const creditStartY = h - pad - 20 - creditBlockH;

  creditLines.forEach((line, idx) => {
    drawCenteredText(line, cx, creditStartY + idx * creditLineH, creditScale, MUTED);
  });

  const metaScale = Math.max(2, Math.round(Math.min(w, h) / 330));
  const metaLine = [draft.volumeLabel.trim(), draft.packagedDate.trim()]
    .filter(Boolean)
    .join(" · ");
  if (metaLine) {
    const metaY =
      creditLines.length > 0 ? creditStartY - metaScale * 11 : h - pad - 24 - metaScale * 8;
    drawCenteredText(metaLine, cx, metaY, metaScale, TEXT);
  }

  // Build IHDR, PLTE, pHYs (300 DPI), IDAT, IEND
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, w);
  writeU32BE(ihdr, 4, h);
  ihdr[8] = 4; // 4-bit depth
  ihdr[9] = 3; // indexed color (palette)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const plte = new Uint8Array(paletteColors.length * 3);
  paletteColors.forEach((hex, idx) => {
    const [r, g, b] = parseHexRgb(hex);
    plte[idx * 3] = r;
    plte[idx * 3 + 1] = g;
    plte[idx * 3 + 2] = b;
  });

  const idatPayload = zlibStored(raw);
  const chunks = [
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("PLTE", plte),
    buildPhysChunk(dpi),
    makeChunk("IDAT", idatPayload),
    makeChunk("IEND", new Uint8Array(0)),
  ];

  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const png = new Uint8Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    png.set(c, off);
    off += c.byteLength;
  }
  return png;
}
