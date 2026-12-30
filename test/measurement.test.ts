import { describe, expect, it } from "vitest";
import {
  estimatedMeasurement,
  estimateLinear,
  facetsFromInstant,
  instantMeasurement,
  slopeFactor,
  withinTolerance,
} from "../src/measurement/instant.js";
import type { Answers } from "../src/pricing/types.js";
import { addressKey, instantFor, trueRoof } from "../src/sandbox/roofWorld.js";
import { HISTORY_JOBS, historyAddresses } from "../src/seed/seed.js";

const answers: Answers = { layersToRemove: 1, softSpots: "none", pipeBoots: 2, skylights: 0, chimneys: 0, roofShape: "hip", steepSections: "none", pitchGuess: "medium" };

describe("linear estimates for the instant price", () => {
  it("gives a gable rakes and no hips, a hip roof hips and no rakes, a cut-up roof valleys", () => {
    const g = estimateLinear(2000, 6, "gable");
    const h = estimateLinear(2000, 6, "hip");
    const c = estimateLinear(2000, 6, "cut_up");
    expect(g.rakesFt).toBeGreaterThan(0);
    expect(g.hipsFt).toBe(0);
    expect(h.hipsFt).toBeGreaterThan(0);
    expect(h.rakesFt).toBe(0);
    expect(h.eavesFt).toBeGreaterThan(g.eavesFt);
    expect(c.valleysFt).toBeGreaterThan(0);
    expect(c.wallFlashingFt).toBeGreaterThan(0);
  });

  it("splits off steep sections the instant data can't see", () => {
    expect(facetsFromInstant(2800, 6, "none")).toEqual([{ areaSqFt: 2800, pitchRise: 6 }]);
    expect(facetsFromInstant(2800, 6, "some")).toEqual([{ areaSqFt: 2100, pitchRise: 6 }, { areaSqFt: 700, pitchRise: 9 }]);
    expect(facetsFromInstant(2800, 8, "most")[1]).toEqual({ areaSqFt: 1680, pitchRise: 12 });
  });

  it("builds the instant measurement from the result, the property record and the answers", () => {
    const m = instantMeasurement({ roofAreaSqFt: 2650, squares: 26.5, predominantPitchRise: 7 }, { footprintSqFt: 2100, stories: 2, yearBuilt: 1998 }, answers);
    expect(m.source).toBe("instant");
    expect(m.facets[0]).toEqual({ areaSqFt: 2650, pitchRise: 7 });
    expect(m.stories).toBe(2);
    expect(instantMeasurement({ roofAreaSqFt: 2650, squares: 26.5, predominantPitchRise: 7 }, { footprintSqFt: 2100, stories: 2, yearBuilt: 1998 }, { ...answers, stories: 1 }).stories).toBe(1);
  });

  it("estimates area from the footprint and the pitch answer when there is no instant data", () => {
    const m = estimatedMeasurement({ footprintSqFt: 2000, stories: 1, yearBuilt: 2026 }, { ...answers, pitchGuess: "steep" });
    expect(m.source).toBe("estimate");
    expect(m.facets[0].pitchRise).toBe(9);
    expect(m.facets[0].areaSqFt).toBeGreaterThan(2000 * slopeFactor(9));
  });
});

describe("verified-measurement tolerance", () => {
  it("keeps the signed price at exactly 5% either way and not beyond", () => {
    expect(withinTolerance(1_000_000, 1_050_000, 500)).toBe(true);
    expect(withinTolerance(1_000_000, 950_000, 500)).toBe(true);
    expect(withinTolerance(1_000_000, 1_050_001, 500)).toBe(false);
    expect(withinTolerance(1_000_000, 949_999, 500)).toBe(false);
  });
});

describe("synthetic roof world", () => {
  it("is deterministic per address", () => {
    const k = addressKey("41 Larkspur Bend", "00012");
    expect(trueRoof(k)).toEqual(trueRoof(k));
    expect(instantFor(trueRoof(k), k)).toEqual(instantFor(trueRoof(k), k));
    expect(addressKey("  41  larkspur bend ", "00012")).toBe(k);
  });

  it("puts instant squares within 5% of the report on 85% of the past jobs, missing mostly cut-up and tree-covered roofs", () => {
    const rows = historyAddresses().map((a) => {
      const key = addressKey(a.street, a.zip);
      const roof = trueRoof(key);
      const inst = instantFor(roof, key)!;
      const t = roof.report.facets.reduce((s, f) => s + f.areaSqFt, 0);
      return { err: Math.abs(inst.roofAreaSqFt - t) / t, hard: roof.shape === "cut_up" || roof.treeCover };
    });
    expect(rows).toHaveLength(HISTORY_JOBS);
    const within = rows.filter((r) => r.err <= 0.05).length;
    expect(within).toBe(340);
    const misses = rows.filter((r) => r.err > 0.05);
    expect(misses.filter((r) => r.hard).length / misses.length).toBeGreaterThan(0.7);
  });
});
