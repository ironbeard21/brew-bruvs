// SPDX-License-Identifier: AGPL-3.0-or-later
// Labels CRUD. Visibility and shares for labels are in routes/sharing.ts with the other types.
import { createRoute, type OpenAPIHono, type RouteConfig, z } from "@hono/zod-openapi";
import { type AppEnv, requireSession } from "../auth/middleware.ts";
import { Label, LabelDetail, LabelInput, LabelPage, LabelPatch } from "../contracts/labels.ts";
import { errorResponses } from "../errors.ts";
import type { LabelService } from "../services/labels.ts";
import { body, json } from "./auth.ts";
import { parseDecimal } from "./recipes.ts";

const common = {
  tags: ["labels"],
  security: [{ bearerAuth: [] }, { sessionCookie: [] }],
} satisfies Pick<RouteConfig, "tags" | "security">;
const listPath = "/api/labels";
const itemPath = "/api/labels/{id}";
const params = z.object({ id: z.uuid() });

const routes = {
  list: createRoute({
    ...common,
    method: "get",
    path: listPath,
    operationId: "listLabels",
    summary: "Labels you own, your breweries' and those shared with you",
    request: {
      query: z.strictObject({
        batchId: z.uuid().optional(),
        recipeId: z.uuid().optional(),
        breweryId: z.uuid().optional(),
        limit: z.preprocess(parseDecimal, z.int().min(1).max(100)).default(25),
        offset: z.preprocess(parseDecimal, z.int().nonnegative().max(2_147_483_647)).default(0),
      }),
    },
    responses: { 200: json(LabelPage, "Labels"), ...errorResponses(400, 401) },
  }),
  create: createRoute({
    ...common,
    method: "post",
    path: listPath,
    operationId: "createLabel",
    summary: "Make a label for a batch or recipe; stats you leave out are filled in",
    request: body(LabelInput),
    responses: { 201: json(Label, "Created"), ...errorResponses(400, 401, 403, 404) },
  }),
  get: createRoute({
    ...common,
    method: "get",
    path: itemPath,
    operationId: "getLabel",
    summary: "Read a label; public ones need no sign-in",
    request: { params },
    responses: { 200: json(LabelDetail, "Label"), ...errorResponses(400, 404) },
  }),
  patch: createRoute({
    ...common,
    method: "patch",
    path: itemPath,
    operationId: "updateLabel",
    summary: "Edit a label; its credit can't be changed",
    request: { params, ...body(LabelPatch) },
    responses: { 200: json(Label, "Updated"), ...errorResponses(400, 401, 403, 404) },
  }),
  remove: createRoute({
    ...common,
    method: "delete",
    path: itemPath,
    operationId: "deleteLabel",
    summary: "Delete a label",
    request: { params },
    responses: { 204: { description: "Deleted" }, ...errorResponses(400, 401, 403, 404) },
  }),
};

export function registerLabelRoutes(app: OpenAPIHono<AppEnv>, labels: LabelService) {
  app.openapi(routes.list, async (c) =>
    c.json(await labels.list(requireSession(c).user, c.req.valid("query")), 200),
  );
  app.openapi(routes.create, async (c) =>
    c.json(await labels.create(requireSession(c).user, c.req.valid("json")), 201),
  );
  app.openapi(routes.get, async (c) =>
    c.json(await labels.get(c.get("session")?.user ?? null, c.req.valid("param").id), 200),
  );
  app.openapi(routes.patch, async (c) =>
    c.json(
      await labels.update(requireSession(c).user, c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(routes.remove, async (c) => {
    await labels.remove(requireSession(c).user, c.req.valid("param").id);
    return c.body(null, 204);
  });
}
