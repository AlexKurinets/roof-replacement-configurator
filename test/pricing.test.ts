import { describe, expect, it } from "vitest";
import { complexityTier, depositFor, priceConfiguration, roofSquares, withMargin } from "../src/pricing/engine.js";
import { canonicalJson } from "../src/pricing/hash.js";
import { resolveSelections } from "../src/pricing/rules.js";
import { seedPriceBook, THIRD_MARKET } from "../src/pricing/seedBook.js";
import { type Answers, PricingError, type RoofMeasurement, type Selections } from "../src/pricing/types.js";

const book = seedPriceBook();

const hipRoof: RoofMeasurement = {
  source: "verified",
  facets: [
    { areaSqFt: 900, pitchRise: 6 },
    { areaSqFt: 900, pitchRise: 6 },
    { areaSqFt: 500, pitchRise: 6 },
    { areaSqFt: 500, pitchRise: 6 },
  ],
  eavesFt: 210,
  rakesFt: 0,
  ridgesFt: 30,
  hipsFt: 80,
  valleysFt: 0,
  wallFlashingFt: 0,
  stories: 1,
};

const answers: Answers = {
  layersToRemove: 1,
  softSpots: "none",
  pipeBoots: 3,
  skylights: 0,
  chimneys: 0,
  roofShape: "hip",
  steepSections: "none",
  pitchGuess: "medium",
};

const shingle: Selections = {
  system: "shingle",
  productCode: "kestrel_heritage",
  colorCode: "weathered_slate",
  underlaymentCode: "und_synthetic",
  accessories: [],
  warrantyCode: "kestrel_standard",
};

const price = (over: Partial<{ m: RoofMeasurement; a: Answers; s: Selections; market: string }> = {}) =>
  priceConfiguration({ version: 1, book, marketCode: over.market ?? "north", measurement: over.m ?? hipRoof, answers: over.a ?? answers, selections: over.s ?? shingle });

const line = (q: ReturnType<typeof price>, code: string) => q.lines.find((l) => l.code === code);

describe("bill of materials", () => {
  it("counts shingles in whole bundles from squares plus the complexity waste", () => {
    const q = price();
    expect(q.roof.squares).toBe(28);
    // 80 ft of hips over 28 squares is under 3 ft a square: the simple tier, 10% waste.
    expect(q.roof.wasteBps).toBe(1000);
    expect(q.roof.squaresWithWaste).toBe(30.8);
    expect(line(q, "kestrel_heritage")!.qty).toBe(93); // ceil(30.8 x 3)
  });

  it("counts each component from its own basis and coverage", () => {
    const q = price();
    expect(line(q, "und_synthetic")!.qty).toBe(4); // 28 sq x 1.10 / 10 per roll
    expect(line(q, "starter_generic")!.qty).toBe(3); // 210 ft x 1.05 / 105
    expect(line(q, "ridge_generic")!.qty).toBe(5); // 110 ft x 1.05 / 25
    expect(line(q, "drip_edge")!.qty).toBe(23); // 210 x 1.05 / 10
    expect(line(q, "nails_shingle")!.qty).toBe(6); // 28 / 5
    expect(line(q, "pipe_boot")!.qty).toBe(3);
    expect(line(q, "ice_water_valleys")).toBeUndefined(); // no valleys, no line
    expect(line(q, "step_flashing")).toBeUndefined();
  });

  it("raises waste with hips and valleys per square", () => {
    expect(complexityTier(28, 80, 0)).toBe(0);
    expect(complexityTier(28, 80, 60)).toBe(1); // 5 ft a square
    expect(complexityTier(28, 120, 80)).toBe(2); // over 7 ft a square
    expect(price({ m: { ...hipRoof, valleysFt: 60 } }).roof.wasteBps).toBe(1400);
    expect(price({ m: { ...hipRoof, hipsFt: 120, valleysFt: 80 } }).roof.wasteBps).toBe(1800);
  });

  it("uses the metal system's own waste tiers and components", () => {
    const q = price({ s: { system: "metal", productCode: "tamsin_standing_seam", colorCode: "charcoal", underlaymentCode: "und_hightemp_metal", accessories: [], warrantyCode: "tamsin_finish" } });
    expect(q.roof.wasteBps).toBe(800);
    expect(line(q, "tamsin_standing_seam")!.qty).toBe(31); // ceil(28 x 1.08)
    expect(line(q, "clips_generic")!.qty).toBe(28);
    expect(line(q, "eave_trim")!.qty).toBe(23);
    expect(q.totalCents).toBeGreaterThan(price().totalCents * 1.8);
  });
});

describe("labor", () => {
  it("adds steep-slope labor only on the facets in each pitch band", () => {
    const m: RoofMeasurement = { ...hipRoof, facets: [{ areaSqFt: 2000, pitchRise: 6 }, { areaSqFt: 500, pitchRise: 8 }, { areaSqFt: 300, pitchRise: 12 }] };
    const q = price({ m });
    expect(line(q, "labor_steep")!.qty).toBe(5);
    expect(line(q, "labor_steep")!.costCents).toBe(5 * 2000);
    expect(line(q, "labor_very_steep")!.qty).toBe(3);
    expect(line(q, "labor_very_steep")!.costCents).toBe(3 * 4000);
  });

  it("adds a story adder for two- and three-story homes, and the answer overrides the record", () => {
    expect(line(price(), "labor_stories")).toBeUndefined();
    expect(line(price({ m: { ...hipRoof, stories: 2 } }), "labor_stories")!.costCents).toBe(28 * 1000);
    expect(line(price({ a: { ...answers, stories: 3 } }), "labor_stories")!.costCents).toBe(28 * 2500);
  });

  it("prices tear-off and disposal per layer and decking from the soft-spot answer", () => {
    const two = price({ a: { ...answers, layersToRemove: 2, softSpots: "some" } });
    expect(line(two, "tear_off")!.costCents).toBe(28 * 2 * 3500);
    expect(line(two, "disposal")!.costCents).toBe(28 * 2 * 1200);
    expect(line(two, "decking")!.qty).toBe(3); // ceil(28 / 10)
    expect(two.decking.includedSheets).toBe(3);
    expect(two.decking.perSheetCents).toBe(withMargin(7000, 3800));
  });
});

describe("price", () => {
  it("applies the margin per line and passes the permit through at cost", () => {
    const q = price();
    for (const l of q.lines.filter((x) => x.code !== "permit")) expect(l.priceCents).toBe(withMargin(l.costCents, 3800));
    expect(line(q, "permit")!.priceCents).toBe(35000);
    expect(q.totalCents).toBe(q.lines.reduce((s, l) => s + l.priceCents, 0));
    expect(q.groups.reduce((s, g) => s + g.priceCents, 0)).toBe(q.totalCents);
  });

  it("pins a golden quote so any change that moves a price fails here first", () => {
    const q = price();
    expect(q.totalCents).toBe(GOLDEN_TOTAL);
    expect(q.depositCents).toBe(GOLDEN_DEPOSIT);
  });

  it("pins golden quotes for a metal roof and a steep two-story roof in another market", () => {
    const metal = price({ s: { system: "metal", productCode: "tamsin_standing_seam", colorCode: "charcoal", underlaymentCode: "und_hightemp_metal", accessories: [], warrantyCode: "tamsin_weathertight" } });
    expect(metal.totalCents).toBe(GOLDEN_METAL);
    const steep: RoofMeasurement = { ...hipRoof, facets: [{ areaSqFt: 1800, pitchRise: 8 }, { areaSqFt: 600, pitchRise: 12 }], valleysFt: 60, wallFlashingFt: 24, stories: 2 };
    const gulf = price({ m: steep, market: "gulf", a: { ...answers, layersToRemove: 2, softSpots: "some", chimneys: 1 }, s: { ...shingle, productCode: "wrenfield_impact", colorCode: "pewter", warrantyCode: "wrenfield_premier" } });
    expect(gulf.totalCents).toBe(GOLDEN_STEEP_GULF);
  });

  it("charges the market minimum on a small roof", () => {
    const tiny: RoofMeasurement = { ...hipRoof, facets: [{ areaSqFt: 300, pitchRise: 5 }], eavesFt: 60, hipsFt: 0, ridgesFt: 20 };
    const q = price({ m: tiny });
    expect(q.totalCents).toBe(650000);
    expect(line(q, "minimum_job")!.priceCents).toBeGreaterThan(0);
  });

  it("rounds the deposit to $10, with a minimum and never over the total", () => {
    expect(depositFor(1_634_567, 1000, 50_000)).toBe(163_000);
    expect(depositFor(1_635_000, 1000, 50_000)).toBe(164_000);
    expect(depositFor(300_000, 1000, 50_000)).toBe(50_000);
    expect(depositFor(40_000, 1000, 50_000)).toBe(40_000);
  });

  it("flags facets flatter than the system allows instead of pricing them silently", () => {
    const q = price({ m: { ...hipRoof, facets: [...hipRoof.facets, { areaSqFt: 150, pitchRise: 1 }] } });
    expect(q.needsReview).toHaveLength(1);
    expect(q.needsReview[0]).toContain("150 sq ft");
    const metal = price({
      m: { ...hipRoof, facets: [...hipRoof.facets, { areaSqFt: 150, pitchRise: 1.5 }] },
      s: { system: "metal", productCode: "tamsin_standing_seam", colorCode: "charcoal", underlaymentCode: "und_hightemp_metal", accessories: [], warrantyCode: "tamsin_finish" },
    });
    expect(metal.needsReview).toHaveLength(0);
  });

  it("prices each market from its own labor, tax, permit and freight", () => {
    const gulf = price({ market: "gulf" });
    expect(gulf.totalCents).toBeGreaterThan(price().totalCents);
    expect(line(gulf, "permit")!.priceCents).toBe(42500);
  });
});

describe("hash", () => {
  it("is the same for the same inputs and changes with any selection", () => {
    expect(price().hash).toBe(price().hash);
    expect(price({ s: { ...shingle, colorCode: "driftwood" } }).hash).not.toBe(price().hash);
    expect(price({ a: { ...answers, pipeBoots: 4 } }).hash).not.toBe(price().hash);
  });

  it("serializes keys in a fixed order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 0 }] } })).toBe('{"a":{"c":[3,{"e":0,"f":1}],"d":2},"b":1}');
  });
});

describe("selection rules", () => {
  it("swaps in the manufacturer's components for a system warranty and says why", () => {
    const r = resolveSelections(book, "north", { ...shingle, warrantyCode: "kestrel_matched" });
    const codes = r.components.map((c) => c.code);
    expect(codes).toContain("und_kestrel");
    expect(codes).toContain("starter_kestrel");
    expect(codes).toContain("ridge_kestrel");
    expect(codes).toContain("ice_water_valleys");
    expect(r.adjustments).toHaveLength(3);
    expect(r.adjustments[0]).toMatch(/Synthetic underlayment changed to Kestrel DeckGuard underlayment, which the Kestrel Matched System warranty requires/);
  });

  it("adds the valley membrane for the premier tier", () => {
    const r = resolveSelections(book, "north", { ...shingle, warrantyCode: "kestrel_premier" });
    expect(r.components.map((c) => c.code)).toContain("ice_water_kestrel");
  });

  it("keeps a branded underlayment the homeowner already picked without a note", () => {
    const r = resolveSelections(book, "north", { ...shingle, underlaymentCode: "und_kestrel", warrantyCode: "kestrel_matched" });
    expect(r.adjustments.some((a) => a.includes("underlayment"))).toBe(false);
  });

  it("refuses products outside the market, colors a product doesn't have and other makers' warranties", () => {
    const err = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (e as PricingError).code;
      }
      return null;
    };
    expect(err(() => resolveSelections(book, "gulf", { ...shingle, productCode: "kestrel_summit", colorCode: "stonehaven_gray" }))).toBe("product_unavailable");
    expect(err(() => resolveSelections(book, "north", { ...shingle, colorCode: "barn_red" }))).toBe("color_unavailable");
    expect(err(() => resolveSelections(book, "north", { ...shingle, warrantyCode: "wrenfield_standard" }))).toBe("warranty_unavailable");
    expect(err(() => resolveSelections(book, "north", { ...shingle, accessories: ["ridge_vent_metal"] }))).toBe("accessory_unavailable");
    expect(err(() => price({ market: "west" }))).toBe("market_unavailable");
  });

  it("falls back to the product maker's own default when a generic component is retired", () => {
    const b = structuredClone(book);
    b.components.find((c) => c.code === "starter_generic")!.active = false;
    const r = resolveSelections(b, "north", { ...shingle, productCode: "wrenfield_classic", colorCode: "pewter", warrantyCode: "wrenfield_standard" });
    expect(r.components.map((c) => c.code)).toContain("starter_wrenfield");
    expect(r.components.map((c) => c.code)).not.toContain("starter_kestrel");
  });

  it("prices optional accessories once each, whatever order they arrive in", () => {
    const a = price({ s: { ...shingle, accessories: ["ridge_vent", "ice_water_eaves", "ridge_vent"] } });
    const b = price({ s: { ...shingle, accessories: ["ice_water_eaves", "ridge_vent"] } });
    expect(a.totalCents).toBe(b.totalCents);
    expect(line(a, "ridge_vent")!.qty).toBe(8); // 30 ft / 4
  });

  it("prices the third metro once it is in the book", () => {
    const withWest = { ...book, markets: [...book.markets, THIRD_MARKET] };
    const q = priceConfiguration({ version: 2, book: withWest, marketCode: "west", measurement: hipRoof, answers, selections: shingle });
    expect(q.marketCode).toBe("west");
    expect(roofSquares(hipRoof)).toBe(28);
  });
});

// Pinned from the seed price book; change these only when a pricing change is intended.
const GOLDEN_TOTAL = 1_566_293;
const GOLDEN_DEPOSIT = 157_000;
const GOLDEN_METAL = 3_811_077;
const GOLDEN_STEEP_GULF = 2_197_586;
