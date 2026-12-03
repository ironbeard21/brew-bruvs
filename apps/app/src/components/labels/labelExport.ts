// SPDX-License-Identifier: AGPL-3.0-or-later
import { Platform, Share } from "react-native";
import {
  BEVERAGE_LABELS,
  bytesToBase64,
  formatCreditLine,
  getLabelSize,
  type LabelArtwork,
  type LabelDraft,
  type LabelPalette,
  labelFilenameSlug,
  mmToPixels,
  mmToPoints,
  PRINT_DPI,
  validateLabelImageBytes,
} from "./labelModel";

export interface LabelStatItem {
  label: string;
  value: string;
}

export function extractLabelStats(draft: LabelDraft): LabelStatItem[] {
  const items: LabelStatItem[] = [];
  if (draft.abv.trim()) items.push({ label: "ABV", value: draft.abv.trim() });
  if (draft.og.trim()) items.push({ label: "OG", value: draft.og.trim() });
  if (draft.fg.trim()) items.push({ label: "FG", value: draft.fg.trim() });
  if (draft.ibu.trim()) items.push({ label: "IBU", value: draft.ibu.trim() });
  if (draft.srm.trim()) {
    const raw = draft.srm.trim();
    const isEbc = raw.toUpperCase().includes("EBC");
    items.push({ label: isEbc ? "COLOR" : "SRM", value: raw });
  }
  return items;
}

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function truncate(value: string, maxChars: number): string {
  const clean = value.trim().replace(/\s+/g, " ");
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function wrapLines(value: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = value.trim().replace(/\s+/g, " ");
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines) {
    const last = lines[maxLines - 1] ?? "";
    if (last.length > maxCharsPerLine) {
      lines[maxLines - 1] = truncate(last, maxCharsPerLine);
    }
  }
  return lines;
}

/**
 * Renders a deterministic print-ready SVG at exact physical dimensions (mm)
 * and 300 DPI internal coordinate space for all 4 templates.
 */
export function renderLabelSvg(draft: LabelDraft, palette: LabelPalette): string {
  const size = getLabelSize(draft.sizeId);
  const w = mmToPixels(size.widthMm, PRINT_DPI);
  const h = mmToPixels(size.heightMm, PRINT_DPI);
  const pad = Math.round(Math.min(w, h) * 0.055);
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const cx = Math.round(w / 2);
  const baseFont = Math.max(24, Math.round(Math.min(w, h) * 0.036));
  const titleFont = Math.max(42, Math.round(Math.min(w, h) * 0.088));
  const subtitleFont = Math.max(26, Math.round(baseFont * 1.15));
  const smallFont = Math.max(20, Math.round(baseFont * 0.78));
  const creditFont = Math.max(18, Math.round(baseFont * 0.66));

  const beverageLabel = BEVERAGE_LABELS[draft.beverage].toUpperCase();
  const producer = escapeXml(truncate(draft.producer || "HOMEBREWED", 42).toUpperCase());
  const title = escapeXml(truncate(draft.title || "Untitled Brew", 34));
  const subtitle = escapeXml(truncate(draft.subtitle, 54));
  const notesLines = wrapLines(
    draft.tastingNotes,
    Math.max(28, Math.round(innerW / (baseFont * 0.58))),
    2,
  );
  const stats = extractLabelStats(draft);
  const metaParts = [draft.volumeLabel.trim(), draft.packagedDate.trim()].filter(Boolean);
  const metaLine = escapeXml(metaParts.join("  ·  "));
  const creditLine = draft.credit ? escapeXml(truncate(formatCreditLine(draft.credit), 78)) : null;

  const fontSans = "system-ui, -apple-system, Helvetica, Arial, sans-serif";
  const fontSerif = "Georgia, 'Times New Roman', serif";
  const isCellar = draft.templateId === "cellar-reserve";
  const isModern = draft.templateId === "modern-band";
  const isOrchard = draft.templateId === "orchard-badge";
  const displayFont = isCellar ? fontSerif : fontSans;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size.widthMm}mm" height="${size.heightMm}mm" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${escapeXml(palette.background)}" />`,
  ];

  // Frame / header decoration per template
  if (isModern) {
    const bandH = Math.round(h * 0.19);
    parts.push(
      `<rect x="0" y="0" width="${w}" height="${bandH}" fill="${escapeXml(palette.accent)}" />`,
      `<rect x="${pad}" y="${bandH + Math.round(pad * 0.5)}" width="${innerW}" height="${h - bandH - Math.round(pad * 1.5)}" rx="${Math.round(pad * 0.35)}" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.border)}" stroke-width="4" />`,
      `<text x="${pad}" y="${Math.round(bandH * 0.62)}" font-family="${fontSans}" font-size="${smallFont}" font-weight="700" letter-spacing="3" fill="${escapeXml(palette.accentText)}">${producer}</text>`,
      `<text x="${w - pad}" y="${Math.round(bandH * 0.62)}" text-anchor="end" font-family="${fontSans}" font-size="${smallFont}" font-weight="700" letter-spacing="3" fill="${escapeXml(palette.accentText)}">${beverageLabel}</text>`,
    );
  } else if (isCellar) {
    parts.push(
      `<rect x="${pad}" y="${pad}" width="${innerW}" height="${innerH}" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.border)}" stroke-width="4" />`,
      `<rect x="${pad + 14}" y="${pad + 14}" width="${innerW - 28}" height="${innerH - 28}" fill="none" stroke="${escapeXml(palette.accent)}" stroke-width="2" />`,
      `<text x="${cx}" y="${pad + Math.round(baseFont * 2.1)}" text-anchor="middle" font-family="${fontSerif}" font-size="${smallFont}" letter-spacing="5" fill="${escapeXml(palette.textMuted)}">${producer}  ·  ${beverageLabel}</text>`,
    );
  } else if (isOrchard) {
    parts.push(
      `<rect x="${pad}" y="${pad}" width="${innerW}" height="${innerH}" rx="${Math.round(pad * 0.5)}" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.accent)}" stroke-width="6" stroke-dasharray="18 10" />`,
      `<rect x="${cx - Math.round(innerW * 0.24)}" y="${pad - Math.round(smallFont * 0.75)}" width="${Math.round(innerW * 0.48)}" height="${Math.round(smallFont * 1.6)}" rx="${Math.round(smallFont * 0.8)}" fill="${escapeXml(palette.accent)}" />`,
      `<text x="${cx}" y="${pad + Math.round(smallFont * 0.32)}" text-anchor="middle" font-family="${fontSans}" font-size="${smallFont}" font-weight="700" letter-spacing="3" fill="${escapeXml(palette.accentText)}">${beverageLabel} HARVEST</text>`,
      `<text x="${cx}" y="${pad + Math.round(baseFont * 2.3)}" text-anchor="middle" font-family="${fontSans}" font-size="${smallFont}" font-weight="700" letter-spacing="3" fill="${escapeXml(palette.textMuted)}">${producer}</text>`,
    );
  } else {
    // classic-crest
    parts.push(
      `<rect x="${pad}" y="${pad}" width="${innerW}" height="${innerH}" rx="${Math.round(pad * 0.25)}" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.accent)}" stroke-width="7" />`,
      `<rect x="${pad + 14}" y="${pad + 14}" width="${innerW - 28}" height="${innerH - 28}" rx="${Math.round(pad * 0.15)}" fill="none" stroke="${escapeXml(palette.border)}" stroke-width="3" />`,
      `<text x="${cx}" y="${pad + Math.round(baseFont * 2.1)}" text-anchor="middle" font-family="${fontSans}" font-size="${smallFont}" font-weight="700" letter-spacing="4" fill="${escapeXml(palette.accent)}">${producer}</text>`,
    );
  }

  // Optional artwork
  const artY = isModern ? Math.round(h * 0.25) : pad + Math.round(baseFont * 2.7);
  let titleY = isModern ? Math.round(h * 0.42) : Math.round(h * 0.42);
  if (draft.artwork) {
    const artH = Math.round(h * 0.24);
    const artW = Math.min(Math.round(innerW * 0.42), Math.round(artH * 1.45));
    const artX = Math.round(cx - artW / 2);
    parts.push(
      `<rect x="${artX - 4}" y="${artY - 4}" width="${artW + 8}" height="${artH + 8}" rx="12" fill="${escapeXml(palette.background)}" stroke="${escapeXml(palette.border)}" stroke-width="3" />`,
      `<image href="${escapeXml(draft.artwork.dataUri)}" x="${artX}" y="${artY}" width="${artW}" height="${artH}" preserveAspectRatio="xMidYMid meet" />`,
    );
    titleY = artY + artH + Math.round(titleFont * 1.15);
  } else if (!isModern) {
    // Emblem pill when no custom artwork
    const pillW = Math.round(Math.min(innerW * 0.34, 340));
    const pillH = Math.round(smallFont * 1.7);
    const pillY = artY + Math.round(baseFont * 0.2);
    parts.push(
      `<rect x="${cx - Math.round(pillW / 2)}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${Math.round(pillH / 2)}" fill="${escapeXml(palette.background)}" stroke="${escapeXml(palette.border)}" stroke-width="3" />`,
      `<text x="${cx}" y="${pillY + Math.round(pillH * 0.68)}" text-anchor="middle" font-family="${fontSans}" font-size="${Math.round(smallFont * 0.88)}" font-weight="700" letter-spacing="3" fill="${escapeXml(palette.textMuted)}">${beverageLabel}</text>`,
    );
    titleY = pillY + pillH + Math.round(titleFont * 1.35);
  }

  // Title & subtitle
  parts.push(
    `<text x="${cx}" y="${titleY}" text-anchor="middle" font-family="${displayFont}" font-size="${titleFont}" font-weight="800" fill="${escapeXml(palette.text)}">${title}</text>`,
  );
  if (subtitle) {
    parts.push(
      `<text x="${cx}" y="${titleY + Math.round(subtitleFont * 1.35)}" text-anchor="middle" font-family="${displayFont}" font-size="${subtitleFont}" fill="${escapeXml(palette.textMuted)}">${subtitle}</text>`,
    );
  }

  // Stats row
  const statsY = Math.round(h * 0.68);
  if (stats.length > 0) {
    const gap = Math.round(innerW * 0.02);
    const statRowW = Math.round(innerW * 0.86);
    const boxW = Math.floor((statRowW - gap * (stats.length - 1)) / stats.length);
    const boxH = Math.round(baseFont * 2.55);
    const startX = Math.round(cx - statRowW / 2);

    stats.forEach((stat, idx) => {
      const bx = startX + idx * (boxW + gap);
      const fill = isModern && idx === 0 ? palette.accent : palette.background;
      const labelColor = isModern && idx === 0 ? palette.accentText : palette.textMuted;
      const valColor = isModern && idx === 0 ? palette.accentText : palette.text;
      parts.push(
        `<rect x="${bx}" y="${statsY}" width="${boxW}" height="${boxH}" rx="10" fill="${escapeXml(fill)}" stroke="${escapeXml(palette.border)}" stroke-width="2" />`,
        `<text x="${bx + Math.round(boxW / 2)}" y="${statsY + Math.round(boxH * 0.38)}" text-anchor="middle" font-family="${fontSans}" font-size="${Math.round(smallFont * 0.78)}" font-weight="700" letter-spacing="2" fill="${escapeXml(labelColor)}">${escapeXml(stat.label)}</text>`,
        `<text x="${bx + Math.round(boxW / 2)}" y="${statsY + Math.round(boxH * 0.8)}" text-anchor="middle" font-family="${fontSans}" font-size="${Math.round(baseFont * 0.98)}" font-weight="800" fill="${escapeXml(valColor)}">${escapeXml(stat.value)}</text>`,
      );
    });
  }

  // Tasting notes
  const notesStartY = statsY + Math.round(baseFont * 3.5);
  notesLines.forEach((line, idx) => {
    parts.push(
      `<text x="${cx}" y="${notesStartY + idx * Math.round(smallFont * 1.35)}" text-anchor="middle" font-family="${displayFont}" font-size="${smallFont}" fill="${escapeXml(palette.textMuted)}">${escapeXml(line)}</text>`,
    );
  });

  // Footer (volume + packaged date + immutable recipe credit)
  const footerBaseY = creditLine
    ? h - pad - Math.round(creditFont * 2.4)
    : h - pad - Math.round(smallFont * 1.1);
  if (metaLine) {
    parts.push(
      `<text x="${cx}" y="${footerBaseY}" text-anchor="middle" font-family="${fontSans}" font-size="${Math.round(smallFont * 0.9)}" font-weight="700" letter-spacing="2" fill="${escapeXml(palette.text)}">${metaLine}</text>`,
    );
  }
  if (creditLine) {
    parts.push(
      `<text x="${cx}" y="${h - pad - Math.round(creditFont * 0.75)}" text-anchor="middle" font-family="${fontSans}" font-size="${creditFont}" fill="${escapeXml(palette.textMuted)}">${creditLine}</text>`,
    );
  }

  parts.push("</svg>");
  return parts.join("\n");
}

function encodeAscii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0x7f;
  }
  return bytes;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function escapePdfText(value: string): string {
  // Type1 standard Helvetica accepts ASCII; replace common punctuation gracefully.
  const normalized = value
    .replaceAll("·", "-")
    .replaceAll("—", "-")
    .replaceAll("–", "-")
    .replaceAll("…", "...")
    .replaceAll("×", "x")
    .replace(/[^\x20-\x7e]/g, " ");
  return normalized.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function hexToPdfRgb(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) return "0 0 0";
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return "0 0 0";
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

function assemblePdf(objects: readonly Uint8Array[]): Uint8Array {
  const header = new Uint8Array([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xff, 0xff, 0xff, 0xff, 0x0a,
  ]);
  const parts: Uint8Array[] = [header];
  const offsets: number[] = [0];
  let cursor = header.byteLength;

  objects.forEach((body, idx) => {
    offsets.push(cursor);
    const prefix = encodeAscii(`${idx + 1} 0 obj\n`);
    const suffix = encodeAscii("\nendobj\n");
    parts.push(prefix, body, suffix);
    cursor += prefix.byteLength + body.byteLength + suffix.byteLength;
  });

  const xrefStart = cursor;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, `0000000000 65535 f `];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  const trailer = [
    ...xrefLines,
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    "startxref",
    String(xrefStart),
    "%%EOF\n",
  ].join("\n");
  parts.push(encodeAscii(trailer));
  return concatBytes(parts);
}

/**
 * Builds a print-ready PDF 1.4 wrapping a 300 DPI JPEG image at exact physical
 * label dimensions (`/MediaBox [0 0 widthPt heightPt]`). Zero runtime dependencies.
 */
export function buildPrintPdfFromJpeg(
  jpegBytes: Uint8Array,
  widthPx: number,
  heightPx: number,
  widthMm: number,
  heightMm: number,
): Uint8Array {
  const wPt = mmToPoints(widthMm).toFixed(2);
  const hPt = mmToPoints(heightMm).toFixed(2);
  const contentStream = `q\n${wPt} 0 0 ${hPt} 0 0 cm\n/Im0 Do\nQ\n`;
  const contentBytes = encodeAscii(contentStream);

  const imgHeader = encodeAscii(
    `<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`,
  );
  const imgFooter = encodeAscii("\nendstream");

  const obj1 = encodeAscii("<< /Type /Catalog /Pages 2 0 R >>");
  const obj2 = encodeAscii("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  const obj3 = encodeAscii(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  );
  const obj4 = concatBytes([imgHeader, jpegBytes, imgFooter]);
  const obj5 = concatBytes([
    encodeAscii(`<< /Length ${contentBytes.byteLength} >>\nstream\n`),
    contentBytes,
    encodeAscii("endstream"),
  ]);

  return assemblePdf([obj1, obj2, obj3, obj4, obj5]);
}

/**
 * Pure TypeScript vector PDF 1.4 builder at exact physical mm dimensions.
 * Used on native platforms or whenever HTML5 canvas rasterization is unavailable.
 */
export function buildVectorLabelPdf(draft: LabelDraft, palette: LabelPalette): Uint8Array {
  const size = getLabelSize(draft.sizeId);
  const wPt = mmToPoints(size.widthMm);
  const hPt = mmToPoints(size.heightMm);
  const pad = Math.min(wPt, hPt) * 0.06;
  const stats = extractLabelStats(draft);
  const statsLine = stats.map((s) => `${s.label}: ${s.value}`).join("   |   ");
  const metaLine = [draft.volumeLabel.trim(), draft.packagedDate.trim()]
    .filter(Boolean)
    .join("  -  ");
  const creditLine = draft.credit ? formatCreditLine(draft.credit) : null;

  const titleSize = Math.max(14, Math.min(26, Math.round(Math.min(wPt, hPt) * 0.085)));
  const bodySize = Math.max(9, Math.min(13, Math.round(Math.min(wPt, hPt) * 0.04)));
  const smallSize = Math.max(7.5, Math.min(10, Math.round(bodySize * 0.82)));

  const cmds: string[] = [
    // Background fill
    `${hexToPdfRgb(palette.background)} rg`,
    `0 0 ${wPt.toFixed(2)} ${hPt.toFixed(2)} re f`,
    // Surface frame
    `${hexToPdfRgb(palette.surface)} rg`,
    `${hexToPdfRgb(palette.accent)} RG`,
    `2 w`,
    `${pad.toFixed(2)} ${pad.toFixed(2)} ${(wPt - pad * 2).toFixed(2)} ${(hPt - pad * 2).toFixed(2)} re B`,
  ];

  if (draft.templateId === "modern-band") {
    const bandH = hPt * 0.18;
    cmds.push(
      `${hexToPdfRgb(palette.accent)} rg`,
      `0 ${(hPt - bandH).toFixed(2)} ${wPt.toFixed(2)} ${bandH.toFixed(2)} re f`,
    );
  }

  const drawText = (
    text: string,
    x: number,
    y: number,
    fontSize: number,
    rgb: string,
    bold = false,
  ) => {
    if (!text.trim()) return;
    cmds.push(
      "BT",
      `${rgb} rg`,
      `/${bold ? "F2" : "F1"} ${fontSize.toFixed(1)} Tf`,
      `${x.toFixed(2)} ${y.toFixed(2)} Td`,
      `(${escapePdfText(text)}) Tj`,
      "ET",
    );
  };

  const left = pad + 14;
  const headerRgb =
    draft.templateId === "modern-band"
      ? hexToPdfRgb(palette.accentText)
      : hexToPdfRgb(palette.accent);
  drawText(
    `${(draft.producer || "HOMEBREWED").toUpperCase()}  -  ${BEVERAGE_LABELS[draft.beverage].toUpperCase()}`,
    left,
    hPt - pad - smallSize * 1.9,
    smallSize,
    headerRgb,
    true,
  );
  drawText(
    truncate(draft.title || "Untitled Brew", 36),
    left,
    hPt * 0.62,
    titleSize,
    hexToPdfRgb(palette.text),
    true,
  );
  if (draft.subtitle.trim()) {
    drawText(
      truncate(draft.subtitle, 56),
      left,
      hPt * 0.62 - titleSize * 1.15,
      bodySize,
      hexToPdfRgb(palette.textMuted),
      false,
    );
  }
  if (statsLine) {
    drawText(statsLine, left, hPt * 0.36, bodySize, hexToPdfRgb(palette.text), true);
  }
  if (draft.tastingNotes.trim()) {
    drawText(
      truncate(draft.tastingNotes, 72),
      left,
      hPt * 0.25,
      smallSize,
      hexToPdfRgb(palette.textMuted),
      false,
    );
  }
  if (metaLine) {
    drawText(
      metaLine,
      left,
      pad + (creditLine ? smallSize * 2.6 : smallSize * 1.4),
      smallSize,
      hexToPdfRgb(palette.text),
      true,
    );
  }
  if (creditLine) {
    drawText(
      truncate(creditLine, 84),
      left,
      pad + smallSize * 1.1,
      Math.max(7, smallSize - 1),
      hexToPdfRgb(palette.textMuted),
      false,
    );
  }

  const streamBytes = encodeAscii(`${cmds.join("\n")}\n`);
  const obj1 = encodeAscii("<< /Type /Catalog /Pages 2 0 R >>");
  const obj2 = encodeAscii("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  const obj3 = encodeAscii(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt.toFixed(2)} ${hPt.toFixed(2)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
  );
  const obj4 = encodeAscii("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const obj5 = encodeAscii("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const obj6 = concatBytes([
    encodeAscii(`<< /Length ${streamBytes.byteLength} >>\nstream\n`),
    streamBytes,
    encodeAscii("endstream"),
  ]);

  return assemblePdf([obj1, obj2, obj3, obj4, obj5, obj6]);
}

function triggerWebDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function rasterizeSvgOnWeb(
  svgMarkup: string,
  widthPx: number,
  heightPx: number,
  mimeType: "image/png" | "image/jpeg",
): Promise<Blob | null> {
  if (
    typeof document === "undefined" ||
    typeof Image === "undefined" ||
    typeof URL === "undefined"
  ) {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const svgBlob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not render label artwork."));
      el.src = svgUrl;
    });
    ctx.drawImage(img, 0, 0, widthPx, heightPx);
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(
        (blob) => resolve(blob),
        mimeType,
        mimeType === "image/jpeg" ? 0.94 : undefined,
      );
    });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

export interface LabelExportResult {
  filename: string;
  widthPx: number;
  heightPx: number;
  widthMm: number;
  heightMm: number;
  method: "download" | "share";
}

export async function exportLabelPng(
  draft: LabelDraft,
  palette: LabelPalette,
): Promise<LabelExportResult> {
  const size = getLabelSize(draft.sizeId);
  const widthPx = mmToPixels(size.widthMm, PRINT_DPI);
  const heightPx = mmToPixels(size.heightMm, PRINT_DPI);
  const filename = `${labelFilenameSlug(draft.title)}-${size.id}.png`;
  const svg = renderLabelSvg(draft, palette);

  if (Platform.OS === "web" && typeof document !== "undefined") {
    const pngBlob = await rasterizeSvgOnWeb(svg, widthPx, heightPx, "image/png");
    if (pngBlob) {
      triggerWebDownload(pngBlob, filename);
      return {
        filename,
        widthPx,
        heightPx,
        widthMm: size.widthMm,
        heightMm: size.heightMm,
        method: "download",
      };
    }
    const svgFilename = `${labelFilenameSlug(draft.title)}-${size.id}.svg`;
    triggerWebDownload(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), svgFilename);
    return {
      filename: svgFilename,
      widthPx,
      heightPx,
      widthMm: size.widthMm,
      heightMm: size.heightMm,
      method: "download",
    };
  }

  await Share.share({
    title: filename,
    message: svg,
  });
  return {
    filename,
    widthPx,
    heightPx,
    widthMm: size.widthMm,
    heightMm: size.heightMm,
    method: "share",
  };
}

export async function exportLabelPdf(
  draft: LabelDraft,
  palette: LabelPalette,
): Promise<LabelExportResult> {
  const size = getLabelSize(draft.sizeId);
  const widthPx = mmToPixels(size.widthMm, PRINT_DPI);
  const heightPx = mmToPixels(size.heightMm, PRINT_DPI);
  const filename = `${labelFilenameSlug(draft.title)}-${size.id}.pdf`;

  let pdfBytes: Uint8Array | null = null;
  if (Platform.OS === "web" && typeof document !== "undefined") {
    const svg = renderLabelSvg(draft, palette);
    const jpegBlob = await rasterizeSvgOnWeb(svg, widthPx, heightPx, "image/jpeg");
    if (jpegBlob) {
      const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
      pdfBytes = buildPrintPdfFromJpeg(jpegBytes, widthPx, heightPx, size.widthMm, size.heightMm);
    }
  }
  if (!pdfBytes) {
    pdfBytes = buildVectorLabelPdf(draft, palette);
  }

  if (Platform.OS === "web" && typeof document !== "undefined") {
    const pdfBuffer = pdfBytes.buffer.slice(
      pdfBytes.byteOffset,
      pdfBytes.byteOffset + pdfBytes.byteLength,
    ) as ArrayBuffer;
    triggerWebDownload(new Blob([pdfBuffer], { type: "application/pdf" }), filename);
    return {
      filename,
      widthPx,
      heightPx,
      widthMm: size.widthMm,
      heightMm: size.heightMm,
      method: "download",
    };
  }

  await Share.share({
    title: filename,
    message: `Brew-Bruvs print-ready PDF label: ${draft.title} (${size.widthMm}x${size.heightMm} mm)`,
  });
  return {
    filename,
    widthPx,
    heightPx,
    widthMm: size.widthMm,
    heightMm: size.heightMm,
    method: "share",
  };
}

/**
 * Picks a PNG, JPEG, or WebP artwork image on web or native and validates its
 * raw file magic bytes and 5 MB limit before turning it into a data URI.
 */
export async function pickLabelImage(): Promise<LabelArtwork | null> {
  if (Platform.OS === "web" && typeof document !== "undefined") {
    return new Promise<LabelArtwork | null>((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/png,image/jpeg,image/webp";
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const checked = validateLabelImageBytes(bytes);
          if (!checked.ok) {
            reject(new Error(checked.error));
            return;
          }
          resolve({
            dataUri: `data:${checked.mimeType};base64,${bytesToBase64(bytes)}`,
            filename: file.name || "artwork",
            mimeType: checked.mimeType,
            sizeBytes: bytes.byteLength,
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error("Could not read selected image."));
        }
      };
      input.click();
    });
  }

  const DocumentPicker = await import("expo-document-picker");
  const result = await DocumentPicker.getDocumentAsync({
    type: ["image/png", "image/jpeg", "image/webp"],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) {
    return null;
  }
  const asset = result.assets[0];
  if (!asset) return null;

  let bytes: Uint8Array;
  if (asset.file) {
    bytes = new Uint8Array(await asset.file.arrayBuffer());
  } else {
    try {
      const { File } = await import("expo-file-system");
      bytes = await new File(asset.uri).bytes();
    } catch {
      const response = await fetch(asset.uri);
      if (!response.ok) {
        throw new Error("Could not read the selected artwork file.");
      }
      bytes = new Uint8Array(await response.arrayBuffer());
    }
  }

  const checked = validateLabelImageBytes(bytes);
  if (!checked.ok) {
    throw new Error(checked.error);
  }

  return {
    dataUri: `data:${checked.mimeType};base64,${bytesToBase64(bytes)}`,
    filename: asset.name || "artwork",
    mimeType: checked.mimeType,
    sizeBytes: bytes.byteLength,
  };
}
