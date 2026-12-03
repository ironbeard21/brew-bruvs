// SPDX-License-Identifier: AGPL-3.0-or-later
import { Image, Platform, StyleSheet, Text, View } from "react-native";
import { useThemedStyles } from "../../state/theme";
import type { UnitSystem } from "../../state/units";
import { radii, spacing, type ThemeColors } from "../../theme";
import { extractLabelStats } from "./labelExport";
import {
  BEVERAGE_LABELS,
  formatCreditLine,
  formatLabelDimensions,
  getLabelSize,
  type LabelDraft,
  type LabelPalette,
} from "./labelModel";

export interface LabelPreviewProps {
  draft: LabelDraft;
  palette: LabelPalette;
  unitSystem: UnitSystem;
}

const SERIF_FONT = Platform.select({
  ios: "Georgia",
  android: "serif",
  default: "Georgia, 'Times New Roman', serif",
});

export function LabelPreview({ draft, palette, unitSystem }: LabelPreviewProps) {
  const styles = useThemedStyles(createStyles);
  const size = getLabelSize(draft.sizeId);
  const aspectRatio = size.widthMm / size.heightMm;
  const stats = extractLabelStats(draft);
  const isModern = draft.templateId === "modern-band";
  const isCellar = draft.templateId === "cellar-reserve";
  const isOrchard = draft.templateId === "orchard-badge";
  const beverageLabel = BEVERAGE_LABELS[draft.beverage].toUpperCase();
  const metaLine = [draft.volumeLabel.trim(), draft.packagedDate.trim()]
    .filter(Boolean)
    .join("  ·  ");
  const creditLine = draft.credit ? formatCreditLine(draft.credit) : null;

  return (
    <View style={styles.wrapper} testID="label-preview-wrapper">
      <View style={styles.specBar}>
        <Text style={styles.specTitle} testID="label-preview-size-name">
          {size.name}
        </Text>
        <Text style={styles.specDimensions} testID="label-preview-dimensions">
          {formatLabelDimensions(size, unitSystem)}
        </Text>
      </View>

      <View style={styles.stage}>
        <View
          testID="label-preview-canvas"
          accessibilityLabel={`Label preview for ${draft.title || "Untitled Brew"}, ${size.name}`}
          style={[
            styles.canvas,
            {
              aspectRatio,
              maxWidth: aspectRatio > 1.35 ? 540 : aspectRatio < 0.9 ? 360 : 440,
              backgroundColor: palette.background,
              borderColor: palette.border,
            },
          ]}
        >
          {isModern ? (
            <View style={[styles.modernBand, { backgroundColor: palette.accent }]}>
              <Text
                numberOfLines={1}
                style={[styles.modernBandText, { color: palette.accentText }]}
              >
                {(draft.producer || "HOMEBREWED").toUpperCase()}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.modernBandText, { color: palette.accentText }]}
              >
                {beverageLabel}
              </Text>
            </View>
          ) : null}

          <View
            style={[
              styles.frame,
              {
                backgroundColor: palette.surface,
                borderColor: isCellar ? palette.border : isModern ? palette.border : palette.accent,
                borderWidth: isModern ? 1 : isOrchard ? 2 : 2.5,
                borderStyle: isOrchard ? "dashed" : "solid",
                borderRadius: isOrchard ? 16 : isCellar ? 2 : 8,
                marginTop: isModern ? 10 : 12,
              },
            ]}
          >
            <View
              style={[
                styles.innerFrame,
                isCellar && { borderWidth: 1, borderColor: palette.accent, padding: 12 },
                draft.templateId === "classic-crest" && {
                  borderWidth: 1,
                  borderColor: palette.border,
                  borderRadius: 4,
                  padding: 12,
                },
              ]}
            >
              {/* Top producer / badge row */}
              {!isModern ? (
                <View style={styles.headerBlock}>
                  {isOrchard ? (
                    <View style={[styles.harvestStamp, { backgroundColor: palette.accent }]}>
                      <Text style={[styles.harvestStampText, { color: palette.accentText }]}>
                        {beverageLabel} HARVEST
                      </Text>
                    </View>
                  ) : null}
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.producerText,
                      {
                        color: isCellar || isOrchard ? palette.textMuted : palette.accent,
                        fontFamily: isCellar ? SERIF_FONT : undefined,
                      },
                    ]}
                  >
                    {isCellar
                      ? `${(draft.producer || "HOMEBREWED").toUpperCase()}  ·  ${beverageLabel}`
                      : (draft.producer || "HOMEBREWED").toUpperCase()}
                  </Text>
                </View>
              ) : null}

              {/* Artwork or beverage emblem */}
              {draft.artwork ? (
                <View
                  style={[
                    styles.artworkBox,
                    { backgroundColor: palette.background, borderColor: palette.border },
                  ]}
                  testID="label-preview-artwork"
                >
                  <Image
                    source={{ uri: draft.artwork.dataUri }}
                    style={styles.artworkImage}
                    resizeMode="contain"
                    accessibilityLabel={`Label artwork: ${draft.artwork.filename}`}
                  />
                </View>
              ) : !isModern ? (
                <View
                  style={[
                    styles.emblemPill,
                    { backgroundColor: palette.background, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.emblemPillText, { color: palette.textMuted }]}>
                    {beverageLabel}
                  </Text>
                </View>
              ) : null}

              {/* Title & subtitle */}
              <View style={styles.titleBlock}>
                <Text
                  numberOfLines={2}
                  testID="label-preview-title"
                  style={[
                    styles.labelTitle,
                    {
                      color: palette.text,
                      fontFamily: isCellar ? SERIF_FONT : undefined,
                    },
                  ]}
                >
                  {draft.title.trim() || "Untitled Brew"}
                </Text>
                {draft.subtitle.trim() ? (
                  <Text
                    numberOfLines={1}
                    testID="label-preview-subtitle"
                    style={[
                      styles.labelSubtitle,
                      {
                        color: palette.textMuted,
                        fontFamily: isCellar ? SERIF_FONT : undefined,
                      },
                    ]}
                  >
                    {draft.subtitle.trim()}
                  </Text>
                ) : null}
              </View>

              {/* Stats strip */}
              {stats.length > 0 ? (
                <View style={styles.statsRow} testID="label-preview-stats">
                  {stats.map((stat, idx) => {
                    const highlightFirst = isModern && idx === 0;
                    return (
                      <View
                        key={stat.label}
                        style={[
                          styles.statPill,
                          {
                            backgroundColor: highlightFirst ? palette.accent : palette.background,
                            borderColor: palette.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.statLabel,
                            { color: highlightFirst ? palette.accentText : palette.textMuted },
                          ]}
                        >
                          {stat.label}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.statValue,
                            { color: highlightFirst ? palette.accentText : palette.text },
                          ]}
                        >
                          {stat.value}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* Tasting notes */}
              {draft.tastingNotes.trim() ? (
                <Text
                  numberOfLines={2}
                  testID="label-preview-notes"
                  style={[
                    styles.notesText,
                    {
                      color: palette.textMuted,
                      fontFamily: isCellar ? SERIF_FONT : undefined,
                    },
                  ]}
                >
                  {draft.tastingNotes.trim()}
                </Text>
              ) : null}

              {/* Footer: volume, packaged date & immutable credit */}
              <View style={styles.footerBlock}>
                {metaLine ? (
                  <Text numberOfLines={1} style={[styles.metaLine, { color: palette.text }]}>
                    {metaLine}
                  </Text>
                ) : null}
                {creditLine ? (
                  <Text
                    numberOfLines={2}
                    testID="label-preview-credit"
                    style={[styles.creditLine, { color: palette.textMuted }]}
                  >
                    {creditLine}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrapper: {
      gap: spacing.sm,
    },
    specBar: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      flexWrap: "wrap",
      gap: spacing.xs,
    },
    specTitle: {
      fontSize: 13,
      fontWeight: "700",
      color: colors.text,
    },
    specDimensions: {
      fontSize: 12,
      fontWeight: "600",
      color: colors.textMuted,
      fontVariant: ["tabular-nums"],
    },
    stage: {
      backgroundColor: colors.surfaceSubtle,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
      alignItems: "center",
      justifyContent: "center",
    },
    canvas: {
      width: "100%",
      minHeight: 240,
      borderRadius: radii.sm,
      borderWidth: 1,
      overflow: "hidden",
      shadowColor: colors.shadow,
      shadowOpacity: 0.16,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 3,
    },
    modernBand: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingHorizontal: 14,
      paddingVertical: 10,
      gap: 8,
    },
    modernBandText: {
      fontSize: 10,
      fontWeight: "800",
      letterSpacing: 1.4,
    },
    frame: {
      flex: 1,
      margin: 12,
      padding: 6,
      justifyContent: "space-between",
    },
    innerFrame: {
      flex: 1,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      padding: 6,
    },
    headerBlock: {
      alignItems: "center",
      gap: 4,
    },
    harvestStamp: {
      paddingHorizontal: 10,
      paddingVertical: 3,
      borderRadius: radii.pill,
    },
    harvestStampText: {
      fontSize: 9,
      fontWeight: "800",
      letterSpacing: 1.2,
    },
    producerText: {
      fontSize: 10,
      fontWeight: "700",
      letterSpacing: 1.5,
      textAlign: "center",
    },
    artworkBox: {
      width: 112,
      height: 68,
      borderRadius: 6,
      borderWidth: 1,
      padding: 4,
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
    },
    artworkImage: {
      width: "100%",
      height: "100%",
    },
    emblemPill: {
      paddingHorizontal: 12,
      paddingVertical: 3,
      borderRadius: radii.pill,
      borderWidth: 1,
    },
    emblemPillText: {
      fontSize: 9,
      fontWeight: "700",
      letterSpacing: 1.4,
    },
    titleBlock: {
      alignItems: "center",
      gap: 2,
      paddingHorizontal: 6,
    },
    labelTitle: {
      fontSize: 22,
      fontWeight: "800",
      textAlign: "center",
      lineHeight: 26,
    },
    labelSubtitle: {
      fontSize: 12,
      fontWeight: "500",
      textAlign: "center",
    },
    statsRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "center",
      gap: 6,
      width: "100%",
    },
    statPill: {
      minWidth: 52,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
      borderWidth: 1,
      alignItems: "center",
    },
    statLabel: {
      fontSize: 8,
      fontWeight: "700",
      letterSpacing: 1,
    },
    statValue: {
      fontSize: 12,
      fontWeight: "800",
      fontVariant: ["tabular-nums"],
    },
    notesText: {
      fontSize: 11,
      lineHeight: 15,
      textAlign: "center",
      paddingHorizontal: 8,
    },
    footerBlock: {
      alignItems: "center",
      gap: 2,
      paddingTop: 2,
    },
    metaLine: {
      fontSize: 10,
      fontWeight: "700",
      letterSpacing: 0.8,
      textAlign: "center",
    },
    creditLine: {
      fontSize: 9,
      textAlign: "center",
    },
  });
