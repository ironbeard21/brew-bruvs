// SPDX-License-Identifier: AGPL-3.0-or-later
import { Platform, Share } from "react-native";

export interface PickedBinaryFile {
  name: string;
  bytes: Uint8Array;
}

export interface PickedTextFile {
  name: string;
  text: string;
}

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

export function recoveryFilename(keyVersion: number): string {
  return `brew-bruvs-recovery-v${keyVersion}-${todayStamp()}.txt`;
}

export function passphraseBundleFilename(keyVersion: number): string {
  return `brew-bruvs-recovery-bundle-v${keyVersion}-${todayStamp()}.txt.age`;
}

export function unlockedArchiveFilename(sourceArchiveName: string): string {
  const clean = sourceArchiveName.trim() || `brew-bruvs-backup-${todayStamp()}.zip.age`;
  if (clean.toLowerCase().endsWith(".age")) {
    const stripped = clean.slice(0, -4);
    return stripped.toLowerCase().endsWith(".zip") ? stripped : `${stripped}.zip`;
  }
  return clean.toLowerCase().endsWith(".zip") ? clean : `${clean}.zip`;
}

function triggerWebBlobDownload(blob: Blob, filename: string): void {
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

/**
 * Exports a UTF-8 text file (such as `recovery.txt`) via browser download on web
 * or the native share sheet on iOS/Android.
 */
export async function exportTextFile(opts: {
  filename: string;
  contents: string;
  contentType?: string;
}): Promise<"download" | "share"> {
  if (Platform.OS === "web" && typeof document !== "undefined" && typeof URL !== "undefined") {
    const blob = new Blob([opts.contents], {
      type: opts.contentType ?? "text/plain;charset=utf-8",
    });
    triggerWebBlobDownload(blob, opts.filename);
    return "download";
  }

  await Share.share({
    title: opts.filename,
    message: opts.contents,
  });
  return "share";
}

/**
 * Exports binary bytes (such as `bundle.txt.age` or a decrypted `.zip` archive)
 * via browser download on web, or cached file / native share sheet on iOS/Android.
 */
export async function exportBinaryFile(opts: {
  filename: string;
  bytes: Uint8Array;
  contentType?: string;
}): Promise<"download" | "share"> {
  if (Platform.OS === "web" && typeof document !== "undefined" && typeof URL !== "undefined") {
    const arrayBuffer = opts.bytes.buffer.slice(
      opts.bytes.byteOffset,
      opts.bytes.byteOffset + opts.bytes.byteLength,
    ) as ArrayBuffer;
    const blob = new Blob([arrayBuffer], {
      type: opts.contentType ?? "application/octet-stream",
    });
    triggerWebBlobDownload(blob, opts.filename);
    return "download";
  }

  try {
    const { File, Paths } = await import("expo-file-system");
    const target = new File(Paths.cache, opts.filename);
    target.write(opts.bytes);
    await Share.share({
      title: opts.filename,
      url: target.uri,
      message: opts.filename,
    });
  } catch {
    await Share.share({
      title: opts.filename,
      message: `Brew-Bruvs backup file: ${opts.filename} (${opts.bytes.byteLength} bytes)`,
    });
  }
  return "share";
}

/**
 * Opens a clean print view for the recovery file on web (per ADR-0012: "It can be printed"),
 * or falls back to sharing the text on native.
 */
export async function printRecoveryFile(recoveryText: string, filename: string): Promise<void> {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    const escaped = recoveryText
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    const popup = window.open("", "_blank", "noopener,noreferrer");
    if (popup) {
      popup.document.write(
        `<!doctype html><html><head><title>${filename}</title>` +
          `<style>body{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:32px;color:#111;}` +
          `h1{font-size:18px;margin-bottom:8px;}p{font-size:12px;color:#444;margin-bottom:16px;}` +
          `pre{white-space:pre-wrap;word-break:break-all;border:1px solid #bbb;padding:16px;font-size:12px;line-height:1.6;}</style>` +
          `</head><body><h1>Brew-Bruvs Backup Recovery Sheet</h1>` +
          `<p>Store this printed sheet somewhere private and safe. Anyone with these keys can decrypt your backup archives.</p>` +
          `<pre>${escaped}</pre></body></html>`,
      );
      popup.document.close();
      popup.focus();
      popup.print();
      return;
    }
  }

  await exportTextFile({ filename, contents: recoveryText });
}

/**
 * Picks a binary file (e.g. `.zip.age` backup archive or `.txt.age` passphrase bundle)
 * using `<input type="file">` on web or `expo-document-picker` on phones (reaching local
 * disk, Files, iCloud Drive, Google Drive, Dropbox, and OneDrive).
 */
export async function pickBinaryFile(
  accept = ".age,.zip.age,.txt.age,*/*",
): Promise<PickedBinaryFile | null> {
  if (Platform.OS === "web" && typeof document !== "undefined") {
    return new Promise<PickedBinaryFile | null>((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          resolve({ name: file.name || "backup.zip.age", bytes });
        } catch (err) {
          reject(err instanceof Error ? err : new Error("Could not read selected file."));
        }
      };
      input.click();
    });
  }

  const DocumentPicker = await import("expo-document-picker");
  const result = await DocumentPicker.getDocumentAsync({
    type: ["*/*"],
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
        throw new Error("Could not read the selected file.");
      }
      bytes = new Uint8Array(await response.arrayBuffer());
    }
  }
  return { name: asset.name || "backup.zip.age", bytes };
}

/**
 * Picks a UTF-8 recovery text file (`recovery.txt`).
 */
export async function pickTextFile(
  accept = ".txt,.key,text/plain",
): Promise<PickedTextFile | null> {
  const picked = await pickBinaryFile(accept);
  if (!picked) return null;
  const text = new TextDecoder("utf-8").decode(picked.bytes);
  return { name: picked.name, text };
}
