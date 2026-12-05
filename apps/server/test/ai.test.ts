// SPDX-License-Identifier: AGPL-3.0-or-later
// AI providers on Postgres (ADR-0013): off by default, admin settings and keys, consent checked
// by the server, the spending cap under concurrent requests, and records without prompts.
// Providers are recorded responses only, never a live service.
import { asUser, type Db } from "@brew-bruvs/db";
import { describe, expect, it } from "vitest";
import { type AiDeps, type CompleteInput, createAiService } from "../src/ai/service.ts";
import { parseKeyring } from "../src/secrets/keyring.ts";
import { recorded } from "./ai-fixtures.ts";
import { call, TEST_DATABASE_URL, type TestApp, testAiDeps, twoUsers, withApp } from "./helpers.ts";

const keyring = (...ids: [string, number][]) =>
  parseKeyring(ids.map(([id, b]) => `${id}:${Buffer.alloc(32, b).toString("base64")}`).join(","));

const cloud = {
  name: "Claude",
  kind: "anthropic",
  locality: "cloud",
  baseUrl: "https://api.anthropic.com",
  model: "claude-opus-5-5",
  features: ["ingredient_help", "question"],
  // $4 / $20 per million tokens.
  inputMicrosPerMillionTokens: 4_000_000,
  outputMicrosPerMillionTokens: 20_000_000,
};

const ask: CompleteInput = {
  feature: "ingredient_help",
  system: "You explain brewing ingredients.",
  messages: [{ role: "user", content: "What does Cascade taste like? secret-prompt-marker" }],
  maxTokens: 1000,
};

/** A recorded Anthropic response, after an optional delay, counting the calls. */
function recordedProvider(delayMs = 0) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    await new Promise((ok) => setTimeout(ok, delayMs));
    return new Response(recorded("anthropic-message"), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  return { fetch, bodies };
}

async function addProvider(app: TestApp, adminToken: string, over: Record<string, unknown> = {}) {
  const r = await call(app, "POST", "/api/admin/ai/providers", {
    token: adminToken,
    body: { ...cloud, enabled: true, ...over },
  });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json as { id: string; consentRevision: number } & Record<string, unknown>;
}

async function agree(app: TestApp, token: string, providerId: string, consentVersion = 1) {
  return call(app, "PUT", `/api/ai/consents/${providerId}`, {
    token,
    body: { consentVersion, dataCategories: ["catalog_ingredients", "questions"], webSearch: true },
  });
}

describe.skipIf(!TEST_DATABASE_URL)("AI providers on Postgres", () => {
  const service = (db: Db, jobs: Db, over: Partial<AiDeps>) =>
    createAiService(db, jobs, testAiDeps(over));

  it("is off by default: every AI route is 404 and nothing is called", async () => {
    await withApp({}, async (app) => {
      const { adminToken, annToken } = await twoUsers(app);
      for (const token of [annToken, undefined]) {
        expect((await call(app, "GET", "/api/ai", { token })).status).toBe(404);
        const id = "00000000-0000-4000-8000-000000000000";
        expect((await agree(app, annToken, id)).status).toBe(404);
        expect((await call(app, "DELETE", `/api/ai/consents/${id}`, { token })).status).toBe(404);
      }
      // A provider that is saved but not on keeps AI hidden.
      await addProvider(app, adminToken, { enabled: false });
      expect((await call(app, "GET", "/api/ai", { token: annToken })).status).toBe(404);
    });
  });

  it("keeps admin settings to admins and refuses a cloud model without prices", async () => {
    await withApp({}, async (app) => {
      const { adminToken, annToken } = await twoUsers(app);
      const asAnn = await call(app, "POST", "/api/admin/ai/providers", {
        token: annToken,
        body: cloud,
      });
      expect(asAnn.status).toBe(403);
      expect((await call(app, "GET", "/api/admin/ai/providers", { token: annToken })).status).toBe(
        403,
      );

      const unpriced = await call(app, "POST", "/api/admin/ai/providers", {
        token: adminToken,
        body: { ...cloud, enabled: true, inputMicrosPerMillionTokens: null },
      });
      expect(unpriced.status).toBe(400);
      expect(unpriced.json.error?.code).toBe("prices_required");

      const insecure = await call(app, "POST", "/api/admin/ai/providers", {
        token: adminToken,
        body: { ...cloud, baseUrl: "http://api.anthropic.com" },
      });
      expect(insecure.status).toBe(400);

      // A local model needs no prices, and may be on the private network over http.
      const p = await addProvider(app, adminToken, {
        name: "Ollama",
        kind: "openai_compatible",
        locality: "local",
        baseUrl: "http://192.168.1.20:11434/v1",
        model: "llama3.2:3b",
        inputMicrosPerMillionTokens: null,
        outputMicrosPerMillionTokens: null,
      });
      // One provider per feature.
      const clash = await call(app, "POST", "/api/admin/ai/providers", {
        token: adminToken,
        body: { ...cloud, enabled: true },
      });
      expect(clash.status).toBe(409);
      expect(clash.json.error?.code).toBe("feature_taken");
      expect(p.key).toBe("none");
    });
  });

  it("refuses to save a key without the keyring; with it, stores the key encrypted and never returns it", async () => {
    await withApp({}, async (app) => {
      const { adminToken } = await twoUsers(app);
      const r = await call(app, "POST", "/api/admin/ai/providers", {
        token: adminToken,
        body: { ...cloud, apiKey: "sk-ant-api03-secret-value" },
      });
      expect(r.status).toBe(409);
      expect(r.json.error?.code).toBe("keyring_not_configured");
    });

    await withApp({ ai: { keyring: keyring(["v1", 1]) } }, async (app, sql) => {
      const { adminToken } = await twoUsers(app);
      const r = await call(app, "POST", "/api/admin/ai/providers", {
        token: adminToken,
        body: { ...cloud, apiKey: "sk-ant-api03-secret-value" },
      });
      expect(r.status).toBe(201);
      expect(r.json.key).toBe("saved");
      const list = await call(app, "GET", "/api/admin/ai/providers", { token: adminToken });
      for (const res of [r, list]) {
        expect(JSON.stringify(res.json)).not.toContain("sk-ant-api03-secret-value");
        expect(JSON.stringify(res.json)).not.toContain("encrypted");
      }
      const { rows } = await sql.query(
        "SELECT encrypted_api_key, api_key_master_key_id FROM ai_providers",
      );
      expect(rows[0].api_key_master_key_id).toBe("v1");
      expect(Buffer.from(rows[0].encrypted_api_key).toString("latin1")).not.toContain("sk-ant");

      // Removing it.
      const cleared = await call(app, "PATCH", `/api/admin/ai/providers/${r.json.id}`, {
        token: adminToken,
        body: { apiKey: null },
      });
      expect(cleared.json.key).toBe("none");
    });
  });

  it("re-seals saved keys under a new first key, and marks keys of a removed key unreadable", async () => {
    await withApp({ ai: { keyring: keyring(["v1", 1]) } }, async (app, sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken, { apiKey: "sk-ant-rotate-me" });

      const v2 = keyring(["v2", 2], ["v1", 1]);
      expect(await service(db, jobs, { keyring: v2 }).rotateKeys()).toEqual({
        rewrapped: 1,
        unreadable: 0,
      });
      const { rows } = await sql.query("SELECT api_key_master_key_id AS id FROM ai_providers");
      expect(rows[0].id).toBe("v2");

      // The key still works under v2 alone: the provider receives it.
      expect((await agree(app, annToken, p.id)).status).toBe(204);
      let sentKey: string | undefined;
      const spy = (async (url: string, init: RequestInit) => {
        sentKey = (init.headers as Record<string, string>)["x-api-key"];
        return recordedProvider().fetch(url, init);
      }) as typeof globalThis.fetch;
      const v2only = service(db, jobs, {
        keyring: keyring(["v2", 2]),
        fetch: spy,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 1_000_000 },
      });
      await asUser(annId, () => v2only.complete(annId, ask));
      expect(sentKey).toBe("sk-ant-rotate-me");

      // An admin who drops the key still wrapping it: the server starts, the key is unreadable.
      expect(await service(db, jobs, { keyring: keyring(["v3", 3]) }).rotateKeys()).toEqual({
        rewrapped: 0,
        unreadable: 1,
      });
      const list = await call(app, "GET", "/api/admin/ai/providers", { token: adminToken });
      expect((list.json as unknown as { key: string }[])[0]?.key).toBe("unreadable");
    });
  });

  it("checks consent on the server: missing, revoked and outdated consent get 403 consent_required", async () => {
    await withApp({}, async (app, _sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken);
      const provider = recordedProvider();
      const ai = service(db, jobs, {
        fetch: provider.fetch,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 10_000_000 },
      });
      const run = () => asUser(annId, () => ai.complete(annId, ask));
      const refusal = async () => {
        const err = (await run().catch((e: unknown) => e)) as {
          status: number;
          code: string;
          details: { consent: Record<string, unknown> };
        };
        expect(err.status).toBe(403);
        expect(err.code).toBe("consent_required");
        return err.details.consent;
      };

      // Missing: the terms say what to agree to.
      const status = await call(app, "GET", "/api/ai", { token: annToken });
      expect(status.status).toBe(200);
      expect(status.json.providers).toMatchObject([
        { providerId: p.id, consent: "missing", locality: "cloud", consentVersion: 1 },
      ]);
      expect(await refusal()).toMatchObject({
        state: "missing",
        providerName: "Claude",
        locality: "cloud",
        dataCategories: ["catalog_ingredients", "questions", "recipe_values"],
      });

      // Agreed: the call goes through.
      expect((await agree(app, annToken, p.id)).status).toBe(204);
      expect((await run()).text).toContain("Cascade");
      expect(provider.bodies).toHaveLength(1);

      // Revoked.
      expect(
        (await call(app, "DELETE", `/api/ai/consents/${p.id}`, { token: annToken })).status,
      ).toBe(204);
      expect((await refusal()).state).toBe("missing");

      // Outdated: the admin turns web search on.
      expect((await agree(app, annToken, p.id)).status).toBe(204);
      const moved = await call(app, "PATCH", `/api/admin/ai/providers/${p.id}`, {
        token: adminToken,
        body: { webSearchAllowed: true, searchMicros: 10_000 },
      });
      expect(moved.json.consentRevision).toBe(2);
      expect(await refusal()).toMatchObject({ state: "outdated", consentVersion: 2 });
      // Agreeing to the old terms is refused; to the new ones, accepted.
      expect((await agree(app, annToken, p.id, 1)).status).toBe(409);
      expect((await agree(app, annToken, p.id, 2)).status).toBe(204);
      expect((await run()).provider.id).toBe(p.id);

      // Changing only the model doesn't ask again; switching to local does.
      await call(app, "PATCH", `/api/admin/ai/providers/${p.id}`, {
        token: adminToken,
        body: { model: "claude-sonnet-5-5" },
      });
      await run();
      await call(app, "PATCH", `/api/admin/ai/providers/${p.id}`, {
        token: adminToken,
        body: { locality: "local" },
      });
      expect((await refusal()).state).toBe("outdated");
      expect(provider.bodies).toHaveLength(3);
    });
  });

  it("holds the monthly cap under concurrent requests and settles to actual usage", async () => {
    await withApp({}, async (app, sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken);
      await agree(app, annToken, p.id);
      const budget = 100_000;
      const n = 12;
      // Every call waits at the provider until every other request has reserved or been
      // refused, so all reservations race for the budget together and none is settled early.
      let calls = 0;
      let refusedSoFar = 0;
      const bodies: unknown[] = [];
      const gated = (async (_url: string, init: RequestInit) => {
        calls++;
        bodies.push(JSON.parse(init.body as string));
        while (calls + refusedSoFar < n) await new Promise((ok) => setTimeout(ok, 5));
        return new Response(recorded("anthropic-message"));
      }) as typeof globalThis.fetch;
      const ai = service(db, jobs, {
        fetch: gated,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: budget },
      });

      const results = await Promise.allSettled(
        Array.from({ length: n }, () =>
          asUser(annId, () =>
            ai.complete(annId, ask).catch((err) => {
              refusedSoFar++;
              throw err;
            }),
          ),
        ),
      );
      const done = results.filter((r) => r.status === "fulfilled").length;
      const refused = results.filter(
        (r) =>
          r.status === "rejected" && (r.reason as { code: string }).code === "ai_budget_exhausted",
      ).length;
      // Each request reserves the same worst case: exactly as many fit as the budget allows.
      const reserved = Number(
        (await sql.query("SELECT reserved_micros AS r FROM ai_requests LIMIT 1")).rows[0].r,
      );
      expect(done).toBe(Math.floor(budget / reserved));
      expect(done * reserved).toBeLessThanOrEqual(budget);
      expect(refused).toBe(n - done);
      expect(bodies).toHaveLength(done);

      const { rows } = await sql.query(
        "SELECT reserved_micros, actual_micros, input_tokens, output_tokens, finished_at FROM ai_requests",
      );
      expect(rows).toHaveLength(done);
      for (const row of rows) {
        // The recorded usage: 42 input and 180 output tokens = 168 + 3,600 µ$.
        expect(Number(row.actual_micros)).toBe(3_768);
        expect(Number(row.reserved_micros)).toBeGreaterThan(3_768);
        expect(row.finished_at).not.toBeNull();
      }
      const ledger = await call(app, "GET", "/api/admin/ai/budget", { token: adminToken });
      // The app runs with no budget configured; the ledger is the same row.
      expect(ledger.json).toMatchObject({ monthlyBudgetMicros: 0, committedMicros: done * 3_768 });

      // No prompt or answer is ever recorded.
      const all = await sql.query("SELECT row_to_json(r)::text AS j FROM ai_requests r");
      for (const { j } of all.rows) {
        expect(j).not.toContain("secret-prompt-marker");
        expect(j).not.toContain("Cascade");
      }
    });
  });

  it("limits each user's daily cloud requests, but not a local provider's", async () => {
    await withApp({}, async (app, _sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken);
      await agree(app, annToken, p.id);
      const provider = recordedProvider();
      const ai = service(db, jobs, {
        fetch: provider.fetch,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 10_000_000, dailyRequestsPerUser: 2 },
      });
      const run = (feature: CompleteInput["feature"] = "ingredient_help") =>
        asUser(annId, () => ai.complete(annId, { ...ask, feature }));
      await run();
      await run();
      await expect(run()).rejects.toMatchObject({ status: 429, code: "ai_daily_limit" });

      // A local provider has no budget (here 0 would refuse every cloud call) and no limit.
      const localProvider = await addProvider(app, adminToken, {
        name: "Ollama",
        kind: "openai_compatible",
        locality: "local",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "llama3.2:3b",
        features: ["research"],
        inputMicrosPerMillionTokens: null,
        outputMicrosPerMillionTokens: null,
      });
      await call(app, "PUT", `/api/ai/consents/${localProvider.id}`, {
        token: annToken,
        body: {
          consentVersion: 1,
          dataCategories: ["questions", "recipe_values"],
          webSearch: false,
        },
      });
      const localFetch = (async () =>
        new Response(recorded("openai-chat-completion"))) as unknown as typeof globalThis.fetch;
      const offline = service(db, jobs, { fetch: localFetch });
      for (let i = 0; i < 4; i++) {
        const r = await asUser(annId, () =>
          offline.complete(annId, { ...ask, feature: "research" }),
        );
        expect(r.provider.locality).toBe("local");
      }
    });
  });

  it("doesn't use web search it can't bound, and says so", async () => {
    await withApp({}, async (app, _sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken, {
        webSearchAllowed: true,
        searchMicros: 10_000,
      });
      expect(p.webSearchAvailable).toBe(false);
      await agree(app, annToken, p.id);
      const status = await call(app, "GET", "/api/ai", { token: annToken });
      expect(status.json.providers).toMatchObject([
        { webSearchOffered: false, webSearchConsented: false },
      ]);

      const provider = recordedProvider();
      const ai = service(db, jobs, {
        fetch: provider.fetch,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 10_000_000 },
      });
      const r = await asUser(annId, () => ai.complete(annId, { ...ask, webSearch: true }));
      expect(r.search.used).toBe(false);
      expect(r.search.reason).toMatch(/can't be bounded/);
      expect(provider.bodies[0]).not.toHaveProperty("tools");
    });
  });

  it("keeps the worst case when a provider times out, and frees it when the provider refuses", async () => {
    await withApp({}, async (app, sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken);
      await agree(app, annToken, p.id);
      const slow = (async (_url: string, init: RequestInit) =>
        new Promise((_ok, fail) =>
          init.signal?.addEventListener("abort", () => fail(init.signal?.reason)),
        )) as unknown as typeof globalThis.fetch;
      const ai = service(db, jobs, {
        fetch: slow,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 10_000_000, timeoutMs: 100 },
      });
      await expect(asUser(annId, () => ai.complete(annId, ask))).rejects.toMatchObject({
        status: 502,
        code: "ai_provider_error",
        message: "The AI provider didn't answer in time",
      });
      const refusing = service(db, jobs, {
        fetch: (async () =>
          new Response("{}", { status: 529 })) as unknown as typeof globalThis.fetch,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 10_000_000 },
      });
      await expect(asUser(annId, () => refusing.complete(annId, ask))).rejects.toMatchObject({
        status: 502,
      });
      const { rows } = await sql.query(
        "SELECT reserved_micros AS r, actual_micros AS a FROM ai_requests ORDER BY at",
      );
      expect(Number(rows[0].a)).toBe(Number(rows[0].r));
      expect(Number(rows[1].a)).toBe(0);
    });
  });

  it("never starts a billable call to a cloud endpoint whose cost it can't bound", async () => {
    await withApp({}, async (app, sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      // Any https Chat Completions server could ignore max_completion_tokens or add input.
      const other = {
        name: "Some cloud",
        kind: "openai_compatible",
        locality: "cloud",
        baseUrl: "https://llm.example.com/v1",
        model: "big-model",
      };
      const refused = await call(app, "POST", "/api/admin/ai/providers", {
        token: adminToken,
        body: { ...cloud, ...other, enabled: true },
      });
      expect(refused.status).toBe(400);
      expect(refused.json.error?.code).toBe("cloud_cost_unbounded");
      // Saved while off, it is listed as unavailable and can't be turned on.
      const saved = await addProvider(app, adminToken, { ...other, enabled: false });
      expect(saved.costBounded).toBe(false);
      const on = await call(app, "PATCH", `/api/admin/ai/providers/${saved.id}`, {
        token: adminToken,
        body: { enabled: true },
      });
      expect(on.status).toBe(400);

      // A row enabled behind the API's back is still never called.
      await sql.query("UPDATE ai_providers SET enabled = true WHERE id = $1", [saved.id]);
      expect((await call(app, "GET", "/api/ai", { token: annToken })).status).toBe(404);
      const provider = recordedProvider();
      const ai = service(db, jobs, {
        fetch: provider.fetch,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 10_000_000 },
      });
      await expect(asUser(annId, () => ai.complete(annId, ask))).rejects.toMatchObject({
        status: 404,
      });
      expect(provider.bodies).toHaveLength(0);
      expect((await sql.query("SELECT 1 FROM ai_requests")).rowCount).toBe(0);
    });
  });

  it("records actual usage above the reservation when a provider breaks its limits", async () => {
    await withApp({}, async (app, sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken);
      await agree(app, annToken, p.id);
      const body = JSON.parse(recorded("anthropic-message"));
      body.usage.output_tokens = 50_000; // far past max_tokens
      const ai = service(db, jobs, {
        fetch: (async () => Response.json(body)) as unknown as typeof globalThis.fetch,
        ai: { ...testAiDeps().ai, monthlyBudgetMicros: 10_000_000 },
      });
      await asUser(annId, () => ai.complete(annId, ask));
      const { rows } = await sql.query(
        "SELECT reserved_micros AS r, actual_micros AS a, output_tokens AS o FROM ai_requests",
      );
      expect(rows[0].o).toBe(50_000);
      expect(Number(rows[0].a)).toBeGreaterThan(Number(rows[0].r));
      const ledger = await sql.query("SELECT committed_micros AS c FROM ai_budget_months");
      expect(Number(ledger.rows[0].c)).toBe(Number(rows[0].a));
    });
  });

  it("lets only one of two concurrent admin writes enable a feature", async () => {
    await withApp({}, async (app, sql) => {
      const { adminToken } = await twoUsers(app);
      const local = {
        kind: "openai_compatible",
        locality: "local",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "llama3.2:3b",
        enabled: true,
        features: ["question"],
      };
      const results = await Promise.all(
        ["A", "B", "C", "D"].map((name) =>
          call(app, "POST", "/api/admin/ai/providers", {
            token: adminToken,
            body: { ...local, name },
          }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
      for (const r of results.filter((x) => x.status === 409)) {
        expect(r.json.error?.code).toBe("feature_taken");
      }
      // The database refuses it too, whoever writes.
      await expect(
        sql.query(
          "INSERT INTO ai_providers (name, kind, locality, base_url, model, enabled, features) VALUES ('E', 'openai_compatible', 'local', 'http://x/v1', 'm', true, '{research,question}')",
        ),
      ).rejects.toMatchObject({ code: "23505" });
    });
  });

  it("refuses cloud calls while the monthly budget is 0, even to a free model", async () => {
    await withApp({}, async (app, _sql, jobs, db) => {
      const { adminToken, annToken, annId } = await twoUsers(app);
      const p = await addProvider(app, adminToken, {
        inputMicrosPerMillionTokens: 0,
        outputMicrosPerMillionTokens: 0,
      });
      await agree(app, annToken, p.id);
      const provider = recordedProvider();
      // The default configuration: no budget.
      const ai = service(db, jobs, { fetch: provider.fetch });
      await expect(asUser(annId, () => ai.complete(annId, ask))).rejects.toMatchObject({
        status: 429,
        code: "ai_budget_exhausted",
      });
      expect(provider.bodies).toHaveLength(0);
    });
  });
});
