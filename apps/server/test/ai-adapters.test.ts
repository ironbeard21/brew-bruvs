// SPDX-License-Identifier: AGPL-3.0-or-later
// AI provider adapters, the keyring and the cost bounds, offline: recorded responses and a fake
// local provider on 127.0.0.1. Never a live service.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AdapterError,
  ANTHROPIC_VERSION,
  anthropicAdapter,
  openAiCompatibleAdapter,
  type Target,
} from "../src/ai/adapters.ts";
import { actualMicros, promptTokenBound, worstCaseMicros } from "../src/ai/service.ts";
import { loadConfig } from "../src/config.ts";
import { parseKeyring } from "../src/secrets/keyring.ts";
import { recorded, recordedFetch } from "./ai-fixtures.ts";

const key = (byte: number) => Buffer.alloc(32, byte).toString("base64");

describe("keyring (SERVER_SECRET_KEYS)", () => {
  it("is absent when unset", () => {
    expect(parseKeyring(undefined)).toBeUndefined();
    expect(parseKeyring("")).toBeUndefined();
  });

  it("seals with the first key and opens with any listed key", () => {
    const v1 = parseKeyring(`v1:${key(1)}`);
    const sealed = v1?.seal("sk-ant-test-key", "ai_provider:a");
    expect(sealed?.keyId).toBe("v1");
    expect(sealed?.blob.toString("utf8")).not.toContain("sk-ant-test-key");

    const both = parseKeyring(`v2:${key(2)},v1:${key(1)}`);
    expect(both?.activeKeyId).toBe("v2");
    expect(both?.open(sealed as never, "ai_provider:a")).toBe("sk-ant-test-key");
    expect(both?.seal("x", "y").keyId).toBe("v2");
  });

  it("binds a secret to where it is stored, and refuses an unknown or wrong key", () => {
    const ring = parseKeyring(`v1:${key(1)}`);
    const sealed = ring?.seal("secret", "ai_provider:a") as never;
    expect(() => ring?.open(sealed, "ai_provider:b")).toThrow();
    expect(() => parseKeyring(`v2:${key(2)}`)?.open(sealed, "ai_provider:a")).toThrow(/v1/);
    expect(() => parseKeyring(`v1:${key(9)}`)?.open(sealed, "ai_provider:a")).toThrow();
  });

  it("rejects malformed configuration", () => {
    expect(() => parseKeyring("v1:short")).toThrow(/32 bytes/);
    expect(() => parseKeyring(`nocolon${key(1)}`)).toThrow();
    expect(() => parseKeyring(`v1:${key(1)},v1:${key(2)}`)).toThrow(/twice/);
  });

  it("is read from the environment with the AI limits", () => {
    const config = loadConfig({
      DATABASE_URL: "postgres://x/y",
      BASE_URL: "http://brew.test",
      SERVER_SECRET_KEYS: `v1:${key(1)}`,
      AI_MONTHLY_BUDGET_USD: "12.5",
    });
    expect(config.keyring?.activeKeyId).toBe("v1");
    expect(config.ai.monthlyBudgetMicros).toBe(12_500_000);
    expect(config.ai.dailyRequestsPerUser).toBe(50);
  });
});

const anthropic: Target = {
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com/",
  model: "claude-opus-5-5",
  local: false,
  apiKey: "sk-ant-recorded",
};

describe("Anthropic adapter", () => {
  it("sends a Messages request and reads text and usage from a recorded response", async () => {
    const { fetch, sent } = recordedFetch("anthropic-message");
    const result = await anthropicAdapter({ fetch, timeoutMs: 1000 }).chat(anthropic, {
      system: "You explain brewing ingredients.",
      messages: [{ role: "user", content: "What is Cascade?" }],
      maxTokens: 1024,
    });
    expect(result.text).toBe("Cascade is an American aroma hop with floral and citrus notes.");
    expect(result.usage).toEqual({ inputTokens: 42, outputTokens: 180, searches: 0 });

    const [req] = sent;
    expect(req?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(req?.init.redirect).toBe("error");
    expect(req?.init.headers).toMatchObject({
      "anthropic-version": ANTHROPIC_VERSION,
      "x-api-key": "sk-ant-recorded",
    });
    const body = JSON.parse(req?.init.body as string);
    expect(body).toEqual({
      model: "claude-opus-5-5",
      max_tokens: 1024,
      system: "You explain brewing ingredients.",
      messages: [{ role: "user", content: "What is Cascade?" }],
    });
  });

  it("states no bound on what web search adds, so search isn't available", () => {
    expect(anthropicAdapter({ timeoutMs: 1 }).searchInputTokensPerUse).toBeNull();
    expect(openAiCompatibleAdapter({ timeoutMs: 1 }).searchInputTokensPerUse).toBeNull();
  });

  it("lists models for the connection test", async () => {
    const fetch = (async () =>
      Response.json({
        data: [{ id: "claude-opus-5-5" }, { id: "claude-haiku-5-5" }],
      })) as typeof globalThis.fetch;
    const models = await anthropicAdapter({ fetch, timeoutMs: 1000 }).listModels(anthropic);
    expect(models).toContain("claude-opus-5-5");
  });

  it("turns a refused request into an error without the provider's text or the key", async () => {
    const fetch = (async () =>
      Response.json(
        {
          type: "error",
          error: { type: "authentication_error", message: "invalid x-api-key sk-ant-recorded" },
        },
        { status: 401 },
      )) as typeof globalThis.fetch;
    const err = await anthropicAdapter({ fetch, timeoutMs: 1000 })
      .chat(anthropic, { messages: [{ role: "user", content: "hi" }], maxTokens: 10 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdapterError);
    expect((err as AdapterError).message).toBe("The AI provider refused the request (HTTP 401)");
    expect((err as AdapterError).maybeBilled).toBe(false);
  });
});

describe("cost bounds", () => {
  const prices = {
    inputMicrosPerMillionTokens: 4_000_000,
    outputMicrosPerMillionTokens: 20_000_000,
    searchMicros: 10_000,
  };

  it("bounds a prompt's tokens by its bytes", () => {
    const request = {
      system: "s",
      messages: [{ role: "user" as const, content: "Hallertauer Mittelfrüh" }],
    };
    expect(promptTokenBound(request)).toBeGreaterThan(
      JSON.stringify(request).length - 1, // ü is two bytes
    );
  });

  it("covers provider-added search input larger than the prompt, given a hard bound", () => {
    // A recorded search response: two searches read 9,412 input tokens back into the model for
    // a prompt of a few dozen. Only an adapter-stated bound per search makes the reservation hold.
    const usage = JSON.parse(recorded("anthropic-search-message")).usage;
    const actual = actualMicros(
      {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        searches: usage.server_tool_use.web_search_requests,
      },
      prices,
    );
    const promptTokens = 40;
    expect(usage.input_tokens).toBeGreaterThan(promptTokens * 100);
    const bounded = worstCaseMicros(
      {
        promptTokens,
        maxTokens: 1024,
        searches: 2,
        framingInputTokens: 1000,
        searchInputTokensPerUse: 5000,
      },
      prices,
    );
    expect(bounded).toBeGreaterThanOrEqual(actual);
    // Without the search term, the prompt and max_tokens alone don't cover it.
    const unbounded = worstCaseMicros(
      {
        promptTokens,
        maxTokens: 1024,
        searches: 0,
        framingInputTokens: 0,
        searchInputTokensPerUse: 0,
      },
      prices,
    );
    expect(unbounded).toBeLessThan(actual);
  });
});

// ── A fake local provider (Ollama-style Chat Completions on 127.0.0.1) ──

let server: Server;
let base: string;
const hits: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    if (req.url === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (d) => {
        raw += d;
      });
      req.on("end", () => {
        const body = JSON.parse(raw);
        hits.push(`max_tokens=${body.max_tokens} stream=${body.stream}`);
        res.setHeader("content-type", "application/json");
        res.end(recorded("openai-chat-completion"));
      });
    } else if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ object: "list", data: [{ id: "llama3.2:3b", object: "model" }] }));
    } else if (req.url?.startsWith("/redirect")) {
      res.writeHead(302, { location: "/v1/models" }).end();
    } else if (req.url?.startsWith("/slow")) {
      // Never answers.
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const local = (path: string): Target => ({
  kind: "openai_compatible",
  baseUrl: `${base}${path}`,
  model: "llama3.2:3b",
  local: true,
  apiKey: undefined,
});

describe("OpenAI-compatible adapter against a fake local provider", () => {
  it("chats and lists models", async () => {
    const adapter = openAiCompatibleAdapter({ timeoutMs: 2000 });
    const result = await adapter.chat(local("/v1"), {
      system: "Be brief.",
      messages: [{ role: "user", content: "What is Saaz?" }],
      maxTokens: 64,
    });
    expect(result.text).toBe("Saaz is a noble hop from the Czech Republic.");
    expect(result.usage).toEqual({ inputTokens: 31, outputTokens: 12, searches: 0 });
    expect(hits).toContain("max_tokens=64 stream=false");
    expect(await adapter.listModels(local("/v1"))).toEqual(["llama3.2:3b"]);
  });

  it("sends max_completion_tokens and the key to a cloud endpoint", async () => {
    const { fetch, sent } = recordedFetch("openai-chat-completion");
    await openAiCompatibleAdapter({ fetch, timeoutMs: 1000 }).chat(
      { ...local("/v1"), baseUrl: "https://api.openai.com/v1", local: false, apiKey: "sk-test" },
      { messages: [{ role: "user", content: "hi" }], maxTokens: 50 },
    );
    expect(JSON.parse(sent[0]?.init.body as string).max_completion_tokens).toBe(50);
    expect(sent[0]?.init.headers).toMatchObject({ authorization: "Bearer sk-test" });
  });

  it("refuses to follow a redirect", async () => {
    const before = hits.filter((h) => h === "GET /v1/models").length;
    const err = await openAiCompatibleAdapter({ timeoutMs: 2000 })
      .listModels(local("/redirect"))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdapterError);
    expect((err as Error).message).toMatch(/redirects aren't followed/);
    expect(hits.filter((h) => h === "GET /v1/models").length).toBe(before);
  });

  it("gives up after the timeout", async () => {
    const started = Date.now();
    const err = await openAiCompatibleAdapter({ timeoutMs: 200 })
      .chat(local("/slow"), { messages: [{ role: "user", content: "hi" }], maxTokens: 5 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdapterError);
    expect((err as Error).message).toBe("The AI provider didn't answer in time");
    expect((err as AdapterError).maybeBilled).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
