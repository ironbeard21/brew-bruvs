// SPDX-License-Identifier: AGPL-3.0-or-later
// Error results, round trips and reference tables for the mead, wine and cider secondary
// calculators (golden cases live in test/golden/mead-wine-secondary.json).
import { describe, expect, it } from "vitest";
import { FRUIT_SUGAR_FRACTION } from "../src/beer-secondary.ts";
import { abvAlternate, abvStandard } from "../src/gravity.ts";
import { HONEY_PPG } from "../src/mead-wine.ts";
import {
  backsweetenToGravity,
  DAYS_PER_MONTH,
  FINING_AGENT,
  FRUIT_WATER_FRACTION,
  finingDose,
  fruitAdditionMeadWine,
  OAK,
  oakDose,
  oakPieces,
  SWEETENER_SG,
  stepFeed,
  WATER_KG_PER_L,
} from "../src/mead-wine-secondary.ts";
import type { CalcResult } from "../src/result.ts";
import { brixToSg, KG_PER_LB, L_PER_US_GALLON } from "../src/units.ts";

const sweet = { volumeL: 19, currentSg: 0.996, targetSg: 1.01, sweetenerSg: SWEETENER_SG.honey };
const fruit = {
  volumeL: 19,
  currentSg: 1.0,
  fruitKg: 4,
  sugarFraction: 0.0442,
  waterFraction: 0.8575,
};
const feed = {
  volumeL: 19,
  og: 1.1,
  finalSg: 1.0,
  targetAbvPct: 16,
  sweetenerSg: SWEETENER_SG.honey,
  feeds: 3,
};
const pieces = { labelPieces: 1, labelVolumeL: 19, volumeL: 23 };

const cases: [string, () => CalcResult<unknown>, string][] = [
  ["backsweeten: no volume", () => backsweetenToGravity({ ...sweet, volumeL: 0 }), "Volume"],
  [
    "backsweeten: current gravity not a number",
    () => backsweetenToGravity({ ...sweet, currentSg: Number.NaN }),
    "Current gravity must be a number",
  ],
  [
    "backsweeten: target too high",
    () => backsweetenToGravity({ ...sweet, targetSg: 1.3 }),
    "Target gravity",
  ],
  [
    "backsweeten: sweetener gravity too high",
    () => backsweetenToGravity({ ...sweet, sweetenerSg: 2 }),
    "Sweetener gravity",
  ],
  [
    "backsweeten: ABV checked on its own",
    () => backsweetenToGravity({ ...sweet, abvPct: 30 }),
    "ABV must be between 0 and 25",
  ],
  [
    "backsweeten: target below current",
    () => backsweetenToGravity({ ...sweet, targetSg: 0.99 }),
    "at least",
  ],
  [
    "backsweeten: sweetener not above target",
    () => backsweetenToGravity({ ...sweet, targetSg: 1.04, sweetenerSg: 1.04 }),
    "above the target",
  ],
  [
    "backsweeten: barely sweeter than the target overflows the final volume",
    () => backsweetenToGravity({ ...sweet, targetSg: 1.04, sweetenerSg: 1.04 + 1e-12 }),
    "Final volume",
  ],
  [
    "backsweeten: diluted ABV outside the sorbate table",
    () => backsweetenToGravity({ ...sweet, abvPct: 3 }),
    "ABV must be between 4 and 15",
  ],
  ["backsweeten: SO2 too high", () => backsweetenToGravity({ ...sweet, freeSo2Ppm: 500 }), "SO2"],
  ["fruit: no volume", () => fruitAdditionMeadWine({ ...fruit, volumeL: 0 }), "Volume"],
  ["fruit: negative fruit", () => fruitAdditionMeadWine({ ...fruit, fruitKg: -1 }), "Fruit"],
  [
    "fruit: sugar fraction above 1",
    () => fruitAdditionMeadWine({ ...fruit, sugarFraction: 1.5 }),
    "Sugar fraction",
  ],
  [
    "fruit: water fraction not a number",
    () => fruitAdditionMeadWine({ ...fruit, waterFraction: Number.POSITIVE_INFINITY }),
    "Water fraction",
  ],
  ["fruit: ABV too high", () => fruitAdditionMeadWine({ ...fruit, abvPct: 40 }), "ABV"],
  [
    "fruit: no sugar or water",
    () => fruitAdditionMeadWine({ ...fruit, sugarFraction: 0, waterFraction: 0 }),
    "both be 0",
  ],
  [
    "fruit: fractions add up to more than 1",
    () => fruitAdditionMeadWine({ ...fruit, sugarFraction: 0.5, waterFraction: 0.6 }),
    "more than 1",
  ],
  [
    "fruit: final volume above 100,000 L",
    () => fruitAdditionMeadWine({ ...fruit, volumeL: 100000, fruitKg: 100 }),
    "Final volume",
  ],
  [
    "fruit: gravity after above 1.200",
    () =>
      fruitAdditionMeadWine({
        ...fruit,
        volumeL: 1,
        fruitKg: 100,
        sugarFraction: 0.9,
        waterFraction: 0.1,
      }),
    "Gravity after",
  ],
  [
    "fruit: fruit sugar alone above 1.200 though the diluted blend is below it",
    () =>
      fruitAdditionMeadWine({
        volumeL: 0.5,
        currentSg: 0.98,
        fruitKg: 2,
        sugarFraction: 0.56,
        waterFraction: 0.44,
      }),
    "Original gravity",
  ],
  ["stepFeed: no volume", () => stepFeed({ ...feed, volumeL: 0 }), "Volume"],
  ["stepFeed: OG below 1.000", () => stepFeed({ ...feed, og: 0.99 }), "Original gravity"],
  ["stepFeed: final gravity too low", () => stepFeed({ ...feed, finalSg: 0.9 }), "Final gravity"],
  ["stepFeed: target ABV too high", () => stepFeed({ ...feed, targetAbvPct: 30 }), "Target ABV"],
  ["stepFeed: sweetener too low", () => stepFeed({ ...feed, sweetenerSg: 1 }), "Sweetener gravity"],
  ["stepFeed: no feeds", () => stepFeed({ ...feed, feeds: 0 }), "Feeds"],
  ["stepFeed: fractional feeds", () => stepFeed({ ...feed, feeds: 2.5 }), "whole number"],
  [
    "stepFeed: target needs an OG above 1.200",
    () => stepFeed({ ...feed, finalSg: 1.1, targetAbvPct: 24 }),
    "Required original gravity",
  ],
  [
    "stepFeed: must already reaches the target",
    () => stepFeed({ ...feed, targetAbvPct: 10 }),
    "already reaches",
  ],
  [
    "stepFeed: sweetener not above the required gravity",
    () => stepFeed({ ...feed, sweetenerSg: 1.1 }),
    "above the required gravity",
  ],
  [
    "stepFeed: final volume above 100,000 L",
    () => stepFeed({ ...feed, volumeL: 100000 }),
    "Final volume",
  ],
  ["finingDose: no volume", () => finingDose("bentonite", 0), "Volume"],
  ["oakDose: no volume", () => oakDose("cubes", 0), "Volume"],
  [
    "oakPieces: negative label count",
    () => oakPieces({ ...pieces, labelPieces: -1 }),
    "Label pieces",
  ],
  ["oakPieces: label volume of 0", () => oakPieces({ ...pieces, labelVolumeL: 0 }), "Label volume"],
  ["oakPieces: no volume", () => oakPieces({ ...pieces, volumeL: 0 }), "Volume"],
];

describe("mead, wine and cider secondary out-of-range inputs", () => {
  for (const [name, run, message] of cases) {
    it(name, () => {
      const result = run();
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain(message);
    });
  }
});

describe("round trips", () => {
  it("back-sweetening lands exactly on the target gravity", () => {
    const out = backsweetenToGravity({ ...sweet, abvPct: 12 });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const { sweetenerL, finalVolumeL, abvPct } = out.value;
    const sg = (sweet.volumeL * sweet.currentSg + sweetenerL * sweet.sweetenerSg) / finalVolumeL;
    expect(sg).toBeCloseTo(sweet.targetSg, 12);
    expect(abvPct).toBeCloseTo((12 * 19) / finalVolumeL, 12);
  });

  for (const formula of ["standard", "alternate"] as const) {
    it(`step feeding reaches the target ABV with abv${formula === "standard" ? "Standard" : "Alternate"}`, () => {
      const out = stepFeed({ ...feed, formula });
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      const { requiredOg, sweetenerL, finalVolumeL } = out.value;
      const blendedOg = (feed.volumeL * feed.og + sweetenerL * feed.sweetenerSg) / finalVolumeL;
      expect(blendedOg).toBeCloseTo(requiredOg, 12);
      const abv = (formula === "standard" ? abvStandard : abvAlternate)(requiredOg, feed.finalSg);
      expect(abv.ok && abv.value).toBeCloseTo(feed.targetAbvPct, 10);
    });
  }

  it("feeds split the total equally", () => {
    const out = stepFeed(feed);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.value.perFeedKg * 3).toBeCloseTo(out.value.sweetenerKg, 12);
  });

  it("fruit sugar and water add up to the juice mass", () => {
    const out = fruitAdditionMeadWine(fruit);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const juiceSg = brixToSg((100 * 0.0442) / (0.0442 + 0.8575));
    expect(out.value.juiceL * juiceSg * WATER_KG_PER_L).toBeCloseTo(4 * (0.0442 + 0.8575), 12);
    expect(out.value.sgAfter).toBeCloseTo(
      (19 * 1.0 + out.value.juiceL * juiceSg) / out.value.finalVolumeL,
      12,
    );
  });
});

describe("mead, wine and cider secondary reference values", () => {
  it("honey SG is AH-697's 11.84 lb/gal and agrees with HONEY_PPG within 2%", () => {
    const kgPerL = (11.84 * KG_PER_LB) / L_PER_US_GALLON;
    expect(SWEETENER_SG.honey * WATER_KG_PER_L).toBeCloseTo(kgPerL, 12);
    const gallonsPerLb = KG_PER_LB / kgPerL / L_PER_US_GALLON;
    const ppg = gallonsPerLb * (SWEETENER_SG.honey - 1) * 1000;
    expect(Math.abs(ppg - HONEY_PPG) / HONEY_PPG).toBeLessThan(0.02);
  });

  it("juice SGs are AH-697 Table 40 °Brix", () => {
    expect(SWEETENER_SG["apple-juice"]).toBe(brixToSg(13));
    expect(SWEETENER_SG["apple-juice-concentrate"]).toBe(brixToSg(45));
    expect(SWEETENER_SG["grape-juice"]).toBe(brixToSg(16));
    expect(SWEETENER_SG["grape-juice-concentrate"]).toBe(brixToSg(50));
  });

  it("fruit water covers the same fruits as the sugar table, and sugar + water ≤ 1", () => {
    expect(Object.keys(FRUIT_WATER_FRACTION).sort()).toEqual(
      Object.keys(FRUIT_SUGAR_FRACTION).sort(),
    );
    for (const [name, water] of Object.entries(FRUIT_WATER_FRACTION)) {
      const sugar = FRUIT_SUGAR_FRACTION[name as keyof typeof FRUIT_SUGAR_FRACTION].sugarFraction;
      expect(sugar + water).toBeLessThanOrEqual(1);
    }
  });

  it("fining ranges are AWRI (bentonite) and Scott Labs product rates; OIV caps chitosan at 100 g/hL", () => {
    expect(FINING_AGENT).toEqual({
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
        maxPerL: (4 * KG_PER_LB * 1000) / (1000 * L_PER_US_GALLON),
      },
      "sparkolloid-cold-mix-juice": {
        product: "Cold Mix Sparkolloid (juice settling)",
        unit: "g",
        minPerL: 0.12,
        maxPerL: 0.24,
      },
    });
    // Scott Labs rounds the Hot Mix limit to about 0.48 g/L.
    expect(FINING_AGENT["sparkolloid-hot-mix"].maxPerL).toBeCloseTo(0.48, 2);
  });

  it("oak ranges are Petrozziello et al. 2021 wine data, months at 365.25 / 12 days", () => {
    const month = 365.25 / 12;
    expect(DAYS_PER_MONTH).toBe(30.4375);
    expect(OAK.powder).toEqual({ minGPerL: 0.5, maxGPerL: 2, minDays: 15, maxDays: 4 * month });
    expect(OAK["chips-white-wine"]).toEqual({
      minGPerL: 0.5,
      maxGPerL: 4,
      minDays: 28,
      maxDays: 42,
    });
    expect(OAK["chips-red-wine"]).toEqual({ minGPerL: 1, maxGPerL: 6, minDays: 28, maxDays: 42 });
    expect(OAK.cubes).toEqual({ minGPerL: 2, maxGPerL: 4, minDays: month, maxDays: 6 * month });
    expect(OAK.staves).toEqual({
      minGPerL: 1,
      maxGPerL: 5,
      minDays: 6 * month,
      maxDays: 12 * month,
    });
  });
});
