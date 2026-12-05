// SPDX-License-Identifier: AGPL-3.0-or-later
// Image uploads: the request body is the image file itself. Its type is read from its bytes.
import { createRoute, type OpenAPIHono, type RouteConfig, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { type AppEnv, requireSession } from "../auth/middleware.ts";
import { Upload, UploadPage } from "../contracts/uploads.ts";
import { errorBody, errorResponses } from "../errors.ts";
import { MAX_UPLOAD_BYTES } from "../services/images.ts";
import type { UploadService } from "../services/uploads.ts";
import { json } from "./auth.ts";
import { parseDecimal } from "./recipes.ts";

const common = {
  tags: ["uploads"],
  security: [{ bearerAuth: [] }, { sessionCookie: [] }],
} satisfies Pick<RouteConfig, "tags" | "security">;
const params = z.object({ id: z.uuid() });
const binary = { schema: z.string().openapi({ type: "string", format: "binary" }) };
const imageContent = {
  "image/png": binary,
  "image/jpeg": binary,
  "image/webp": binary,
};

const routes = {
  list: createRoute({
    ...common,
    method: "get",
    path: "/api/uploads",
    operationId: "listUploads",
    summary: "Your images, or a brewery's you belong to",
    request: {
      query: z.strictObject({
        breweryId: z.uuid().optional(),
        limit: z.preprocess(parseDecimal, z.int().min(1).max(100)).default(25),
        offset: z.preprocess(parseDecimal, z.int().nonnegative().max(2_147_483_647)).default(0),
      }),
    },
    responses: { 200: json(UploadPage, "Images"), ...errorResponses(400, 401, 404) },
  }),
  create: createRoute({
    ...common,
    method: "post",
    path: "/api/uploads",
    operationId: "uploadImage",
    summary: "Upload a PNG, JPEG or WebP image (at most 5 MB); its metadata is removed",
    middleware: [
      bodyLimit({
        maxSize: MAX_UPLOAD_BYTES,
        onError: (c) => c.json(errorBody("request_too_large", "Images can be at most 5 MB"), 413),
      }),
    ] as const,
    request: {
      query: z.strictObject({
        breweryId: z.uuid().optional().openapi({ description: "Make it a brewery's image" }),
      }),
      body: {
        content: { ...imageContent, "application/octet-stream": binary },
        required: true,
        description: "The image file. Its type is read from its contents, not this header.",
      },
    },
    responses: { 201: json(Upload, "Uploaded"), ...errorResponses(400, 401, 403, 404, 413, 415) },
  }),
  get: createRoute({
    ...common,
    method: "get",
    path: "/api/uploads/{id}",
    operationId: "getUpload",
    summary: "An image's details",
    request: { params },
    responses: { 200: json(Upload, "Image"), ...errorResponses(400, 404) },
  }),
  content: createRoute({
    ...common,
    method: "get",
    path: "/api/uploads/{id}/content",
    operationId: "getUploadContent",
    summary: "The image: for its owner, its brewery, and anyone who can read a label showing it",
    request: { params },
    responses: {
      200: { description: "The image", content: imageContent },
      ...errorResponses(400, 404),
    },
  }),
  remove: createRoute({
    ...common,
    method: "delete",
    path: "/api/uploads/{id}",
    operationId: "deleteUpload",
    summary: "Delete an image that no label shows",
    request: { params },
    responses: { 204: { description: "Deleted" }, ...errorResponses(400, 401, 403, 404, 409) },
  }),
};

export function registerUploadRoutes(app: OpenAPIHono<AppEnv>, uploads: UploadService) {
  app.openapi(routes.list, async (c) =>
    c.json(await uploads.list(requireSession(c).user, c.req.valid("query")), 200),
  );
  app.openapi(routes.create, async (c) => {
    const user = requireSession(c).user;
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    return c.json(await uploads.create(user, c.req.valid("query").breweryId, bytes), 201);
  });
  // Row-level security decides who can see an image, signed in or not (public labels).
  app.openapi(routes.get, async (c) => c.json(await uploads.get(c.req.valid("param").id), 200));
  app.openapi(routes.content, async (c) => {
    const image = await uploads.content(c.req.valid("param").id);
    c.header("Content-Type", image.contentType);
    c.header("Cache-Control", "private, no-cache");
    c.header("Content-Disposition", "inline");
    return c.body(new Uint8Array(image.bytes), 200);
  });
  app.openapi(routes.remove, async (c) => {
    await uploads.remove(requireSession(c).user, c.req.valid("param").id);
    return c.body(null, 204);
  });
}
