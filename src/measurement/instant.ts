// Turning measurement data into the RoofMeasurement the pricing engine reads.
//
// The instant source (EagleView Property Data in production) returns roof area, squares and
// predominant pitch, but no linear measurements. Until the full report arrives, eaves, rakes,
// ridges, hips and valleys are estimated from the property record's footprint and the roof shape
// the homeowner picked. The full report replaces every one of them with measured values.
import type { Answers, Facet, RoofMeasurement, RoofShape } from "../pricing/types.js";

export interface InstantResult {
  roofAreaSqFt: number;
  squares: number;
  predominantPitchRise: number;
}

export interface PropertyRecord {
  footprintSqFt: number;
  stories: number;
  yearBuilt: number;
}

export interface ReportResult {
  facets: Facet[];
  eavesFt: number;
  rakesFt: number;
  ridgesFt: number;
  hipsFt: number;
  valleysFt: number;
  wallFlashingFt: number;
  stories: number;
}

const ASPECT = 1.6; // typical length-to-width ratio of a single-family footprint
const OVERHANG_FT = 1.5;

export function slopeFactor(pitchRise: number): number {
  return Math.sqrt(1 + (pitchRise / 12) ** 2);
}

/** Plan dimensions of the roof including overhangs, from a footprint in square feet. */
export function roofPlan(footprintSqFt: number): { length: number; width: number } {
  const width = Math.sqrt(footprintSqFt / ASPECT);
  return { length: width * ASPECT + 2 * OVERHANG_FT, width: width + 2 * OVERHANG_FT };
}

type Linear = Pick<RoofMeasurement, "eavesFt" | "rakesFt" | "ridgesFt" | "hipsFt" | "valleysFt" | "wallFlashingFt">;

/** Simple geometry for a gable or hip roof over a rectangle; a cut-up roof adds dormers and valleys. */
export function estimateLinear(footprintSqFt: number, pitchRise: number, shape: RoofShape): Linear {
  const { length: L, width: W } = roofPlan(footprintSqFt);
  const half = W / 2;
  const rise = half * (pitchRise / 12);
  if (shape === "gable") {
    const slopeLen = half * slopeFactor(pitchRise);
    return r({ eavesFt: 2 * L, rakesFt: 4 * slopeLen, ridgesFt: L, hipsFt: 0, valleysFt: 0, wallFlashingFt: 0 });
  }
  const hipLen = Math.sqrt(half * half * 2 + rise * rise);
  const hip = { eavesFt: 2 * (L + W), rakesFt: 0, ridgesFt: Math.max(0, L - W), hipsFt: 4 * hipLen, valleysFt: 0, wallFlashingFt: 0 };
  if (shape === "hip") return r(hip);
  return r({
    eavesFt: hip.eavesFt * 1.15,
    rakesFt: hip.eavesFt * 0.15,
    ridgesFt: hip.ridgesFt * 1.2 + 12,
    hipsFt: hip.hipsFt * 1.3,
    valleysFt: hip.eavesFt * 0.25,
    wallFlashingFt: hip.eavesFt * 0.1,
  });
}

function r(x: Linear): Linear {
  const out = {} as Linear;
  for (const [k, v] of Object.entries(x)) (out as Record<string, number>)[k] = Math.round(v);
  return out;
}

/** Splits the instant area when the homeowner says part of the roof is steeper than the main slope. */
export function facetsFromInstant(areaSqFt: number, pitch: number, steep: Answers["steepSections"]): Facet[] {
  const share = steep === "some" ? 0.25 : steep === "most" ? 0.6 : 0;
  if (share === 0) return [{ areaSqFt: Math.round(areaSqFt), pitchRise: pitch }];
  const steepPitch = pitch < 7 ? 9 : 12;
  return [
    { areaSqFt: Math.round(areaSqFt * (1 - share)), pitchRise: pitch },
    { areaSqFt: Math.round(areaSqFt * share), pitchRise: steepPitch },
  ];
}

export function instantMeasurement(result: InstantResult, property: PropertyRecord, answers: Answers): RoofMeasurement {
  return {
    source: "instant",
    facets: facetsFromInstant(result.roofAreaSqFt, result.predominantPitchRise, answers.steepSections),
    ...estimateLinear(property.footprintSqFt, result.predominantPitchRise, answers.roofShape),
    stories: answers.stories ?? property.stories,
  };
}

const GUESS_PITCH: Record<Answers["pitchGuess"], number> = { low: 4, medium: 6, steep: 9 };

/** No instant data (new construction, no imagery): footprint and the homeowner's pitch answer. */
export function estimatedMeasurement(property: PropertyRecord, answers: Answers): RoofMeasurement {
  const pitch = GUESS_PITCH[answers.pitchGuess];
  const { length, width } = roofPlan(property.footprintSqFt);
  const area = length * width * slopeFactor(pitch) * (answers.roofShape === "cut_up" ? 1.08 : 1);
  return {
    source: "estimate",
    facets: facetsFromInstant(area, pitch, answers.steepSections),
    ...estimateLinear(property.footprintSqFt, pitch, answers.roofShape),
    stories: answers.stories ?? property.stories,
  };
}

export function verifiedMeasurement(report: ReportResult): RoofMeasurement {
  return { source: "verified", ...report };
}

/** True when the verified price is within the tolerance of the signed price, either way. */
export function withinTolerance(signedCents: number, verifiedCents: number, toleranceBps: number): boolean {
  return Math.abs(verifiedCents - signedCents) * 10_000 <= signedCents * toleranceBps;
}
