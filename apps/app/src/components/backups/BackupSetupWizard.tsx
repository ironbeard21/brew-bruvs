// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import {
  BACKUP_ACKNOWLEDGEMENT_TEXT,
  type BackupAcknowledgementRecord,
  type BackupKeySet,
  createAcknowledgementRecord,
  createBackupKeySet,
  DEFAULT_SCRYPT_WORK_FACTOR,
  evaluatePassphraseStrength,
  formatRecoveryFile,
  getActiveBackupKey,
  importKeySetFromRecoveryFile,
  rotateBackupKeySet,
  type SealedPassphraseBundle,
  sealPassphraseBundle,
  WEB_APP_BACKUP_WARNING,
} from "../../backups/crypto";
import {
  exportBinaryFile,
  exportTextFile,
  type PickedTextFile,
  type PrintRecoveryOutcome,
  passphraseBundleFilename,
  pickTextFile,
  printRecoveryFile,
  recoveryFilename,
} from "../../backups/fileIO";
import { useThemedStyles } from "../../state/theme";
import { radii, spacing, type ThemeColors } from "../../theme";
import { Banner, Button, Card, TextField } from "../ui";

export interface BackupSetupWizardProps {
  /** Overrides scrypt work factor (defaults to DEFAULT_SCRYPT_WORK_FACTOR = 16). */
  scryptWorkFactor?: number;
  /** Optional platform override for testing web vs native notices. */
  isWebOverride?: boolean;
  /** Optional IO overrides for testing. */
  onPickRecoveryFile?: () => Promise<PickedTextFile | null>;
  onExportRecoveryFile?: (opts: {
    filename: string;
    contents: string;
  }) => Promise<"download" | "share">;
  onExportBundleFile?: (opts: {
    filename: string;
    bytes: Uint8Array;
  }) => Promise<"download" | "share">;
  onPrintRecoveryFile?: (recoveryText: string, filename: string) => Promise<PrintRecoveryOutcome>;
  /** Notified whenever a user completes acknowledgement with ready material. */
  onReadyChange?: (payload: {
    activeRecipient: string;
    keyVersion: number;
    storeBundleOnServer: boolean;
    sealedBundle: SealedPassphraseBundle | null;
    acknowledgement: BackupAcknowledgementRecord;
  }) => void;
}

export function BackupSetupWizard({
  scryptWorkFactor = DEFAULT_SCRYPT_WORK_FACTOR,
  isWebOverride,
  onPickRecoveryFile = () => pickTextFile(),
  onExportRecoveryFile = (opts) => exportTextFile(opts),
  onExportBundleFile = (opts) => exportBinaryFile(opts),
  onPrintRecoveryFile = printRecoveryFile,
  onReadyChange,
}: BackupSetupWizardProps) {
  const styles = useThemedStyles(createStyles);
  const isWeb = isWebOverride ?? Platform.OS === "web";

  const [keySet, setKeySet] = useState<BackupKeySet | null>(null);
  const [sealedBundle, setSealedBundle] = useState<SealedPassphraseBundle | null>(null);
  const [storeBundleOnServer, setStoreBundleOnServer] = useState(true);
  const [rotatedOnce, setRotatedOnce] = useState(false);

  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [busyAction, setBusyAction] = useState<"generate" | "rotate" | "repass" | "import" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [savedRecoveryFile, setSavedRecoveryFile] = useState(false);
  const [savedBundleFile, setSavedBundleFile] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmedRecord, setConfirmedRecord] = useState<BackupAcknowledgementRecord | null>(null);

  const [showCliHelp, setShowCliHelp] = useState(false);
  const [showRepassForm, setShowRepassForm] = useState(false);
  const [newPassphrase, setNewPassphrase] = useState("");
  const [confirmNewPassphrase, setConfirmNewPassphrase] = useState("");

  const [showRotateForm, setShowRotateForm] = useState(false);
  const [rotatePassphrase, setRotatePassphrase] = useState("");
  const [confirmRotatePassphrase, setConfirmRotatePassphrase] = useState("");

  const strength = evaluatePassphraseStrength(passphrase);
  const passphrasesMatch = passphrase.length > 0 && passphrase === confirmPassphrase;
  const canGenerate = strength.ok && passphrasesMatch && busyAction === null;

  const newPassStrength = evaluatePassphraseStrength(newPassphrase);
  const newPassMatch = newPassphrase.length > 0 && newPassphrase === confirmNewPassphrase;
  const canRepass = newPassStrength.ok && newPassMatch && busyAction === null;

  const rotateStrength = evaluatePassphraseStrength(rotatePassphrase);
  const rotateMatch = rotatePassphrase.length > 0 && rotatePassphrase === confirmRotatePassphrase;
  const canRotate = rotateStrength.ok && rotateMatch && busyAction === null;

  const activeKey = keySet ? getActiveBackupKey(keySet) : null;
  const recoveryText = keySet ? formatRecoveryFile(keySet) : null;

  const handleGenerate = async () => {
    setError(null);
    setNotice(null);
    if (!strength.ok) {
      setError(strength.feedback);
      return;
    }
    if (!passphrasesMatch) {
      setError("Passphrases do not match.");
      return;
    }
    setBusyAction("generate");
    try {
      const nextKeySet = await createBackupKeySet();
      const bundle = await sealPassphraseBundle(nextKeySet, passphrase, { scryptWorkFactor });
      setKeySet(nextKeySet);
      setSealedBundle(bundle);
      setRotatedOnce(false);
      setSavedRecoveryFile(false);
      setSavedBundleFile(false);
      setAcknowledged(false);
      setConfirmedRecord(null);
      // Clear plaintext passphrase fields from component memory right after sealing.
      setPassphrase("");
      setConfirmPassphrase("");
      setNotice(
        "Generated a new age X25519 backup key on this device and sealed your passphrase bundle. Save your recovery material and tick the acknowledgement below.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate backup keys.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportExistingRecovery = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("import");
    try {
      const picked = await onPickRecoveryFile();
      if (!picked) return;
      const imported = await importKeySetFromRecoveryFile(picked.text);
      setKeySet(imported);
      setSealedBundle(null);
      setRotatedOnce(false);
      setSavedRecoveryFile(true);
      setSavedBundleFile(false);
      setAcknowledged(false);
      setConfirmedRecord(null);
      setShowRotateForm(true);
      setNotice(
        `Loaded ${imported.keys.length} existing backup ${imported.keys.length === 1 ? "key" : "keys"} from ${picked.name}. You can now rotate to a new key pair or seal a fresh passphrase bundle.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read recovery file.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotateKey = async () => {
    if (!keySet) return;
    setError(null);
    setNotice(null);
    if (!rotateStrength.ok) {
      setError(rotateStrength.feedback);
      return;
    }
    if (!rotateMatch) {
      setError("Passphrases do not match.");
      return;
    }
    setBusyAction("rotate");
    try {
      const rotated = await rotateBackupKeySet(keySet);
      const bundle = await sealPassphraseBundle(rotated, rotatePassphrase, { scryptWorkFactor });
      setKeySet(rotated);
      setSealedBundle(bundle);
      setRotatedOnce(true);
      setSavedRecoveryFile(false);
      setSavedBundleFile(false);
      // ADR-0012: must re-acknowledge after every key rotation.
      setAcknowledged(false);
      setConfirmedRecord(null);
      setShowRotateForm(false);
      setRotatePassphrase("");
      setConfirmRotatePassphrase("");
      setNotice(
        `Rotated to backup key v${rotated.version} (${rotated.keys.length} total keys in your key set). Earlier recovery files will NOT open new backups — save both new files and tick the acknowledgement again.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rotate backup key.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleChangePassphraseOnly = async () => {
    if (!keySet) return;
    setError(null);
    setNotice(null);
    if (!newPassStrength.ok) {
      setError(newPassStrength.feedback);
      return;
    }
    if (!newPassMatch) {
      setError("New passphrases do not match.");
      return;
    }
    setBusyAction("repass");
    try {
      const bundle = await sealPassphraseBundle(keySet, newPassphrase, { scryptWorkFactor });
      setSealedBundle(bundle);
      setSavedBundleFile(false);
      setShowRepassForm(false);
      setNewPassphrase("");
      setConfirmNewPassphrase("");
      setNotice(
        "Re-encrypted your passphrase bundle with the new passphrase. Your key set and recovery file did not change.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not re-encrypt passphrase bundle.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadRecovery = async () => {
    if (!keySet || !recoveryText) return;
    setError(null);
    setNotice(null);
    try {
      const filename = recoveryFilename(keySet.version);
      const outcome = await onExportRecoveryFile({ filename, contents: recoveryText });
      setSavedRecoveryFile(true);
      setNotice(
        outcome === "share"
          ? `Opened native file share sheet for ${filename}. Make sure you save the file to your device or files app.`
          : `Downloaded recovery file: ${filename}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export recovery file.");
    }
  };

  const handlePrintRecovery = async () => {
    if (!keySet || !recoveryText) return;
    setError(null);
    setNotice(null);
    try {
      const filename = recoveryFilename(keySet.version);
      const outcome = await onPrintRecoveryFile(recoveryText, filename);
      setSavedRecoveryFile(true);
      if (outcome === "print") {
        setNotice(`Opened print dialog for ${filename}.`);
      } else if (outcome === "share") {
        setNotice(
          `Opened native share sheet for ${filename}. Choose Print or Save to Files to keep a copy.`,
        );
      } else {
        setNotice(
          `Browser print dialog was unavailable; downloaded ${filename} so you can print it directly.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not print recovery file.");
    }
  };

  const handleDownloadBundle = async () => {
    if (!keySet || !sealedBundle) return;
    setError(null);
    setNotice(null);
    try {
      const filename = passphraseBundleFilename(keySet.version);
      const outcome = await onExportBundleFile({ filename, bytes: sealedBundle.bytes });
      setSavedBundleFile(true);
      setNotice(
        outcome === "share"
          ? `Opened native file share sheet for ${filename}. Make sure you save the file to your device or files app.`
          : `Downloaded passphrase bundle: ${filename}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export passphrase bundle.");
    }
  };

  const handleConfirmReady = () => {
    if (!keySet || !activeKey || !acknowledged) return;
    const record = createAcknowledgementRecord(keySet.version);
    setConfirmedRecord(record);
    onReadyChange?.({
      activeRecipient: activeKey.recipient,
      keyVersion: keySet.version,
      storeBundleOnServer,
      sealedBundle: storeBundleOnServer ? sealedBundle : null,
      acknowledgement: record,
    });
  };

  const handleClearFromMemory = () => {
    setKeySet(null);
    setSealedBundle(null);
    setPassphrase("");
    setConfirmPassphrase("");
    setNewPassphrase("");
    setConfirmNewPassphrase("");
    setRotatePassphrase("");
    setConfirmRotatePassphrase("");
    setAcknowledged(false);
    setConfirmedRecord(null);
    setRotatedOnce(false);
    setShowRepassForm(false);
    setShowRotateForm(false);
    setNotice("Cleared backup keys and passphrases from device memory.");
  };

  return (
    <View style={styles.stack}>
      {isWeb ? (
        <View style={styles.warningCard} testID="backup-web-security-warning">
          <Text style={styles.warningHeading}>Web App Security Notice</Text>
          <Text style={styles.warningBody}>{WEB_APP_BACKUP_WARNING}</Text>
        </View>
      ) : null}

      {error ? <Banner tone="error" message={error} testID="backup-setup-error" /> : null}
      {notice ? <Banner tone="success" message={notice} testID="backup-setup-notice" /> : null}

      {!keySet ? (
        <Card testID="backup-create-card">
          <Text style={styles.sectionTitle}>Create Your Backup Key</Text>
          <Text style={styles.muted}>
            Your backup key pair is created locally on this device using age (X25519). Only the
            public key is ever needed to encrypt backups — nobody else, including the server admin,
            can read a sealed backup.
          </Text>

          <TextField
            label="Backup Passphrase"
            value={passphrase}
            onChangeText={setPassphrase}
            placeholder="Use 4+ unrelated words or 12+ random characters"
            secureTextEntry
            testID="backup-passphrase-input"
          />

          <View style={styles.strengthBox} testID="backup-passphrase-strength">
            <View style={styles.strengthBarRow} accessible={false}>
              {[1, 2, 3, 4].map((step) => (
                <View
                  key={step}
                  style={[
                    styles.strengthSegment,
                    strength.score >= step &&
                      (strength.ok ? styles.strengthSegmentGood : styles.strengthSegmentWeak),
                  ]}
                />
              ))}
            </View>
            <Text
              style={[
                styles.strengthLabel,
                strength.ok ? styles.strengthLabelGood : styles.strengthLabelWeak,
              ]}
              testID="backup-passphrase-strength-label"
            >
              Strength: {strength.label}
              {passphrase.trim().length > 0 ? ` (~${strength.entropyBits} bits)` : ""}
            </Text>
            <Text style={styles.muted} testID="backup-passphrase-feedback">
              {strength.feedback}
            </Text>
          </View>

          <TextField
            label="Confirm Passphrase"
            value={confirmPassphrase}
            onChangeText={setConfirmPassphrase}
            placeholder="Re-enter your backup passphrase"
            secureTextEntry
            error={
              confirmPassphrase.length > 0 && !passphrasesMatch ? "Passphrases do not match." : null
            }
            testID="backup-passphrase-confirm-input"
          />

          <Pressable
            onPress={() => setStoreBundleOnServer((v) => !v)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: storeBundleOnServer }}
            testID="backup-store-bundle-checkbox"
            style={styles.checkboxRow}
          >
            <View style={[styles.checkboxBox, storeBundleOnServer && styles.checkboxBoxChecked]}>
              {storeBundleOnServer ? <Text style={styles.checkboxTick}>✓</Text> : null}
            </View>
            <View style={styles.checkboxTextCol}>
              <Text style={styles.checkboxTitle}>
                Allow server to store an encrypted copy of my passphrase bundle
              </Text>
              <Text style={styles.muted}>
                Lets you restore on a new device with just your passphrase. Uncheck if you prefer
                not to store the encrypted bundle on the server (anyone with a database copy could
                try guessing your passphrase offline; scrypt work factor is set to{" "}
                {scryptWorkFactor}).
              </Text>
            </View>
          </Pressable>

          <View style={styles.actionsRow}>
            <Button
              label={
                busyAction === "generate"
                  ? "Generating key & sealing bundle..."
                  : "Generate backup key & recovery material"
              }
              onPress={() => void handleGenerate()}
              disabled={!canGenerate}
              testID="backup-generate-button"
            />
            <Button
              label={
                busyAction === "import" ? "Reading recovery file..." : "Load existing recovery file"
              }
              variant="secondary"
              disabled={busyAction !== null}
              onPress={() => void handleImportExistingRecovery()}
              testID="backup-import-existing-button"
            />
          </View>
        </Card>
      ) : (
        <>
          {rotatedOnce ? (
            <View style={styles.warningCard} testID="backup-rotation-warning">
              <Text style={styles.warningHeading}>Key Rotated — Save New Recovery Material</Text>
              <Text style={styles.warningBody}>
                Earlier recovery files and passphrase bundles only open earlier archives and will
                NOT open new backups. Save your new v{keySet.version} recovery file or passphrase
                bundle below, then confirm the acknowledgement again.
              </Text>
            </View>
          ) : null}

          <Card testID="backup-recovery-material-card">
            <View style={styles.headerRow}>
              <View style={styles.headerMeta}>
                <Text style={styles.sectionTitle}>
                  Backup Key Set v{keySet.version} ({keySet.keys.length}{" "}
                  {keySet.keys.length === 1 ? "identity" : "identities"})
                </Text>
                <Text style={styles.muted}>Active public key ({activeKey?.id}):</Text>
              </View>
              <Button
                label="Clear from memory"
                variant="ghost"
                onPress={handleClearFromMemory}
                testID="backup-clear-memory-button"
              />
            </View>

            <View style={styles.codeBox}>
              <Text selectable style={styles.codeText} testID="backup-active-recipient">
                {activeKey?.recipient}
              </Text>
            </View>

            {keySet.keys.length > 1 ? (
              <Text style={styles.muted} testID="backup-keyset-history-note">
                Your key set includes all {keySet.keys.length} identities (current plus{" "}
                {keySet.keys.length - 1} prior) so your latest recovery file opens every archive
                made before or after rotation.
              </Text>
            ) : null}

            <Text style={styles.subHeading}>1. Save Your Recovery Material</Text>
            <Text style={styles.muted}>
              Save at least one of these outside the server: your plain age recovery file (can be
              printed, opens any archive with stock age and no passphrase) or your encrypted
              passphrase bundle plus its passphrase.
            </Text>

            <View style={styles.actionsRow}>
              <Button
                label={
                  savedRecoveryFile
                    ? "✓ Download recovery file again"
                    : "Download recovery file (.txt)"
                }
                onPress={() => void handleDownloadRecovery()}
                testID="backup-download-recovery-button"
              />
              <Button
                label="Print recovery sheet"
                variant="secondary"
                onPress={() => void handlePrintRecovery()}
                testID="backup-print-recovery-button"
              />
              {sealedBundle ? (
                <Button
                  label={
                    savedBundleFile
                      ? "✓ Download passphrase bundle again"
                      : "Download passphrase bundle (.txt.age)"
                  }
                  variant="secondary"
                  onPress={() => void handleDownloadBundle()}
                  testID="backup-download-bundle-button"
                />
              ) : null}
            </View>

            <Pressable
              onPress={() => setShowCliHelp((v) => !v)}
              accessibilityRole="button"
              testID="backup-toggle-cli-help"
            >
              <Text style={styles.linkText}>
                {showCliHelp ? "Hide stock age CLI command" : "Show stock age CLI command"}
              </Text>
            </Pressable>
            {showCliHelp ? (
              <View style={styles.codeBox} testID="backup-cli-help-box">
                <Text selectable style={styles.codeText}>
                  {`# Decrypt any backup archive without Brew-Bruvs:\nage -d -i ${recoveryFilename(keySet.version)} brew-bruvs-backup-YYYY-MM-DD.zip.age > backup.zip`}
                </Text>
              </View>
            ) : null}

            <View style={styles.divider} />

            <Text style={styles.subHeading}>2. Required Acknowledgement</Text>
            <Pressable
              onPress={() => {
                setAcknowledged((prev) => !prev);
                setConfirmedRecord(null);
              }}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: acknowledged }}
              testID="backup-acknowledgement-checkbox"
              style={[styles.ackBox, acknowledged && styles.ackBoxChecked]}
            >
              <View style={[styles.checkboxBox, acknowledged && styles.checkboxBoxChecked]}>
                {acknowledged ? <Text style={styles.checkboxTick}>✓</Text> : null}
              </View>
              <Text style={styles.ackText} testID="backup-acknowledgement-text">
                {BACKUP_ACKNOWLEDGEMENT_TEXT}
              </Text>
            </Pressable>

            <View style={styles.actionsRow}>
              <Button
                label={
                  confirmedRecord
                    ? `Confirmed for key set v${confirmedRecord.keyVersion}`
                    : "Confirm recovery material saved"
                }
                disabled={!acknowledged}
                onPress={handleConfirmReady}
                testID="backup-confirm-ready-button"
              />
            </View>

            {confirmedRecord ? (
              <Banner
                tone="success"
                message={`Key set v${confirmedRecord.keyVersion} acknowledged (${confirmedRecord.version}) and ready. Server key registration (${storeBundleOnServer ? "with encrypted passphrase bundle copy" : "public key only — passphrase bundle kept off-server"}) will attach once the backups API (#119) lands.`}
                testID="backup-ready-banner"
              />
            ) : null}
          </Card>

          <Card testID="backup-rotation-card">
            <Text style={styles.sectionTitle}>Key & Passphrase Rotation</Text>
            <Text style={styles.muted}>
              Rotating your key pair creates a new active key for future backups while keeping older
              keys in your key set so earlier archives still open. Changing your passphrase
              re-encrypts only the passphrase bundle; your recovery file stays unchanged.
            </Text>

            <View style={styles.actionsRow}>
              <Button
                label={showRotateForm ? "Cancel key rotation" : "Rotate backup key (new key pair)"}
                variant="secondary"
                onPress={() => {
                  setShowRotateForm((v) => !v);
                  setShowRepassForm(false);
                }}
                testID="backup-rotate-toggle-button"
              />
              <Button
                label={showRepassForm ? "Cancel passphrase change" : "Change passphrase only"}
                variant="secondary"
                onPress={() => {
                  setShowRepassForm((v) => !v);
                  setShowRotateForm(false);
                }}
                testID="backup-repass-toggle-button"
              />
            </View>

            {showRotateForm ? (
              <View style={styles.subForm} testID="backup-rotate-form">
                <Text style={styles.subHeading}>Rotate to Key Set v{keySet.version + 1}</Text>
                <TextField
                  label="Passphrase for New Bundle"
                  value={rotatePassphrase}
                  onChangeText={setRotatePassphrase}
                  placeholder="Enter a strong passphrase to seal the updated key set"
                  secureTextEntry
                  testID="backup-rotate-passphrase-input"
                />
                <Text style={styles.muted}>
                  Strength: {rotateStrength.label} — {rotateStrength.feedback}
                </Text>
                <TextField
                  label="Confirm Passphrase"
                  value={confirmRotatePassphrase}
                  onChangeText={setConfirmRotatePassphrase}
                  placeholder="Re-enter passphrase"
                  secureTextEntry
                  error={
                    confirmRotatePassphrase.length > 0 && !rotateMatch
                      ? "Passphrases do not match."
                      : null
                  }
                  testID="backup-rotate-confirm-input"
                />
                <Button
                  label={
                    busyAction === "rotate"
                      ? "Rotating key..."
                      : `Generate key v${keySet.version + 1} & re-issue recovery material`
                  }
                  disabled={!canRotate}
                  onPress={() => void handleRotateKey()}
                  testID="backup-rotate-submit-button"
                />
              </View>
            ) : null}

            {showRepassForm ? (
              <View style={styles.subForm} testID="backup-repass-form">
                <Text style={styles.subHeading}>Re-encrypt Passphrase Bundle Only</Text>
                <TextField
                  label="New Backup Passphrase"
                  value={newPassphrase}
                  onChangeText={setNewPassphrase}
                  placeholder="Enter a new strong passphrase"
                  secureTextEntry
                  testID="backup-repass-input"
                />
                <Text style={styles.muted}>
                  Strength: {newPassStrength.label} — {newPassStrength.feedback}
                </Text>
                <TextField
                  label="Confirm New Passphrase"
                  value={confirmNewPassphrase}
                  onChangeText={setConfirmNewPassphrase}
                  placeholder="Re-enter new passphrase"
                  secureTextEntry
                  error={
                    confirmNewPassphrase.length > 0 && !newPassMatch
                      ? "Passphrases do not match."
                      : null
                  }
                  testID="backup-repass-confirm-input"
                />
                <Button
                  label={
                    busyAction === "repass"
                      ? "Re-encrypting bundle..."
                      : "Re-encrypt passphrase bundle"
                  }
                  disabled={!canRepass}
                  onPress={() => void handleChangePassphraseOnly()}
                  testID="backup-repass-submit-button"
                />
              </View>
            ) : null}
          </Card>
        </>
      )}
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
    subHeading: {
      fontSize: 14,
      fontWeight: "700",
      color: colors.text,
    },
    muted: {
      fontSize: 13,
      lineHeight: 19,
      color: colors.textMuted,
    },
    headerRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "flex-start",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    headerMeta: {
      flex: 1,
      gap: 2,
    },
    strengthBox: {
      gap: 6,
      padding: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
    },
    strengthBarRow: {
      flexDirection: "row",
      gap: 6,
    },
    strengthSegment: {
      flex: 1,
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.border,
    },
    strengthSegmentWeak: {
      backgroundColor: colors.error,
    },
    strengthSegmentGood: {
      backgroundColor: colors.success,
    },
    strengthLabel: {
      fontSize: 13,
      fontWeight: "700",
    },
    strengthLabelWeak: {
      color: colors.error,
    },
    strengthLabelGood: {
      color: colors.success,
    },
    checkboxRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: spacing.sm,
      padding: spacing.sm,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
    },
    ackBox: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      backgroundColor: colors.surfaceSubtle,
    },
    ackBoxChecked: {
      borderColor: colors.success,
      backgroundColor: colors.successSoft,
    },
    checkboxBox: {
      width: 22,
      height: 22,
      borderRadius: 5,
      borderWidth: 2,
      borderColor: colors.borderStrong,
      backgroundColor: colors.surface,
      alignItems: "center",
      justifyContent: "center",
      marginTop: 1,
    },
    checkboxBoxChecked: {
      borderColor: colors.accent,
      backgroundColor: colors.accent,
    },
    checkboxTick: {
      color: colors.accentText,
      fontSize: 14,
      fontWeight: "800",
    },
    checkboxTextCol: {
      flex: 1,
      gap: 3,
    },
    checkboxTitle: {
      fontSize: 14,
      fontWeight: "600",
      color: colors.text,
    },
    ackText: {
      flex: 1,
      fontSize: 13,
      lineHeight: 20,
      color: colors.text,
    },
    actionsRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    codeBox: {
      padding: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
    },
    codeText: {
      fontSize: 12,
      lineHeight: 18,
      color: colors.text,
      fontFamily: Platform.select({
        ios: "Menlo",
        android: "monospace",
        default: "ui-monospace, SFMono-Regular, Menlo, monospace",
      }),
    },
    linkText: {
      fontSize: 13,
      fontWeight: "600",
      color: colors.accent,
      textDecorationLine: "underline",
    },
    divider: {
      height: 1,
      backgroundColor: colors.border,
      marginVertical: spacing.xs,
    },
    subForm: {
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radii.sm,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.borderStrong,
    },
  });
