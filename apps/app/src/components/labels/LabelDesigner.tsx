// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { Batch, BatchDetail, Reading } from "../../api/batches";
import type { BatchStats } from "../../api/inventory";
import type { RecipeDetail } from "../../api/recipes";
import { useTheme, useThemedStyles } from "../../state/theme";
import { useUnits } from "../../state/units";
import { DESKTOP_BREAKPOINT, radii, spacing, type ThemeColors } from "../../theme";
import { Banner, Button, Card, SegmentedControl, TextField } from "../ui";
import { LabelPreview } from "./LabelPreview";
import { exportLabelPdf, exportLabelPng, pickLabelImage } from "./labelExport";
import {
  BEVERAGE_LABELS,
  buildLabelDraftFromBatch,
  createDefaultLabelDraft,
  formatCreditLine,
  formatLabelDimensions,
  getLabelSize,
  isValidHexColor,
  LABEL_COLOR_PRESETS,
  LABEL_SIZES,
  LABEL_TEMPLATES,
  type LabelArtwork,
  type LabelBeverage,
  type LabelColorMode,
  type LabelDraft,
  type LabelPalette,
  type LabelSizeId,
  type LabelTemplateId,
  resolveLabelPalette,
} from "./labelModel";

export interface LabelDesignerProps {
  /** Optional list of batches for quick autofill when connected to a server. */
  batches?: readonly Batch[];
  /** Currently selected batch ID managed by the host screen (or null for standalone). */
  selectedBatchId?: string | null;
  onSelectBatchId?: (batchId: string | null) => void;
  /** Hydrated data for the selected batch when available. */
  batchDetail?: BatchDetail | null;
  batchReadings?: readonly Reading[];
  batchStats?: BatchStats["stats"] | null;
  batchRecipe?: RecipeDetail | null;
  batchLoading?: boolean;
  /**
   * Tracks whether recipe attribution for a batch-backed draft has been verified.
   * Blank / offline labels default to `"ready"`. Batch exports wait until `"ready"`.
   */
  attributionStatus?: "ready" | "loading" | "error";
  onRetryAttribution?: () => void;
  producerName?: string | null;
  /** Optional custom handlers for testing or host overrides. */
  onPickArtwork?: () => Promise<LabelArtwork | null>;
  onExportPng?: (draft: LabelDraft, palette: LabelPalette) => Promise<{ filename: string }>;
  onExportPdf?: (draft: LabelDraft, palette: LabelPalette) => Promise<{ filename: string }>;
}

const BEVERAGE_OPTIONS: readonly { value: LabelBeverage; label: string }[] = [
  { value: "beer", label: "Beer" },
  { value: "mead", label: "Mead" },
  { value: "wine", label: "Wine" },
  { value: "cider", label: "Cider" },
];

const COLOR_MODE_OPTIONS: readonly { value: LabelColorMode; label: string }[] = [
  { value: "theme", label: "Active App Theme" },
  { value: "custom", label: "Label's Own Colors" },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LabelDesigner({
  batches = [],
  selectedBatchId = null,
  onSelectBatchId,
  batchDetail = null,
  batchReadings = [],
  batchStats = null,
  batchRecipe = null,
  batchLoading = false,
  attributionStatus = "ready",
  onRetryAttribution,
  producerName = null,
  onPickArtwork = pickLabelImage,
  onExportPng = exportLabelPng,
  onExportPdf = exportLabelPdf,
}: LabelDesignerProps) {
  const { colors, theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { unitSystem } = useUnits();
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;

  const [draft, setDraft] = useState<LabelDraft>(() => createDefaultLabelDraft(unitSystem, "beer"));
  const [hexDrafts, setHexDrafts] = useState({
    background: draft.customPalette.background,
    accent: draft.customPalette.accent,
    text: draft.customPalette.text,
  });
  const [artworkError, setArtworkError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"png" | "pdf" | null>(null);

  // Track the exact batch hydration snapshot we last applied so we don't clobber user edits
  // on unrelated re-renders, while still upgrading stats/recipe credit as those queries arrive.
  const appliedBatchKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedBatchId || !batchDetail || batchDetail.id !== selectedBatchId) {
      return;
    }
    const snapshotKey = [
      batchDetail.id,
      batchReadings.length,
      batchStats ? `${batchStats.og}:${batchStats.fg}:${batchStats.ibu}` : "nostats",
      batchRecipe?.id ?? "norecipe",
      batchRecipe?.credit?.sourceUrl ?? batchRecipe?.credit?.author ?? "nocredit",
      unitSystem,
    ].join("|");

    if (appliedBatchKeyRef.current === snapshotKey) return;
    const isSameBatchUpgrade = appliedBatchKeyRef.current?.startsWith(`${batchDetail.id}|`);
    appliedBatchKeyRef.current = snapshotKey;

    const hydrated = buildLabelDraftFromBatch({
      batch: batchDetail,
      readings: batchReadings,
      stats: batchStats,
      recipe: batchRecipe,
      producerName,
      unitSystem,
    });

    setDraft((prev) => {
      if (isSameBatchUpgrade && prev.sourceBatchId === batchDetail.id) {
        // Keep user's visual choices and manual text while filling newly arrived stats & immutable credit.
        return {
          ...prev,
          abv: prev.abv || hydrated.abv,
          og: prev.og || hydrated.og,
          fg: prev.fg || hydrated.fg,
          ibu: prev.ibu || hydrated.ibu,
          srm: prev.srm || hydrated.srm,
          credit: hydrated.credit ?? prev.credit,
        };
      }
      return {
        ...hydrated,
        colorMode: prev.colorMode,
        customPalette: prev.customPalette,
        artwork: prev.artwork,
      };
    });
  }, [
    selectedBatchId,
    batchDetail,
    batchReadings,
    batchStats,
    batchRecipe,
    producerName,
    unitSystem,
  ]);

  const palette = resolveLabelPalette(draft, colors);

  const updateField = <K extends keyof LabelDraft>(key: K, value: LabelDraft[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleSelectBeverage = (beverage: LabelBeverage) => {
    setDraft((prev) => ({
      ...prev,
      beverage,
      ...(beverage !== "beer" ? { ibu: "", srm: "" } : {}),
    }));
  };

  const handleSelectSize = (sizeId: LabelSizeId) => {
    const nextSize = getLabelSize(sizeId);
    const prevSize = getLabelSize(draft.sizeId);
    const matchesOldDefault =
      draft.volumeLabel === prevSize.defaultVolumeUs ||
      draft.volumeLabel === prevSize.defaultVolumeMetric;

    setDraft((prev) => ({
      ...prev,
      sizeId,
      volumeLabel: matchesOldDefault
        ? unitSystem === "us"
          ? nextSize.defaultVolumeUs
          : nextSize.defaultVolumeMetric
        : prev.volumeLabel,
    }));
  };

  const handleSelectTemplate = (templateId: LabelTemplateId) => {
    updateField("templateId", templateId);
  };

  const handleSelectPreset = (presetPalette: LabelPalette) => {
    setDraft((prev) => ({
      ...prev,
      colorMode: "custom",
      customPalette: { ...presetPalette },
    }));
    setHexDrafts({
      background: presetPalette.background,
      accent: presetPalette.accent,
      text: presetPalette.text,
    });
  };

  const handleHexChange = (field: "background" | "accent" | "text", value: string) => {
    setHexDrafts((prev) => ({ ...prev, [field]: value }));
    const trimmed = value.trim();
    if (isValidHexColor(trimmed)) {
      setDraft((prev) => ({
        ...prev,
        colorMode: "custom",
        customPalette: {
          ...prev.customPalette,
          [field]: trimmed,
        },
      }));
    }
  };

  const handleClearBatch = () => {
    appliedBatchKeyRef.current = null;
    onSelectBatchId?.(null);
    setDraft(createDefaultLabelDraft(unitSystem, draft.beverage));
  };

  const handlePickArtwork = async () => {
    setArtworkError(null);
    try {
      const picked = await onPickArtwork();
      if (picked) {
        updateField("artwork", picked);
      }
    } catch (err) {
      setArtworkError(err instanceof Error ? err.message : "Could not load selected image.");
    }
  };

  const exportBlockedByAttribution = Boolean(selectedBatchId) && attributionStatus !== "ready";

  const handleExport = async (kind: "png" | "pdf") => {
    if (exportBlockedByAttribution) return;
    setExportError(null);
    setExportNotice(null);
    setExporting(kind);
    try {
      const result =
        kind === "png" ? await onExportPng(draft, palette) : await onExportPdf(draft, palette);
      const size = getLabelSize(draft.sizeId);
      setExportNotice(
        kind === "png"
          ? `Exported ${result.filename} (300 DPI print PNG for ${size.shortName}).`
          : `Exported ${result.filename} (print-ready PDF sized to ${formatLabelDimensions(size, unitSystem)}).`,
      );
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : `Could not export ${kind.toUpperCase()} label.`,
      );
    } finally {
      setExporting(null);
    }
  };

  const previewColumn = (
    <View style={[styles.column, isDesktop && styles.previewColumnDesktop]}>
      <Card>
        <LabelPreview draft={draft} palette={palette} unitSystem={unitSystem} />

        <View style={styles.exportRow}>
          <Button
            label={exporting === "png" ? "Exporting PNG..." : "Export PNG (300 DPI)"}
            onPress={() => void handleExport("png")}
            disabled={exporting !== null || exportBlockedByAttribution}
            testID="label-export-png-button"
          />
          <Button
            label={exporting === "pdf" ? "Exporting PDF..." : "Export PDF (Print-ready)"}
            variant="secondary"
            onPress={() => void handleExport("pdf")}
            disabled={exporting !== null || exportBlockedByAttribution}
            testID="label-export-pdf-button"
          />
        </View>

        {exportBlockedByAttribution && attributionStatus === "loading" ? (
          <Banner
            tone="info"
            message="Checking recipe attribution for this batch before enabling export..."
            testID="label-attribution-loading-banner"
          />
        ) : null}
        {exportBlockedByAttribution && attributionStatus === "error" ? (
          <View style={styles.attributionErrorBox} testID="label-attribution-error-banner">
            <Banner
              tone="error"
              message="Could not verify recipe attribution for this batch. Exports stay paused until attribution loads, or switch to a blank label."
            />
            {onRetryAttribution ? (
              <Button
                label="Retry loading recipe attribution"
                variant="secondary"
                onPress={onRetryAttribution}
                testID="label-retry-attribution-button"
              />
            ) : null}
          </View>
        ) : null}

        {exportNotice ? (
          <Banner tone="success" message={exportNotice} testID="label-export-notice" />
        ) : null}
        {exportError ? (
          <Banner tone="error" message={exportError} testID="label-export-error" />
        ) : null}

        <Text style={styles.localHint} testID="label-offline-note">
          Exports run locally at 300 DPI and exact physical print dimensions. Saving labels to your
          server and sharing them on batches will connect once the labels API lands.
        </Text>
      </Card>

      {draft.credit ? (
        <Card style={styles.creditCard} testID="label-credit-locked-banner">
          <Text style={styles.creditHeading}>Permanent Recipe Attribution</Text>
          <Text style={styles.creditBody}>{formatCreditLine(draft.credit)}</Text>
          <Text style={styles.creditNote}>
            Imported recipes keep their credit on every label and print export. It cannot be edited
            or removed.
          </Text>
        </Card>
      ) : null}
    </View>
  );

  const controlsColumn = (
    <View style={[styles.column, isDesktop && styles.controlsColumnDesktop]}>
      {batches.length > 0 && onSelectBatchId ? (
        <Card testID="label-batch-picker-card">
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Fill from a Batch</Text>
            {selectedBatchId ? (
              <Button
                label="Start blank"
                variant="ghost"
                onPress={handleClearBatch}
                testID="label-clear-batch-button"
              />
            ) : null}
          </View>
          <Text style={styles.muted}>
            Pick a batch to fill ABV, OG/FG, color, IBU, packaging date, and any imported recipe
            credit.
          </Text>
          <View style={styles.chipGrid}>
            {batches.slice(0, 12).map((b) => {
              const selected = b.id === selectedBatchId;
              return (
                <Pressable
                  key={b.id}
                  onPress={() => onSelectBatchId(b.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  testID={`label-batch-option-${b.id}`}
                  style={[styles.chip, selected && styles.chipSelected]}
                >
                  <Text
                    numberOfLines={1}
                    style={[styles.chipTitle, selected && styles.chipTitleSelected]}
                  >
                    {b.name}
                  </Text>
                  <Text style={[styles.chipSub, selected && styles.chipSubSelected]}>
                    {BEVERAGE_LABELS[b.beverage]}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {batchLoading ? (
            <Banner tone="info" message="Loading batch stats and recipe details..." />
          ) : null}
        </Card>
      ) : null}

      <Card>
        <Text style={styles.sectionTitle}>Format & Template</Text>

        <View style={styles.subsection}>
          <Text style={styles.fieldGroupLabel}>Beverage</Text>
          <SegmentedControl
            options={BEVERAGE_OPTIONS}
            value={draft.beverage}
            onChange={handleSelectBeverage}
            accessibilityLabel="Label beverage type"
          />
        </View>

        <View style={styles.subsection}>
          <Text style={styles.fieldGroupLabel}>Print Size</Text>
          <View style={styles.optionGrid}>
            {LABEL_SIZES.map((spec) => {
              const selected = spec.id === draft.sizeId;
              return (
                <Pressable
                  key={spec.id}
                  onPress={() => handleSelectSize(spec.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${spec.name}`}
                  accessibilityState={{ selected }}
                  testID={`label-size-${spec.id}`}
                  style={[styles.optionCard, selected && styles.optionCardSelected]}
                >
                  <Text style={[styles.optionTitle, selected && styles.optionTitleSelected]}>
                    {spec.shortName}
                  </Text>
                  <Text style={[styles.optionDesc, selected && styles.optionDescSelected]}>
                    {formatLabelDimensions(spec, unitSystem)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subsection}>
          <Text style={styles.fieldGroupLabel}>Template</Text>
          <View style={styles.optionGrid}>
            {LABEL_TEMPLATES.map((tpl) => {
              const selected = tpl.id === draft.templateId;
              return (
                <Pressable
                  key={tpl.id}
                  onPress={() => handleSelectTemplate(tpl.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${tpl.name} template`}
                  accessibilityState={{ selected }}
                  testID={`label-template-${tpl.id}`}
                  style={[styles.optionCard, selected && styles.optionCardSelected]}
                >
                  <Text style={[styles.optionTitle, selected && styles.optionTitleSelected]}>
                    {tpl.name}
                  </Text>
                  <Text style={[styles.optionDesc, selected && styles.optionDescSelected]}>
                    {tpl.description}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </Card>

      <Card>
        <Text style={styles.sectionTitle}>Colors & Artwork</Text>

        <SegmentedControl
          options={COLOR_MODE_OPTIONS}
          value={draft.colorMode}
          onChange={(mode) => updateField("colorMode", mode)}
          accessibilityLabel="Label color mode"
        />

        {draft.colorMode === "theme" ? (
          <Text style={styles.muted} testID="label-active-theme-note">
            Following active app theme: <Text style={styles.bold}>{theme.name}</Text>. Switch themes
            in the header or choose "Label's Own Colors" to pick custom print inks.
          </Text>
        ) : (
          <View style={styles.customColorsBox} testID="label-custom-colors-panel">
            <Text style={styles.fieldGroupLabel}>Color Presets</Text>
            <View style={styles.presetGrid}>
              {LABEL_COLOR_PRESETS.map((preset) => {
                const isSelected =
                  draft.customPalette.background === preset.palette.background &&
                  draft.customPalette.accent === preset.palette.accent;
                return (
                  <Pressable
                    key={preset.id}
                    onPress={() => handleSelectPreset(preset.palette)}
                    accessibilityRole="button"
                    accessibilityLabel={`Apply ${preset.name} label palette`}
                    accessibilityState={{ selected: isSelected }}
                    testID={`label-preset-${preset.id}`}
                    style={[styles.presetChip, isSelected && styles.presetChipSelected]}
                  >
                    <View style={styles.swatchPair} accessible={false}>
                      <View
                        style={[
                          styles.swatchDot,
                          {
                            backgroundColor: preset.palette.background,
                            borderColor: preset.palette.border,
                          },
                        ]}
                      />
                      <View
                        style={[
                          styles.swatchDot,
                          {
                            backgroundColor: preset.palette.accent,
                            borderColor: preset.palette.border,
                          },
                        ]}
                      />
                    </View>
                    <Text style={styles.presetName}>{preset.name}</Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.hexRow}>
              <View style={styles.hexField}>
                <TextField
                  label="Background Hex"
                  value={hexDrafts.background}
                  onChangeText={(val) => handleHexChange("background", val)}
                  placeholder="#FAF5EC"
                  error={
                    hexDrafts.background.trim() && !isValidHexColor(hexDrafts.background)
                      ? "Use #RRGGBB"
                      : null
                  }
                  testID="label-hex-background"
                />
              </View>
              <View style={styles.hexField}>
                <TextField
                  label="Accent Hex"
                  value={hexDrafts.accent}
                  onChangeText={(val) => handleHexChange("accent", val)}
                  placeholder="#B45309"
                  error={
                    hexDrafts.accent.trim() && !isValidHexColor(hexDrafts.accent)
                      ? "Use #RRGGBB"
                      : null
                  }
                  testID="label-hex-accent"
                />
              </View>
              <View style={styles.hexField}>
                <TextField
                  label="Text Hex"
                  value={hexDrafts.text}
                  onChangeText={(val) => handleHexChange("text", val)}
                  placeholder="#1F1812"
                  error={
                    hexDrafts.text.trim() && !isValidHexColor(hexDrafts.text) ? "Use #RRGGBB" : null
                  }
                  testID="label-hex-text"
                />
              </View>
            </View>
          </View>
        )}

        <View style={styles.artworkControls}>
          <Text style={styles.fieldGroupLabel}>Label Artwork (PNG, JPEG, WebP · max 5 MB)</Text>
          <View style={styles.artworkActionRow}>
            <Button
              label={draft.artwork ? "Replace artwork" : "Upload artwork"}
              variant="secondary"
              onPress={() => void handlePickArtwork()}
              testID="label-upload-artwork-button"
            />
            {draft.artwork ? (
              <Button
                label="Remove"
                variant="ghost"
                onPress={() => updateField("artwork", null)}
                testID="label-remove-artwork-button"
              />
            ) : null}
          </View>
          {draft.artwork ? (
            <Text style={styles.muted} testID="label-artwork-meta">
              Attached: {draft.artwork.filename} ({formatBytes(draft.artwork.sizeBytes)})
            </Text>
          ) : null}
          {artworkError ? (
            <Banner tone="error" message={artworkError} testID="label-artwork-error" />
          ) : null}
        </View>
      </Card>

      <Card>
        <Text style={styles.sectionTitle}>Label Text & Stats</Text>

        <TextField
          label="Title"
          value={draft.title}
          onChangeText={(v) => updateField("title", v)}
          placeholder="House Amber Ale"
          autoCapitalize="words"
          testID="label-input-title"
        />
        <TextField
          label="Subtitle / Style"
          value={draft.subtitle}
          onChangeText={(v) => updateField("subtitle", v)}
          placeholder="American Amber Ale"
          autoCapitalize="sentences"
          testID="label-input-subtitle"
        />

        <View style={styles.twoColRow}>
          <View style={styles.halfField}>
            <TextField
              label="Brewery / Maker"
              value={draft.producer}
              onChangeText={(v) => updateField("producer", v)}
              placeholder="Homebrewed"
              autoCapitalize="words"
              testID="label-input-producer"
            />
          </View>
          <View style={styles.halfField}>
            <TextField
              label="Packaged / Vintage Date"
              value={draft.packagedDate}
              onChangeText={(v) => updateField("packagedDate", v)}
              placeholder="2026-10-15"
              testID="label-input-date"
            />
          </View>
        </View>

        <View style={styles.twoColRow}>
          <View style={styles.halfField}>
            <TextField
              label="Container Volume"
              value={draft.volumeLabel}
              onChangeText={(v) => updateField("volumeLabel", v)}
              placeholder={unitSystem === "us" ? "12 fl oz" : "330 mL"}
              testID="label-input-volume"
            />
          </View>
          <View style={styles.halfField}>
            <TextField
              label="ABV"
              value={draft.abv}
              onChangeText={(v) => updateField("abv", v)}
              placeholder="5.6%"
              testID="label-input-abv"
            />
          </View>
        </View>

        <View style={styles.twoColRow}>
          <View style={styles.halfField}>
            <TextField
              label="OG"
              value={draft.og}
              onChangeText={(v) => updateField("og", v)}
              placeholder="1.055"
              testID="label-input-og"
            />
          </View>
          <View style={styles.halfField}>
            <TextField
              label="FG"
              value={draft.fg}
              onChangeText={(v) => updateField("fg", v)}
              placeholder="1.012"
              testID="label-input-fg"
            />
          </View>
        </View>

        {draft.beverage === "beer" ? (
          <View style={styles.twoColRow}>
            <View style={styles.halfField}>
              <TextField
                label="IBU"
                value={draft.ibu}
                onChangeText={(v) => updateField("ibu", v)}
                placeholder="34"
                testID="label-input-ibu"
              />
            </View>
            <View style={styles.halfField}>
              <TextField
                label={unitSystem === "metric" ? "Color (EBC)" : "Color (SRM)"}
                value={draft.srm}
                onChangeText={(v) => updateField("srm", v)}
                placeholder={unitSystem === "metric" ? "26 EBC" : "13"}
                testID="label-input-srm"
              />
            </View>
          </View>
        ) : null}

        <TextField
          label="Tasting Notes"
          value={draft.tastingNotes}
          onChangeText={(v) => updateField("tastingNotes", v)}
          placeholder="Toasted caramel malt, balanced citrus finish."
          autoCapitalize="sentences"
          testID="label-input-notes"
        />
      </Card>
    </View>
  );

  return (
    <View style={[styles.layout, isDesktop && styles.layoutDesktop]}>
      {previewColumn}
      {controlsColumn}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    layout: {
      gap: spacing.md,
    },
    layoutDesktop: {
      flexDirection: "row",
      alignItems: "flex-start",
    },
    column: {
      gap: spacing.md,
    },
    previewColumnDesktop: {
      flex: 5,
    },
    controlsColumnDesktop: {
      flex: 6,
    },
    sectionHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: spacing.sm,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: "700",
      color: colors.text,
    },
    subsection: {
      gap: spacing.xs,
    },
    fieldGroupLabel: {
      fontSize: 13,
      fontWeight: "600",
      color: colors.text,
    },
    muted: {
      fontSize: 13,
      lineHeight: 19,
      color: colors.textMuted,
    },
    bold: {
      fontWeight: "700",
      color: colors.text,
    },
    localHint: {
      fontSize: 12,
      lineHeight: 18,
      color: colors.textMuted,
    },
    exportRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    attributionErrorBox: {
      gap: spacing.xs,
    },
    creditCard: {
      backgroundColor: colors.surfaceSubtle,
      borderColor: colors.borderStrong,
    },
    creditHeading: {
      fontSize: 13,
      fontWeight: "700",
      color: colors.accentPressed,
      textTransform: "uppercase",
      letterSpacing: 0.4,
    },
    creditBody: {
      fontSize: 14,
      fontWeight: "600",
      color: colors.text,
    },
    creditNote: {
      fontSize: 12,
      lineHeight: 17,
      color: colors.textMuted,
    },
    chipGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.xs,
    },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
      maxWidth: 220,
    },
    chipSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    chipTitle: {
      fontSize: 13,
      fontWeight: "600",
      color: colors.text,
    },
    chipTitleSelected: {
      color: colors.accentPressed,
    },
    chipSub: {
      fontSize: 11,
      color: colors.textMuted,
    },
    chipSubSelected: {
      color: colors.accentPressed,
    },
    optionGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.xs,
    },
    optionCard: {
      flexGrow: 1,
      flexBasis: "46%",
      minWidth: 148,
      padding: 10,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
      gap: 2,
    },
    optionCardSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    optionTitle: {
      fontSize: 13,
      fontWeight: "700",
      color: colors.text,
    },
    optionTitleSelected: {
      color: colors.accentPressed,
    },
    optionDesc: {
      fontSize: 11,
      lineHeight: 15,
      color: colors.textMuted,
    },
    optionDescSelected: {
      color: colors.accentPressed,
    },
    customColorsBox: {
      gap: spacing.sm,
    },
    presetGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.xs,
    },
    presetChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
    },
    presetChipSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    swatchPair: {
      flexDirection: "row",
      gap: 3,
    },
    swatchDot: {
      width: 14,
      height: 14,
      borderRadius: 7,
      borderWidth: 1,
    },
    presetName: {
      fontSize: 12,
      fontWeight: "600",
      color: colors.text,
    },
    hexRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    hexField: {
      flexGrow: 1,
      flexBasis: 130,
    },
    artworkControls: {
      gap: spacing.xs,
      paddingTop: spacing.xs,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    artworkActionRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    twoColRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    halfField: {
      flexGrow: 1,
      flexBasis: 180,
    },
  });
