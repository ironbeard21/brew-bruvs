// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from "@hono/zod-openapi";

export const Upload = z
  .object({
    id: z.uuid(),
    owner: z.object({ type: z.enum(["user", "brewery"]), id: z.uuid() }),
    contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    sizeBytes: z.int().positive(),
    sha256: z.string(),
    url: z.string().openapi({ description: "Where to fetch the image itself" }),
    createdAt: z.string(),
  })
  .openapi("Upload");

export const UploadPage = z
  .object({ items: z.array(Upload), nextOffset: z.int().nonnegative().nullable() })
  .openapi("UploadPage");
