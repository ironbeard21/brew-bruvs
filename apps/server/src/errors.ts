// SPDX-License-Identifier: AGPL-3.0-or-later
// The one error shape every API response uses: { error: { code, message } }.
import { z } from "@hono/zod-openapi";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: "not_found" }),
      message: z.string().openapi({ example: "Not found" }),
      // What the client needs to act on the error, e.g. the terms for consent_required.
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  })
  .openapi("Error");

export type ErrorBody = z.infer<typeof ErrorSchema>;

export function errorBody(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): ErrorBody {
  return { error: { code, message, ...(details && { details }) } };
}

/** Throw from services or handlers; the app turns it into the error format above. */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;
  constructor(
    status: ContentfulStatusCode,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** OpenAPI response entries for the error statuses a route can return. */
export function errorResponses<S extends number>(...statuses: S[]) {
  const content = { "application/json": { schema: ErrorSchema } };
  return Object.fromEntries(statuses.map((s) => [s, { description: "Error", content }])) as Record<
    S,
    { description: string; content: typeof content }
  >;
}

/** The Postgres error code (e.g. 23505 unique violation) of a database error. */
export function pgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}
