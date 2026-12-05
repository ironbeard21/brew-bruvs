// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from "react";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";
import {
  type DecryptedArchiveSummary,
  decryptArchiveWithPassphraseBundle,
  decryptArchiveWithRecoveryFile,
  inspectDecryptedArchive,
  WEB_APP_BACKUP_WARNING,
} from "../../backups/crypto";
import {
  exportBinaryFile,
  type PickedBinaryFile,
  type PickedTextFile,
  pickBinaryFile,
  pickTextFile,
  unlockedArchiveFilename,
} from "../../backups/fileIO";
import { useTheme, useThemedStyles } from "../../state/theme";
import { radii, spacing, type ThemeColors } from "../../theme";
import { Banner, Button, Card, ResultRow, SegmentedControl, TextField } from "../ui";

export type UnlockMethod = "recovery-file" | "passphrase-bundle";

export interface LocalRestoreVerifierProps {
  isWebOverride?: boolean;
  onPickArchiveFile?: () => Promise<PickedBinaryFile | null>;
  onPickRecoveryFile?: () => Promise<PickedTextFile | null>;
  onPickBundleFile?: () => Promise<PickedBinaryFile | null>;
  onExportDecryptedZip?: (opts: { filename: string; bytes: Uint8Array }) => Promise<unknown>;
}

const UNLOCK_METHOD_OPTIONS: readonly { value: UnlockMethod; label: string }[] = [
  { value: "recovery-file", label: "Recovery File (.txt)" },
  { value: "passphrase-bundle", label: "Passphrase Bundle (.txt.age)" },
];

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LocalRestoreVerifier({
  isWebOverride,
  onPickArchiveFile = () => pickBinaryFile(".age,.zip.age,*/*"),
  onPickRecoveryFile = () => pickTextFile(),
  onPickBundleFile = () => pickBinaryFile(".age,.txt.age,*/*"),
  onExportDecryptedZip = (opts) => exportBinaryFile({ ...opts, contentType: "application/zip" }),
}: LocalRestoreVerifierProps) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const isWeb = isWebOverride ?? Platform.OS === "web";

  const [archiveFile, setArchiveFile] = useState<PickedBinaryFile | null>(null);
  const [unlockMethod, setUnlockMethod] = useState<UnlockMethod>("recovery-file");
  const [recoveryFileName, setRecoveryFileName] = useState<string | null>(null);
  const [recoveryText, setRecoveryText] = useState("");
  const [bundleFile, setBundleFile] = useState<PickedBinaryFile | null>(null);
  const [passphrase, setPassphrase] = useState("");

  const [decrypting, setDecrypting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [decrypted, setDecrypted] = useState<DecryptedArchiveSummary | null>(null);

  const canDecrypt =
    Boolean(archiveFile) &&
    !decrypting &&
    (unlockMethod === "recovery-file"
      ? recoveryText.trim().length > 0
      : Boolean(bundleFile) && passphrase.length > 0);

  const handlePickArchive = async () => {
    setError(null);
    setNotice(null);
    try {
      const picked = await onPickArchiveFile();
      if (picked) {
        setArchiveFile(picked);
        setDecrypted(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read archive file.");
    }
  };

  const handlePickRecovery = async () => {
    setError(null);
    try {
      const picked = await onPickRecoveryFile();
      if (picked) {
        setRecoveryFileName(picked.name);
        setRecoveryText(picked.text);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read recovery file.");
    }
  };

  const handlePickBundle = async () => {
    setError(null);
    try {
      const picked = await onPickBundleFile();
      if (picked) {
        setBundleFile(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read passphrase bundle.");
    }
  };

  const handleDecrypt = async () => {
    if (!archiveFile) return;
    setError(null);
    setNotice(null);
    setDecrypted(null);
    setDecrypting(true);
    try {
      const plainBytes =
        unlockMethod === "recovery-file"
          ? await decryptArchiveWithRecoveryFile(archiveFile.bytes, recoveryText)
          : await decryptArchiveWithPassphraseBundle(
              archiveFile.bytes,
              (bundleFile as PickedBinaryFile).bytes,
              passphrase,
            );
      const summary = await inspectDecryptedArchive(plainBytes);
      setDecrypted(summary);
      // Clear secret passphrase from component state once unlock succeeds.
      setPassphrase("");
      setNotice(
        summary.isValidZip
          ? "Archive decrypted locally and verified as a valid ZIP archive."
          : "Archive decrypted locally (note: payload does not begin with a ZIP signature).",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not decrypt archive.");
    } finally {
      setDecrypting(false);
    }
  };

  const handleSaveDecryptedZip = async () => {
    if (!decrypted || !archiveFile) return;
    setError(null);
    try {
      const filename = unlockedArchiveFilename(archiveFile.name);
      await onExportDecryptedZip({ filename, bytes: decrypted.bytes });
      setNotice(`Saved decrypted archive as ${filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export decrypted archive.");
    }
  };

  return (
    <View style={styles.stack}>
      {isWeb ? (
        <View style={styles.warningCard} testID="restore-web-security-warning">
          <Text style={styles.warningHeading}>Web App Security Notice</Text>
          <Text style={styles.warningBody}>{WEB_APP_BACKUP_WARNING}</Text>
        </View>
      ) : null}

      <Card testID="restore-local-card">
        <Text style={styles.sectionTitle}>Unlock & Verify a Backup Archive Locally</Text>
        <Text style={styles.muted}>
          Decrypt any <Text style={styles.mono}>brew-bruvs-backup-*.zip.age</Text> file directly on
          this device with no server required. On phones, the file picker reaches local storage,
          iCloud Drive, Google Drive, Dropbox, and OneDrive.
        </Text>

        {error ? <Banner tone="error" message={error} testID="restore-error-banner" /> : null}
        {notice ? <Banner tone="success" message={notice} testID="restore-notice-banner" /> : null}

        <View style={styles.stepBox}>
          <Text style={styles.stepLabel}>1. Choose Encrypted Archive (.zip.age)</Text>
          <View style={styles.actionsRow}>
            <Button
              label={archiveFile ? "Choose different archive" : "Choose backup archive"}
              variant="secondary"
              onPress={() => void handlePickArchive()}
              testID="restore-pick-archive-button"
            />
          </View>
          {archiveFile ? (
            <Text style={styles.selectedFile} testID="restore-selected-archive">
              Selected: {archiveFile.name} ({formatSize(archiveFile.bytes.byteLength)})
            </Text>
          ) : null}
        </View>

        <View style={styles.stepBox}>
          <Text style={styles.stepLabel}>2. Provide Recovery Material</Text>
          <SegmentedControl
            options={UNLOCK_METHOD_OPTIONS}
            value={unlockMethod}
            onChange={(next) => {
              setUnlockMethod(next);
              setError(null);
            }}
            accessibilityLabel="Backup unlock method"
          />

          {unlockMethod === "recovery-file" ? (
            <View style={styles.methodBox}>
              <View style={styles.actionsRow}>
                <Button
                  label={
                    recoveryFileName
                      ? "Choose different recovery file"
                      : "Choose recovery file (.txt)"
                  }
                  variant="secondary"
                  onPress={() => void handlePickRecovery()}
                  testID="restore-pick-recovery-button"
                />
              </View>
              {recoveryFileName ? (
                <Text style={styles.selectedFile} testID="restore-selected-recovery">
                  Loaded: {recoveryFileName}
                </Text>
              ) : null}
              <Text style={styles.muted}>Or paste keys from a printed recovery sheet:</Text>
              <TextInput
                multiline
                value={recoveryText}
                onChangeText={setRecoveryText}
                placeholder="AGE-SECRET-KEY-1..."
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="Recovery file contents"
                testID="restore-recovery-textarea"
                style={styles.textarea}
              />
            </View>
          ) : (
            <View style={styles.methodBox}>
              <View style={styles.actionsRow}>
                <Button
                  label={
                    bundleFile ? "Choose different bundle" : "Choose passphrase bundle (.txt.age)"
                  }
                  variant="secondary"
                  onPress={() => void handlePickBundle()}
                  testID="restore-pick-bundle-button"
                />
              </View>
              {bundleFile ? (
                <Text style={styles.selectedFile} testID="restore-selected-bundle">
                  Selected: {bundleFile.name} ({formatSize(bundleFile.bytes.byteLength)})
                </Text>
              ) : null}
              <TextField
                label="Backup Passphrase"
                value={passphrase}
                onChangeText={setPassphrase}
                placeholder="Enter the passphrase used to seal this bundle"
                secureTextEntry
                testID="restore-passphrase-input"
              />
            </View>
          )}
        </View>

        <View style={styles.actionsRow}>
          <Button
            label={decrypting ? "Decrypting archive..." : "Decrypt & verify locally"}
            disabled={!canDecrypt}
            onPress={() => void handleDecrypt()}
            testID="restore-decrypt-button"
          />
        </View>

        {decrypted ? (
          <View style={styles.resultCard} testID="restore-decrypted-summary">
            <Text style={styles.stepLabel}>Decrypted Archive Ready</Text>
            <ResultRow
              label="Archive Format"
              value={decrypted.isValidZip ? "Valid ZIP archive" : "Decrypted binary payload"}
              highlight={decrypted.isValidZip}
              testID="restore-result-format"
            />
            <ResultRow
              label="Plaintext Size"
              value={formatSize(decrypted.sizeBytes)}
              testID="restore-result-size"
            />
            {decrypted.sha256Hex ? (
              <ResultRow
                label="SHA-256 (prefix)"
                value={`${decrypted.sha256Hex.slice(0, 16)}…`}
                testID="restore-result-sha256"
              />
            ) : null}
            <View style={styles.actionsRow}>
              <Button
                label="Save decrypted .zip"
                onPress={() => void handleSaveDecryptedZip()}
                testID="restore-download-zip-button"
              />
            </View>
            <Text style={styles.muted}>
              Direct restore into a running Brew-Bruvs server (with preview counts and merge/replace
              options) and scheduled cloud backup targets will connect once the backups server API
              (#119 and #120) lands.
            </Text>
          </View>
        ) : null}
      </Card>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    stack: {
      gap: spacing.md,
    },
    warningCard: {
      padding: spacing.md,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.error,
      backgroundColor: colors.errorSoft,
      gap: 4,
    },
    warningHeading: {
      fontSize: 14,
      fontWeight: "700",
      color: colors.error,
    },
    warningBody: {
      fontSize: 13,
      lineHeight: 19,
      color: colors.text,
    },
    sectionTitle: {
      fontSize: 17,
      fontWeight: "700",
      color: colors.text,
    },
    muted: {
      fontSize: 13,
      lineHeight: 19,
      color: colors.textMuted,
    },
    mono: {
      fontFamily: Platform.select({
        ios: "Menlo",
        android: "monospace",
        default: "ui-monospace, SFMono-Regular, Menlo, monospace",
      }),
      color: colors.text,
    },
    stepBox: {
      gap: spacing.xs,
      padding: spacing.sm,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
    },
    stepLabel: {
      fontSize: 14,
      fontWeight: "700",
      color: colors.text,
    },
    methodBox: {
      gap: spacing.xs,
      marginTop: spacing.xs,
    },
    actionsRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    selectedFile: {
      fontSize: 13,
      fontWeight: "600",
      color: colors.accentPressed,
    },
    textarea: {
      minHeight: 84,
      padding: spacing.sm,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      backgroundColor: colors.surface,
      color: colors.text,
      fontSize: 12,
      textAlignVertical: "top",
      fontFamily: Platform.select({
        ios: "Menlo",
        android: "monospace",
        default: "ui-monospace, SFMono-Regular, Menlo, monospace",
      }),
    },
    resultCard: {
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.success,
      backgroundColor: colors.successSoft,
    },
  });
