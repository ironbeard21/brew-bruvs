// SPDX-License-Identifier: AGPL-3.0-or-later
// Recorded AI provider responses (fixtures/ai). Tests never call a live service.
import { readFileSync } from "node:fs";

export const recorded = (name: string) =>
  readFileSync(new URL(`fixtures/ai/${name}.json`, import.meta.url), "utf8");

/** A fetch that answers with a recorded response and keeps every request it was sent. */
export function recordedFetch(name: string) {
  const sent: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    return new Response(recorded(name), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fetcher, sent };
}
