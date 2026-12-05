// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-user backups (ADR-0012). Every route acts on the signed-in user's own backups only.
import { createRoute, type OpenAPIHono, type RouteConfig, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type AppEnv, requireSession } from "../auth/middleware.ts";
import { enforce, RateLimiter } from "../auth/rate-limit.ts";
import { RESTORE_LIMITS } from "../backups/format.ts";
import {
  Acknowledgement,
  AcknowledgementInput,
  BackupKeyInput,
  BackupRun,
  BackupRunPage,
  BackupStatus,
  PassphraseBundleInput,
  RestoreResult,
  StoredPassphraseBundle,
} from "../contracts/backups.ts";
import { ApiError, errorResponses } from "../errors.ts";
import type { BackupService } from "../services/backups.ts";
import { body, json } from "./auth.ts";

const common = {
  tags: ["backups"],
  security: [{ bearerAuth: [] }, { sessionCookie: [] }],
} satisfies Pick<RouteConfig, "tags" | "security">;
const binary = z.string().openapi({ type: "string", format: "binary" });

const routes = {
  status: createRoute({
    ...common,
    method: "get",
    path: "/api/backups",
    operationId: "getBackupStatus",
    summary: "Your backup keys, acknowledgement and whether backups can run",
    responses: { 200: json(BackupStatus, "Backup status"), ...errorResponses(401, 403) },
  }),
  addKey: createRoute({
    ...common,
    method: "post",
    path: "/api/backups/keys",
    operationId: "addBackupKey",
    summary: "Set up backups, or rotate: adds a key and retires the current one",
    description:
      "The app makes the age identity on the device and sends only its public key. Earlier keys stay in the key set. After this, the acknowledgement is needed again.",
    request: body(BackupKeyInput),
    responses: {
      201: json(BackupStatus, "Key added"),
      ...errorResponses(400, 401, 403, 409),
    },
  }),
  getBundle: createRoute({
    ...common,
    method: "get",
    path: "/api/backups/passphrase-bundle",
    operationId: "getPassphraseBundle",
    summary: "The passphrase bundle the server keeps for you, to restore on a new device",
    responses: {
      200: json(StoredPassphraseBundle, "Passphrase bundle"),
      ...errorResponses(401, 403, 404, 409),
    },
  }),
  setBundle: createRoute({
    ...common,
    method: "put",
    path: "/api/backups/passphrase-bundle",
    operationId: "setPassphraseBundle",
    summary: "Keep (or replace, after a new passphrase) the passphrase bundle on the server",
    request: body(PassphraseBundleInput),
    responses: {
      204: { description: "Stored" },
      ...errorResponses(400, 401, 403, 409),
    },
  }),
  removeBundle: createRoute({
    ...common,
    method: "delete",
    path: "/api/backups/passphrase-bundle",
    operationId: "deletePassphraseBundle",
    summary: "Stop keeping the passphrase bundle on the server",
    responses: { 204: { description: "Removed" }, ...errorResponses(401, 403) },
  }),
  acknowledge: createRoute({
    ...common,
    method: "post",
    path: "/api/backups/acknowledgements",
    operationId: "acknowledgeBackupRecovery",
    summary: "Record that you ticked ADR-0012's recovery acknowledgement",
    request: body(AcknowledgementInput),
    responses: {
      201: json(Acknowledgement, "Recorded"),
      ...errorResponses(400, 401, 403, 409),
    },
  }),
  backup: createRoute({
    ...common,
    method: "post",
    path: "/api/backups/archive",
    operationId: "createBackupArchive",
    summary: "Back up now: download your archive, encrypted to your current key",
    description:
      "A zip of your data (format in ADR-0012) encrypted with age; only your recovery file or passphrase bundle opens it. Refused (422) if the archive would be larger than a restore accepts; the run records why.",
    request: {
      query: z.strictObject({
        target: z
          .enum(["device", "icloud_drive"])
          .default("device")
          .openapi({ description: "Where the app will save it, for the run history" }),
      }),
    },
    responses: {
      200: {
        description: "brew-bruvs-backup-<date>-<run id>.zip.age",
        headers: z.object({
          "X-Backup-Run-Id": z.uuid().openapi({ description: "The run this backup recorded" }),
        }),
        content: { "application/octet-stream": { schema: binary } },
      },
      ...errorResponses(400, 401, 403, 409, 422, 429, 503),
    },
  }),
  runs: createRoute({
    ...common,
    method: "get",
    path: "/api/backups/runs",
    operationId: "listBackupRuns",
    summary: "Your backup history, newest first",
    request: {
      query: z.strictObject({
        limit: z.coerce.number().int().min(1).max(100).default(20),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    },
    responses: { 200: json(BackupRunPage, "Backup runs"), ...errorResponses(400, 401, 403) },
  }),
  run: createRoute({
    ...common,
    method: "get",
    path: "/api/backups/runs/{id}",
    operationId: "getBackupRun",
    request: { params: z.object({ id: z.uuid() }) },
    responses: { 200: json(BackupRun, "Backup run"), ...errorResponses(400, 401, 403, 404) },
  }),
  restore: createRoute({
    ...common,
    method: "post",
    path: "/api/backups/restore",
    operationId: "restoreBackup",
    summary: "Restore a decrypted backup into your account",
    description:
      "Send the zip, already decrypted on your device (the server can't decrypt it). Everything comes back as new private objects with new ids; nothing you have is changed. Breweries in it come back as new breweries with you as Owner. Every earlier format version is accepted.",
    request: {
      body: { content: { "application/zip": { schema: binary } }, required: true },
    },
    responses: {
      200: json(RestoreResult, "Restored"),
      ...errorResponses(400, 401, 403, 409, 413, 415, 429, 503),
    },
  }),
};

/** Backups need a signed-in session or the app's token: not a personal API token. */
function owner(c: Context<AppEnv>) {
  const session = requireSession(c);
  if (session.kind === "personal") {
    throw new ApiError(403, "forbidden", "Backups can't be reached with a personal API token");
  }
  c.header("Cache-Control", "no-store");
  return session.user;
}

export function registerBackupRoutes(app: OpenAPIHono<AppEnv>, backups: BackupService) {
  const builds = new RateLimiter(10, 60 * 60_000);
  const restores = new RateLimiter(5, 60 * 60_000);

  app.openapi(routes.status, async (c) => c.json(await backups.status(owner(c)), 200));
  app.openapi(routes.addKey, async (c) =>
    c.json(await backups.addKey(owner(c), c.req.valid("json")), 201),
  );
  app.openapi(routes.getBundle, async (c) =>
    c.json(await backups.getPassphraseBundle(owner(c)), 200),
  );
  app.openapi(routes.setBundle, async (c) => {
    await backups.setPassphraseBundle(owner(c), c.req.valid("json").passphraseBundle);
    return c.body(null, 204);
  });
  app.openapi(routes.removeBundle, async (c) => {
    await backups.removePassphraseBundle(owner(c));
    return c.body(null, 204);
  });
  app.openapi(routes.acknowledge, async (c) =>
    c.json(await backups.acknowledge(owner(c), c.req.valid("json")), 201),
  );
  app.openapi(routes.backup, async (c) => {
    const user = owner(c);
    enforce(c, builds, user.id);
    builds.hit(user.id);
    const { filename, bytes, run } = await backups.backup(user, c.req.valid("query").target);
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Backup-Run-Id": run.id,
      },
    });
  });
  app.openapi(routes.runs, async (c) =>
    c.json(await backups.listRuns(owner(c), c.req.valid("query")), 200),
  );
  app.openapi(routes.run, async (c) =>
    c.json(await backups.getRun(owner(c), c.req.valid("param").id), 200),
  );
  app.use(
    routes.restore.path,
    bodyLimit({
      maxSize: RESTORE_LIMITS.zipBytes,
      onError: () => {
        throw new ApiError(413, "too_large", "The backup is too large");
      },
    }),
  );
  app.openapi(routes.restore, async (c) => {
    const user = owner(c);
    const type = c.req.header("content-type")?.split(";")[0]?.trim();
    if (type !== "application/zip" && type !== "application/octet-stream") {
      throw new ApiError(
        415,
        "unsupported_media_type",
        "Send the decrypted backup as application/zip",
      );
    }
    enforce(c, restores, user.id);
    restores.hit(user.id);
    const zip = new Uint8Array(await c.req.arrayBuffer());
    return c.json(await backups.restore(user, zip), 200);
  });
}
