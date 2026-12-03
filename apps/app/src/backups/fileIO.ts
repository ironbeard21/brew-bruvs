// SPDX-License-Identifier: AGPL-3.0-or-later
import { Platform } from "react-native";

export interface PickedBinaryFile {
  name: string;
  bytes: Uint8Array;
}

export interface PickedTextFile {
  name: string;
  text: string;
}

export interface BackupNativeShareAdapter {
  writeCacheFile(filename: string, bytes: Uint8Array): Promise<string>;
  isSharingAvailable(): Promise<boolean>;
  shareFile(
    uri: string,
    opts: { mimeType: string; uti: string; dialogTitle: string },
  ): Promise<void>;
}

const defaultNativeShareAdapter: BackupNativeShareAdapter = {
  async writeCacheFile(filename: string, bytes: Uint8Array): Promise<string> {
    const { File, Paths } = await import("expo-file-system");
    const target = new File(Paths.cache, filename);
    target.write(bytes);
    return target.uri;
  },
  async isSharingAvailable(): Promise<boolean> {
    const Sharing = await import("expo-sharing");
    return Sharing.isAvailableAsync();
  },
  async shareFile(
    uri: string,
    opts: { mimeType: string; uti: string; dialogTitle: string },
  ): Promise<void> {
    const Sharing = await import("expo-sharing");
    await Sharing.shareAsync(uri, {
      mimeType: opts.mimeType,
      UTI: opts.uti,
      dialogTitle: opts.dialogTitle,
    });
  },
};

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

async function shareRealNativeFile(
  filename: string,
  bytes: Uint8Array,
  opts: { mimeType: string; uti: string },
  adapter: BackupNativeShareAdapter = defaultNativeShareAdapter,
): Promise<"share"> {
  const available = await adapter.isSharingAvailable();
  if (!available) {
    throw new Error(
      "File sharing is not available on this device. Recovery material was NOT saved.",
    );
  }
  const uri = await adapter.writeCacheFile(filename, bytes);
  await adapter.shareFile(uri, {
    mimeType: opts.mimeType,
    uti: opts.uti,
    dialogTitle: filename,
  });
  return "share";
}

/**
 * Exports a UTF-8 text file (such as `recovery.txt`) via browser download on web,
 * or writes a real `.txt` file to cache and opens `expo-sharing` on iOS & Android.
 * Never falls back to sharing a plain-text summary; throws on failure.
 */
export async function exportTextFile(
  opts: {
    filename: string;
    contents: string;
    contentType?: string;
  },
  adapter: BackupNativeShareAdapter = defaultNativeShareAdapter,
): Promise<"download" | "share"> {
  if (Platform.OS === "web" && typeof document !== "undefined" && typeof URL !== "undefined") {
    const blob = new Blob([opts.contents], {
      type: opts.contentType ?? "text/plain;charset=utf-8",
    });
    triggerWebBlobDownload(blob, opts.filename);
    return "download";
  }

  const bytes = new TextEncoder().encode(opts.contents);
  return shareRealNativeFile(
    opts.filename,
    bytes,
    { mimeType: opts.contentType ?? "text/plain", uti: "public.plain-text" },
    adapter,
  );
}

/**
 * Exports binary bytes (such as `bundle.txt.age` or a decrypted `.zip` archive)
 * via browser download on web, or writes a real binary file to cache and opens
 * `expo-sharing` on iOS & Android (supporting file attachments on both platforms).
 */
export async function exportBinaryFile(
  opts: {
    filename: string;
    bytes: Uint8Array;
    contentType?: string;
  },
  adapter: BackupNativeShareAdapter = defaultNativeShareAdapter,
): Promise<"download" | "share"> {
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

  const mimeType = opts.contentType ?? "application/octet-stream";
  const uti = mimeType === "application/zip" ? "public.zip-archive" : "public.data";
  return shareRealNativeFile(opts.filename, opts.bytes, { mimeType, uti }, adapter);
}

export type PrintRecoveryOutcome = "print" | "download" | "share";

/**
 * Prints the recovery sheet on web using a hidden same-origin `<iframe>` (avoiding
 * `window.open(..., "noopener")` which returns `null` per the HTML spec), or shares
 * the real recovery file on native so the OS print/save sheet can handle it.
 * Returns the actual outcome so the UI reports truthfully.
 */
export async function printRecoveryFile(
  recoveryText: string,
  filename: string,
  adapter: BackupNativeShareAdapter = defaultNativeShareAdapter,
): Promise<PrintRecoveryOutcome> {
  if (Platform.OS === "web" && typeof document !== "undefined") {
    const escaped = recoveryText
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    const escapedTitle = filename
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");

    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);

    const frameWin = iframe.contentWindow;
    const frameDoc = iframe.contentDocument ?? frameWin?.document;
    if (frameWin && frameDoc && typeof frameWin.print === "function") {
      frameDoc.open();
      frameDoc.write(
        `<!doctype html><html><head><title>${escapedTitle}</title>` +
          `<style>body{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:32px;color:#111;}` +
          `h1{font-size:18px;margin-bottom:8px;}p{font-size:12px;color:#444;margin-bottom:16px;}` +
          `pre{white-space:pre-wrap;word-break:break-all;border:1px solid #bbb;padding:16px;font-size:12px;line-height:1.6;}</style>` +
          `</head><body><h1>Brew-Bruvs Backup Recovery Sheet</h1>` +
          `<p>Store this printed sheet somewhere private and safe. Anyone with these keys can decrypt your backup archives.</p>` +
          `<pre>${escaped}</pre></body></html>`,
      );
      frameDoc.close();

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        iframe.remove();
      };
      frameWin.addEventListener?.("afterprint", cleanup, { once: true });
      frameWin.focus();
      frameWin.print();
      // Fallback cleanup when a headless browser does not fire `afterprint`.
      setTimeout(cleanup, 1500);
      return "print";
    }

    iframe.remove();
    await exportTextFile({ filename, contents: recoveryText }, adapter);
    return "download";
  }

  await exportTextFile({ filename, contents: recoveryText }, adapter);
  return "share";
}

/**
 * Picks a binary file (e.g. `.zip.age` backup archive or `.txt.age` passphrase bundle)
 * using `<input type="file">` on web (resolving `null` cleanly if canceled!) or
 * `expo-document-picker` on phones (reaching local disk, Files, iCloud Drive, Google
 * Drive, Dropbox, and OneDrive).
 */
export async function pickBinaryFile(
  accept = ".age,.zip.age,.txt.age,*/*",
): Promise<PickedBinaryFile | null> {
  if (Platform.OS === "web" && typeof document !== "undefined") {
    return new Promise<PickedBinaryFile | null>((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.style.display = "none";
      document.body.appendChild(input);

      let settled = false;
      let focusTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (focusTimer !== null) {
          clearTimeout(focusTimer);
          focusTimer = null;
        }
        if (typeof window !== "undefined") {
          window.removeEventListener("focus", handleWindowFocus);
        }
        input.remove();
      };

      const finishResolve = (value: PickedBinaryFile | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const handleWindowFocus = () => {
        // Fallback for browsers that do not dispatch `cancel` on `<input type="file">`.
        focusTimer = setTimeout(() => {
          if (!settled && (!input.files || input.files.length === 0)) {
            finishResolve(null);
          }
        }, 300);
      };

      input.addEventListener("cancel", () => {
        finishResolve(null);
      });

      input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file) {
          finishResolve(null);
          return;
        }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          finishResolve({ name: file.name || "backup.zip.age", bytes });
        } catch (err) {
          finishReject(err instanceof Error ? err : new Error("Could not read selected file."));
        }
      });

      if (typeof window !== "undefined") {
        window.addEventListener("focus", handleWindowFocus, { once: true });
      }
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
