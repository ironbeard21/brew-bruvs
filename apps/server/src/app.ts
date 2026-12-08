// SPDX-License-Identifier: AGPL-3.0-or-later
// Builds the Hono app: API routes, OpenAPI document, static web build, error format.
import { asUser } from "@brew-bruvs/db";
import { serveStatic } from "@hono/node-server/serve-static";
import { OpenAPIHono } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { type AppEnv, sessionMiddleware } from "./auth/middleware.ts";
import { DEFAULT_SOURCE_URL } from "./config.ts";
import { RecipeContent } from "./contracts/recipe-content.ts";
import { ApiError, ErrorSchema, errorBody } from "./errors.ts";
import type { Logger } from "./logger.ts";
import { registerAdminRoutes } from "./routes/admin.ts";
import { type AuthRouteDeps, registerAuthRoutes } from "./routes/auth.ts";
import { registerBackupRoutes } from "./routes/backups.ts";
import { registerBatchRoutes } from "./routes/batches.ts";
import { registerBreweryRoutes } from "./routes/breweries.ts";
import { registerBrewfatherRoutes } from "./routes/brewfather.ts";
import { registerCatalogRoutes } from "./routes/catalog.ts";
import { registerDeviceRoutes } from "./routes/device-readings.ts";
import { registerEquipmentItemRoutes } from "./routes/equipment-items.ts";
import { registerHealthRoutes } from "./routes/health.ts";
import { registerInventoryRoutes } from "./routes/inventory.ts";
import { registerLabelRoutes } from "./routes/labels.ts";
import { registerRecipeFileRoutes } from "./routes/recipe-files.ts";
import { registerRecipeRoutes } from "./routes/recipes.ts";
import { registerSharingRoutes } from "./routes/sharing.ts";
import { registerUploadRoutes } from "./routes/uploads.ts";
import { registerWebhookRoutes } from "./routes/webhooks.ts";
import type { ActivityService } from "./services/activity.ts";
import type { BackupService } from "./services/backups.ts";
import type { BatchService } from "./services/batches.ts";
import type { BreweryService } from "./services/breweries.ts";
import type { BrewfatherService } from "./services/brewfather.ts";
import type { CatalogService } from "./services/catalog.ts";
import type { DeviceService } from "./services/device-readings.ts";
import type { EquipmentItemService } from "./services/equipment-items.ts";
import type { EquipmentProfileService } from "./services/equipment-profiles.ts";
import type { InventoryService } from "./services/inventory.ts";
import type { LabelService } from "./services/labels.ts";
import type { NoteService } from "./services/notes.ts";
import type { RecipeFileService } from "./services/recipe-files.ts";
import type { RecipeService } from "./services/recipes.ts";
import type { SharingService } from "./services/sharing.ts";
import type { UploadService } from "./services/uploads.ts";

import type { WebhookService } from "./services/webhooks.ts";

export const OPENAPI_PATH = "/api/openapi.json";

export const OPENAPI_INFO = {
  openapi: "3.1.0",
  info: {
    title: "Brew-Bruvs API",
    version: "0.1.0",
    license: { name: "AGPL-3.0-or-later", identifier: "AGPL-3.0-or-later" },
  },
};

export interface AppDeps {
  logger: Logger;
  /** Absolute path to the static web build; undefined serves the API only. */
  webDir: string | undefined;
  sourceUrl?: string;
  auth: AuthRouteDeps;
  catalog: CatalogService;
  recipes: RecipeService;
  recipeFiles: RecipeFileService;
  profiles: EquipmentProfileService;
  equipmentItems: EquipmentItemService;
  batches: BatchService;
  notes: NoteService;
  breweries: BreweryService;
  inventory: InventoryService;
  brewfather: BrewfatherService;
  devices: DeviceService;
  webhooks: WebhookService;
  sharing: SharingService;
  activity: ActivityService;
  backups: BackupService;
  labels: LabelService;
  uploads: UploadService;
}

export function createApp(deps: AppDeps) {
  const {
    logger,
    webDir,
    auth,
    catalog,
    recipes,
    recipeFiles,
    profiles,
    batches,
    notes,
    breweries,
    inventory,
    sharing,
    activity,
  } = deps;
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const message = result.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        return c.json(errorBody("validation_error", message), 400);
      }
    },
  });

  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    c.header(
      "Content-Security-Policy",
      "base-uri 'self'; frame-ancestors 'none'; object-src 'none'",
    );
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    // Path only, never the query string: it may carry tokens.
    logger.info("request", {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - start),
    });
  });

  app.openAPIRegistry.register("Error", ErrorSchema);
  app.openAPIRegistry.register("RecipeContent", RecipeContent);
  app.use("/api/*", sessionMiddleware(auth.auth));
  // Every query after this acts for the signed-in user, so row-level security applies to them.
  app.use("/api/*", (c, next) => asUser(c.get("session")?.user.id ?? null, next));
  registerHealthRoutes(app, deps.sourceUrl ?? DEFAULT_SOURCE_URL);
  registerAuthRoutes(app, auth);
  registerAdminRoutes(app, auth);
  registerCatalogRoutes(app, catalog);
  registerRecipeRoutes(app, { recipes, profiles });
  registerRecipeFileRoutes(app, recipes, recipeFiles, { trustProxy: auth.trustProxy });
  registerBatchRoutes(app, { batches, notes });
  registerEquipmentItemRoutes(app, deps.equipmentItems);
  registerBreweryRoutes(app, breweries);
  registerInventoryRoutes(app, inventory);
  registerBrewfatherRoutes(app, deps);
  registerDeviceRoutes(app, deps.devices, auth.trustProxy);
  registerWebhookRoutes(app, deps.webhooks);
  registerSharingRoutes(app, { sharing, activity });
  registerBackupRoutes(app, deps.backups);
  registerLabelRoutes(app, deps.labels);
  registerUploadRoutes(app, deps.uploads);
  app.doc31(OPENAPI_PATH, OPENAPI_INFO);

  if (webDir) {
    const isApi = (path: string) => path === "/api" || path.startsWith("/api/");
    app.use("*", async (c, next) =>
      isApi(c.req.path) ? next() : serveStatic({ root: webDir })(c, next),
    );
    // Client-side routes: unknown non-API GETs get the app's index.html.
    app.get("*", async (c, next) =>
      isApi(c.req.path) ? next() : serveStatic({ root: webDir, path: "index.html" })(c, next),
    );
  }

  app.notFound((c) => c.json(errorBody("not_found", "Not found"), 404));

  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    if (err instanceof HTTPException) {
      return c.json(errorBody("http_error", err.message || "Request failed"), err.status);
    }
    logger.error("unhandled error", { path: c.req.path, error: err.message });
    return c.json(errorBody("internal_error", "Internal server error"), 500);
  });

  return app;
}
