// SPDX-License-Identifier: AGPL-3.0-or-later
import { abv, units } from "@brew-bruvs/brew-math";
import type { BatchDetail, BatchStatus, Reading } from "../../api/batches";
import type { BatchStats } from "../../api/inventory";
import type { RecipeDetail } from "../../api/recipes";
import type { UnitSystem } from "../../state/units";
import type { ThemeColors } from "../../theme";

export type RecipeCredit = NonNullable<RecipeDetail["credit"]>;

const PACKAGED_BATCH_STATUSES: ReadonlySet<BatchStatus> = new Set([
  "packaged",
  "bottled",
  "bottle_aging",
  "finished",
]);

/** Returns true once fermentation is complete and the batch has reached packaging. */
export function isBatchPackaged(status: BatchStatus): boolean {
  return PACKAGED_BATCH_STATUSES.has(status);
}

export type LabelBeverage = "beer" | "mead" | "wine" | "cider";
export type LabelSizeId = "bottle-12oz" | "can-16oz" | "bomber-22oz" | "wine-750ml";
export type LabelTemplateId = "classic-crest" | "modern-band" | "cellar-reserve" | "orchard-badge";
export type LabelColorMode = "theme" | "custom";

export interface LabelSizeSpec {
  id: LabelSizeId;
  name: string;
  shortName: string;
  /** Physical print width in millimeters (SI). */
  widthMm: number;
  /** Physical print height in millimeters (SI). */
  heightMm: number;
  defaultVolumeUs: string;
  defaultVolumeMetric: string;
}

export interface LabelTemplateSpec {
  id: LabelTemplateId;
  name: string;
  description: string;
}

export interface LabelPalette {
  background: string;
  surface: string;
  border: string;
  accent: string;
  accentText: string;
  text: string;
  textMuted: string;
}

export interface LabelColorPreset {
  id: string;
  name: string;
  palette: LabelPalette;
}

export interface LabelArtwork {
  dataUri: string;
  filename: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  sizeBytes: number;
}

export interface LabelDraft {
  beverage: LabelBeverage;
  sizeId: LabelSizeId;
  templateId: LabelTemplateId;
  colorMode: LabelColorMode;
  customPalette: LabelPalette;
  title: string;
  subtitle: string;
  producer: string;
  packagedDate: string;
  volumeLabel: string;
  abv: string;
  og: string;
  fg: string;
  ibu: string;
  srm: string;
  tastingNotes: string;
  artwork: LabelArtwork | null;
  /** Immutable attribution carried from an imported recipe (AGENTS.md hard rule 5). */
  credit: RecipeCredit | null;
  sourceBatchId: string | null;
}

export const MAX_LABEL_IMAGE_BYTES = 5 * 1024 * 1024;
export const PRINT_DPI = 300;
const MM_PER_INCH = 25.4;

export const LABEL_SIZES: readonly LabelSizeSpec[] = [
  {
    id: "bottle-12oz",
    name: "12 oz / 330 mL Bottle",
    shortName: "12 oz Bottle",
    widthMm: 101.6,
    heightMm: 88.9,
    defaultVolumeUs: "12 fl oz",
    defaultVolumeMetric: "330 mL",
  },
  {
    id: "can-16oz",
    name: "16 oz Can (Wrap)",
    shortName: "16 oz Can",
    widthMm: 203.2,
    heightMm: 127.0,
    defaultVolumeUs: "16 fl oz",
    defaultVolumeMetric: "473 mL",
  },
  {
    id: "bomber-22oz",
    name: "22 oz Bomber",
    shortName: "22 oz Bomber",
    widthMm: 127.0,
    heightMm: 101.6,
    defaultVolumeUs: "22 fl oz",
    defaultVolumeMetric: "650 mL",
  },
  {
    id: "wine-750ml",
    name: "750 mL Wine Bottle",
    shortName: "750 mL Bottle",
    widthMm: 88.9,
    heightMm: 114.3,
    defaultVolumeUs: "25.4 fl oz",
    defaultVolumeMetric: "750 mL",
  },
] as const;

export const LABEL_TEMPLATES: readonly LabelTemplateSpec[] = [
  {
    id: "classic-crest",
    name: "Classic Crest",
    description: "Framed brewhouse border, centered emblem, and stat bar",
  },
  {
    id: "modern-band",
    name: "Modern Band",
    description: "Bold accent header stripe with high-contrast stat pills",
  },
  {
    id: "cellar-reserve",
    name: "Cellar Reserve",
    description: "Minimalist double-rule estate layout for wine, mead, and reserves",
  },
  {
    id: "orchard-badge",
    name: "Orchard Stamp",
    description: "Harvest stamp frame with a bottom batch notes strip",
  },
] as const;

export const LABEL_COLOR_PRESETS: readonly LabelColorPreset[] = [
  {
    id: "parchment-copper",
    name: "Brewhouse Copper",
    palette: {
      background: "#FAF5EC",
      surface: "#FFFFFF",
      border: "#C9B393",
      accent: "#B45309",
      accentText: "#FFFFFF",
      text: "#1F1812",
      textMuted: "#5E5042",
    },
  },
  {
    id: "stout-gold",
    name: "Imperial Obsidian",
    palette: {
      background: "#161210",
      surface: "#231D19",
      border: "#5B483A",
      accent: "#E09348",
      accentText: "#170F08",
      text: "#F7EFE7",
      textMuted: "#C7B4A4",
    },
  },
  {
    id: "bordeaux-cellar",
    name: "Bordeaux Claret",
    palette: {
      background: "#1C1015",
      surface: "#2B1820",
      border: "#683F4F",
      accent: "#EC6D8A",
      accentText: "#1F0910",
      text: "#FAF0F3",
      textMuted: "#CCAAB6",
    },
  },
  {
    id: "apiary-cream",
    name: "Wildflower Honey",
    palette: {
      background: "#FDF8E9",
      surface: "#FFFFFF",
      border: "#CEB77C",
      accent: "#9C5806",
      accentText: "#FFFFFF",
      text: "#20190D",
      textMuted: "#5E5138",
    },
  },
  {
    id: "orchard-linen",
    name: "Orchard Linen",
    palette: {
      background: "#F4FAF3",
      surface: "#FFFFFF",
      border: "#A5C7A1",
      accent: "#216A39",
      accentText: "#FFFFFF",
      text: "#142017",
      textMuted: "#475E4C",
    },
  },
  {
    id: "baltic-midnight",
    name: "Baltic Midnight",
    palette: {
      background: "#10141B",
      surface: "#1A202B",
      border: "#4A586E",
      accent: "#8CB4E0",
      accentText: "#0B1420",
      text: "#EEF2F7",
      textMuted: "#B2BCCB",
    },
  },
] as const;

export const BEVERAGE_LABELS: Record<LabelBeverage, string> = {
  beer: "Beer",
  mead: "Mead",
  wine: "Wine",
  cider: "Cider",
};

export function getLabelSize(id: LabelSizeId): LabelSizeSpec {
  return LABEL_SIZES.find((s) => s.id === id) ?? (LABEL_SIZES[0] as LabelSizeSpec);
}

export function getLabelTemplate(id: LabelTemplateId): LabelTemplateSpec {
  return LABEL_TEMPLATES.find((t) => t.id === id) ?? (LABEL_TEMPLATES[0] as LabelTemplateSpec);
}

export function defaultSizeForBeverage(beverage: LabelBeverage): LabelSizeId {
  if (beverage === "wine" || beverage === "mead") return "wine-750ml";
  return "bottle-12oz";
}

export function defaultTemplateForBeverage(beverage: LabelBeverage): LabelTemplateId {
  if (beverage === "wine" || beverage === "mead") return "cellar-reserve";
  if (beverage === "cider") return "orchard-badge";
  return "classic-crest";
}

export function formatLabelDimensions(size: LabelSizeSpec, unitSystem: UnitSystem): string {
  if (unitSystem === "us") {
    const wIn = (size.widthMm / MM_PER_INCH).toFixed(1);
    const hIn = (size.heightMm / MM_PER_INCH).toFixed(1);
    return `${wIn}" × ${hIn}" (${size.widthMm.toFixed(0)} × ${size.heightMm.toFixed(0)} mm)`;
  }
  return `${size.widthMm.toFixed(1)} × ${size.heightMm.toFixed(1)} mm`;
}

export function mmToPixels(mm: number, dpi = PRINT_DPI): number {
  return Math.max(1, Math.round((mm / MM_PER_INCH) * dpi));
}

export function mmToPoints(mm: number): number {
  return (mm / MM_PER_INCH) * 72;
}

export function paletteFromTheme(colors: ThemeColors): LabelPalette {
  return {
    background: colors.canvas,
    surface: colors.surface,
    border: colors.borderStrong,
    accent: colors.accent,
    accentText: colors.accentText,
    text: colors.text,
    textMuted: colors.textMuted,
  };
}

export function resolveLabelPalette(draft: LabelDraft, themeColors: ThemeColors): LabelPalette {
  return draft.colorMode === "theme" ? paletteFromTheme(themeColors) : draft.customPalette;
}

export function isValidHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

export function formatCreditLine(credit: RecipeCredit): string {
  const parts: string[] = [];
  if (credit.author) parts.push(`by ${credit.author}`);
  if (credit.site) parts.push(`via ${credit.site}`);
  else if (credit.sourceUrl) {
    try {
      parts.push(`via ${new URL(credit.sourceUrl).host}`);
    } catch {
      parts.push(`via ${credit.sourceUrl}`);
    }
  }
  return parts.length > 0 ? `Recipe credit: ${parts.join(" · ")}` : "Recipe credit attached";
}

export function createDefaultLabelDraft(
  unitSystem: UnitSystem,
  beverage: LabelBeverage = "beer",
): LabelDraft {
  const sizeId = defaultSizeForBeverage(beverage);
  const size = getLabelSize(sizeId);
  return {
    beverage,
    sizeId,
    templateId: defaultTemplateForBeverage(beverage),
    colorMode: "theme",
    customPalette: { ...(LABEL_COLOR_PRESETS[0] as LabelColorPreset).palette },
    title:
      beverage === "beer"
        ? "House Amber Ale"
        : beverage === "mead"
          ? "Wildflower Traditional"
          : beverage === "wine"
            ? "Cellar Reserve Red"
            : "Orchard Dry Cider",
    subtitle:
      beverage === "beer"
        ? "American Amber Ale"
        : beverage === "mead"
          ? "Dry Traditional Mead"
          : beverage === "wine"
            ? "Estate Dry Wine"
            : "Heirloom Dry Cider",
    producer: "Homebrewed",
    packagedDate: new Date().toISOString().slice(0, 10),
    volumeLabel: unitSystem === "us" ? size.defaultVolumeUs : size.defaultVolumeMetric,
    abv: "5.6%",
    og: "1.055",
    fg: "1.012",
    ibu: beverage === "beer" ? "34" : "",
    srm: beverage === "beer" ? "13" : "",
    tastingNotes: "Toasted caramel malt, balanced citrus finish.",
    artwork: null,
    credit: null,
    sourceBatchId: null,
  };
}

export interface BatchLabelSource {
  batch: BatchDetail;
  readings?: readonly Reading[];
  stats?: BatchStats["stats"] | null;
  recipe?: RecipeDetail | null;
  producerName?: string | null;
  unitSystem: UnitSystem;
}

/**
 * Populates a label draft from a batch's recorded gravity readings and recipe stats,
 * using `packages/brew-math` for ABV computation and carrying forward any imported
 * recipe credit (hard rules 2 & 5).
 */
export function buildLabelDraftFromBatch(source: BatchLabelSource): LabelDraft {
  const { batch, readings = [], stats, recipe, producerName, unitSystem } = source;
  const sizeId = defaultSizeForBeverage(batch.beverage);
  const size = getLabelSize(sizeId);

  const gravityReadings = readings
    .filter((r): r is Reading & { gravitySg: number } => typeof r.gravitySg === "number")
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));

  const packaged = isBatchPackaged(batch.status);
  const hasRecordedOgFg = packaged && gravityReadings.length >= 2;
  const recordedOg = hasRecordedOgFg ? (gravityReadings[0]?.gravitySg ?? null) : null;
  const recordedFg = hasRecordedOgFg
    ? (gravityReadings[gravityReadings.length - 1]?.gravitySg ?? null)
    : null;

  // Before packaging, mid-fermentation readings are not final gravity and a reading may
  // have been taken after pitching. Use computed batch OG stats and leave FG/ABV blank
  // for the user to enter until the batch is packaged.
  const ogVal = recordedOg ?? stats?.og ?? null;
  const fgVal = packaged ? (recordedFg ?? stats?.fg ?? null) : null;

  let abvVal: number | null = null;
  if (packaged) {
    if (recordedOg !== null && recordedFg !== null && recordedOg >= recordedFg) {
      const computed = abv(recordedOg, recordedFg);
      if (computed.ok) {
        abvVal = computed.value;
      }
    } else if (typeof stats?.abvPct === "number") {
      abvVal = stats.abvPct;
    } else if (ogVal !== null && fgVal !== null && ogVal >= fgVal) {
      const computed = abv(ogVal, fgVal);
      if (computed.ok) {
        abvVal = computed.value;
      }
    }
  }

  const packagedRaw = batch.completedAt ?? batch.brewedAt ?? batch.createdAt;
  const packagedDate = packagedRaw
    ? packagedRaw.slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  let batchVolumeNote = "";
  if (typeof batch.batchSizeL === "number" && batch.batchSizeL > 0) {
    batchVolumeNote =
      unitSystem === "us"
        ? `Batch size ${units.litersToGallons(batch.batchSizeL).toFixed(1)} gal`
        : `Batch size ${batch.batchSizeL.toFixed(1)} L`;
  }

  const colorValue =
    batch.beverage === "beer"
      ? unitSystem === "metric"
        ? typeof stats?.colorEbc === "number"
          ? `${Math.round(stats.colorEbc)} EBC`
          : ""
        : typeof stats?.colorSrm === "number"
          ? `${Math.round(stats.colorSrm)}`
          : ""
      : "";

  return {
    beverage: batch.beverage,
    sizeId,
    templateId: defaultTemplateForBeverage(batch.beverage),
    colorMode: "theme",
    customPalette: { ...(LABEL_COLOR_PRESETS[0] as LabelColorPreset).palette },
    title: batch.name,
    subtitle:
      recipe?.name && recipe.name !== batch.name
        ? `${recipe.name} · v${batch.recipe.version}`
        : `${BEVERAGE_LABELS[batch.beverage]} · Recipe v${batch.recipe.version}`,
    producer: producerName?.trim() || "Homebrewed",
    packagedDate,
    volumeLabel: unitSystem === "us" ? size.defaultVolumeUs : size.defaultVolumeMetric,
    abv: abvVal !== null ? `${abvVal.toFixed(1)}%` : "",
    og: ogVal !== null ? ogVal.toFixed(3) : "",
    fg: fgVal !== null ? fgVal.toFixed(3) : "",
    ibu:
      batch.beverage === "beer" && typeof stats?.ibu === "number" ? `${Math.round(stats.ibu)}` : "",
    srm: colorValue,
    tastingNotes: batchVolumeNote,
    artwork: null,
    credit: recipe?.credit ?? null,
    sourceBatchId: batch.id,
  };
}

export type ImageValidationResult =
  | { ok: true; mimeType: "image/png" | "image/jpeg" | "image/webp" }
  | { ok: false; error: string };

/**
 * Validates uploaded artwork bytes by file magic bytes (PNG, JPEG, WebP) and size limit,
 * never trusting filename extensions alone.
 */
export function validateLabelImageBytes(bytes: Uint8Array): ImageValidationResult {
  if (bytes.byteLength === 0) {
    return { ok: false, error: "Image file is empty." };
  }
  if (bytes.byteLength > MAX_LABEL_IMAGE_BYTES) {
    return { ok: false, error: "Image must be 5 MB or smaller." };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ok: true, mimeType: "image/png" };
  }
  // JPEG: FF D8 FF
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ok: true, mimeType: "image/jpeg" };
  }
  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ok: true, mimeType: "image/webp" };
  }
  return {
    ok: false,
    error: "Only PNG, JPEG, and WebP images are supported (checked by file contents).",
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

export function labelFilenameSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "brew-bruvs-label";
}
