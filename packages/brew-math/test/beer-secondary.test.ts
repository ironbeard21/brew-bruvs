// SPDX-License-Identifier: AGPL-3.0-or-later
// Error results and reference tables for the beer secondary calculators (golden cases live in
// test/golden/beer-secondary.json).
import { describe, expect, it } from "vitest";
import {
  abvAfterSecondary,
  backsweeten,
  DRY_HOP_G_PER_L,
  doseForVolume,
  dryHop,
  dryHopRate,
  dryHopStandardRange,
  FRUIT_SUGAR_FRACTION,
  fruitAddition,
  OAK_CHIPS_STUDIED,
  SWEETENER,
} from "../src/beer-secondary.ts";
import type { CalcResult } from "../src/result.ts";

const fruit = { volumeL: 19, fruitKg: 2, sugarFraction: 0.05, currentSg: 1.01 };
const sweet = { volumeL: 19, currentSg: 1.008, targetSg: 1.014, sweetener: "sucrose" as const };

const cases: [string, () => CalcResult<unknown>, string][] = [
  ["dryHop: rate too high", () => dryHop(19, 40), "Rate"],
  ["dryHop: no volume", () => dryHop(0, 5), "Volume"],
  ["dryHopRate: no volume", () => dryHopRate(100, 0), "Volume"],
  ["dryHopRate: negative hops", () => dryHopRate(-1, 10), "Hops"],
  ["dryHopRate: rate above dryHop's limit", () => dryHopRate(1000, 1), "Rate"],
  ["dryHopStandardRange: no volume", () => dryHopStandardRange(0), "Volume"],
  [
    "fruitAddition: fraction above 1",
    () => fruitAddition({ ...fruit, sugarFraction: 1.5 }),
    "Sugar fraction",
  ],
  ["fruitAddition: no volume", () => fruitAddition({ ...fruit, volumeL: 0 }), "Volume"],
  [
    "fruitAddition: rise beyond any beer",
    () => fruitAddition({ ...fruit, volumeL: 1, fruitKg: 1000, sugarFraction: 1 }),
    "Original gravity",
  ],
  ["backsweeten: target below current", () => backsweeten({ ...sweet, targetSg: 1.0 }), "at least"],
  ["backsweeten: ABV outside sorbate table", () => backsweeten({ ...sweet, abvPct: 20 }), "ABV"],
  ["backsweeten: SO2 too high", () => backsweeten({ ...sweet, freeSo2Ppm: 500 }), "SO2"],
  [
    "abvAfterSecondary: rise too big",
    () => abvAfterSecondary({ og: 1.05, sgRise: 0.5, finalSg: 1.01 }),
    "rise",
  ],
  [
    "abvAfterSecondary: final above effective OG",
    () => abvAfterSecondary({ og: 1.05, sgRise: 0.002, finalSg: 1.06 }),
    "higher than original",
  ],
  [
    "abvAfterSecondary: OG below 1.000 even though OG + rise is valid",
    () => abvAfterSecondary({ og: 0.99, sgRise: 0.025, finalSg: 1.0 }),
    "Original gravity",
  ],
  ["doseForVolume: negative rate", () => doseForVolume(-1, 19), "Rate"],
];

describe("beer secondary out-of-range inputs", () => {
  for (const [name, run, message] of cases) {
    it(name, () => {
      const result = run();
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain(message);
    });
  }
});

describe("dry-hop rate bounds match in both directions", () => {
  it("accepts the 30 g/L limit both ways and round-trips", () => {
    const forward = dryHop(19, 30);
    expect(forward.ok).toBe(true);
    if (!forward.ok) return;
    const back = dryHopRate(forward.value.grams, 19);
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.value.rateGPerL).toBeCloseTo(30, 12);
  });

  it("rejects just above 30 g/L both ways", () => {
    expect(dryHop(19, 30.001).ok).toBe(false);
    expect(dryHopRate(30.001 * 19, 19).ok).toBe(false);
  });
});

describe("beer secondary reference values", () => {
  it("dry-hop range is Klimczak et al. 2023's 500–800 g/hL and 2200 g/hL extreme", () => {
    expect(DRY_HOP_G_PER_L).toEqual({ standardMin: 5, standardMax: 8, extreme: 22 });
  });

  it("fruit sugars are USDA FoodData Central SR Legacy total sugars ÷ 100", () => {
    const usda: Record<string, [number, number]> = {
      apricot: [171697, 9.24],
      blackberry: [173946, 4.88],
      blueberry: [171711, 9.96],
      "cherry-sour": [173954, 8.49],
      "cherry-sweet": [171719, 12.82],
      mango: [169910, 13.66],
      "passion-fruit": [169108, 11.2],
      peach: [169928, 8.39],
      pineapple: [169124, 9.85],
      plum: [169949, 9.92],
      raspberry: [167755, 4.42],
      strawberry: [167762, 4.89],
    };
    expect(Object.keys(FRUIT_SUGAR_FRACTION).sort()).toEqual(Object.keys(usda).sort());
    for (const [name, [fdcId, gPer100g]] of Object.entries(usda)) {
      const row = FRUIT_SUGAR_FRACTION[name as keyof typeof FRUIT_SUGAR_FRACTION];
      expect(row.fdcId).toBe(fdcId);
      expect(row.sugarFraction).toBeCloseTo(gPer100g / 100, 12);
    }
  });

  it("only sucrose is fermentable among the back-sweeteners", () => {
    expect(SWEETENER.sucrose.fermentable).toBe(true);
    expect(SWEETENER.lactose).toEqual({ ppg: 41, fermentable: false });
    expect(SWEETENER.maltodextrin).toEqual({ ppg: 39, fermentable: false });
  });

  it("oak chips reference is Machado et al. 2023: 2 g/L, 21 days, 22 °C", () => {
    expect(OAK_CHIPS_STUDIED).toEqual({ gPerL: 2, days: 21, tempC: 22 });
  });
});
