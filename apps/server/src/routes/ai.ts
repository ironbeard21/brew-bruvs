// SPDX-License-Identifier: AGPL-3.0-or-later
// AI (ADR-0013): admin provider settings, and users' view of the providers and their consent.
// Every /api/ai route answers 404 while no provider is on, so the app hides AI.
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { AI_FEATURES, type AiService, DATA_CATEGORIES } from "../ai/service.ts";
import { type AppEnv, requireSession } from "../auth/middleware.ts";
import { ApiError, errorResponses } from "../errors.ts";
import { body, json } from "./auth.ts";

const Feature = z.enum(AI_FEATURES);
const DataCategory = z.enum(DATA_CATEGORIES);
const Locality = z.enum(["cloud", "local"]);
const micros = z.number().int().min(0).max(1_000_000_000_000).nullable();

// Admin-only: users can never set or change where AI requests go.
const baseUrl = z
  .url({ protocol: /^https?$/ })
  .max(500)
  .refine((u) => {
    const url = new URL(u);
    return !url.username && !url.password && !url.search && !url.hash;
  }, "no credentials, query or fragment in the URL")
  .openapi({
    description:
      "Anthropic: https://api.anthropic.com. Chat Completions: the URL before /chat/completions, e.g. https://api.openai.com/v1 or http://ollama.lan:11434/v1",
  });

const ProviderFields = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["anthropic", "openai_compatible"]),
  locality: Locality,
  baseUrl,
  model: z.string().trim().min(1).max(200),
  enabled: z.boolean(),
  features: z.array(Feature).max(AI_FEATURES.length),
  webSearchAllowed: z.boolean(),
  inputMicrosPerMillionTokens: micros.openapi({
    description: "US dollars per million input tokens × 1,000,000",
  }),
  outputMicrosPerMillionTokens: micros.openapi({
    description: "US dollars per million output tokens × 1,000,000",
  }),
  searchMicros: micros.openapi({ description: "US dollars per web search × 1,000,000" }),
  apiKey: z
    .string()
    .min(1)
    .max(1000)
    .nullable()
    .optional()
    .openapi({ description: "Saved encrypted, never returned. null removes it" }),
});

const ProviderCreate = ProviderFields.extend({
  enabled: z.boolean().default(false),
  features: ProviderFields.shape.features.default([]),
  webSearchAllowed: z.boolean().default(false),
  inputMicrosPerMillionTokens: micros.default(null),
  outputMicrosPerMillionTokens: micros.default(null),
  searchMicros: micros.default(null),
}).openapi("AiProviderCreate");
const ProviderPatch = ProviderFields.partial().openapi("AiProviderPatch");

const AdminProvider = ProviderFields.omit({ apiKey: true })
  .extend({
    id: z.uuid(),
    webSearchAvailable: z.boolean().openapi({
      description:
        "Whether this kind of provider can bound a search's cost; if not, search isn't used",
    }),
    costBounded: z.boolean().openapi({
      description:
        "Local, or a cloud endpoint whose bill can be bounded (the provider's own API). Only these can be turned on",
    }),
    key: z.enum(["saved", "environment", "none", "unreadable"]),
    consentRevision: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("AiProviderAdmin");

const ConsentTerms = z.object({
  providerId: z.uuid(),
  providerName: z.string(),
  locality: Locality,
  model: z.string(),
  dataCategories: z.array(DataCategory),
  webSearchOffered: z.boolean(),
  consentVersion: z.number().int(),
});

const AiProvider = ConsentTerms.extend({
  features: z.array(Feature),
  consent: z.enum(["missing", "current", "outdated"]),
  webSearchConsented: z.boolean(),
}).openapi("AiProvider");

const id = { params: z.object({ id: z.uuid() }) };
const providerId = { params: z.object({ providerId: z.uuid() }) };

const routes = {
  status: createRoute({
    method: "get",
    path: "/api/ai",
    tags: ["ai"],
    summary: "The AI providers that are on, and your consent to each. 404 while AI is off",
    responses: {
      200: json(z.object({ providers: z.array(AiProvider) }), "AI is on"),
      ...errorResponses(401, 404),
    },
  }),
  consent: createRoute({
    method: "put",
    path: "/api/ai/consents/{providerId}",
    tags: ["ai"],
    summary: "Agree to send these categories of data to this provider",
    request: {
      ...providerId,
      ...body(
        z
          .object({
            consentVersion: z.number().int().openapi({
              description: "The provider's consentVersion you were shown",
            }),
            dataCategories: z.array(DataCategory).min(1),
            webSearch: z.boolean(),
          })
          .openapi("AiConsent"),
      ),
    },
    responses: { 204: { description: "Agreed" }, ...errorResponses(400, 401, 404, 409) },
  }),
  revoke: createRoute({
    method: "delete",
    path: "/api/ai/consents/{providerId}",
    tags: ["ai"],
    summary: "Withdraw your consent: nothing more is sent to this provider for you",
    request: providerId,
    responses: { 204: { description: "Withdrawn" }, ...errorResponses(401, 404) },
  }),
  list: createRoute({
    method: "get",
    path: "/api/admin/ai/providers",
    tags: ["admin"],
    summary: "AI providers. Keys are never returned",
    responses: { 200: json(z.array(AdminProvider), "Providers"), ...errorResponses(401, 403) },
  }),
  create: createRoute({
    method: "post",
    path: "/api/admin/ai/providers",
    tags: ["admin"],
    summary: "Add an AI provider (off unless enabled)",
    request: body(ProviderCreate),
    responses: {
      201: json(AdminProvider, "Created"),
      ...errorResponses(400, 401, 403, 409),
    },
  }),
  update: createRoute({
    method: "patch",
    path: "/api/admin/ai/providers/{id}",
    tags: ["admin"],
    summary: "Change an AI provider. Changing its kind, URL or locality asks users to agree again",
    request: { ...id, ...body(ProviderPatch) },
    responses: {
      200: json(AdminProvider, "Updated"),
      ...errorResponses(400, 401, 403, 404, 409),
    },
  }),
  remove: createRoute({
    method: "delete",
    path: "/api/admin/ai/providers/{id}",
    tags: ["admin"],
    summary: "Remove an AI provider, its saved key and users' consents to it",
    request: id,
    responses: { 204: { description: "Removed" }, ...errorResponses(401, 403, 404) },
  }),
  test: createRoute({
    method: "post",
    path: "/api/admin/ai/providers/{id}/test",
    tags: ["admin"],
    summary: "Test the connection by listing the provider's models (costs nothing)",
    request: id,
    responses: {
      200: json(
        z
          .object({ ok: z.boolean(), modelFound: z.boolean(), error: z.string().nullable() })
          .openapi("AiProviderTest"),
        "Result",
      ),
      ...errorResponses(401, 403, 404, 503),
    },
  }),
  budget: createRoute({
    method: "get",
    path: "/api/admin/ai/budget",
    tags: ["admin"],
    summary: "This month's cloud AI spending against the budget (AI_MONTHLY_BUDGET_USD)",
    responses: {
      200: json(
        z
          .object({
            monthlyBudgetMicros: z.number().int(),
            committedMicros: z.number().int().openapi({
              description: "Settled costs plus the worst case of requests in flight",
            }),
            dailyRequestsPerUser: z.number().int(),
          })
          .openapi("AiBudget"),
        "Budget",
      ),
      ...errorResponses(401, 403),
    },
  }),
};

function requireAdmin(c: Context<AppEnv>) {
  const session = requireSession(c);
  if (!session.user.isAdmin) throw new ApiError(403, "forbidden", "Only admins can do this");
  return session;
}

export function registerAiRoutes(app: OpenAPIHono<AppEnv>, ai: AiService) {
  app.openapi(routes.status, async (c) => {
    await ai.assertOn();
    const { user } = requireSession(c);
    return c.json({ providers: await ai.status(user.id) }, 200);
  });

  app.openapi(routes.consent, async (c) => {
    await ai.assertOn();
    const { user } = requireSession(c);
    await ai.giveConsent(user.id, { ...c.req.valid("json"), ...c.req.valid("param") });
    return c.body(null, 204);
  });

  app.openapi(routes.revoke, async (c) => {
    await ai.assertOn();
    const { user } = requireSession(c);
    await ai.revokeConsent(user.id, c.req.valid("param").providerId);
    return c.body(null, 204);
  });

  app.openapi(routes.list, async (c) => {
    requireAdmin(c);
    return c.json(await ai.listProviders(), 200);
  });

  app.openapi(routes.create, async (c) => {
    requireAdmin(c);
    return c.json(await ai.createProvider(c.req.valid("json")), 201);
  });

  app.openapi(routes.update, async (c) => {
    requireAdmin(c);
    return c.json(await ai.updateProvider(c.req.valid("param").id, c.req.valid("json")), 200);
  });

  app.openapi(routes.remove, async (c) => {
    requireAdmin(c);
    await ai.deleteProvider(c.req.valid("param").id);
    return c.body(null, 204);
  });

  app.openapi(routes.test, async (c) => {
    requireAdmin(c);
    return c.json(await ai.testProvider(c.req.valid("param").id), 200);
  });

  app.openapi(routes.budget, async (c) => {
    requireAdmin(c);
    return c.json(await ai.budget(), 200);
  });
}
