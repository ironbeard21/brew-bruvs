// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, it, vi } from "vitest";
import {
  type BackupProvider,
  backupCallbackUrl,
  createBackupProvider,
} from "../src/integrations/backup-providers.ts";

const baseUrl = "https://brew.example.test";
const archive = new TextEncoder().encode("test encrypted archive").buffer;

function fixture(provider: BackupProvider) {
  const redirectUri = backupCallbackUrl(baseUrl, provider);
  const fetcher = vi.fn<typeof fetch>();
  const client = createBackupProvider(
    provider,
    { clientId: "test-client-id", clientSecret: "test-client-secret", redirectUri },
    fetcher,
  );
  return { client, fetcher, redirectUri };
}

it.each([
  ["google", "accounts.google.com", "https://www.googleapis.com/auth/drive.file"],
  ["dropbox", "www.dropbox.com", "files.content.write"],
  [
    "onedrive",
    "login.microsoftonline.com",
    "https://graph.microsoft.com/Files.ReadWrite.AppFolder offline_access",
  ],
] as const)("requests an offline authorization code from %s", async (provider, host, scope) => {
  const { client, fetcher, redirectUri } = fixture(provider);
  const url = client.authorizationUrl("opaque-state", "pkce-challenge");
  expect(url.hostname).toBe(host);
  expect(url.searchParams.get("scope")).toBe(scope);
  expect(url.searchParams.get("redirect_uri")).toBe(redirectUri);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("state")).toBe("opaque-state");
  expect(url.searchParams.has("client_secret")).toBe(false);
  if (provider === "google") expect(url.searchParams.get("access_type")).toBe("offline");
  if (provider === "dropbox") expect(url.searchParams.get("token_access_type")).toBe("offline");

  fetcher.mockResolvedValueOnce(
    Response.json({
      access_token: "first-access",
      refresh_token: "first-refresh",
      expires_in: 3600,
    }),
  );
  expect(await client.exchangeCode("auth-code", "pkce-verifier")).toEqual({
    accessToken: "first-access",
    refreshToken: "first-refresh",
    expiresInSeconds: 3600,
  });
  const exchange = fetcher.mock.calls[0]?.[1];
  expect(exchange?.redirect).toBe("error");
  expect(exchange?.body).toEqual(
    new URLSearchParams({
      grant_type: "authorization_code",
      code: "auth-code",
      code_verifier: "pkce-verifier",
      redirect_uri: redirectUri,
      client_id: "test-client-id",
      client_secret: "test-client-secret",
    }),
  );

  fetcher.mockResolvedValueOnce(
    Response.json({
      access_token: "renewed",
      expires_in: 3600,
      ...(provider === "onedrive" && { refresh_token: "rotated-refresh" }),
    }),
  );
  expect(await client.refresh("first-refresh")).toEqual({
    accessToken: "renewed",
    refreshToken: provider === "onedrive" ? "rotated-refresh" : "first-refresh",
    expiresInSeconds: 3600,
  });
});

it("requires a refresh token when initially connecting and suppresses provider error bodies", async () => {
  const { client, fetcher } = fixture("google");
  fetcher.mockResolvedValueOnce(Response.json({ access_token: "short-lived", expires_in: 300 }));
  await expect(client.exchangeCode("code", "verifier")).rejects.toThrow("OAuth refresh token");
  fetcher.mockResolvedValueOnce(
    new Response("provider error containing a private value", { status: 400 }),
  );
  await expect(client.refresh("existing")).rejects.toThrow(
    /^Backup provider google: OAuth token failed \(HTTP 400\)$/,
  );
});

it("uploads a Drive archive into its dedicated folder using a resumable session", async () => {
  const { client, fetcher } = fixture("google");
  const session =
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=test";
  fetcher
    .mockResolvedValueOnce(Response.json({ id: "folder-id" }))
    .mockResolvedValueOnce(new Response(null, { headers: { Location: session } }))
    .mockResolvedValueOnce(Response.json({ id: "drive-file-id" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const folder = await client.createFolder("access", "Brew-Bruvs test");
  expect(await client.uploadArchive("access", folder, "batch-test.zip.age", archive)).toBe(
    "drive-file-id",
  );
  expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body as string)).toEqual({
    name: "batch-test.zip.age",
    parents: ["folder-id"],
  });
  expect(String(fetcher.mock.calls[2]?.[0])).toBe(session);
  expect(fetcher.mock.calls[2]?.[1]).toMatchObject({ method: "PUT", body: archive });
  await client.deleteArchive("access", "drive-file-id");
  expect(fetcher.mock.calls[3]?.[0]).toBe(
    "https://www.googleapis.com/drive/v3/files/drive-file-id",
  );
});

it("fails a resumable upload initialization with no session location", async () => {
  const { client, fetcher } = fixture("google");
  fetcher.mockResolvedValueOnce(new Response(null));
  await expect(client.uploadArchive("access", "folder", "batch.zip.age", archive)).rejects.toThrow(
    "upload session",
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("uses Dropbox app-folder paths and deletes by returned file ID", async () => {
  const { client, fetcher } = fixture("dropbox");
  fetcher
    .mockResolvedValueOnce(Response.json({ metadata: { path_lower: "/brew-bruvs-test" } }))
    .mockResolvedValueOnce(Response.json({ id: "id:dropbox-file" }))
    .mockResolvedValueOnce(Response.json({ metadata: { id: "id:dropbox-file" } }));
  const folder = await client.createFolder("access", "Brew-Bruvs-test");
  const id = await client.uploadArchive("access", folder, "batch.zip.age", archive);
  expect(id).toBe("id:dropbox-file");
  expect(fetcher.mock.calls[1]?.[1]?.headers).toMatchObject({
    "Dropbox-API-Arg": JSON.stringify({
      path: "/brew-bruvs-test/batch.zip.age",
      mode: "add",
      autorename: false,
    }),
  });
  await client.deleteArchive("access", id);
  expect(JSON.parse(fetcher.mock.calls[2]?.[1]?.body as string)).toEqual({ path: id });
});

it("creates a OneDrive backup folder under the app root and uploads into it", async () => {
  const { client, fetcher } = fixture("onedrive");
  fetcher
    .mockResolvedValueOnce(Response.json({ id: "app-root" }))
    .mockResolvedValueOnce(Response.json({ id: "backup-folder" }))
    .mockResolvedValueOnce(Response.json({ id: "onedrive-file" }));
  const folder = await client.createFolder("access", "Brew-Bruvs test");
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    "https://graph.microsoft.com/v1.0/me/drive/special/approot?$select=id",
  );
  expect(fetcher.mock.calls[1]?.[0]).toBe(
    "https://graph.microsoft.com/v1.0/me/drive/items/app-root/children",
  );
  expect(await client.uploadArchive("access", folder, "batch.zip.age", archive)).toBe(
    "onedrive-file",
  );
  expect(fetcher.mock.calls[2]?.[0]).toBe(
    "https://graph.microsoft.com/v1.0/me/drive/items/backup-folder:/batch.zip.age:/content",
  );
});

it.each([
  ["google", "https://oauth2.googleapis.com/revoke"],
  ["dropbox", "https://api.dropboxapi.com/2/auth/token/revoke"],
] as const)("calls the %s revoke endpoint", async (provider, endpoint) => {
  const { client, fetcher } = fixture(provider);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 200 }));
  const connection = { accessToken: "access", refreshToken: "refresh" };
  expect(await client.revoke(connection)).toBe("revoked");
  expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "POST" }));
});

it("refreshes an expired Dropbox access token before retrying revoke", async () => {
  const { client, fetcher } = fixture("dropbox");
  const revokeUrl = "https://api.dropboxapi.com/2/auth/token/revoke";
  fetcher
    .mockResolvedValueOnce(
      Response.json({ error: { ".tag": "expired_access_token" } }, { status: 401 }),
    )
    .mockResolvedValueOnce(Response.json({ access_token: "fresh-access", expires_in: 3600 }))
    .mockResolvedValueOnce(new Response(null));

  await expect(
    client.revoke({ accessToken: "expired-access", refreshToken: "refresh" }),
  ).resolves.toBe("revoked");
  expect(fetcher).toHaveBeenNthCalledWith(
    1,
    revokeUrl,
    expect.objectContaining({ headers: { Authorization: "Bearer expired-access" } }),
  );
  expect(fetcher).toHaveBeenNthCalledWith(
    2,
    "https://api.dropboxapi.com/oauth2/token",
    expect.objectContaining({
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: "refresh",
        client_id: "test-client-id",
        client_secret: "test-client-secret",
      }),
    }),
  );
  expect(fetcher).toHaveBeenNthCalledWith(
    3,
    revokeUrl,
    expect.objectContaining({ headers: { Authorization: "Bearer fresh-access" } }),
  );
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("does not report Dropbox credentials revoked if the retry fails", async () => {
  const { client, fetcher } = fixture("dropbox");
  fetcher
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ access_token: "fresh-access", expires_in: 3600 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));

  await expect(
    client.revoke({ accessToken: "expired-access", refreshToken: "refresh" }),
  ).rejects.toThrow("OAuth revoke failed (HTTP 401)");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("reports that OneDrive consent must be revoked by the user", async () => {
  const { client, fetcher } = fixture("onedrive");
  expect(await client.revoke({ accessToken: "access", refreshToken: "refresh" })).toBe(
    "user-action-required",
  );
  expect(fetcher).not.toHaveBeenCalled();
});
