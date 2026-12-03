// SPDX-License-Identifier: AGPL-3.0-or-later
// Weight ↔ volume for an ingredient with a bulk density (kg/L). Never guesses a density.
import { type CalcResult, fail, ok, outside } from "./result.ts";
import { massToKg, volumeToLiters } from "./units.ts";

export type MassUnit = Parameters<typeof massToKg>[1];
export type VolumeUnit = Parameters<typeof volumeToLiters>[1];

// Valid bulk densities: 0.01–3 kg/L covers every ingredient in docs/research/ingredient-densities.md.
const MIN_DENSITY = 0.01;
const MAX_DENSITY = 3;

function checkDensity(densityKgPerL: number | null | undefined): CalcResult<number> | null {
  if (densityKgPerL == null) return fail("This ingredient has no density", "invalid_input");
  const err = outside("Density", densityKgPerL, MIN_DENSITY, MAX_DENSITY);
  return err ? fail(err) : null;
}

/**
 * Volume (L) of a mass (kg) at a bulk density (kg/L): V = m / ρ. Mass ≥ 0; density
 * 0.01–3 kg/L. A missing (null) density is an error, never a guess.
 */
export function massToVolume(
  massKg: number,
  densityKgPerL: number | null | undefined,
): CalcResult<number> {
  const bad = checkDensity(densityKgPerL);
  if (bad) return bad;
  const err = outside("Mass", massKg, 0, Number.MAX_VALUE);
  if (err) return fail(err);
  return ok(massKg / (densityKgPerL as number));
}

/**
 * Mass (kg) of a volume (L) at a bulk density (kg/L): m = ρ · V. Volume ≥ 0; density
 * 0.01–3 kg/L. A missing (null) density is an error, never a guess.
 */
export function volumeToMass(
  volumeL: number,
  densityKgPerL: number | null | undefined,
): CalcResult<number> {
  const bad = checkDensity(densityKgPerL);
  if (bad) return bad;
  const err = outside("Volume", volumeL, 0, Number.MAX_VALUE);
  if (err) return fail(err);
  return ok(volumeL * (densityKgPerL as number));
}

/**
 * A weight in `from` units as a volume in `to` units (e.g. 12 oz of honey → US cups),
 * via `massToVolume` and the exact unit definitions in `units` (NIST SP 811; US cup =
 * 1/16 US gallon = 236.5882365 mL).
 */
export function weightToVolume(
  amount: number,
  from: MassUnit,
  to: VolumeUnit,
  densityKgPerL: number | null | undefined,
): CalcResult<number> {
  const liters = massToVolume(massToKg(amount, from), densityKgPerL);
  return liters.ok ? ok(liters.value / volumeToLiters(1, to)) : liters;
}

/**
 * A volume in `from` units as a weight in `to` units (e.g. 1 US cup of sugar → g), via
 * `volumeToMass` and the exact unit definitions in `units` (NIST SP 811).
 */
export function volumeToWeight(
  amount: number,
  from: VolumeUnit,
  to: MassUnit,
  densityKgPerL: number | null | undefined,
): CalcResult<number> {
  const kg = volumeToMass(volumeToLiters(amount, from), densityKgPerL);
  return kg.ok ? ok(kg.value / massToKg(1, to)) : kg;
}
