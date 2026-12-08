// SPDX-License-Identifier: AGPL-3.0-or-later
// Mead, wine and cider secondary fermentation: back-sweetening with honey, juice or
// concentrate, fruit additions, step feeding to a target ABV, and fining and oak doses.
// Where only rules of thumb exist, this file returns the published range or leaves the rate
// to the caller; it never invents a number.
import type { Fruit } from "./beer-secondary.ts";
import { abvStandard } from "./gravity.ts";
import { potassiumMetabisulfite, potassiumSorbate } from "./mead-wine.ts";
import { type CalcResult, fail, ok, outside } from "./result.ts";
import { brixToSg, KG_PER_LB, L_PER_US_GALLON } from "./units.ts";

/** Density of pure water at 20 °C, kg/L (CRC Handbook of Chemistry and Physics). SG × this = kg/L. */
export const WATER_KG_PER_L = 0.998203;

/**
 * Specific gravity of common back-sweeteners, from USDA ERS Agricultural Handbook 697 (1992,
 * public domain), the source docs/research/ingredient-densities.md uses. Honey: Table 6,
 * 11.84 lb per US gallon, so SG = (11.84 × 0.45359237 / 3.785411784) / WATER_KG_PER_L
 * (about 1.421, which gives the 35 PPG of HONEY_PPG within 2%). Juices and concentrates:
 * Table 40's °Brix through brixToSg: apple juice 13, frozen apple concentrate (3 to 1) 45,
 * grape juice 16, frozen grape concentrate 50. A measured gravity always wins; concentrates
 * at other strengths (wine kits) differ.
 */
export const SWEETENER_SG = {
  honey: (11.84 * KG_PER_LB) / L_PER_US_GALLON / WATER_KG_PER_L,
  "apple-juice": brixToSg(13),
  "apple-juice-concentrate": brixToSg(45),
  "grape-juice": brixToSg(16),
  "grape-juice-concentrate": brixToSg(50),
} as const;
export type LiquidSweetener = keyof typeof SWEETENER_SG;

/**
 * The volume after an addition must stay inside the 0.1–100,000 L every volume input here
 * accepts; this also keeps results finite when the addition is barely sweeter than the target.
 */
const checkFinalVolume = (finalVolumeL: number): string | null =>
  outside("Final volume", finalVolumeL, 0.1, 100000);

/**
 * Litres of a liquid at `additionSg` that bring `volumeL` at `currentSg` to `targetSg`
 * (Pearson square on gravity points: V × (target − current) / (addition − target)). Gravity
 * points are conserved by volume, as in gravityAdjustment.
 */
function pearsonLitres(
  volumeL: number,
  currentSg: number,
  targetSg: number,
  additionSg: number,
): number {
  return (volumeL * (targetSg - currentSg)) / (additionSg - targetSg);
}

/**
 * Back-sweetening mead, wine or cider with honey, juice or concentrate to a target gravity.
 * Litres of sweetener by the Pearson square on gravity points (Menke & Lawlor, "Blending",
 * Colorado State University enology, 2012): L = V × (target − current) / (sweetener −
 * target), which counts the volume the sweetener adds. kg = L × SG × WATER_KG_PER_L.
 * `sweetenerSg` comes from SWEETENER_SG or a measurement; it must be above the target.
 *
 * Stabilize first, or the sugar ferments: when `abvPct` is given the ABV after dilution
 * (abvPct × V / final V) is returned and the potassium sorbate dose for the final volume at
 * that ABV comes from potassiumSorbate; when `freeSo2Ppm` is given the potassium
 * metabisulfite for the final volume comes from potassiumMetabisulfite.
 * Volume 0.1–100,000 L, before and after; gravities 0.980–1.200; sweetener 1.001–1.600;
 * ABV 0–25%.
 */
export function backsweetenToGravity(input: {
  volumeL: number;
  currentSg: number;
  targetSg: number;
  sweetenerSg: number;
  abvPct?: number;
  freeSo2Ppm?: number;
}): CalcResult<{
  sweetenerL: number;
  sweetenerKg: number;
  finalVolumeL: number;
  abvPct?: number;
  sorbateGrams?: number;
  metabisulfiteGrams?: number;
}> {
  const { volumeL, currentSg, targetSg, sweetenerSg, abvPct, freeSo2Ppm } = input;
  const err =
    outside("Volume", volumeL, 0.1, 100000) ??
    outside("Current gravity", currentSg, 0.98, 1.2) ??
    outside("Target gravity", targetSg, 0.98, 1.2) ??
    outside("Sweetener gravity", sweetenerSg, 1.001, 1.6) ??
    (abvPct === undefined ? null : outside("ABV", abvPct, 0, 25)) ??
    (targetSg < currentSg ? "Target gravity must be at least the current gravity" : null) ??
    (sweetenerSg <= targetSg ? "Sweetener gravity must be above the target gravity" : null);
  if (err) return fail(err);
  const sweetenerL = pearsonLitres(volumeL, currentSg, targetSg, sweetenerSg);
  const finalVolumeL = volumeL + sweetenerL;
  const volumeErr = checkFinalVolume(finalVolumeL);
  if (volumeErr) return fail(volumeErr);
  const result: {
    sweetenerL: number;
    sweetenerKg: number;
    finalVolumeL: number;
    abvPct?: number;
    sorbateGrams?: number;
    metabisulfiteGrams?: number;
  } = { sweetenerL, sweetenerKg: sweetenerL * sweetenerSg * WATER_KG_PER_L, finalVolumeL };
  if (abvPct !== undefined) {
    result.abvPct = (abvPct * volumeL) / finalVolumeL;
    const sorbate = potassiumSorbate(result.abvPct, finalVolumeL);
    if (!sorbate.ok) return sorbate;
    result.sorbateGrams = sorbate.value.grams;
  }
  if (freeSo2Ppm !== undefined) {
    const meta = potassiumMetabisulfite(freeSo2Ppm, finalVolumeL);
    if (!meta.ok) return meta;
    result.metabisulfiteGrams = meta.value;
  }
  return ok(result);
}

/**
 * Water as a mass fraction of raw fruit, from USDA FoodData Central SR Legacy (April 2018),
 * nutrient 1051 "Water" (legacy nutrient number 255), g per 100 g ÷ 100, public domain; the
 * same foods (fdcId) as FRUIT_SUGAR_FRACTION. Strawberries, raw: fdcId 167762, 90.95 g.
 */
export const FRUIT_WATER_FRACTION: Record<Fruit, number> = {
  apricot: 0.8635,
  blackberry: 0.8815,
  blueberry: 0.8421,
  "cherry-sour": 0.8613,
  "cherry-sweet": 0.8225,
  mango: 0.8346,
  "passion-fruit": 0.7293,
  peach: 0.8887,
  pineapple: 0.86,
  plum: 0.8723,
  raspberry: 0.8575,
  strawberry: 0.9095,
};

/**
 * Fruit added to mead or wine, counting the water it brings (in a melomel at 1–3 lb per
 * gallon the dilution matters, unlike in beer's fruitAddition). The fruit's water and sugar
 * (FRUIT_WATER_FRACTION and FRUIT_SUGAR_FRACTION, or measured) are treated as a juice of
 * °Brix = 100 × sugar / (sugar + water) at brixToSg, which is then blended by gravity points
 * as in backsweetenToGravity; pulp, skins and seeds add nothing. `abvIncrease` is the ABV the
 * fruit sugar adds if it ferments out completely in the final volume (abvStandard from
 * 1 + its points to 1.000); with `abvPct`, `abvPct` out is the current ABV diluted to the
 * final volume, so the ABV after a full re-fermentation is about abvPct + abvIncrease.
 * Volume 0.1–100,000 L, before and after; fruit 0–100,000 kg; fractions 0–1 with sugar +
 * water above 0 and at most 1; gravity 0.980–1.200, before and after; ABV 0–25%.
 */
export function fruitAdditionMeadWine(input: {
  volumeL: number;
  currentSg: number;
  fruitKg: number;
  sugarFraction: number;
  waterFraction: number;
  abvPct?: number;
}): CalcResult<{
  sugarKg: number;
  juiceL: number;
  finalVolumeL: number;
  sgAfter: number;
  abvIncrease: number;
  abvPct?: number;
}> {
  const { volumeL, currentSg, fruitKg, sugarFraction, waterFraction, abvPct } = input;
  const err =
    outside("Volume", volumeL, 0.1, 100000) ??
    outside("Current gravity", currentSg, 0.98, 1.2) ??
    outside("Fruit", fruitKg, 0, 100000) ??
    outside("Sugar fraction", sugarFraction, 0, 1) ??
    outside("Water fraction", waterFraction, 0, 1) ??
    (abvPct === undefined ? null : outside("ABV", abvPct, 0, 25));
  if (err) return fail(err);
  const juiceFraction = sugarFraction + waterFraction;
  if (juiceFraction === 0) return fail("Sugar and water fractions can't both be 0");
  if (juiceFraction > 1) return fail("Sugar and water fractions can't add up to more than 1");
  const juiceSg = brixToSg((100 * sugarFraction) / juiceFraction);
  const juiceL = (fruitKg * juiceFraction) / (juiceSg * WATER_KG_PER_L);
  const finalVolumeL = volumeL + juiceL;
  const fruitPoints = (juiceL * (juiceSg - 1)) / finalVolumeL;
  const sgAfter = 1 + (volumeL * (currentSg - 1)) / finalVolumeL + fruitPoints;
  const afterErr = checkFinalVolume(finalVolumeL) ?? outside("Gravity after", sgAfter, 0.98, 1.2);
  if (afterErr) return fail(afterErr);
  const abvIncrease = abvStandard(1 + fruitPoints, 1);
  if (!abvIncrease.ok) return abvIncrease;
  const result: {
    sugarKg: number;
    juiceL: number;
    finalVolumeL: number;
    sgAfter: number;
    abvIncrease: number;
    abvPct?: number;
  } = {
    sugarKg: fruitKg * sugarFraction,
    juiceL,
    finalVolumeL,
    sgAfter,
    abvIncrease: abvIncrease.value,
  };
  if (abvPct !== undefined) result.abvPct = (abvPct * volumeL) / finalVolumeL;
  return ok(result);
}

/**
 * Original gravity at which `finalSg` gives `abvPct`: the inverse of abvStandard
 * (OG = FG + ABV / 131.25) or of abvAlternate (with k = ABV × 0.794 / (76.08 × FG),
 * OG = (FG + 1.775 k) / (1 + k)).
 */
function ogForAbv(abvPct: number, finalSg: number, formula: "standard" | "alternate"): number {
  if (formula === "standard") return finalSg + abvPct / 131.25;
  const k = (abvPct * 0.794) / (76.08 * finalSg);
  return (finalSg + 1.775 * k) / (1 + k);
}

/**
 * Step feeding to a target ABV: honey or another sweetener added in `feeds` equal portions as
 * the gravity falls (the incremental feeding the BJCP Mead Exam Study Guide, section 9,
 * describes for strong meads). Gravity points are conserved by volume, so the total is the
 * same however it is split: the effective OG the target needs at `finalSg` (the inverse of
 * abvAlternate, the default, or abvStandard) is reached by blending `og` (the must's original
 * or effective OG so far) with the sweetener by the Pearson square, as in
 * backsweetenToGravity. Feeding above the yeast's alcohol tolerance leaves the last sugar
 * unfermented. Volume 0.1–100,000 L, before and after; OG 1.000–1.200; final gravity 0.980–1.200; target ABV
 * 0–25%; sweetener 1.001–1.600; feeds 1–20 (whole); the required OG must stay at or below
 * 1.200 and above `og`. Show the user which formula was used and check the result with the
 * same one.
 */
export function stepFeed(input: {
  volumeL: number;
  og: number;
  finalSg: number;
  targetAbvPct: number;
  sweetenerSg: number;
  feeds: number;
  formula?: "standard" | "alternate";
}): CalcResult<{
  requiredOg: number;
  sweetenerL: number;
  sweetenerKg: number;
  finalVolumeL: number;
  perFeedL: number;
  perFeedKg: number;
}> {
  const { volumeL, og, finalSg, targetAbvPct, sweetenerSg, feeds, formula = "alternate" } = input;
  const err =
    outside("Volume", volumeL, 0.1, 100000) ??
    outside("Original gravity", og, 1.0, 1.2) ??
    outside("Final gravity", finalSg, 0.98, 1.2) ??
    outside("Target ABV", targetAbvPct, 0, 25) ??
    outside("Sweetener gravity", sweetenerSg, 1.001, 1.6) ??
    outside("Feeds", feeds, 1, 20) ??
    (Number.isInteger(feeds) ? null : "Feeds must be a whole number");
  if (err) return fail(err);
  const requiredOg = ogForAbv(targetAbvPct, finalSg, formula);
  const ogErr =
    outside("Required original gravity", requiredOg, 1.0, 1.2) ??
    (requiredOg <= og ? "The must already reaches the target ABV" : null) ??
    (sweetenerSg <= requiredOg ? "Sweetener gravity must be above the required gravity" : null);
  if (ogErr) return fail(ogErr);
  const sweetenerL = pearsonLitres(volumeL, og, requiredOg, sweetenerSg);
  const finalVolumeL = volumeL + sweetenerL;
  const volumeErr = checkFinalVolume(finalVolumeL);
  if (volumeErr) return fail(volumeErr);
  const sweetenerKg = sweetenerL * sweetenerSg * WATER_KG_PER_L;
  return ok({
    requiredOg,
    sweetenerL,
    sweetenerKg,
    finalVolumeL,
    perFeedL: sweetenerL / feeds,
    perFeedKg: sweetenerKg / feeds,
  });
}

/** Hot Mix Sparkolloid NF limit, 4 lb per 1,000 US gal, in g/L (about 0.479). */
const HOT_MIX_MAX_G_PER_L = (4 * KG_PER_LB * 1000) / (1000 * L_PER_US_GALLON);

/**
 * Published dose ranges per litre for named fining products ("g" or "mL" per L; 1 g/hL =
 * 0.01 g/L). Doses are set by bench trial; these are the starting ranges. Amounts are of the
 * product as sold (grams of dry powder, mL of liquid); how to hydrate or make a slurry is
 * product-specific, so follow that product's sheet. For any other product, or a kit with its
 * own directions, put the label rate through doseForVolume.
 * - Bentonite: 0.1–1.0 g/L of dry bentonite, "typical bentonite addition rates trialled"
 *   (AWRI, "Conducting a bentonite fining trial"). AWRI's trial uses a 5% w/v slurry; product
 *   sheets give their own water ratio and hydration time.
 * - Chitosan: 3–10 g/hL of dry Qi'Up XC (Scott Laboratories 2024 Winemaking Handbook,
 *   p. 122), hydrated in 10 times its weight of water; the OIV Code of Oenological Practices
 *   (II.3.2.12) caps chitosan at 100 g/hL (`legalMaxPerL`). Home "liquid chitosan" is a
 *   solution of unstated strength: use its kit label with doseForVolume.
 * - Kieselsol (silica sol): 20–100 mL/hL for Gelocolle (Scott Laboratories 2024 Winemaking
 *   Handbook, p. 124). Paired with chitosan, kieselsol goes in first and chitosan after it
 *   (supplier instructions; one sheet says 2 hours later).
 * - Hot Mix Sparkolloid NF: up to 4 lb per 1,000 US gal (about 0.48 g/L) in wine (Scott
 *   Laboratories, Hot Mix Sparkolloid NF technical data sheet). The sheet gives only the
 *   limit, so the range starts at 0.
 * - Cold Mix Sparkolloid: 12–24 g/hL trial rate for settling juice before fermentation, not
 *   for finished wine (Scott Laboratories, "Underripe Fruit: White & Rosé", static settling
 *   table).
 */
export const FINING_AGENT = {
  bentonite: { product: "dry bentonite", unit: "g", minPerL: 0.1, maxPerL: 1.0 },
  chitosan: {
    product: "Qi'Up XC (dry)",
    unit: "g",
    minPerL: 0.03,
    maxPerL: 0.1,
    legalMaxPerL: 1,
  },
  kieselsol: { product: "Gelocolle", unit: "mL", minPerL: 0.2, maxPerL: 1.0 },
  "sparkolloid-hot-mix": {
    product: "Hot Mix Sparkolloid NF",
    unit: "g",
    minPerL: 0,
    maxPerL: HOT_MIX_MAX_G_PER_L,
  },
  "sparkolloid-cold-mix-juice": {
    product: "Cold Mix Sparkolloid (juice settling)",
    unit: "g",
    minPerL: 0.12,
    maxPerL: 0.24,
  },
} as const;
export type FiningAgent = keyof typeof FINING_AGENT;

/**
 * Amount of a fining product for `volumeL` at the low and high ends of its published range
 * (FINING_AGENT; amount = rate × volume, in the product's unit). For a label rate use
 * doseForVolume. Volume 0.1–100,000 L.
 */
export function finingDose(
  agent: FiningAgent,
  volumeL: number,
): CalcResult<{ minAmount: number; maxAmount: number; unit: "g" | "mL" }> {
  const err = outside("Volume", volumeL, 0.1, 100000);
  if (err) return fail(err);
  const row = FINING_AGENT[agent];
  return ok({ minAmount: row.minPerL * volumeL, maxAmount: row.maxPerL * volumeL, unit: row.unit });
}

/** Days in an average month (365.25 / 12 = 30.4375); OAK's month-based times use it. */
export const DAYS_PER_MONTH = 365.25 / 12;

/**
 * Oak alternatives in wine: dose (g/L) and contact time (days). These are wine data, from
 * Petrozziello, Nardi, Asproudi, Cravero & Bonello, "Chemistry and Technology of Wine Aging
 * with Oak Chips", in Chemistry and Biochemistry of Winemaking, Wine Stabilization and Aging,
 * IntechOpen (2021), doi:10.5772/intechopen.93529, CC BY 3.0:
 * - powder: 0.5–2 g/L, 15 days to 4 months
 * - chips in white wine: 0.5–4 g/L; in red wine: 1–6 g/L ("2 g/L a balanced ... usual
 *   dosage"). 28–42 days (4–6 weeks) is the short-contact window; the chapter says contact
 *   runs "to a few months, depending on the size", so larger chips take longer.
 * - cubes (also beans, blocks, dominoes, small spheres): 2–4 g/L, 1–6 months
 * - staves (the smaller staves, ministaves and sticks): 1–5 g/L, about 6–12 months
 * Months become days at DAYS_PER_MONTH (an average month). No open source gives rates for
 * mead or cider, or for spirals: use the maker's rate, by weight with doseForVolume or by
 * count with oakPieces.
 */
export const OAK = {
  powder: { minGPerL: 0.5, maxGPerL: 2, minDays: 15, maxDays: 4 * DAYS_PER_MONTH },
  "chips-white-wine": { minGPerL: 0.5, maxGPerL: 4, minDays: 28, maxDays: 42 },
  "chips-red-wine": { minGPerL: 1, maxGPerL: 6, minDays: 28, maxDays: 42 },
  cubes: { minGPerL: 2, maxGPerL: 4, minDays: DAYS_PER_MONTH, maxDays: 6 * DAYS_PER_MONTH },
  staves: { minGPerL: 1, maxGPerL: 5, minDays: 6 * DAYS_PER_MONTH, maxDays: 12 * DAYS_PER_MONTH },
} as const;
export type OakForm = keyof typeof OAK;

/**
 * Grams of oak for `volumeL` at the low and high ends of the published wine range for its
 * form, with the published contact time (OAK). For one chosen rate use doseForVolume.
 * Volume 0.1–100,000 L.
 */
export function oakDose(
  form: OakForm,
  volumeL: number,
): CalcResult<{ minGrams: number; maxGrams: number; minDays: number; maxDays: number }> {
  const err = outside("Volume", volumeL, 0.1, 100000);
  if (err) return fail(err);
  const { minGPerL, maxGPerL, minDays, maxDays } = OAK[form];
  return ok({ minGrams: minGPerL * volumeL, maxGrams: maxGPerL * volumeL, minDays, maxDays });
}

/**
 * Oak pieces (spirals, sticks, cubes sold by count) for `volumeL`, scaling the maker's
 * count direction ("`labelPieces` per `labelVolumeL`") in proportion:
 * pieces = labelPieces × volumeL / labelVolumeL. Not rounded; round up or down by taste.
 * Label pieces 0–1,000; volumes 0.1–100,000 L.
 */
export function oakPieces(input: {
  labelPieces: number;
  labelVolumeL: number;
  volumeL: number;
}): CalcResult<number> {
  const { labelPieces, labelVolumeL, volumeL } = input;
  const err =
    outside("Label pieces", labelPieces, 0, 1000) ??
    outside("Label volume", labelVolumeL, 0.1, 100000) ??
    outside("Volume", volumeL, 0.1, 100000);
  return err ? fail(err) : ok((labelPieces * volumeL) / labelVolumeL);
}
