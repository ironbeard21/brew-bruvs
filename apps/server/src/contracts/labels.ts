// SPDX-License-Identifier: AGPL-3.0-or-later
// Saved bottle and can labels (R11-09). Templates and sizes match the app's label designer.
import { z } from "@hono/zod-openapi";
import { AllowedActions, Beverage, Credit, Visibility } from "./recipes.ts";

export const LabelTemplate = z.enum([
  "classic-crest",
  "modern-band",
  "cellar-reserve",
  "orchard-badge",
]);
export const LabelSize = z.enum(["bottle-12oz", "can-16oz", "bomber-22oz", "wine-750ml"]);

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a #RRGGBB colour");
const Palette = z
  .strictObject({
    background: Hex,
    surface: Hex,
    border: Hex,
    accent: Hex,
    accentText: Hex,
    text: Hex,
    textMuted: Hex,
  })
  .openapi("LabelPalette");
const line = (max: number) => z.string().trim().max(max);
const stat = (min: number, max: number) => z.number().min(min).max(max).nullable();

const fieldShape = {
  colorMode: z.enum(["theme", "custom"]),
  customPalette: Palette.nullable(),
  title: line(120),
  subtitle: line(160),
  producer: line(120),
  packagedDate: z.iso.date().nullable(),
  volumeLabel: line(40),
  tastingNotes: line(1_000),
  og: stat(0.9, 1.3).openapi({ description: "Specific gravity" }),
  fg: stat(0.9, 1.3).openapi({ description: "Specific gravity" }),
  abvPct: stat(0, 30),
  ibu: stat(0, 300),
  colorSrm: stat(0, 100).openapi({ description: "SRM; the app shows EBC in metric" }),
};

/**
 * What the user sets on a label. Stats left out when a label is made are filled in from its
 * batch (or recipe) by brew-math; anything sent overrides them, and null clears a stat. Credit is
 * not here: the server sets it from the recipe and no request can change it.
 */
export const LabelFieldsInput = z.strictObject(fieldShape).partial().openapi("LabelFieldsInput", {
  description:
    "Text, colours and stat overrides. On edit, the keys sent replace those keys only; credit can't be sent.",
});
export const LabelFields = z.object(fieldShape).partial().openapi("LabelFields");

const imageIds = z
  .array(z.uuid())
  .max(8)
  .openapi({ description: "Uploads shown on the label. Only an image's owner can attach it." });

export const LabelInput = z
  .strictObject({
    batchId: z.uuid().optional(),
    recipeId: z.uuid().optional(),
    breweryId: z.uuid().optional().openapi({ description: "Make it a brewery's label" }),
    template: LabelTemplate,
    size: LabelSize,
    fields: LabelFieldsInput.optional(),
    imageIds: imageIds.optional(),
  })
  .refine((v) => (v.batchId === undefined) !== (v.recipeId === undefined), {
    message: "Label either a batch or a recipe",
    path: ["batchId"],
  })
  .openapi("LabelInput");

export const LabelPatch = z
  .strictObject({
    template: LabelTemplate,
    size: LabelSize,
    fields: LabelFieldsInput,
    imageIds,
  })
  .partial()
  .openapi("LabelPatch");

export const Label = z
  .object({
    id: z.uuid(),
    uri: z.string(),
    owner: z.object({ type: z.enum(["user", "brewery"]), id: z.uuid() }),
    visibility: Visibility,
    beverage: Beverage,
    batchId: z.uuid().nullable(),
    recipeId: z.uuid().nullable(),
    template: LabelTemplate,
    size: LabelSize,
    fields: LabelFields,
    imageIds: z.array(z.uuid()),
    credit: Credit.nullable().openapi({
      description: "The imported recipe's credit, carried onto the label; can never be removed",
    }),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Label");

export const LabelDetail = Label.extend({ can: AllowedActions }).openapi("LabelDetail");

export const LabelPage = z
  .object({ items: z.array(Label), nextOffset: z.int().nonnegative().nullable() })
  .openapi("LabelPage");

export type LabelInput = z.infer<typeof LabelInput>;
export type LabelPatch = z.infer<typeof LabelPatch>;
export type LabelFields = z.infer<typeof LabelFields>;
