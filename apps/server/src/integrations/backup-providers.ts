// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from "zod";

const oauth = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    query: {
      scope: "https://www.googleapis.com/auth/drive.file",
      access_type: "offline",
      prompt: "consent",
    },
  },
  dropbox: {
    authorize: "https://www.dropbox.com/oauth2/authorize",
    token: "https://api.dropboxapi.com/oauth2/token",
    query: { scope: "files.content.write", token_access_type: "offline" },
  },
  onedrive: {
    authorize: "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    query: { scope: "https://graph.microsoft.com/Files.ReadWrite.AppFolder offline_access" },
  },
};

export type BackupProvider = keyof typeof oauth;

export function backupCallbackUrl(baseUrl: string, provider: BackupProvider): string {
  return new URL(`/api/backups/oauth/${provider}/callback`, baseUrl).href;
}

interface Credentials {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
});

const item = z.object({ id: z.string().min(1) });
const dropboxFolder = z.object({ metadata: z.object({ path_lower: z.string().min(1) }) });

const googleDrive = "https://www.googleapis.com";
const dropboxApi = "https://api.dropboxapi.com/2";
const drive = "https://graph.microsoft.com/v1.0/me/drive";
const binary = "application/octet-stream";

export class BackupProviderError extends Error {
  readonly status: number | undefined;

  constructor(provider: BackupProvider, operation: string, status?: number) {
    super(`Backup provider ${provider}: ${operation} failed${status ? ` (HTTP ${status})` : ""}`);
    this.name = "BackupProviderError";
    this.status = status;
  }
}

/** Uses only fixed provider endpoints. Never includes provider response text or secrets in errors. */
export function createBackupProvider(
  provider: BackupProvider,
  credentials: Credentials,
  fetcher: typeof fetch = fetch,
) {
  const settings = oauth[provider];

  async function request(
    operation: string,
    url: string | URL,
    init: RequestInit,
    expected?: number,
  ) {
    let response: Response;
    try {
      response = await fetcher(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new BackupProviderError(provider, operation);
    }
    if (expected === undefined ? !response.ok : response.status !== expected) {
      await response.body?.cancel().catch(() => {});
      throw new BackupProviderError(provider, operation, response.status);
    }
    return response;
  }

  async function read<T>(operation: string, response: Response, schema: z.ZodType<T>): Promise<T> {
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new BackupProviderError(provider, operation);
    return parsed.data;
  }

  async function tokenRequest(fields: Record<string, string>, previousRefreshToken?: string) {
    const response = await request("OAuth token", settings.token, {
      method: "POST",
      body: new URLSearchParams({
        ...fields,
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      }),
    });
    const data = await read("OAuth token", response, tokens);
    const refreshToken = data.refresh_token ?? previousRefreshToken;
    if (!refreshToken) throw new BackupProviderError(provider, "OAuth refresh token");
    return { accessToken: data.access_token, refreshToken, expiresInSeconds: data.expires_in };
  }

  function headers(accessToken: string, contentType?: string) {
    return {
      Authorization: `Bearer ${accessToken}`,
      ...(contentType && { "Content-Type": contentType }),
    };
  }

  function refresh(refreshToken: string) {
    return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, refreshToken);
  }

  return {
    authorizationUrl(state: string, challenge: string): URL {
      const url = new URL(settings.authorize);
      url.search = new URLSearchParams({
        ...settings.query,
        client_id: credentials.clientId,
        redirect_uri: credentials.redirectUri,
        response_type: "code",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      }).toString();
      return url;
    },

    exchangeCode(code: string, verifier: string) {
      return tokenRequest({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: credentials.redirectUri,
      });
    },

    refresh,

    async revoke(connection: { accessToken: string; refreshToken: string }) {
      // Personal Microsoft accounts have no app-specific token revoke endpoint. The caller
      // removes stored credentials and sends the user to Microsoft's consent management page.
      if (provider === "onedrive") return "user-action-required" as const;
      if (provider === "google") {
        await request("OAuth revoke", "https://oauth2.googleapis.com/revoke", {
          method: "POST",
          body: new URLSearchParams({ token: connection.refreshToken }),
        });
      } else {
        const revokeDropbox = (accessToken: string) =>
          request("OAuth revoke", `${dropboxApi}/auth/token/revoke`, {
            method: "POST",
            headers: headers(accessToken),
          });
        try {
          await revokeDropbox(connection.accessToken);
        } catch (error) {
          if (!(error instanceof BackupProviderError) || error.status !== 401) throw error;
          // An expired access token can still have a valid refresh token. Revoke both with a fresh one.
          const { accessToken } = await refresh(connection.refreshToken);
          await revokeDropbox(accessToken);
        }
      }
      return "revoked" as const;
    },

    /** Provision a dedicated folder per connection. Persist the returned id with the owner. */
    async createFolder(accessToken: string, name: string): Promise<string> {
      if (!/^[A-Za-z0-9][A-Za-z0-9 -]{0,99}$/.test(name)) {
        throw new BackupProviderError(provider, "folder name");
      }
      const json = headers(accessToken, "application/json");
      if (provider === "google") {
        const response = await request("create folder", `${googleDrive}/drive/v3/files?fields=id`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }),
        });
        return (await read("create folder", response, item)).id;
      }
      if (provider === "dropbox") {
        const response = await request("create folder", `${dropboxApi}/files/create_folder_v2`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ path: `/${name}`, autorename: false }),
        });
        return (await read("create folder", response, dropboxFolder)).metadata.path_lower;
      }
      const root = await request("get app folder", `${drive}/special/approot?$select=id`, {
        headers: headers(accessToken),
      });
      const { id } = await read("get app folder", root, item);
      const response = await request(
        "create folder",
        `${drive}/items/${encodeURIComponent(id)}/children`,
        {
          method: "POST",
          headers: json,
          body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
        },
      );
      return (await read("create folder", response, item)).id;
    },

    /** Upload an already-encrypted archive. Names and folder IDs come from the owning connection. */
    async uploadArchive(accessToken: string, folder: string, name: string, archive: ArrayBuffer) {
      if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,99}\.zip\.age$/.test(name)) {
        throw new BackupProviderError(provider, "archive name");
      }
      const limit =
        provider === "dropbox" ? 150_000_000 : provider === "onedrive" ? 250_000_000 : Infinity;
      if (archive.byteLength === 0 || archive.byteLength > limit) {
        throw new BackupProviderError(provider, "archive size");
      }
      if (provider === "google") {
        const session = await request(
          "start upload",
          `${googleDrive}/upload/drive/v3/files?uploadType=resumable&fields=id`,
          {
            method: "POST",
            headers: {
              ...headers(accessToken, "application/json"),
              "X-Upload-Content-Type": binary,
              "X-Upload-Content-Length": String(archive.byteLength),
            },
            body: JSON.stringify({ name, parents: [folder] }),
          },
          200,
        );
        const location = URL.parse(session.headers.get("location") ?? "");
        if (
          location?.origin !== googleDrive ||
          location.pathname !== "/upload/drive/v3/files" ||
          location.username ||
          location.password
        ) {
          throw new BackupProviderError(provider, "upload session");
        }
        const uploaded = await request("upload", location, {
          method: "PUT",
          headers: headers(accessToken, binary),
          body: archive,
        });
        return (await read("upload", uploaded, item)).id;
      }
      if (provider === "dropbox") {
        const response = await request("upload", "https://content.dropboxapi.com/2/files/upload", {
          method: "POST",
          headers: {
            ...headers(accessToken, binary),
            "Dropbox-API-Arg": JSON.stringify({
              path: `${folder}/${name}`,
              mode: "add",
              autorename: false,
            }),
          },
          body: archive,
        });
        return (await read("upload", response, item)).id;
      }
      const response = await request(
        "upload",
        `${drive}/items/${encodeURIComponent(folder)}:/${encodeURIComponent(name)}:/content`,
        {
          method: "PUT",
          headers: headers(accessToken, binary),
          body: archive,
        },
      );
      return (await read("upload", response, item)).id;
    },

    /** Delete only a file ID previously returned by an upload for the owning connection. */
    async deleteArchive(accessToken: string, id: string) {
      if (provider === "dropbox") {
        const response = await request("delete archive", `${dropboxApi}/files/delete_v2`, {
          method: "POST",
          headers: headers(accessToken, "application/json"),
          body: JSON.stringify({ path: id }),
        });
        await response.body?.cancel();
        return;
      }
      const files = provider === "google" ? `${googleDrive}/drive/v3/files` : `${drive}/items`;
      await request("delete archive", `${files}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: headers(accessToken),
      });
    },
  };
}
