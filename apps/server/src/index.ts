// SPDX-License-Identifier: AGPL-3.0-or-later
// Start-up: config, logger, database, routes. Jobs join in later tasks.
import { APP_ROLE, checkRowSecurity, createDb } from "@brew-bruvs/db";
import { serve } from "@hono/node-server";
import { createAiService } from "./ai/service.ts";
import { createApp, OPENAPI_INFO } from "./app.ts";
import { createOidc } from "./auth/oidc.ts";
import { loadConfig } from "./config.ts";
import { createLogger } from "./logger.ts";
import { createActivityService } from "./services/activity.ts";
import { createAuthService } from "./services/auth.ts";
import { createBackupService } from "./services/backups.ts";
import { createBatchService } from "./services/batches.ts";
import { createBreweryService } from "./services/breweries.ts";
import { createBrewfatherService } from "./services/brewfather.ts";
import { createCatalogService } from "./services/catalog.ts";
import { createDeviceService } from "./services/device-readings.ts";
import { createEquipmentItemService } from "./services/equipment-items.ts";
import { createEquipmentProfileService } from "./services/equipment-profiles.ts";
import { createInventoryService } from "./services/inventory.ts";
import { createNoteService } from "./services/notes.ts";
import { createRecipeFileService } from "./services/recipe-files.ts";
import { createRecipeService } from "./services/recipes.ts";
import { createSharingService } from "./services/sharing.ts";
import { createWebhookService } from "./services/webhooks.ts";

const config = loadConfig(process.env);
const logger = createLogger(config.logLevel);
// Row-level security: run as brew_app, through its own login or by switching role.
const { db } = config.appDatabaseUrl
  ? createDb(config.appDatabaseUrl)
  : createDb(config.databaseUrl, { role: APP_ROLE });
await checkRowSecurity(db);
// Jobs (the webhook worker) act for no user, so they run as the owner (ADR-0011).
const jobs = createDb(config.databaseUrl);
const webhooks = createWebhookService(db, undefined, jobs.db);
// The AI spending ledger is kept by the owner, as jobs are (ADR-0013; migration 0012).
const ai = createAiService(db, jobs.db, { keyring: config.keyring, ai: config.ai });
// ADR-0012 rotation: saved AI keys move to the keyring's first key before anything uses them.
const rotated = await ai.rotateKeys();
if (rotated.rewrapped || rotated.unreadable) logger.info("AI provider keys checked", rotated);
const profiles = createEquipmentProfileService(db, { baseUrl: config.baseUrl });
const app = createApp({
  logger,
  webDir: config.webDir,
  sourceUrl: config.sourceUrl,
  catalog: createCatalogService(db),
  profiles,
  devices: createDeviceService(db, { baseUrl: config.baseUrl }),
  equipmentItems: createEquipmentItemService(db, { baseUrl: config.baseUrl }),
  recipes: createRecipeService(db, { baseUrl: config.baseUrl, profiles }),
  recipeFiles: createRecipeFileService(db),
  batches: createBatchService(db, { baseUrl: config.baseUrl, profiles }),
  notes: createNoteService(db, { baseUrl: config.baseUrl }),
  breweries: createBreweryService(db, { baseUrl: config.baseUrl }),
  brewfather: createBrewfatherService(db),
  inventory: createInventoryService(db, { baseUrl: config.baseUrl }),
  webhooks: webhooks,
  sharing: createSharingService(db),
  activity: createActivityService(db),
  // Image storage (R11-09) plugs in as `files`; until then, a backup with images is refused.
  backups: createBackupService(db, {
    baseUrl: config.baseUrl,
    serverVersion: OPENAPI_INFO.info.version,
  }),
  ai,
  auth: {
    auth: createAuthService(db, { baseUrl: config.baseUrl, signupMode: config.signupMode }),
    oidc:
      config.oidc &&
      createOidc({ ...config.oidc, redirectUri: `${config.baseUrl}/api/auth/oidc/callback` }),
    baseUrl: config.baseUrl,
    signupMode: config.signupMode,
    trustProxy: config.trustProxy,
  },
});

serve({ fetch: app.fetch, port: config.port }, (info) => {
  logger.info("server listening", {
    port: info.port,
    webDir: config.webDir ?? null,
    signupMode: config.signupMode,
    oidc: Boolean(config.oidc),
  });
});

let processingWebhooks = false;
setInterval(() => {
  if (processingWebhooks) return;
  processingWebhooks = true;
  void (async () => {
    try {
      await webhooks.enqueueDue();
      for (let count = 0; count < 10; count++) {
        if (!(await webhooks.deliverOne())) break;
      }
    } catch {
      logger.error("webhook worker failed");
    } finally {
      processingWebhooks = false;
    }
  })();
}, 2_000).unref();
