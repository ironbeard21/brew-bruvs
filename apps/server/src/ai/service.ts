// SPDX-License-Identifier: AGPL-3.0-or-later
// AI providers (ADR-0013): admin settings, users' consent, and the one path every AI call takes:
// provider on → consent current → cost reserved under the month's lock → call → cost settled.
//
// `db` acts for the signed-in user under row-level security (admin settings, consents). `system`
// is the owning role: it reads enabled providers for everyone and keeps the spending ledger
// (`ai_requests`, `ai_budget_months`), which users can only read.
import { randomUUID } from "node:crypto";
import { type Db, schema } from "@brew-bruvs/db";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { AiConfig } from "../config.ts";
import { ApiError, pgCode } from "../errors.ts";
import type { Keyring } from "../secrets/keyring.ts";
import {
  type Adapter,
  AdapterError,
  type AdapterOptions,
  adapterFor,
  type ChatMessage,
  type Usage,
} from "./adapters.ts";

const { aiProviders, aiConsents, aiRequests, aiBudgetMonths } = schema;

export const AI_FEATURES = ["ingredient_help", "import_check", "question", "research"] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

/** What each feature sends (ADR-0013 "What leaves the server"); consent names these. */
export const FEATURE_DATA_CATEGORIES: Record<AiFeature, readonly DataCategory[]> = {
  ingredient_help: ["catalog_ingredients", "questions"],
  import_check: ["recipe_values", "import_ingredient_lines"],
  question: ["questions", "recipe_values"],
  research: ["questions", "recipe_values"],
};
export const DATA_CATEGORIES = [
  "catalog_ingredients",
  "questions",
  "recipe_values",
  "import_ingredient_lines",
] as const;
export type DataCategory = (typeof DATA_CATEGORIES)[number];

/** The most a request may ask the model to write. */
export const MAX_OUTPUT_TOKENS = 64_000;

type Provider = typeof aiProviders.$inferSelect;
export type ProviderInput = {
  name: string;
  kind: Provider["kind"];
  locality: Provider["locality"];
  baseUrl: string;
  model: string;
  enabled: boolean;
  features: AiFeature[];
  webSearchAllowed: boolean;
  inputMicrosPerMillionTokens: number | null;
  outputMicrosPerMillionTokens: number | null;
  searchMicros: number | null;
  /** A string saves it, null removes it, undefined leaves it. */
  apiKey?: string | null | undefined;
};
export type ProviderPatch = { [K in keyof ProviderInput]?: ProviderInput[K] | undefined };

const OFFICIAL_HOSTS = { anthropic: "api.anthropic.com", openai_compatible: "api.openai.com" };
const aad = (providerId: string) => `ai_provider:${providerId}`;
const categoriesOf = (features: readonly AiFeature[]) => [
  ...new Set(features.flatMap((f) => FEATURE_DATA_CATEGORIES[f])),
];

// ── Cost ──────────────────────────────────────────────────────────────

export interface Prices {
  inputMicrosPerMillionTokens: number;
  outputMicrosPerMillionTokens: number;
  searchMicros: number;
}

const perToken = (tokens: number, microsPerMillion: number) =>
  Math.ceil((tokens * microsPerMillion) / 1_000_000);

/**
 * An upper bound on a prompt's input tokens without a tokenizer: every token of the byte-level
 * tokenizers these providers use stands for at least one byte, and JSON only adds bytes.
 */
export function promptTokenBound(request: {
  system?: string | undefined;
  messages: ChatMessage[];
}) {
  return Buffer.byteLength(JSON.stringify(request), "utf8");
}

/**
 * The most a request can cost (ADR-0013): its prompt, the input the provider adds itself
 * (framing, and each search's results up to the adapter's hard bound), every output token it
 * may write, and every search it may run.
 */
export function worstCaseMicros(
  r: {
    promptTokens: number;
    maxTokens: number;
    searches: number;
    framingInputTokens: number;
    searchInputTokensPerUse: number;
  },
  prices: Prices,
) {
  const input = r.promptTokens + r.framingInputTokens + r.searches * r.searchInputTokensPerUse;
  return (
    perToken(input, prices.inputMicrosPerMillionTokens) +
    perToken(r.maxTokens, prices.outputMicrosPerMillionTokens) +
    r.searches * prices.searchMicros
  );
}

/** What the provider's usage report says a request cost. */
export function actualMicros(usage: Usage, prices: Prices) {
  return (
    perToken(usage.inputTokens, prices.inputMicrosPerMillionTokens) +
    perToken(usage.outputTokens, prices.outputMicrosPerMillionTokens) +
    usage.searches * prices.searchMicros
  );
}

// ── Consent ───────────────────────────────────────────────────────────

type Consent = typeof aiConsents.$inferSelect;
export type ConsentState = "missing" | "current" | "outdated";

function consentState(
  consent: Consent | undefined,
  provider: Provider,
  needs: readonly string[],
): ConsentState {
  if (!consent) return "missing";
  const current =
    consent.consentVersion === provider.consentRevision &&
    consent.locality === provider.locality &&
    needs.every((c) => consent.dataCategories.includes(c));
  return current ? "current" : "outdated";
}

/** What a user must agree to before using a provider: shown to them, and sent back with 403. */
function consentTerms(provider: Provider, available: boolean) {
  return {
    providerId: provider.id,
    providerName: provider.name,
    locality: provider.locality,
    model: provider.model,
    dataCategories: categoriesOf(provider.features as AiFeature[]),
    webSearchOffered: available && provider.webSearchAllowed,
    consentVersion: provider.consentRevision,
  };
}

// ── Service ───────────────────────────────────────────────────────────

export interface CompleteInput {
  feature: AiFeature;
  system?: string;
  messages: ChatMessage[];
  maxTokens: number;
  /** Asks for provider-side web search; used only when every condition in ADR-0013 holds. */
  webSearch?: boolean;
}

export interface CompleteResult {
  text: string;
  stopReason: string | null;
  provider: { id: string; name: string; locality: Provider["locality"]; model: string };
  /** Searches are never run without an enforceable bound on their cost. */
  search: { used: false; reason: string | null };
}

export interface AiDeps {
  keyring: Keyring | undefined;
  ai: AiConfig;
  /** Tests pass recorded responses and fake providers here; never a live service. */
  fetch?: typeof fetch;
}

export function createAiService(db: Db, system: Db, deps: AiDeps) {
  const adapterOptions: AdapterOptions = { timeoutMs: deps.ai.timeoutMs, fetch: deps.fetch };
  const adapter = (p: Provider): Adapter => adapterFor(p.kind, adapterOptions);
  const searchAvailable = (p: Provider) => adapter(p).searchInputTokensPerUse !== null;

  function keySource(p: Provider): "saved" | "environment" | "none" | "unreadable" {
    if (p.encryptedApiKey) {
      const readable =
        !p.apiKeyUnreadableAt && deps.keyring?.has(p.apiKeyMasterKeyId as string) === true;
      return readable ? "saved" : "unreadable";
    }
    return envKey(p) ? "environment" : "none";
  }

  /** Environment keys go only to the provider's own host, never to a local or other server. */
  function envKey(p: Provider): string | undefined {
    if (new URL(p.baseUrl).hostname !== OFFICIAL_HOSTS[p.kind]) return undefined;
    return p.kind === "anthropic" ? deps.ai.envKeys.anthropic : deps.ai.envKeys.openai;
  }

  function apiKey(p: Provider): string | undefined {
    if (!p.encryptedApiKey) return envKey(p);
    if (keySource(p) === "unreadable" || !deps.keyring) {
      throw new ApiError(
        503,
        "ai_key_unreadable",
        "The provider's saved key can't be read with SERVER_SECRET_KEYS; an admin must enter it again",
      );
    }
    return deps.keyring.open(
      { keyId: p.apiKeyMasterKeyId as string, blob: p.encryptedApiKey },
      aad(p.id),
    );
  }

  const target = (p: Provider) => ({
    kind: p.kind,
    baseUrl: p.baseUrl,
    model: p.model,
    local: p.locality === "local",
    apiKey: apiKey(p),
  });

  function sealKey(providerId: string, key: string | null | undefined) {
    if (key === undefined) return {};
    if (key === null) {
      return { encryptedApiKey: null, apiKeyMasterKeyId: null, apiKeyUnreadableAt: null };
    }
    if (!deps.keyring) {
      throw new ApiError(
        409,
        "keyring_not_configured",
        "Set SERVER_SECRET_KEYS to save a key, or give it in AI_ANTHROPIC_API_KEY or AI_OPENAI_API_KEY",
      );
    }
    const sealed = deps.keyring.seal(key, aad(providerId));
    return {
      encryptedApiKey: sealed.blob,
      apiKeyMasterKeyId: sealed.keyId,
      apiKeyUnreadableAt: null,
    };
  }

  /** Local, or a cloud endpoint whose bill the adapter can bound. Nothing else is ever called. */
  const costBounded = (p: Pick<Provider, "kind" | "locality" | "baseUrl">) =>
    p.locality === "local" ||
    adapterFor(p.kind, adapterOptions).boundedCloudHosts.includes(new URL(p.baseUrl).hostname);

  /**
   * Enabled providers that may be called, read as the owner: users can't read the admin
   * settings themselves.
   */
  const enabledProviders = async () =>
    (await system.select().from(aiProviders).where(eq(aiProviders.enabled, true))).filter(
      costBounded,
    );

  async function providerFor(feature: AiFeature): Promise<Provider> {
    const provider = (await enabledProviders()).find((p) =>
      (p.features as AiFeature[]).includes(feature),
    );
    if (!provider) throw new ApiError(404, "not_found", "Not found");
    return provider;
  }

  /** Cloud traffic only over https, and a cloud model only with a bounded bill and prices. */
  function checkEnable(p: ProviderInput) {
    if (p.locality === "cloud" && new URL(p.baseUrl).protocol !== "https:") {
      throw new ApiError(400, "validation_error", "A cloud provider's URL must use https");
    }
    if (!p.enabled) return;
    if (!costBounded(p)) {
      throw new ApiError(
        400,
        "cloud_cost_unbounded",
        "This cloud endpoint's cost can't be bounded, so it can't be turned on. Use the provider's own API (api.anthropic.com, api.openai.com) or a local server",
      );
    }
    if (
      p.locality === "cloud" &&
      (p.inputMicrosPerMillionTokens === null ||
        p.outputMicrosPerMillionTokens === null ||
        (p.webSearchAllowed && p.searchMicros === null))
    ) {
      throw new ApiError(
        400,
        "prices_required",
        "A cloud model needs prices for input and output tokens (and for searches, if allowed) before it can be turned on",
      );
    }
  }

  /** The database keeps one enabled provider per feature (migration 0013's trigger). */
  async function writing<T>(write: Promise<T>): Promise<T> {
    try {
      return await write;
    } catch (err) {
      if (pgCode(err) !== "23505") throw err;
      throw new ApiError(
        409,
        "feature_taken",
        "Another enabled provider already answers one of these features",
      );
    }
  }

  function adminView(p: Provider) {
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      locality: p.locality,
      baseUrl: p.baseUrl,
      model: p.model,
      enabled: p.enabled,
      features: p.features as AiFeature[],
      webSearchAllowed: p.webSearchAllowed,
      webSearchAvailable: searchAvailable(p),
      costBounded: costBounded(p),
      inputMicrosPerMillionTokens: p.inputMicrosPerMillionTokens,
      outputMicrosPerMillionTokens: p.outputMicrosPerMillionTokens,
      searchMicros: p.searchMicros,
      key: keySource(p),
      consentRevision: p.consentRevision,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  async function adminGet(id: string): Promise<Provider> {
    const [p] = await db.select().from(aiProviders).where(eq(aiProviders.id, id));
    if (!p) throw new ApiError(404, "not_found", "No such AI provider");
    return p;
  }

  const settings = (p: ProviderInput) => ({
    name: p.name,
    kind: p.kind,
    locality: p.locality,
    baseUrl: p.baseUrl,
    model: p.model,
    enabled: p.enabled,
    features: p.features,
    webSearchAllowed: p.webSearchAllowed,
    inputMicrosPerMillionTokens: p.inputMicrosPerMillionTokens,
    outputMicrosPerMillionTokens: p.outputMicrosPerMillionTokens,
    searchMicros: p.searchMicros,
  });

  // ── Spending ledger (owner role) ──

  const thisMonth = sql`date_trunc('month', now() AT TIME ZONE 'UTC')::date`;

  /**
   * Reserves a cloud request's worst case under the month's row lock, so concurrent requests
   * can't pass the budget together; checks the user's daily limit under the same lock.
   */
  async function reserve(userId: string, p: Provider, feature: AiFeature, micros: number) {
    // No budget set (the default) refuses every cloud call, a free model's too.
    if (deps.ai.monthlyBudgetMicros <= 0) {
      throw new ApiError(
        429,
        "ai_budget_exhausted",
        "This server has no AI budget for cloud models (AI_MONTHLY_BUDGET_USD)",
      );
    }
    return system.transaction(async (tx) => {
      await tx
        .insert(aiBudgetMonths)
        .values({ month: sql`${thisMonth}` })
        .onConflictDoNothing();
      const [month] = await tx
        .select({ committed: aiBudgetMonths.committedMicros })
        .from(aiBudgetMonths)
        .where(eq(aiBudgetMonths.month, sql`${thisMonth}`))
        .for("update");
      const [today] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(aiRequests)
        .innerJoin(aiProviders, eq(aiProviders.id, aiRequests.providerId))
        .where(
          and(
            eq(aiRequests.userId, userId),
            eq(aiProviders.locality, "cloud"),
            sql`${aiRequests.at} >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
          ),
        );
      if ((today?.n ?? 0) >= deps.ai.dailyRequestsPerUser) {
        throw new ApiError(429, "ai_daily_limit", "You've reached today's limit of AI requests");
      }
      if ((month?.committed ?? 0) + micros > deps.ai.monthlyBudgetMicros) {
        throw new ApiError(
          429,
          "ai_budget_exhausted",
          "This server's AI budget for the month is used up",
        );
      }
      await tx
        .update(aiBudgetMonths)
        .set({ committedMicros: sql`${aiBudgetMonths.committedMicros} + ${micros}` })
        .where(eq(aiBudgetMonths.month, sql`${thisMonth}`));
      const [row] = await tx
        .insert(aiRequests)
        .values({ userId, providerId: p.id, feature, model: p.model, reservedMicros: micros })
        .returning({ id: aiRequests.id });
      return (row as { id: string }).id;
    });
  }

  /** Replaces a reservation with the actual cost; null keeps the reserved worst case. */
  async function settle(requestId: string, usage: Usage | null, actual: number | null) {
    await system.transaction(async (tx) => {
      const [req] = await tx
        .select({
          reserved: aiRequests.reservedMicros,
          month: sql<string>`date_trunc('month', ${aiRequests.at} AT TIME ZONE 'UTC')::date::text`,
        })
        .from(aiRequests)
        .where(and(eq(aiRequests.id, requestId), isNull(aiRequests.finishedAt)));
      if (!req) return;
      const cost = actual ?? req.reserved;
      // The month row first, as reserve() takes it: no lock-order deadlock.
      if (req.reserved > 0 || cost > 0) {
        await tx
          .update(aiBudgetMonths)
          .set({ committedMicros: sql`${aiBudgetMonths.committedMicros} + ${cost - req.reserved}` })
          .where(eq(aiBudgetMonths.month, req.month));
      }
      await tx
        .update(aiRequests)
        .set({
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          searches: usage?.searches ?? null,
          actualMicros: cost,
          finishedAt: new Date(),
        })
        .where(eq(aiRequests.id, requestId));
    });
  }

  return {
    // ── Admin ──

    async listProviders() {
      const rows = await db.select().from(aiProviders).orderBy(aiProviders.createdAt);
      return rows.map(adminView);
    },

    async createProvider(input: ProviderInput) {
      const id = randomUUID();
      checkEnable(input);
      const [row] = await writing(
        db
          .insert(aiProviders)
          .values({ id, ...settings(input), ...sealKey(id, input.apiKey) })
          .returning(),
      );
      return adminView(row as Provider);
    },

    async updateProvider(id: string, patch: ProviderPatch) {
      const old = await adminGet(id);
      const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      const next = { ...old, ...given } as unknown as ProviderInput;
      checkEnable(next);
      // Users agree again when the provider changes under them (ADR-0013).
      const reconsent =
        next.kind !== old.kind ||
        next.baseUrl !== old.baseUrl ||
        next.locality !== old.locality ||
        (next.webSearchAllowed && !old.webSearchAllowed);
      const [row] = await writing(
        db
          .update(aiProviders)
          .set({
            ...settings(next),
            ...sealKey(id, patch.apiKey),
            ...(reconsent && { consentRevision: old.consentRevision + 1 }),
          })
          .where(eq(aiProviders.id, id))
          .returning(),
      );
      return adminView(row as Provider);
    },

    async deleteProvider(id: string) {
      await adminGet(id);
      await db.delete(aiProviders).where(eq(aiProviders.id, id));
    },

    /** Lists the provider's models: free, unlike a chat request. */
    async testProvider(id: string) {
      const p = await adminGet(id);
      try {
        const models = await adapter(p).listModels(target(p));
        return { ok: true, modelFound: models.includes(p.model), error: null };
      } catch (err) {
        if (!(err instanceof AdapterError)) throw err;
        return { ok: false, modelFound: false, error: err.message };
      }
    },

    async budget() {
      const [month] = await system
        .select({ committed: aiBudgetMonths.committedMicros })
        .from(aiBudgetMonths)
        .where(eq(aiBudgetMonths.month, sql`${thisMonth}`));
      return {
        monthlyBudgetMicros: deps.ai.monthlyBudgetMicros,
        committedMicros: month?.committed ?? 0,
        dailyRequestsPerUser: deps.ai.dailyRequestsPerUser,
      };
    },

    /**
     * Seals every saved key under the keyring's first key and checks it opens (ADR-0012
     * rotation). A key sealed by a key no longer listed is marked unreadable, never dropped.
     */
    async rotateKeys() {
      const counts = { rewrapped: 0, unreadable: 0 };
      const keyring = deps.keyring;
      const rows = await system
        .select()
        .from(aiProviders)
        .where(isNotNull(aiProviders.encryptedApiKey));
      for (const p of rows) {
        const keyId = p.apiKeyMasterKeyId as string;
        if (!keyring?.has(keyId)) {
          if (!p.apiKeyUnreadableAt) {
            await system
              .update(aiProviders)
              .set({ apiKeyUnreadableAt: new Date() })
              .where(eq(aiProviders.id, p.id));
          }
          counts.unreadable++;
          continue;
        }
        if (keyId === keyring.activeKeyId) continue;
        const plain = keyring.open({ keyId, blob: p.encryptedApiKey as Buffer }, aad(p.id));
        const sealed = keyring.seal(plain, aad(p.id));
        if (keyring.open(sealed, aad(p.id)) !== plain) throw new Error("key rotation check failed");
        await system
          .update(aiProviders)
          .set({ encryptedApiKey: sealed.blob, apiKeyMasterKeyId: sealed.keyId })
          .where(and(eq(aiProviders.id, p.id), eq(aiProviders.apiKeyMasterKeyId, keyId)));
        counts.rewrapped++;
      }
      return counts;
    },

    // ── Users ──

    /** 404 while no provider is on: AI is hidden, from everyone. */
    async assertOn() {
      if (!(await enabledProviders()).length) throw new ApiError(404, "not_found", "Not found");
    },

    async status(userId: string) {
      const providers = await enabledProviders();
      if (!providers.length) throw new ApiError(404, "not_found", "Not found");
      const consents = await db
        .select()
        .from(aiConsents)
        .where(and(eq(aiConsents.userId, userId), isNull(aiConsents.revokedAt)));
      return providers.map((p) => {
        const consent = consents.find((c) => c.providerId === p.id);
        const terms = consentTerms(p, searchAvailable(p));
        return {
          ...terms,
          features: p.features as AiFeature[],
          consent: consentState(consent, p, terms.dataCategories),
          webSearchConsented: consent?.webSearch ?? false,
        };
      });
    },

    async giveConsent(
      userId: string,
      input: {
        providerId: string;
        consentVersion: number;
        dataCategories: DataCategory[];
        webSearch: boolean;
      },
    ) {
      const p = (await enabledProviders()).find((x) => x.id === input.providerId);
      if (!p) throw new ApiError(404, "not_found", "No such AI provider");
      if (input.consentVersion !== p.consentRevision) {
        throw new ApiError(
          409,
          "consent_outdated",
          "The provider changed; review it and agree again",
        );
      }
      await db.transaction(async (tx) => {
        await tx
          .update(aiConsents)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(aiConsents.userId, userId),
              eq(aiConsents.providerId, p.id),
              isNull(aiConsents.revokedAt),
            ),
          );
        await tx.insert(aiConsents).values({
          userId,
          providerId: p.id,
          locality: p.locality,
          dataCategories: [...new Set(input.dataCategories)],
          webSearch: input.webSearch && p.webSearchAllowed && searchAvailable(p),
          consentVersion: p.consentRevision,
        });
      });
    },

    async revokeConsent(userId: string, providerId: string) {
      const [row] = await db
        .update(aiConsents)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(aiConsents.userId, userId),
            eq(aiConsents.providerId, providerId),
            isNull(aiConsents.revokedAt),
          ),
        )
        .returning({ id: aiConsents.id });
      if (!row) throw new ApiError(404, "not_found", "No consent to revoke");
    },

    /**
     * The one way a feature calls a model. Throws 404 when no provider answers the feature,
     * 403 consent_required, 429 when the budget or the user's daily limit would be passed, and
     * 502 when the provider fails. Never records the prompt or the answer.
     */
    async complete(userId: string, input: CompleteInput): Promise<CompleteResult> {
      if (
        !Number.isInteger(input.maxTokens) ||
        input.maxTokens < 1 ||
        input.maxTokens > MAX_OUTPUT_TOKENS
      ) {
        throw new Error(`maxTokens must be 1 to ${MAX_OUTPUT_TOKENS}`);
      }
      const p = await providerFor(input.feature);
      const needs = FEATURE_DATA_CATEGORIES[input.feature];
      const [consent] = await db
        .select()
        .from(aiConsents)
        .where(
          and(
            eq(aiConsents.userId, userId),
            eq(aiConsents.providerId, p.id),
            isNull(aiConsents.revokedAt),
          ),
        );
      const state = consentState(consent, p, needs);
      if (state !== "current") {
        throw new ApiError(
          403,
          "consent_required",
          state === "missing"
            ? `Agree to send this data to ${p.name} first`
            : `${p.name} changed since you agreed; agree again first`,
          { consent: { ...consentTerms(p, searchAvailable(p)), state } },
        );
      }

      const a = adapter(p);
      // No adapter can bound what a search adds, so none runs (ADR-0013); the answer says so.
      const searchReason = input.webSearch
        ? "Web search isn't available on this provider: its cost can't be bounded. Answered from the model."
        : null;

      const local = p.locality === "local";
      const prices: Prices = {
        inputMicrosPerMillionTokens: p.inputMicrosPerMillionTokens ?? 0,
        outputMicrosPerMillionTokens: p.outputMicrosPerMillionTokens ?? 0,
        searchMicros: p.searchMicros ?? 0,
      };
      const request = {
        system: input.system,
        messages: input.messages,
        maxTokens: input.maxTokens,
      };
      const tgt = target(p);
      const requestId = local
        ? await system
            .insert(aiRequests)
            .values({ userId, providerId: p.id, feature: input.feature, model: p.model })
            .returning({ id: aiRequests.id })
            .then((r) => (r[0] as { id: string }).id)
        : await reserve(
            userId,
            p,
            input.feature,
            worstCaseMicros(
              {
                promptTokens: promptTokenBound(request),
                maxTokens: input.maxTokens,
                searches: 0,
                framingInputTokens: a.framingInputTokens,
                searchInputTokensPerUse: 0,
              },
              prices,
            ),
          );

      let result: Awaited<ReturnType<Adapter["chat"]>>;
      try {
        result = await a.chat(tgt, request);
      } catch (err) {
        if (!(err instanceof AdapterError)) {
          await settle(requestId, null, null);
          throw err;
        }
        await settle(requestId, null, local || !err.maybeBilled ? 0 : null);
        throw new ApiError(502, "ai_provider_error", err.message);
      }
      await settle(
        requestId,
        result.usage,
        local ? 0 : result.usage ? actualMicros(result.usage, prices) : null,
      );
      return {
        text: result.text,
        stopReason: result.stopReason,
        provider: { id: p.id, name: p.name, locality: p.locality, model: p.model },
        search: { used: false, reason: searchReason },
      };
    },
  };
}

export type AiService = ReturnType<typeof createAiService>;
