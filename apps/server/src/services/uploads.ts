// SPDX-License-Identifier: AGPL-3.0-or-later
// Image uploads. Rows live in `uploads` under row-level security (migration 0012): their owner,
// the owner's brewery, and anyone who can read a label showing one can read it. Files live under
// the upload folder as users/<user id>/<upload id>.<ext> or breweries/<brewery id>/<upload id>.<ext>,
// so a backup can take one owner's images by folder.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Db, schema } from "@brew-bruvs/db";
import { desc, eq } from "drizzle-orm";
import { ApiError, pgCode } from "../errors.ts";
import { can, type User } from "../permissions.ts";
import { newId, newOwner, ownedBy, ownerOf, signedIn } from "./access.ts";
import { cleanImage, EXTENSIONS, type ImageType, MAX_UPLOAD_BYTES } from "./images.ts";

const { uploads } = schema;
type UploadRow = typeof uploads.$inferSelect;

function view(row: UploadRow) {
  const owner = ownerOf(row);
  if (!owner) throw new Error("Upload has no owner");
  return {
    id: row.id,
    owner,
    contentType: row.contentType as ImageType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    url: `/api/uploads/${row.id}/content`,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Only the owner, or someone who may edit the owning brewery's things, may delete it. */
function mayManage(user: User, row: UploadRow) {
  if (row.ownerUserId) return row.ownerUserId === user.id;
  return can(user, "edit", {
    owner: { type: "brewery", id: row.ownerBreweryId as string },
    visibility: "private",
    shares: [],
  });
}

export function createUploadService(db: Db, { dir }: { dir: string }) {
  const pathOf = (storageKey: string) => join(dir, storageKey);

  async function find(id: string) {
    // Row-level security decides who sees it.
    const [row] = await db.select().from(uploads).where(eq(uploads.id, id));
    if (!row) throw new ApiError(404, "not_found", "Image not found");
    return row;
  }

  return {
    /** Your images, or a brewery's you belong to. */
    async list(
      viewer: User | null,
      q: { breweryId?: string | undefined; limit: number; offset: number },
    ) {
      const user = signedIn(viewer);
      const rows = await db
        .select()
        .from(uploads)
        .where(ownedBy(user, uploads, { mine: !q.breweryId, breweryId: q.breweryId }))
        .orderBy(desc(uploads.createdAt), desc(uploads.id))
        .limit(q.limit + 1)
        .offset(q.offset);
      return {
        items: rows.slice(0, q.limit).map(view),
        nextOffset: rows.length > q.limit ? q.offset + q.limit : null,
      };
    },

    async create(viewer: User | null, breweryId: string | undefined, raw: Uint8Array) {
      const user = signedIn(viewer);
      const owner = newOwner(user, breweryId);
      if (raw.length === 0) throw new ApiError(400, "invalid_image", "The image is empty");
      if (raw.length > MAX_UPLOAD_BYTES) {
        throw new ApiError(413, "request_too_large", "Images can be at most 5 MB");
      }
      const image = cleanImage(raw);
      if (!image.ok) {
        throw image.error === "unsupported_type"
          ? new ApiError(415, "unsupported_type", "Only PNG, JPEG and WebP images can be uploaded")
          : new ApiError(400, "invalid_image", "That image file is damaged or incomplete");
      }
      const id = await newId(db);
      const folder = owner.ownerUserId
        ? `users/${owner.ownerUserId}`
        : `breweries/${owner.ownerBreweryId}`;
      const storageKey = `${folder}/${id}.${EXTENSIONS[image.contentType]}`;
      const path = pathOf(storageKey);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.part`, image.bytes);
      await rename(`${path}.part`, path);
      try {
        const [row] = await db
          .insert(uploads)
          .values({
            id,
            ...owner,
            contentType: image.contentType,
            sizeBytes: image.bytes.length,
            sha256: createHash("sha256").update(image.bytes).digest("hex"),
            storageKey,
          })
          .returning();
        return view(row as UploadRow);
      } catch (err) {
        await rm(path, { force: true });
        throw err;
      }
    },

    async get(id: string) {
      return view(await find(id));
    },

    /** The stored (metadata-free) file. */
    async content(id: string) {
      const row = await find(id);
      const bytes = await readFile(pathOf(row.storageKey)).catch(() => {
        throw new ApiError(404, "not_found", "Image file not found");
      });
      return { contentType: row.contentType as ImageType, bytes };
    },

    async remove(viewer: User | null, id: string) {
      const user = signedIn(viewer);
      const storageKey = await db.transaction(async (tx) => {
        const [row] = await tx.select().from(uploads).where(eq(uploads.id, id));
        if (!row) throw new ApiError(404, "not_found", "Image not found");
        if (!mayManage(user, row)) {
          throw new ApiError(403, "forbidden", "Only its owner can delete this image");
        }
        // The delete trigger (migration 0013) looks at every label, not only those the user can
        // read, and waits for one still attaching the image.
        const removed = await tx
          .delete(uploads)
          .where(eq(uploads.id, id))
          .returning({ storageKey: uploads.storageKey })
          .catch((err) => {
            if (pgCode(err) === "23503") {
              throw new ApiError(409, "image_in_use", "Take the image off its labels first");
            }
            throw err;
          });
        if (!removed[0]) throw new ApiError(404, "not_found", "Image not found");
        return removed[0].storageKey;
      });
      await rm(pathOf(storageKey), { force: true });
    },
  };
}

export type UploadService = ReturnType<typeof createUploadService>;
