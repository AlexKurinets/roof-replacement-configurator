// The synthetic world behind the vendor stand-ins: every address has one "true" roof, generated
// deterministically from the address text. The full report returns that roof; the instant data
// returns its area with the kind of error an aerial estimate has (worse on cut-up roofs and under trees).
import { createHash } from "node:crypto";
import { estimateLinear, type InstantResult, type PropertyRecord, type ReportResult, roofPlan, slopeFactor } from "../measurement/instant.js";
import type { Facet, RoofShape } from "../pricing/types.js";

export interface TrueRoof {
  property: PropertyRecord;
  shape: RoofShape;
  mainPitch: number;
  treeCover: boolean;
  /** Built after the imagery was flown, so the instant source has nothing for it. */
  newConstruction: boolean;
  report: ReportResult;
}

export function rng(seed: string): () => number {
  let a = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(next: () => number): number {
  const u = Math.max(next(), 1e-12);
  const v = next();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function addressKey(street: string, zip: string): string {
  return `${street.trim().toLowerCase().replace(/\s+/g, " ")}|${zip.trim()}`;
}

const PITCHES: [number, number][] = [[4, 0.1], [5, 0.2], [6, 0.25], [7, 0.2], [8, 0.15], [9, 0.06], [10, 0.04]];

function pick(next: () => number): number {
  let x = next();
  for (const [p, w] of PITCHES) {
    if (x < w) return p;
    x -= w;
  }
  return 6;
}

export function trueRoof(key: string): TrueRoof {
  const next = rng(`roof:${key}`);
  const footprintSqFt = Math.round(1300 + next() * 2100);
  const stories = next() < 0.25 ? 2 : 1;
  const s = next();
  const shape: RoofShape = s < 0.3 ? "gable" : s < 0.75 ? "hip" : "cut_up";
  const mainPitch = pick(next);
  const treeCover = next() < 0.15;
  const newConstruction = next() < 0.04;
  const yearBuilt = newConstruction ? 2026 : 1965 + Math.floor(next() * 55);

  const { length, width } = roofPlan(footprintSqFt);
  const mainArea = length * width * slopeFactor(mainPitch);
  const linear = estimateLinear(footprintSqFt, mainPitch, shape);
  // The real roof never matches the textbook shape exactly.
  const jitter = (v: number) => Math.round(v * (0.9 + next() * 0.2));
  const facets: Facet[] = [];
  if (shape === "gable") {
    facets.push({ areaSqFt: Math.round(mainArea / 2), pitchRise: mainPitch }, { areaSqFt: Math.round(mainArea / 2), pitchRise: mainPitch });
  } else {
    const base = shape === "cut_up" ? mainArea * 0.9 : mainArea;
    for (const share of [0.32, 0.32, 0.18, 0.18]) facets.push({ areaSqFt: Math.round(base * share), pitchRise: mainPitch });
    if (shape === "cut_up") {
      // Steep front gables over the main roof.
      const gables = 2 + Math.floor(next() * 2);
      const gableArea = (mainArea * 0.2) / gables;
      for (let i = 0; i < gables; i++) facets.push({ areaSqFt: Math.round(gableArea), pitchRise: 12 });
    }
  }
  const report: ReportResult = {
    facets,
    eavesFt: jitter(linear.eavesFt),
    rakesFt: jitter(linear.rakesFt),
    ridgesFt: jitter(linear.ridgesFt),
    hipsFt: jitter(linear.hipsFt),
    valleysFt: jitter(linear.valleysFt),
    wallFlashingFt: jitter(linear.wallFlashingFt),
    stories,
  };
  return { property: { footprintSqFt, stories, yearBuilt }, shape, mainPitch, treeCover, newConstruction, report };
}

/** What the instant source would return for this roof, or null when it has no imagery for it. */
export function instantFor(roof: TrueRoof, key: string): InstantResult | null {
  if (roof.newConstruction) return null;
  const next = rng(`instant:${key}`);
  const trueArea = roof.report.facets.reduce((s, f) => s + f.areaSqFt, 0);
  let sd = roof.shape === "gable" ? 0.022 : roof.shape === "hip" ? 0.026 : 0.048;
  if (roof.treeCover) sd += 0.03;
  // Aerial area misses part of small steep gables tucked into a cut-up roof.
  const bias = roof.shape === "cut_up" ? -0.02 : 0;
  const area = Math.round(trueArea * (1 + bias + sd * normal(next)));
  return { roofAreaSqFt: area, squares: Math.round(area) / 100, predominantPitchRise: roof.mainPitch };
}
