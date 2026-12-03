// SPDX-License-Identifier: AGPL-3.0-or-later
// Beer secondary fermentation: dry hopping, fruit, back-sweetening, oak and finings doses, and
// the ABV after an addition that ferments. Where only rules of thumb exist, this file returns
// the published range or leaves the rate to the caller; it never invents a number.
import { abvAlternate, abvStandard } from "./gravity.ts";
import {
  potassiumMetabisulfite,
  potassiumSorbate,
  SUCROSE_PPG,
  sugarToRaiseGravity,
} from "./mead-wine.ts";
import { type CalcResult, fail, ok, outside } from "./result.ts";

/**
 * Dry-hop rates, g/L. Klimczak, Cioch-Skoneczny & Duda-Chodak, "Effects of Dry-Hopping on Beer
 * Chemistry and Sensory Properties—A Review", Molecules 28(18):6648 (2023),
 * doi:10.3390/molecules28186648, CC BY 4.0: the standard US dose is 500–800 g/hL, the optimum
 * per Lafontaine & Shellhammer; above it extraction efficiency falls as hop oils saturate the
 * beer; "extremely high doses of 2200 g/hL" are sometimes used. 100 g/hL = 1 g/L.
 * The review defines no other intensity bands, so neither does this file.
 */
export const DRY_HOP_G_PER_L = { standardMin: 5, standardMax: 8, extreme: 22 } as const;

/** Where a rate sits against the published standard range. */
/** Highest dry-hop rate either direction accepts, g/L: above the review's 22 g/L extreme. */
const MAX_DRY_HOP_G_PER_L = 30;

export type DryHopBand = "below-standard" | "standard" | "above-standard";

function dryHopBand(rateGPerL: number): DryHopBand {
  if (rateGPerL < DRY_HOP_G_PER_L.standardMin) return "below-standard";
  if (rateGPerL > DRY_HOP_G_PER_L.standardMax) return "above-standard";
  return "standard";
}

/**
 * Grams of hops to dry hop `volumeL` at `rateGPerL` (grams = rate × volume), with the band the
 * rate falls in (DRY_HOP_G_PER_L). Rate 0–30 g/L, beyond the 22 g/L extreme the review reports.
 * The UI shows oz/gal with units.gToOz(rate × units.L_PER_US_GALLON) (1 oz/gal ≈ 7.489 g/L).
 */
export function dryHop(
  volumeL: number,
  rateGPerL: number,
): CalcResult<{ grams: number; band: DryHopBand }> {
  const err =
    outside("Volume", volumeL, 0.1, 100000) ?? outside("Rate", rateGPerL, 0, MAX_DRY_HOP_G_PER_L);
  if (err) return fail(err);
  return ok({ grams: rateGPerL * volumeL, band: dryHopBand(rateGPerL) });
}

/**
 * Dry-hop rate in g/L from grams of hops and beer volume, with its band (DRY_HOP_G_PER_L).
 * The rate must be 0–30 g/L, the same bound as dryHop.
 */
export function dryHopRate(
  hopGrams: number,
  volumeL: number,
): CalcResult<{ rateGPerL: number; band: DryHopBand }> {
  const err = outside("Hops", hopGrams, 0, 3000000) ?? outside("Volume", volumeL, 0.1, 100000);
  if (err) return fail(err);
  const rateGPerL = hopGrams / volumeL;
  const rateErr = outside("Rate", rateGPerL, 0, MAX_DRY_HOP_G_PER_L);
  if (rateErr) return fail(rateErr);
  return ok({ rateGPerL, band: dryHopBand(rateGPerL) });
}

/** Grams of hops for the published standard range (5–8 g/L, DRY_HOP_G_PER_L) at `volumeL`. */
export function dryHopStandardRange(
  volumeL: number,
): CalcResult<{ minGrams: number; maxGrams: number }> {
  const err = outside("Volume", volumeL, 0.1, 100000);
  if (err) return fail(err);
  return ok({
    minGrams: DRY_HOP_G_PER_L.standardMin * volumeL,
    maxGrams: DRY_HOP_G_PER_L.standardMax * volumeL,
  });
}

/**
 * Total sugars as a mass fraction of raw fruit, from USDA FoodData Central (SR Legacy,
 * nutrient 269 "Sugars, total", g per 100 g ÷ 100), public domain. `fdcId` names the food.
 * Fruit varies with ripeness and variety; a measured value always wins.
 */
export const FRUIT_SUGAR_FRACTION = {
  apricot: { fdcId: 171697, sugarFraction: 0.0924 },
  blackberry: { fdcId: 173946, sugarFraction: 0.0488 },
  blueberry: { fdcId: 171711, sugarFraction: 0.0996 },
  "cherry-sour": { fdcId: 173954, sugarFraction: 0.0849 },
  "cherry-sweet": { fdcId: 171719, sugarFraction: 0.1282 },
  mango: { fdcId: 169910, sugarFraction: 0.1366 },
  "passion-fruit": { fdcId: 169108, sugarFraction: 0.112 },
  peach: { fdcId: 169928, sugarFraction: 0.0839 },
  pineapple: { fdcId: 169124, sugarFraction: 0.0985 },
  plum: { fdcId: 169949, sugarFraction: 0.0992 },
  raspberry: { fdcId: 167755, sugarFraction: 0.0442 },
  strawberry: { fdcId: 167762, sugarFraction: 0.0489 },
} as const;
export type Fruit = keyof typeof FRUIT_SUGAR_FRACTION;

/** Gravity rise (SG − 1 units) from `sugarKg` of sucrose-equivalent extract in `volumeL`. */
function sgRiseFromSugar(volumeL: number, sugarKg: number): CalcResult<number> {
  // sugarToRaiseGravity is linear in the rise, so one point's worth of sugar gives the inverse.
  const perPoint = sugarToRaiseGravity({
    volumeL,
    currentSg: 1,
    targetSg: 1.001,
    pointsPerPoundPerGallon: SUCROSE_PPG,
  });
  if (!perPoint.ok) return perPoint;
  return ok((sugarKg / perPoint.value) * 0.001);
}

/**
 * Fruit added to beer: sugar contributed = fruit kg × sugar fraction (FRUIT_SUGAR_FRACTION or
 * measured). The sugar is counted as sucrose-equivalent extract at SUCROSE_PPG in the beer's
 * volume (via sugarToRaiseGravity), giving the gravity rise, and `abvIncrease` is the ABV of
 * that rise fermented out completely (abvStandard from 1 + rise to 1.000). The water the fruit brings is ignored, which
 * slightly overstates both; for juice or purée of known volume and gravity use `blend`.
 */
export function fruitAddition(input: {
  volumeL: number;
  fruitKg: number;
  sugarFraction: number;
  currentSg: number;
}): CalcResult<{ sugarKg: number; sgRise: number; sgAfter: number; abvIncrease: number }> {
  const { volumeL, fruitKg, sugarFraction, currentSg } = input;
  const err =
    outside("Fruit", fruitKg, 0, 100000) ??
    outside("Sugar fraction", sugarFraction, 0, 1) ??
    outside("Current gravity", currentSg, 0.98, 1.2);
  if (err) return fail(err);
  const sugarKg = fruitKg * sugarFraction;
  const rise = sgRiseFromSugar(volumeL, sugarKg);
  if (!rise.ok) return rise;
  const sgAfter = currentSg + rise.value;
  const abv = abvStandard(1 + rise.value, 1);
  if (!abv.ok) return abv;
  return ok({ sugarKg, sgRise: rise.value, sgAfter, abvIncrease: abv.value });
}

/**
 * Gravity points per pound per US gallon of back-sweeteners, and whether brewer's yeast
 * ferments them. Sucrose: SUCROSE_PPG. Lactose 41 and maltodextrin 39: the published
 * ingredient tables of the Brewer's Friend and Beer Maverick brewing calculators (both list
 * lactose as unfermentable by Saccharomyces). These are typical values; a supplier's figure wins.
 */
export const SWEETENER = {
  sucrose: { ppg: SUCROSE_PPG, fermentable: true },
  lactose: { ppg: 41, fermentable: false },
  maltodextrin: { ppg: 39, fermentable: false },
} as const;
export type Sweetener = keyof typeof SWEETENER;

/**
 * Kilograms of sweetener to raise beer from `currentSg` to `targetSg` (sugarToRaiseGravity at
 * the sweetener's PPG). A fermentable sweetener restarts fermentation unless the beer is
 * stabilized (or kept cold, or pasteurized): when `abvPct` is given the potassium sorbate dose
 * comes from potassiumSorbate, and when `freeSo2Ppm` is given the paired potassium
 * metabisulfite from potassiumMetabisulfite. Lactose and maltodextrin need neither.
 */
export function backsweeten(input: {
  volumeL: number;
  currentSg: number;
  targetSg: number;
  sweetener: Sweetener;
  abvPct?: number;
  freeSo2Ppm?: number;
}): CalcResult<{
  kg: number;
  fermentable: boolean;
  sorbateGrams?: number;
  metabisulfiteGrams?: number;
}> {
  const { volumeL, currentSg, targetSg, sweetener, abvPct, freeSo2Ppm } = input;
  const { ppg, fermentable } = SWEETENER[sweetener];
  const kg = sugarToRaiseGravity({ volumeL, currentSg, targetSg, pointsPerPoundPerGallon: ppg });
  if (!kg.ok) return kg;
  const result: {
    kg: number;
    fermentable: boolean;
    sorbateGrams?: number;
    metabisulfiteGrams?: number;
  } = { kg: kg.value, fermentable };
  if (fermentable && abvPct !== undefined) {
    const sorbate = potassiumSorbate(abvPct, volumeL);
    if (!sorbate.ok) return sorbate;
    result.sorbateGrams = sorbate.value.grams;
  }
  if (fermentable && freeSo2Ppm !== undefined) {
    const meta = potassiumMetabisulfite(freeSo2Ppm, volumeL);
    if (!meta.ok) return meta;
    result.metabisulfiteGrams = meta.value;
  }
  return ok(result);
}

/**
 * ABV % after a secondary addition that ferments: the addition's gravity rise (from
 * fruitAddition, or any sugar) is added to the original gravity, and ABV is taken from that
 * effective OG to the gravity after the secondary fermentation, with abvStandard or
 * abvAlternate. The original gravity is checked on its own (1.000–1.200, as abvStandard) as
 * well as the effective OG. Assumes the addition doesn't change the volume noticeably.
 */
export function abvAfterSecondary(input: {
  og: number;
  sgRise: number;
  finalSg: number;
  formula?: "standard" | "alternate";
}): CalcResult<{ effectiveOg: number; abv: number }> {
  const { og, sgRise, finalSg, formula = "standard" } = input;
  const err = outside("Original gravity", og, 1.0, 1.2) ?? outside("Gravity rise", sgRise, 0, 0.2);
  if (err) return fail(err);
  const effectiveOg = og + sgRise;
  const abv = (formula === "alternate" ? abvAlternate : abvStandard)(effectiveOg, finalSg);
  if (!abv.ok) return abv;
  return ok({ effectiveOg, abv: abv.value });
}

/**
 * Oak chips as used in a peer-reviewed beer study: Machado et al., "Bioactive Properties and
 * Phenolic Composition of Wood-Aged Beers: Influence of Oak Origin and the Use of Pale and Dark
 * Malts", Foods 12(6):1237 (2023), doi:10.3390/foods12061237, CC BY 4.0: French and American
 * oak chips at 2 g/L for 21 days at 22 °C, "according to supplier instructions". One study's
 * condition, not a recommended range. No open source gives beer rates for cubes or spirals.
 */
export const OAK_CHIPS_STUDIED = { gPerL: 2, days: 21, tempC: 22 } as const;

/**
 * Amount of an oak or fining addition for `volumeL` at the product's rate per litre
 * (amount = rate × volume, in the rate's own unit: g or mL). No open-licensed source gives beer
 * rates for gelatin, Biofine or Irish moss, so the rate comes from the product label; for oak
 * chips see OAK_CHIPS_STUDIED.
 */
export function doseForVolume(ratePerL: number, volumeL: number): CalcResult<number> {
  const err = outside("Rate", ratePerL, 0, 1000) ?? outside("Volume", volumeL, 0.1, 100000);
  return err ? fail(err) : ok(ratePerL * volumeL);
}
