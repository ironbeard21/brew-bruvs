// SPDX-License-Identifier: AGPL-3.0-or-later
// The two AI provider adapters behind one interface (ADR-0013): Anthropic's Messages API, and
// Chat Completions for OpenAI and any server that speaks it (Ollama, LM Studio, llama.cpp, vLLM).
// Plain fetch with zod-checked responses. Every call has a timeout and refuses redirects. Errors
// never carry the provider's response text or the key.
import { z } from "zod";

export type ProviderKind = "anthropic" | "openai_compatible";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  system?: string | undefined;
  messages: ChatMessage[];
  /** The provider enforces it: output can't be billed past it. */
  maxTokens: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  searches: number;
}

export interface ChatResult {
  text: string;
  stopReason: string | null;
  /** Null when the provider sent no usage report. */
  usage: Usage | null;
}

/** Where a call goes: an admin's provider settings and its key, if any. */
export interface Target {
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  local: boolean;
  apiKey: string | undefined;
}

export interface Adapter {
  /**
   * Input tokens the provider adds to a request on its own, beyond the messages, with no tools:
   * role markers and message framing. Part of the worst case the spending cap reserves.
   */
  framingInputTokens: number;
  /**
   * The hard upper bound on input tokens one provider-side web search adds (results read back
   * into the model), from a limit the provider enforces on the request. Null when there is no
   * such limit: then provider-side search isn't available on this adapter (ADR-0013).
   */
  searchInputTokensPerUse: number | null;
  /**
   * Cloud hosts whose bill this adapter can bound: the provider enforces the request's output
   * limit and adds no input beyond `framingInputTokens` when no tools are sent. Any other cloud
   * endpoint could ignore the limit, so the server never sends it a billable request (ADR-0013).
   */
  boundedCloudHosts: readonly string[];
  chat(target: Target, request: ChatRequest): Promise<ChatResult>;
  /** Model ids the provider offers, for the admin's connection test. */
  listModels(target: Target): Promise<string[]>;
}

export class AdapterError extends Error {
  /** Whether the provider may have billed the call: unknown after a timeout or a lost reply. */
  readonly maybeBilled: boolean;
  constructor(message: string, maybeBilled: boolean) {
    super(message);
    this.name = "AdapterError";
    this.maybeBilled = maybeBilled;
  }
}

export interface AdapterOptions {
  fetch?: typeof fetch | undefined;
  timeoutMs: number;
}

const trim = (url: string) => url.replace(/\/+$/, "");

function caller(opts: AdapterOptions) {
  const fetcher = opts.fetch ?? fetch;
  return async function call<T>(url: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> {
    let response: Response;
    try {
      response = await fetcher(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (err) {
      const timedOut = (err as Error).name === "TimeoutError";
      throw new AdapterError(
        timedOut
          ? "The AI provider didn't answer in time"
          : "Couldn't reach the AI provider (redirects aren't followed)",
        // A request that may have been sent may have been billed.
        true,
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      // Providers don't bill a request they refuse.
      throw new AdapterError(
        `The AI provider refused the request (HTTP ${response.status})`,
        false,
      );
    }
    let parsed: z.ZodSafeParseResult<T>;
    try {
      parsed = schema.safeParse(await response.json());
    } catch {
      throw new AdapterError("The AI provider's answer couldn't be read", true);
    }
    if (!parsed.success) throw new AdapterError("The AI provider's answer wasn't understood", true);
    return parsed.data;
  };
}

const count = z.number().int().nonnegative();
const modelList = z.object({ data: z.array(z.object({ id: z.string() })) });

// ── Anthropic Messages API ────────────────────────────────────────────

/** The API version this adapter is written against. */
export const ANTHROPIC_VERSION = "2026-10-21";

const anthropicMessage = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable(),
  usage: z.object({
    input_tokens: count,
    output_tokens: count,
    cache_creation_input_tokens: count.nullish(),
    cache_read_input_tokens: count.nullish(),
    server_tool_use: z.object({ web_search_requests: count.nullish() }).nullish(),
  }),
});

export function anthropicAdapter(opts: AdapterOptions): Adapter {
  const call = caller(opts);
  const headers = (target: Target) => ({
    "content-type": "application/json",
    "anthropic-version": ANTHROPIC_VERSION,
    ...(target.apiKey && { "x-api-key": target.apiKey }),
  });
  return {
    framingInputTokens: 1_000,
    // Web search takes max_uses but nothing that limits the tokens its results add, and with
    // server tools a response's output can pass max_tokens: no enforceable bound.
    searchInputTokensPerUse: null,
    // Messages API: max_tokens caps every output token, thinking included.
    boundedCloudHosts: ["api.anthropic.com"],
    async chat(target, request) {
      const body = {
        model: target.model,
        max_tokens: request.maxTokens,
        ...(request.system && { system: request.system }),
        messages: request.messages,
      };
      const res = await call(
        `${trim(target.baseUrl)}/v1/messages`,
        { method: "POST", headers: headers(target), body: JSON.stringify(body) },
        anthropicMessage,
      );
      const u = res.usage;
      return {
        text: res.content.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join(""),
        stopReason: res.stop_reason,
        usage: {
          inputTokens:
            u.input_tokens +
            (u.cache_creation_input_tokens ?? 0) +
            (u.cache_read_input_tokens ?? 0),
          outputTokens: u.output_tokens,
          searches: u.server_tool_use?.web_search_requests ?? 0,
        },
      };
    },
    async listModels(target) {
      const res = await call(
        `${trim(target.baseUrl)}/v1/models?limit=1000`,
        { headers: headers(target) },
        modelList,
      );
      return res.data.map((m) => m.id);
    },
  };
}

// ── OpenAI-compatible Chat Completions ────────────────────────────────

const chatCompletion = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
        finish_reason: z.string().nullable(),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: count, completion_tokens: count }).nullish(),
});

export function openAiCompatibleAdapter(opts: AdapterOptions): Adapter {
  const call = caller(opts);
  const headers = (target: Target) => ({
    "content-type": "application/json",
    ...(target.apiKey && { authorization: `Bearer ${target.apiKey}` }),
  });
  return {
    framingInputTokens: 1_000,
    // Chat Completions has no provider-side search with an enforceable input bound.
    searchInputTokensPerUse: null,
    // OpenAI: max_completion_tokens caps every output token, reasoning included.
    boundedCloudHosts: ["api.openai.com"],
    async chat(target, request) {
      const messages = [
        ...(request.system ? [{ role: "system", content: request.system }] : []),
        ...request.messages,
      ];
      // OpenAI enforces max_completion_tokens (it replaced max_tokens there); local servers
      // know max_tokens.
      const limit = target.local
        ? { max_tokens: request.maxTokens }
        : { max_completion_tokens: request.maxTokens };
      const res = await call(
        `${trim(target.baseUrl)}/chat/completions`,
        {
          method: "POST",
          headers: headers(target),
          body: JSON.stringify({ model: target.model, messages, ...limit, stream: false }),
        },
        chatCompletion,
      );
      const choice = res.choices[0] as (typeof res.choices)[number];
      return {
        text: choice.message.content ?? "",
        stopReason: choice.finish_reason,
        usage: res.usage
          ? {
              inputTokens: res.usage.prompt_tokens,
              outputTokens: res.usage.completion_tokens,
              searches: 0,
            }
          : null,
      };
    },
    async listModels(target) {
      const res = await call(
        `${trim(target.baseUrl)}/models`,
        { headers: headers(target) },
        modelList,
      );
      return res.data.map((m) => m.id);
    },
  };
}

export function adapterFor(kind: ProviderKind, opts: AdapterOptions): Adapter {
  return kind === "anthropic" ? anthropicAdapter(opts) : openAiCompatibleAdapter(opts);
}
