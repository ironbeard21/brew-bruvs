// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { massToVolume, volumeToMass, volumeToWeight, weightToVolume } from "../src/density.ts";
import * as brewMath from "../src/index.ts";
import type { CalcResult } from "../src/result.ts";
import densityCases from "./golden/density.json" with { type: "json" };
import { type GoldenCase, runGolden } from "./golden.ts";

runGolden(brewMath, densityCases as Record<string, GoldenCase[]>);

const SUGAR = 0.2 / 0.2365882365; // granulated sugar, FDC 169655: 200 g per US cup

describe("density errors", () => {
  for (const density of [null, undefined]) {
    it(`reports a missing density (${density}) instead of guessing`, () => {
      for (const r of [
        massToVolume(1, density),
        volumeToMass(1, density),
        weightToVolume(1, "oz", "cup", density),
        volumeToWeight(1, "cup", "g", density),
      ]) {
        expect(r).toEqual({
          ok: false,
          error: { code: "invalid_input", message: "This ingredient has no density" },
        });
      }
    });
  }

  for (const density of [0, -1, 0.005, 3.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`rejects density ${density}`, () => {
      for (const r of [
        massToVolume(1, density),
        volumeToMass(1, density),
        weightToVolume(1, "g", "ml", density),
        volumeToWeight(1, "ml", "g", density),
      ]) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe("out_of_range");
      }
    });
  }

  for (const amount of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`rejects amount ${amount}`, () => {
      expect(massToVolume(amount, SUGAR).ok).toBe(false);
      expect(volumeToMass(amount, SUGAR).ok).toBe(false);
      expect(weightToVolume(amount, "lb", "cup", SUGAR).ok).toBe(false);
      expect(volumeToWeight(amount, "cup", "lb", SUGAR).ok).toBe(false);
    });
  }
});

describe("density overflow and signed zero", () => {
  const cases: [string, () => CalcResult<number>][] = [
    ["SI massToVolume overflow", () => massToVolume(Number.MAX_VALUE, 0.01)],
    ["SI volumeToMass overflow", () => volumeToMass(Number.MAX_VALUE, 3)],
    ["SI-step overflow, weightToVolume", () => weightToVolume(1e307, "kg", "l", 0.01)],
    ["output-unit overflow, weightToVolume", () => weightToVolume(1e305, "kg", "tsp", 0.01)],
    ["output-unit overflow, volumeToWeight", () => volumeToWeight(1e303, "l", "mg", 3)],
    ["input-unit overflow, volumeToWeight", () => volumeToWeight(Number.MAX_VALUE, "bbl", "g", 1)],
    ["negative subnormal, weightToVolume", () => weightToVolume(-5e-324, "g", "ml", 1)],
    ["negative subnormal, volumeToWeight", () => volumeToWeight(-5e-324, "ml", "g", 1)],
  ];
  for (const [name, run] of cases) {
    it(`rejects ${name}`, () => {
      const r = run();
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("out_of_range");
    });
  }
});

describe("density round trips", () => {
  const value = (r: CalcResult<number>) => (r.ok ? r.value : Number.NaN);
  for (const density of [0.01, 0.342, SUGAR, 1.418, 3]) {
    for (const m of [0, 0.001, 0.2, 5.37, 25]) {
      it(`${m} kg at ${density} kg/L`, () => {
        expect(value(volumeToMass(value(massToVolume(m, density)), density))).toBeCloseTo(m, 12);
      });
    }
    it(`oz → cup → oz at ${density} kg/L`, () => {
      const cups = value(weightToVolume(12, "oz", "cup", density));
      expect(value(volumeToWeight(cups, "cup", "oz", density))).toBeCloseTo(12, 9);
    });
  }
});
