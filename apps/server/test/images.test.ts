// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { cleanImage, sniffImage } from "../src/services/images.ts";
import { jpeg, png, SECRET, webp } from "./image-fixtures.ts";

const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

describe("image uploads", () => {
  it.each([
    ["image/png", png()],
    ["image/jpeg", jpeg()],
    ["image/webp", webp()],
  ])("reads %s from its bytes and strips its metadata", (type, image) => {
    expect(text(image.raw)).toContain(SECRET);
    const result = cleanImage(image.raw);
    expect(result).toEqual({ ok: true, contentType: type, bytes: expect.anything() });
    if (!result.ok) return;
    expect(Buffer.from(result.bytes).equals(image.clean)).toBe(true);
    expect(text(result.bytes)).not.toContain(SECRET);
    // Clean images stay as they are.
    expect(cleanImage(image.clean)).toEqual(result);
  });

  it("ignores names and headers: only the bytes say what a file is", () => {
    expect(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffImage(Buffer.from("GIF89a......"))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
    expect(cleanImage(Buffer.from("%PDF-1.7 not an image"))).toEqual({
      ok: false,
      error: "unsupported_type",
    });
  });

  it("refuses damaged files of a known type", () => {
    for (const { raw } of [png(), jpeg(), webp()]) {
      expect(cleanImage(raw.subarray(0, raw.length - SECRET.length - 4))).toEqual({
        ok: false,
        error: "invalid_image",
      });
    }
    // A PNG signature with no chunks, and a JPEG that's only a start marker.
    expect(cleanImage(png().raw.subarray(0, 8))).toMatchObject({ ok: false });
    expect(cleanImage(Buffer.from([0xff, 0xd8, 0xff]))).toMatchObject({ ok: false });
  });
});
