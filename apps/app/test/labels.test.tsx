// SPDX-License-Identifier: AGPL-3.0-or-later
import { abv } from "@brew-bruvs/brew-math";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Batch, BatchDetail, Reading } from "../src/api/batches";
import type { RecipeDetail } from "../src/api/recipes";
import { LabelDesigner } from "../src/components/labels/LabelDesigner";
import {
  buildPrintPdfFromJpeg,
  buildVectorLabelPdf,
  canEncodePdfWinAnsi,
  encodePdfWinAnsi,
  exportLabelPdf,
  exportLabelPng,
  type NativeFileShareAdapter,
  renderLabelPrintHtml,
  renderLabelSvg,
} from "../src/components/labels/labelExport";
import {
  buildLabelDraftFromBatch,
  createDefaultLabelDraft,
  formatCreditLine,
  formatLabelDimensions,
  getLabelSize,
  LABEL_COLOR_PRESETS,
  LABEL_SIZES,
  LABEL_TEMPLATES,
  type LabelArtwork,
  type LabelBeverage,
  MAX_LABEL_IMAGE_BYTES,
  mmToPixels,
  mmToPoints,
  paletteFromTheme,
  validateLabelImageBytes,
} from "../src/components/labels/labelModel";
import {
  canRenderBitmapText,
  injectPngDpi,
  readPngDpi,
  renderLabelPngBytes,
} from "../src/components/labels/labelPng";
import type { KeyValueStorage } from "../src/state/storage";
import { ThemeProvider } from "../src/state/theme";
import { UnitsProvider } from "../src/state/units";
import { getThemeById } from "../src/theme";

afterEach(() => {
  cleanup();
});

function createMemoryStorage(initial: Record<string, string> = {}): KeyValueStorage {
  const map = new Map<string, string>(Object.entries(initial));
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

function makeBatchDetail(overrides: Partial<BatchDetail> = {}): BatchDetail {
  return {
    id: "batch-1",
    uri: "https://example.test/batches/batch-1",
    name: "Autumn Amber #4",
    beverage: "beer",
    status: "finished",
    visibility: "private",
    owner: { type: "user", id: "user-1" },
    recipe: { id: "recipe-1", version: 2, versionId: "rv-2" },
    batchSizeL: 18.927,
    equipmentProfileId: null,
    brewedAt: "2026-09-01T12:00:00Z",
    completedAt: "2026-09-21T12:00:00Z",
    createdAt: "2026-09-01T10:00:00Z",
    updatedAt: "2026-09-21T12:00:00Z",
    statusHistory: [],
    allowedStatuses: ["finished"],
    can: {
      edit: true,
      contribute: true,
      delete: true,
      share: true,
    },
    ...overrides,
  };
}

function makeRecipeDetail(overrides: Partial<RecipeDetail> = {}): RecipeDetail {
  return {
    id: "recipe-1",
    uri: "https://example.test/recipes/recipe-1",
    name: "Classic Amber",
    beverage: "beer",
    visibility: "private",
    publicSharingBlocked: false,
    owner: { type: "user", id: "user-1" },
    latestVersion: 2,
    credit: {
      author: "Jane Brewer",
      site: "Homebrew Archive",
      sourceUrl: "https://homebrew.example/amber",
      importedAt: "2026-08-15T00:00:00Z",
      license: "CC-BY-4.0",
    },
    forkedFrom: null,
    createdAt: "2026-08-15T00:00:00Z",
    updatedAt: "2026-08-15T00:00:00Z",
    version: {
      id: "rv-2",
      version: 2,
      name: "Classic Amber",
      beverage: "beer",
      styleId: null,
      batchSizeL: 18.927,
      equipmentProfileId: null,
      content: {
        schemaVersion: 1,
        fermentables: [],
        hops: [],
        yeasts: [],
        miscs: [],
        mash: [],
        fermentation: [],
      },
      createdAt: "2026-08-15T00:00:00Z",
      stats: {
        og: 1.056,
        fg: 1.012,
        abvPct: 5.8,
        ibu: 35,
        colorSrm: 14,
        colorEbc: 27.6,
      },
      statsError: null,
      styleFit: null,
    },
    can: {
      edit: true,
      contribute: true,
      delete: true,
      share: true,
    },
    ...overrides,
  };
}

function makeReading(id: string, takenAt: string, gravitySg: number): Reading {
  return {
    id,
    batchId: "batch-1",
    takenAt,
    gravitySg,
    temperatureC: 20,
    ph: null,
    brix: null,
    titratableAcidityGPerL: null,
    freeSo2MgPerL: null,
    source: "manual",
    note: null,
    createdAt: takenAt,
  };
}

function bytesToAscii(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

describe("Label model & brew-math hydration", () => {
  it("defines exact SI print dimensions and formats US and Metric labels accurately", () => {
    expect(LABEL_SIZES.length).toBe(4);
    const bottle = getLabelSize("bottle-12oz");
    expect(bottle.widthMm).toBe(101.6);
    expect(bottle.heightMm).toBe(88.9);
    expect(mmToPixels(bottle.widthMm, 300)).toBe(1200);
    expect(mmToPixels(bottle.heightMm, 300)).toBe(1050);
    expect(formatLabelDimensions(bottle, "us")).toContain('4.0" × 3.5"');
    expect(formatLabelDimensions(bottle, "metric")).toBe("101.6 × 88.9 mm");
  });

  it("fills packaged batch stats using brew-math abv() and keeps imported recipe credit", () => {
    const beerDraft = buildLabelDraftFromBatch({
      batch: makeBatchDetail({ status: "packaged" }),
      readings: [
        makeReading("r1", "2026-09-01T14:00:00Z", 1.058),
        makeReading("r2", "2026-09-14T14:00:00Z", 1.012),
      ],
      stats: { og: 1.055, fg: 1.012, abvPct: 5.6, ibu: 38, colorSrm: 14, colorEbc: 27.6 },
      recipe: makeRecipeDetail(),
      producerName: "Copper Kettle Guild",
      unitSystem: "us",
    });

    const expectedBeerAbv = abv(1.058, 1.012);
    expect(expectedBeerAbv.ok).toBe(true);
    if (expectedBeerAbv.ok) {
      expect(beerDraft.abv).toBe(`${expectedBeerAbv.value.toFixed(1)}%`);
    }
    expect(beerDraft.og).toBe("1.058");
    expect(beerDraft.fg).toBe("1.012");
    expect(beerDraft.ibu).toBe("38");
    expect(beerDraft.srm).toBe("14");
    expect(beerDraft.producer).toBe("Copper Kettle Guild");
    expect(beerDraft.packagedDate).toBe("2026-09-21");
    expect(beerDraft.tastingNotes).toBe("Batch size 5.0 gal");
    expect(beerDraft.credit?.author).toBe("Jane Brewer");
    expect(beerDraft.credit?.site).toBe("Homebrew Archive");

    // High-gravity packaged mead (> 1.070 OG) uses brew-math abv() and defaults to 750 mL bottle
    const meadDraft = buildLabelDraftFromBatch({
      batch: makeBatchDetail({
        id: "batch-mead",
        name: "Orange Blossom Sack",
        beverage: "mead",
        status: "bottled",
      }),
      readings: [
        makeReading("m1", "2026-06-01T00:00:00Z", 1.115),
        makeReading("m2", "2026-08-01T00:00:00Z", 1.005),
      ],
      stats: null,
      recipe: null,
      unitSystem: "metric",
    });
    const expectedMeadAbv = abv(1.115, 1.005);
    expect(expectedMeadAbv.ok).toBe(true);
    if (expectedMeadAbv.ok) {
      expect(meadDraft.abv).toBe(`${expectedMeadAbv.value.toFixed(1)}%`);
    }
    expect(meadDraft.sizeId).toBe("wine-750ml");
    expect(meadDraft.templateId).toBe("cellar-reserve");
    expect(meadDraft.volumeLabel).toBe("750 mL");
    expect(meadDraft.tastingNotes).toBe("Batch size 18.9 L");
  });

  it("leaves FG and ABV blank for mid-fermentation batches instead of misusing partial readings", () => {
    const midFerment = buildLabelDraftFromBatch({
      batch: makeBatchDetail({ status: "fermenting", completedAt: null }),
      readings: [
        makeReading("r1", "2026-09-02T14:00:00Z", 1.051),
        makeReading("r2", "2026-09-05T14:00:00Z", 1.032),
      ],
      stats: { og: 1.056, fg: 1.012, abvPct: 5.8, ibu: 35, colorSrm: 14, colorEbc: 27.6 },
      recipe: makeRecipeDetail(),
      unitSystem: "us",
    });

    expect(midFerment.og).toBe("1.056");
    expect(midFerment.fg).toBe("");
    expect(midFerment.abv).toBe("");
    expect(midFerment.credit?.author).toBe("Jane Brewer");
  });

  it("validates uploaded artwork by magic bytes and 5 MB limit", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);
    const spoofedSvg = new TextEncoder().encode("<svg><script>alert(1)</script></svg>");

    expect(validateLabelImageBytes(png)).toEqual({ ok: true, mimeType: "image/png" });
    expect(validateLabelImageBytes(jpg)).toEqual({ ok: true, mimeType: "image/jpeg" });
    expect(validateLabelImageBytes(webp)).toEqual({ ok: true, mimeType: "image/webp" });

    expect(validateLabelImageBytes(new Uint8Array(0)).ok).toBe(false);
    expect(validateLabelImageBytes(spoofedSvg).ok).toBe(false);
    expect(validateLabelImageBytes(new Uint8Array(MAX_LABEL_IMAGE_BYTES + 1)).ok).toBe(false);
  });
});

describe("Label SVG & print-ready PDF exports", () => {
  it("renders valid exact-mm SVG for every template and beverage and preserves XML escaping + credit", () => {
    const palette = paletteFromTheme(getThemeById("amber-ale").colors);
    const beverages: LabelBeverage[] = ["beer", "mead", "wine", "cider"];

    for (const bev of beverages) {
      for (const tpl of LABEL_TEMPLATES) {
        const draft = {
          ...createDefaultLabelDraft("us", bev),
          templateId: tpl.id,
          title: 'Hop & Barrel <Reserve> "2026"',
          credit: {
            author: "Alex Meadmaker",
            site: "OpenFerment",
            sourceUrl: "https://openferment.example/r/1",
            importedAt: null,
            license: "CC-BY-4.0",
          },
        };
        const size = getLabelSize(draft.sizeId);
        const svg = renderLabelSvg(draft, palette);
        expect(svg).toContain(`width="${size.widthMm}mm"`);
        expect(svg).toContain(`height="${size.heightMm}mm"`);
        expect(svg).toContain("Hop &amp; Barrel &lt;Reserve&gt; &quot;2026&quot;");
        expect(svg).toContain(formatCreditLine(draft.credit));
        expect(svg.endsWith("</svg>")).toBe(true);
      }
    }
  });

  it("builds valid binary PDF 1.4 documents at exact MediaBox print dimensions", () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const canSize = getLabelSize("can-16oz");
    const jpegPdf = buildPrintPdfFromJpeg(
      fakeJpeg,
      mmToPixels(canSize.widthMm),
      mmToPixels(canSize.heightMm),
      canSize.widthMm,
      canSize.heightMm,
    );
    const jpegPdfText = bytesToAscii(jpegPdf);
    expect(jpegPdfText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(jpegPdfText).toContain(
      `/MediaBox [0 0 ${mmToPoints(canSize.widthMm).toFixed(2)} ${mmToPoints(canSize.heightMm).toFixed(2)}]`,
    );
    expect(jpegPdfText).toContain("/Filter /DCTDecode");
    expect(jpegPdfText).toContain("xref");
    expect(jpegPdfText.trimEnd().endsWith("%%EOF")).toBe(true);

    const draft = {
      ...createDefaultLabelDraft("metric", "wine"),
      title: "Estate Pinot Noir",
      credit: {
        author: "M. Vintner",
        site: "CellarBook",
        sourceUrl: null,
        importedAt: null,
        license: null,
      },
    };
    const winePalette =
      LABEL_COLOR_PRESETS[2]?.palette ?? paletteFromTheme(getThemeById("amber-ale").colors);
    const vectorPdf = buildVectorLabelPdf(draft, winePalette);
    const vectorText = bytesToAscii(vectorPdf);
    const wineSize = getLabelSize("wine-750ml");
    expect(vectorText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(vectorText).toContain(
      `/MediaBox [0 0 ${mmToPoints(wineSize.widthMm).toFixed(2)} ${mmToPoints(wineSize.heightMm).toFixed(2)}]`,
    );
    expect(vectorText).toContain("Estate Pinot Noir");
    expect(vectorText).toContain("Recipe credit: by M. Vintner");
    expect(vectorText.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("wraps long accented recipe credits across lines without truncating or mangling them in SVG and PDF", () => {
    const palette = paletteFromTheme(getThemeById("amber-ale").colors);
    const longCredit = {
      author: "Lukas Müller & François Lefèvre",
      site: "Brasserie Dupont – Écaussinnes Historic Farmhouse Brewing Archive",
      sourceUrl: "https://dupont.example/saison-archive",
      importedAt: null,
      license: "CC-BY-SA-4.0",
    };
    const draft = {
      ...createDefaultLabelDraft("metric", "beer"),
      sizeId: "wine-750ml" as const,
      title: "Saison d'Été",
      credit: longCredit,
    };

    // SVG wraps full credit with zero truncation or ellipsis
    const svg = renderLabelSvg(draft, palette);
    expect(svg).not.toContain("…");
    expect(svg).toContain("Lukas Müller");
    expect(svg).toContain("François Lefèvre");
    expect(svg).toContain("Brasserie Dupont");
    expect(svg).toContain("Écaussinnes");
    expect(svg).toContain("Historic");
    expect(svg).toContain("Archive");

    // Vector PDF uses WinAnsiEncoding and preserves accented Latin-1 bytes without truncation
    const pdfText = bytesToAscii(buildVectorLabelPdf(draft, palette));
    expect(pdfText).toContain("/Encoding /WinAnsiEncoding");
    expect(pdfText).toContain(encodePdfWinAnsi("Müller"));
    expect(pdfText).toContain(encodePdfWinAnsi("Écaussinnes"));
    expect(pdfText).toContain(encodePdfWinAnsi("Archive"));
    expect(pdfText).not.toContain("...");

    // Native PNG bitmap renderer refuses accented credit rather than stripping accents
    expect(canRenderBitmapText(formatCreditLine(longCredit))).toBe(false);
    expect(() => renderLabelPngBytes(draft, palette, 300)).toThrow(/attribution/i);
  });

  it("renders non-Latin credits (Japanese, Polish, Cyrillic) via native expo-print PDF and blocks fallback exports that would damage credit", async () => {
    const palette = paletteFromTheme(getThemeById("amber-ale").colors);
    const japaneseCredit = {
      author: "山田太郎 & Łukasz Kowalski",
      site: "東京ブルワリーアーカイブ · Пивоварня",
      sourceUrl: "https://tokyo-brew.example/yuzu-saison",
      importedAt: null,
      license: "CC-BY-4.0",
    };
    const draft = {
      ...createDefaultLabelDraft("metric", "beer"),
      title: "Yuzu Farmhouse",
      credit: japaneseCredit,
    };

    // SVG and expo-print HTML preserve every non-Latin character cleanly
    const html = renderLabelPrintHtml(draft, palette);
    expect(html).toContain('charset="utf-8"');
    expect(html).toContain("山田太郎");
    expect(html).toContain("Łukasz Kowalski");
    expect(html).toContain("東京ブルワリーアーカイブ");
    expect(html).toContain("Пивоварня");

    // Fallback bitmap PNG and WinAnsi vector PDF MUST refuse to export damaged/blank credits
    expect(canEncodePdfWinAnsi(formatCreditLine(japaneseCredit))).toBe(false);
    expect(() => buildVectorLabelPdf(draft, palette)).toThrow(/non-Latin/i);
    expect(() => renderLabelPngBytes(draft, palette, 300)).toThrow(/attribution/i);

    // On native phones, exportLabelPdf uses expo-print (system fonts) and shares the real PDF
    const originalOS = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    try {
      const printedHtmls: string[] = [];
      const sharedCalls: Array<{ uri: string; mimeType: string }> = [];
      const adapter: NativeFileShareAdapter = {
        async writeCacheFile(filename) {
          return `file:///cache/${filename}`;
        },
        async isSharingAvailable() {
          return true;
        },
        async printHtmlToPdf(docHtml, opts) {
          printedHtmls.push(docHtml);
          return `file:///cache/${opts.filename}`;
        },
        async shareFile(uri, opts) {
          sharedCalls.push({ uri, mimeType: opts.mimeType });
        },
      };

      const pdfRes = await exportLabelPdf(draft, palette, adapter);
      expect(pdfRes.method).toBe("share");
      expect(printedHtmls).toHaveLength(1);
      expect(printedHtmls[0]).toContain("山田太郎");
      expect(printedHtmls[0]).toContain("Łukasz Kowalski");
      expect(sharedCalls[0]).toEqual({
        uri: `file:///cache/${pdfRes.filename}`,
        mimeType: "application/pdf",
      });

      // Native PNG blocks cleanly instead of drawing empty spaces for Japanese credit
      await expect(exportLabelPng(draft, palette, adapter)).rejects.toThrow(
        /Export as Print-ready PDF instead/i,
      );
    } finally {
      Object.defineProperty(Platform, "OS", { value: originalOS, configurable: true });
    }
  });

  it("encodes 300-DPI pHYs metadata in PNG exports and shares real binary PNG/PDF files on native", async () => {
    const palette = paletteFromTheme(getThemeById("amber-ale").colors);
    const draft = createDefaultLabelDraft("us", "beer");

    // Pure-TS PNG includes valid signature + 300-DPI pHYs chunk
    const generatedPng = renderLabelPngBytes(draft, palette, 300);
    expect(validateLabelImageBytes(generatedPng)).toEqual({ ok: true, mimeType: "image/png" });
    expect(readPngDpi(generatedPng)).toEqual({ xPpm: 11811, yPpm: 11811, unit: 1, dpi: 300 });

    // injectPngDpi adds a 300-DPI pHYs chunk onto a minimal PNG lacking one (like raw canvas.toBlob output)
    const minimalPngWithoutPhys = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      // IHDR (13 bytes: 1x1 RGB)
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
      // IEND
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    expect(readPngDpi(minimalPngWithoutPhys)).toBeNull();
    const withDpi = injectPngDpi(minimalPngWithoutPhys, 300);
    expect(readPngDpi(withDpi)).toEqual({ xPpm: 11811, yPpm: 11811, unit: 1, dpi: 300 });

    // Native phone share flow writes real PNG & PDF binary files and passes them to expo-sharing
    const originalOS = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    try {
      const writtenFiles: Array<{ filename: string; bytes: Uint8Array }> = [];
      const sharedCalls: Array<{ uri: string; mimeType: string; uti: string }> = [];
      const adapter: NativeFileShareAdapter = {
        async writeCacheFile(filename, bytes) {
          writtenFiles.push({ filename, bytes });
          return `file:///cache/${filename}`;
        },
        async isSharingAvailable() {
          return true;
        },
        async shareFile(uri, opts) {
          sharedCalls.push({ uri, mimeType: opts.mimeType, uti: opts.uti });
        },
      };

      const pngRes = await exportLabelPng(draft, palette, adapter);
      expect(pngRes.method).toBe("share");
      expect(writtenFiles[0]?.filename.endsWith(".png")).toBe(true);
      expect(validateLabelImageBytes(writtenFiles[0]?.bytes ?? new Uint8Array())).toEqual({
        ok: true,
        mimeType: "image/png",
      });
      expect(readPngDpi(writtenFiles[0]?.bytes ?? new Uint8Array())?.dpi).toBe(300);
      expect(sharedCalls[0]?.mimeType).toBe("image/png");

      const pdfRes = await exportLabelPdf(draft, palette, adapter);
      expect(pdfRes.method).toBe("share");
      expect(writtenFiles[1]?.filename.endsWith(".pdf")).toBe(true);
      expect(
        bytesToAscii(writtenFiles[1]?.bytes ?? new Uint8Array()).startsWith("%PDF-1.4\n"),
      ).toBe(true);
      expect(sharedCalls[1]?.mimeType).toBe("application/pdf");

      // Fails loudly if native sharing is unavailable
      await expect(
        exportLabelPdf(draft, palette, {
          ...adapter,
          async isSharingAvailable() {
            return false;
          },
        }),
      ).rejects.toThrow(/not available/i);
    } finally {
      Object.defineProperty(Platform, "OS", { value: originalOS, configurable: true });
    }
  });
});

function ControlledBatchDesigner({
  batchA,
  batchB,
  recipeA,
}: {
  batchA: BatchDetail;
  batchB: BatchDetail;
  recipeA: RecipeDetail;
}) {
  const [selectedId, setSelectedId] = useState<string | null>("batch-a");
  const batches: Batch[] = [batchA, batchB];
  const detail = selectedId === "batch-a" ? batchA : selectedId === "batch-b" ? batchB : null;
  return (
    <LabelDesigner
      batches={batches}
      selectedBatchId={selectedId}
      onSelectBatchId={setSelectedId}
      batchDetail={detail}
      batchReadings={
        selectedId === "batch-a"
          ? [
              makeReading("r1", "2026-09-01T00:00:00Z", 1.06),
              makeReading("r2", "2026-09-14T00:00:00Z", 1.012),
            ]
          : []
      }
      batchStats={
        selectedId === "batch-a"
          ? { og: 1.06, fg: 1.012, abvPct: 6.3, ibu: 40, colorSrm: 15, colorEbc: 29.5 }
          : { og: 1.05, fg: 1.0, abvPct: 6.6, ibu: 0, colorSrm: 4, colorEbc: 8 }
      }
      batchRecipe={selectedId === "batch-a" ? recipeA : null}
    />
  );
}

describe("LabelDesigner UI", () => {
  it("renders offline, edits fields live, switches theme vs custom colors, uploads artwork, and exports PNG/PDF", async () => {
    const exportedPng = vi.fn(async (_draft: unknown, _palette: { background: string }) => ({
      filename: "midnight-stout-can-16oz.png",
    }));
    const exportedPdf = vi.fn(async (_draft: unknown, _palette: { background: string }) => ({
      filename: "midnight-stout-can-16oz.pdf",
    }));
    const sampleArt: LabelArtwork = {
      dataUri: "data:image/png;base64,iVBORw0KGgo=",
      filename: "crest.png",
      mimeType: "image/png",
      sizeBytes: 2048,
    };
    const pickArt = vi.fn(async () => sampleArt);

    render(
      <ThemeProvider storage={createMemoryStorage()}>
        <UnitsProvider storage={createMemoryStorage()}>
          <LabelDesigner
            onPickArtwork={pickArt}
            onExportPng={exportedPng}
            onExportPdf={exportedPdf}
          />
        </UnitsProvider>
      </ThemeProvider>,
    );

    // Live title editing updates preview immediately
    fireEvent.change(screen.getByTestId("label-input-title"), {
      target: { value: "Midnight Baltic Porter" },
    });
    expect(screen.getByTestId("label-preview-title").textContent).toBe("Midnight Baltic Porter");

    // Switch print size to 16 oz Can
    fireEvent.click(screen.getByTestId("label-size-can-16oz"));
    expect(screen.getByTestId("label-preview-size-name").textContent).toBe("16 oz Can (Wrap)");

    // Switch from Active App Theme to Label's Own Colors & apply a preset
    expect(screen.getByTestId("label-active-theme-note")).toBeTruthy();
    fireEvent.click(screen.getByText("Label's Own Colors"));
    expect(screen.getByTestId("label-custom-colors-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("label-preset-stout-gold"));

    // Upload artwork and verify preview + metadata
    fireEvent.click(screen.getByTestId("label-upload-artwork-button"));
    await waitFor(() => {
      expect(screen.getByTestId("label-artwork-meta").textContent).toContain("crest.png");
      expect(screen.getByTestId("label-preview-artwork")).toBeTruthy();
    });

    // Export PNG & PDF with custom palette
    fireEvent.click(screen.getByTestId("label-export-png-button"));
    await waitFor(() => {
      expect(exportedPng).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("label-export-notice").textContent).toContain(
        "midnight-stout-can-16oz.png",
      );
    });
    const pngPaletteArg = exportedPng.mock.calls[0]?.[1];
    expect(pngPaletteArg?.background).toBe("#161210");

    fireEvent.click(screen.getByTestId("label-export-pdf-button"));
    await waitFor(() => {
      expect(exportedPdf).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("label-export-notice").textContent).toContain(
        "midnight-stout-can-16oz.pdf",
      );
    });
  });

  it("autofills batch data with immutable recipe credit and allows switching batches freely", async () => {
    const batchA = makeBatchDetail({ id: "batch-a", name: "Autumn Amber #4", beverage: "beer" });
    const batchB = makeBatchDetail({ id: "batch-b", name: "Orchard Crisp #2", beverage: "cider" });
    const recipeA = makeRecipeDetail();

    render(
      <ThemeProvider storage={createMemoryStorage()}>
        <UnitsProvider storage={createMemoryStorage()}>
          <ControlledBatchDesigner batchA={batchA} batchB={batchB} recipeA={recipeA} />
        </UnitsProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("label-preview-title").textContent).toBe("Autumn Amber #4");
      expect(screen.getByTestId("label-credit-locked-banner")).toBeTruthy();
      expect(screen.getByTestId("label-preview-credit").textContent).toContain("Jane Brewer");
    });

    // Switch to another batch — confirms picker is never stuck on initial batch
    fireEvent.click(screen.getByTestId("label-batch-option-batch-b"));
    await waitFor(() => {
      expect(screen.getByTestId("label-preview-title").textContent).toBe("Orchard Crisp #2");
      expect(screen.queryByTestId("label-credit-locked-banner")).toBeNull();
    });
  });

  it("blocks batch label exports while recipe attribution is loading or failed, while keeping blank labels exportable", () => {
    const batchA = makeBatchDetail({ id: "batch-a" });
    const onRetry = vi.fn();

    const { rerender } = render(
      <ThemeProvider storage={createMemoryStorage()}>
        <UnitsProvider storage={createMemoryStorage()}>
          <LabelDesigner
            batches={[batchA]}
            selectedBatchId="batch-a"
            batchDetail={batchA}
            attributionStatus="loading"
          />
        </UnitsProvider>
      </ThemeProvider>,
    );

    expect(screen.getByTestId("label-attribution-loading-banner")).toBeTruthy();
    expect(screen.getByTestId("label-export-png-button").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(screen.getByTestId("label-export-pdf-button").getAttribute("aria-disabled")).toBe(
      "true",
    );

    rerender(
      <ThemeProvider storage={createMemoryStorage()}>
        <UnitsProvider storage={createMemoryStorage()}>
          <LabelDesigner
            batches={[batchA]}
            selectedBatchId="batch-a"
            batchDetail={batchA}
            attributionStatus="error"
            onRetryAttribution={onRetry}
          />
        </UnitsProvider>
      </ThemeProvider>,
    );

    expect(screen.getByTestId("label-attribution-error-banner")).toBeTruthy();
    expect(screen.getByTestId("label-export-png-button").getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(screen.getByTestId("label-retry-attribution-button"));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // Clearing to a blank offline label enables export immediately
    rerender(
      <ThemeProvider storage={createMemoryStorage()}>
        <UnitsProvider storage={createMemoryStorage()}>
          <LabelDesigner batches={[batchA]} selectedBatchId={null} attributionStatus="ready" />
        </UnitsProvider>
      </ThemeProvider>,
    );
    expect(screen.getByTestId("label-export-png-button").getAttribute("aria-disabled")).not.toBe(
      "true",
    );
  });

  it("surfaces a clear error banner when an invalid artwork file is chosen", async () => {
    const rejectPick = vi.fn(async () => {
      throw new Error("Only PNG, JPEG, and WebP images are supported (checked by file contents).");
    });

    render(
      <ThemeProvider storage={createMemoryStorage()}>
        <UnitsProvider storage={createMemoryStorage()}>
          <LabelDesigner onPickArtwork={rejectPick} />
        </UnitsProvider>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByTestId("label-upload-artwork-button"));
    await waitFor(() => {
      expect(screen.getByTestId("label-artwork-error").textContent).toContain(
        "Only PNG, JPEG, and WebP images are supported",
      );
    });
  });
});
