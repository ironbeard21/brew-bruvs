// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { AppShell } from "../src/components/AppShell";
import { BackupSetupWizard } from "../src/components/backups/BackupSetupWizard";
import { LocalRestoreVerifier } from "../src/components/backups/LocalRestoreVerifier";
import { Banner, Card, SegmentedControl } from "../src/components/ui";
import { spacing } from "../src/theme";

type BackupsTab = "setup" | "restore";

const TAB_OPTIONS: readonly { value: BackupsTab; label: string }[] = [
  { value: "setup", label: "Keys & Recovery" },
  { value: "restore", label: "Unlock & Verify Archive" },
];

export default function BackupsScreen() {
  const [tab, setTab] = useState<BackupsTab>("setup");

  return (
    <AppShell
      title="Encrypted Backups"
      subtitle="Generate age encryption keys, rotate your key set, save recovery material, and decrypt backup archives locally — even without a server."
    >
      <View style={styles.wrapper}>
        <Card>
          <SegmentedControl
            options={TAB_OPTIONS}
            value={tab}
            onChange={setTab}
            accessibilityLabel="Backup tools"
          />
          <Banner
            tone="info"
            message="All key generation, passphrase sealing, and archive decryption run locally on this device using age. Server backup triggers and scheduled cloud targets (Google Drive, Dropbox, OneDrive, iCloud Drive) will connect once the backups API lands."
            testID="backups-local-scope-banner"
          />
        </Card>

        {tab === "setup" ? <BackupSetupWizard /> : <LocalRestoreVerifier />}
      </View>
    </AppShell>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: spacing.md,
  },
});
