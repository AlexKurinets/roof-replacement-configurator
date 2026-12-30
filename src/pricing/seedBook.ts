// The synthetic price book the seed publishes. Every manufacturer, product, colour,
// market and figure here is made up; costs are in the range a Texas roofer would see.
import type { Component, Market, PriceBookDoc, Product, Warranty } from "./types.js";

const c = (dollars: number) => Math.round(dollars * 100);

const shingleColors = (names: [string, string][]) => names.map(([name, hex]) => ({ code: slug(name), name, hex }));

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

const products: Product[] = [
  {
    code: "kestrel_heritage",
    manufacturer: "kestrel",
    system: "shingle",
    name: "Kestrel Heritage architectural shingle",
    unit: "bundle",
    unitsPerSquare: 3,
    unitCostCents: c(38),
    colors: shingleColors([
      ["Weathered Slate", "#5d6266"],
      ["Driftwood", "#8a7b69"],
      ["Charcoal Ember", "#3a3735"],
      ["Harbor Blue", "#4b5a6b"],
      ["Desert Tan", "#a48f72"],
      ["Hickory Brown", "#5e4636"],
    ]),
    markets: [],
    active: true,
  },
  {
    code: "kestrel_summit",
    manufacturer: "kestrel",
    system: "shingle",
    name: "Kestrel Summit designer shingle",
    unit: "bundle",
    unitsPerSquare: 3,
    unitCostCents: c(62),
    colors: shingleColors([
      ["Stonehaven Gray", "#6b6c6a"],
      ["Autumn Cedar", "#7a5a43"],
      ["Midnight Onyx", "#2b2b2d"],
      ["Coastal Fog", "#9a9c98"],
    ]),
    markets: ["north"],
    active: true,
  },
  {
    code: "wrenfield_classic",
    manufacturer: "wrenfield",
    system: "shingle",
    name: "Wrenfield Classic architectural shingle",
    unit: "bundle",
    unitsPerSquare: 3,
    unitCostCents: c(36),
    colors: shingleColors([
      ["Pewter", "#6f7173"],
      ["Barkwood", "#6a5443"],
      ["Onyx Black", "#2f2f30"],
      ["Sandstone", "#b09a7c"],
      ["Slate Blue", "#56637a"],
    ]),
    markets: [],
    active: true,
  },
  {
    code: "wrenfield_impact",
    manufacturer: "wrenfield",
    system: "shingle",
    name: "Wrenfield Impact Class 4 shingle",
    unit: "bundle",
    unitsPerSquare: 3,
    unitCostCents: c(47),
    colors: shingleColors([
      ["Pewter", "#6f7173"],
      ["Barkwood", "#6a5443"],
      ["Onyx Black", "#2f2f30"],
      ["Weathered Wood", "#7d6e5e"],
      ["Granite Gray", "#5f6366"],
    ]),
    markets: [],
    active: true,
  },
  {
    code: "tamsin_standing_seam",
    manufacturer: "tamsin",
    system: "metal",
    name: "Tamsin 24-gauge standing seam",
    unit: "square",
    unitsPerSquare: 1,
    unitCostCents: c(360),
    colors: shingleColors([
      ["Galvalume", "#b8bcbf"],
      ["Charcoal", "#3d4043"],
      ["Matte Black", "#232323"],
      ["Forest Green", "#2f4a3a"],
      ["Barn Red", "#7a2e26"],
      ["Bronze", "#5a4433"],
    ]),
    markets: [],
    active: true,
  },
  {
    code: "tamsin_ribbed",
    manufacturer: "tamsin",
    system: "metal",
    name: "Tamsin 26-gauge ribbed panel",
    unit: "square",
    unitsPerSquare: 1,
    unitCostCents: c(230),
    colors: shingleColors([
      ["Galvalume", "#b8bcbf"],
      ["Charcoal", "#3d4043"],
      ["Desert Sand", "#c2ad8b"],
      ["Barn Red", "#7a2e26"],
    ]),
    markets: ["north"],
    active: true,
  },
];

type C = Omit<Component, "active" | "optional" | "isDefault"> & Partial<Pick<Component, "optional" | "isDefault">>;
const comp = (x: C): Component => ({ active: true, optional: false, isDefault: false, ...x });

const components: Component[] = [
  // Shingle system, generic defaults.
  comp({ code: "und_synthetic", kind: "underlayment", manufacturer: null, system: "shingle", name: "Synthetic underlayment", unitLabel: "rolls", unitCostCents: c(95), basis: "roof_sq", coveragePerUnit: 10, wasteBps: 1000, isDefault: true }),
  comp({ code: "und_synthetic_plus", kind: "underlayment", manufacturer: null, system: "shingle", name: "High-temperature synthetic underlayment", unitLabel: "rolls", unitCostCents: c(135), basis: "roof_sq", coveragePerUnit: 10, wasteBps: 1000 }),
  comp({ code: "starter_generic", kind: "starter", manufacturer: null, system: "shingle", name: "Starter strip", unitLabel: "bundles", unitCostCents: c(52), basis: "eaves_rakes_lf", coveragePerUnit: 105, wasteBps: 500, isDefault: true }),
  comp({ code: "ridge_generic", kind: "ridge_cap", manufacturer: null, system: "shingle", name: "Hip and ridge cap", unitLabel: "bundles", unitCostCents: c(66), basis: "ridges_hips_lf", coveragePerUnit: 25, wasteBps: 500, isDefault: true }),
  comp({ code: "drip_edge", kind: "drip_edge", manufacturer: null, system: "shingle", name: "Drip edge", unitLabel: "10-ft pieces", unitCostCents: c(9), basis: "eaves_rakes_lf", coveragePerUnit: 10, wasteBps: 500, isDefault: true }),
  comp({ code: "ice_water_valleys", kind: "ice_water", manufacturer: null, system: "shingle", name: "Ice and water membrane in valleys", unitLabel: "rolls", unitCostCents: c(110), basis: "valleys_lf", coveragePerUnit: 66, wasteBps: 0, isDefault: true }),
  comp({ code: "nails_shingle", kind: "fasteners", manufacturer: null, system: "shingle", name: "Coil nails and sealant", unitLabel: "boxes", unitCostCents: c(48), basis: "roof_sq", coveragePerUnit: 5, wasteBps: 0, isDefault: true }),
  comp({ code: "pipe_boot", kind: "pipe_boot", manufacturer: null, system: "shingle", name: "Pipe boots", unitLabel: "each", unitCostCents: c(18), basis: "pipe_boots", coveragePerUnit: 1, wasteBps: 0, isDefault: true }),
  comp({ code: "step_flashing", kind: "flashing", manufacturer: null, system: "shingle", name: "Step and apron flashing", unitLabel: "10-ft bundles", unitCostCents: c(28), basis: "wall_lf", coveragePerUnit: 10, wasteBps: 1000, isDefault: true }),
  // Shingle system, manufacturer-matched components for the system warranties.
  comp({ code: "und_kestrel", kind: "underlayment", manufacturer: "kestrel", system: "shingle", name: "Kestrel DeckGuard underlayment", unitLabel: "rolls", unitCostCents: c(128), basis: "roof_sq", coveragePerUnit: 10, wasteBps: 1000, isDefault: true }),
  comp({ code: "starter_kestrel", kind: "starter", manufacturer: "kestrel", system: "shingle", name: "Kestrel starter strip", unitLabel: "bundles", unitCostCents: c(58), basis: "eaves_rakes_lf", coveragePerUnit: 105, wasteBps: 500, isDefault: true }),
  comp({ code: "ridge_kestrel", kind: "ridge_cap", manufacturer: "kestrel", system: "shingle", name: "Kestrel hip and ridge cap", unitLabel: "bundles", unitCostCents: c(78), basis: "ridges_hips_lf", coveragePerUnit: 25, wasteBps: 500, isDefault: true }),
  comp({ code: "ice_water_kestrel", kind: "ice_water", manufacturer: "kestrel", system: "shingle", name: "Kestrel ice and water membrane", unitLabel: "rolls", unitCostCents: c(128), basis: "valleys_lf", coveragePerUnit: 66, wasteBps: 0, isDefault: true }),
  comp({ code: "und_wrenfield", kind: "underlayment", manufacturer: "wrenfield", system: "shingle", name: "Wrenfield RoofShield underlayment", unitLabel: "rolls", unitCostCents: c(122), basis: "roof_sq", coveragePerUnit: 10, wasteBps: 1000, isDefault: true }),
  comp({ code: "starter_wrenfield", kind: "starter", manufacturer: "wrenfield", system: "shingle", name: "Wrenfield starter strip", unitLabel: "bundles", unitCostCents: c(56), basis: "eaves_rakes_lf", coveragePerUnit: 105, wasteBps: 500, isDefault: true }),
  comp({ code: "ridge_wrenfield", kind: "ridge_cap", manufacturer: "wrenfield", system: "shingle", name: "Wrenfield hip and ridge cap", unitLabel: "bundles", unitCostCents: c(74), basis: "ridges_hips_lf", coveragePerUnit: 25, wasteBps: 500, isDefault: true }),
  comp({ code: "ice_water_wrenfield", kind: "ice_water", manufacturer: "wrenfield", system: "shingle", name: "Wrenfield ice and water membrane", unitLabel: "rolls", unitCostCents: c(124), basis: "valleys_lf", coveragePerUnit: 66, wasteBps: 0, isDefault: true }),
  // Shingle accessories the homeowner can add.
  comp({ code: "ridge_vent", kind: "ridge_vent", manufacturer: null, system: "shingle", name: "Shingle-over ridge vent", unitLabel: "4-ft pieces", unitCostCents: c(14), basis: "ridges_lf", coveragePerUnit: 4, wasteBps: 0, optional: true }),
  comp({ code: "ice_water_eaves", kind: "ice_water_eaves", manufacturer: null, system: "shingle", name: "Ice and water membrane along the eaves", unitLabel: "rolls", unitCostCents: c(110), basis: "eaves_lf", coveragePerUnit: 66, wasteBps: 0, optional: true }),
  // Metal system.
  comp({ code: "und_hightemp_metal", kind: "underlayment", manufacturer: null, system: "metal", name: "High-temperature underlayment", unitLabel: "rolls", unitCostCents: c(165), basis: "roof_sq", coveragePerUnit: 10, wasteBps: 1000, isDefault: true }),
  comp({ code: "und_tamsin", kind: "underlayment", manufacturer: "tamsin", system: "metal", name: "Tamsin SlipSheet underlayment", unitLabel: "rolls", unitCostCents: c(190), basis: "roof_sq", coveragePerUnit: 10, wasteBps: 1000, isDefault: true }),
  comp({ code: "eave_trim", kind: "eave_trim", manufacturer: "tamsin", system: "metal", name: "Eave trim", unitLabel: "10-ft pieces", unitCostCents: c(24), basis: "eaves_lf", coveragePerUnit: 10, wasteBps: 500, isDefault: true }),
  comp({ code: "rake_trim", kind: "rake_trim", manufacturer: "tamsin", system: "metal", name: "Rake trim", unitLabel: "10-ft pieces", unitCostCents: c(26), basis: "rakes_lf", coveragePerUnit: 10, wasteBps: 500, isDefault: true }),
  comp({ code: "ridge_metal", kind: "ridge_cap", manufacturer: "tamsin", system: "metal", name: "Ridge and hip cap", unitLabel: "10-ft pieces", unitCostCents: c(32), basis: "ridges_hips_lf", coveragePerUnit: 10, wasteBps: 500, isDefault: true }),
  comp({ code: "valley_metal", kind: "valley", manufacturer: "tamsin", system: "metal", name: "Valley pan", unitLabel: "10-ft pieces", unitCostCents: c(38), basis: "valleys_lf", coveragePerUnit: 10, wasteBps: 500, isDefault: true }),
  comp({ code: "clips_generic", kind: "clips", manufacturer: null, system: "metal", name: "Panel clips and fasteners", unitLabel: "squares", unitCostCents: c(50), basis: "roof_sq", coveragePerUnit: 1, wasteBps: 0, isDefault: true }),
  comp({ code: "clips_tamsin", kind: "clips", manufacturer: "tamsin", system: "metal", name: "Tamsin floating clips and fasteners", unitLabel: "squares", unitCostCents: c(58), basis: "roof_sq", coveragePerUnit: 1, wasteBps: 0, isDefault: true }),
  comp({ code: "closures_metal", kind: "closures", manufacturer: null, system: "metal", name: "Foam closures", unitLabel: "3-ft strips", unitCostCents: c(4), basis: "ridges_hips_lf", coveragePerUnit: 3, wasteBps: 500, isDefault: true }),
  comp({ code: "pipe_boot_metal", kind: "pipe_boot", manufacturer: null, system: "metal", name: "Metal-roof pipe boots", unitLabel: "each", unitCostCents: c(34), basis: "pipe_boots", coveragePerUnit: 1, wasteBps: 0, isDefault: true }),
  comp({ code: "flashing_metal", kind: "flashing", manufacturer: null, system: "metal", name: "Sidewall and endwall flashing", unitLabel: "10-ft pieces", unitCostCents: c(45), basis: "wall_lf", coveragePerUnit: 10, wasteBps: 1000, isDefault: true }),
  comp({ code: "ridge_vent_metal", kind: "ridge_vent", manufacturer: null, system: "metal", name: "Vented metal ridge", unitLabel: "10-ft pieces", unitCostCents: c(22), basis: "ridges_lf", coveragePerUnit: 10, wasteBps: 0, optional: true }),
];

const warranty = (w: Omit<Warranty, "active">): Warranty => ({ active: true, ...w });
const warranties: Warranty[] = [
  warranty({ code: "kestrel_standard", manufacturer: "kestrel", name: "Kestrel Standard Limited warranty", materialYears: 30, workmanshipYears: 2, requiresBrandKinds: [], perSquareCents: 0, registrationFeeCents: 0 }),
  warranty({ code: "kestrel_matched", manufacturer: "kestrel", name: "Kestrel Matched System warranty", materialYears: 50, workmanshipYears: 10, requiresBrandKinds: ["underlayment", "starter", "ridge_cap"], perSquareCents: c(6), registrationFeeCents: c(150) }),
  warranty({ code: "kestrel_premier", manufacturer: "kestrel", name: "Kestrel Premier System warranty", materialYears: 50, workmanshipYears: 25, requiresBrandKinds: ["underlayment", "starter", "ridge_cap", "ice_water"], perSquareCents: c(14), registrationFeeCents: c(350) }),
  warranty({ code: "wrenfield_standard", manufacturer: "wrenfield", name: "Wrenfield Standard Limited warranty", materialYears: 30, workmanshipYears: 2, requiresBrandKinds: [], perSquareCents: 0, registrationFeeCents: 0 }),
  warranty({ code: "wrenfield_matched", manufacturer: "wrenfield", name: "Wrenfield Matched System warranty", materialYears: 50, workmanshipYears: 10, requiresBrandKinds: ["underlayment", "starter", "ridge_cap"], perSquareCents: c(6), registrationFeeCents: c(150) }),
  warranty({ code: "wrenfield_premier", manufacturer: "wrenfield", name: "Wrenfield Premier System warranty", materialYears: 50, workmanshipYears: 25, requiresBrandKinds: ["underlayment", "starter", "ridge_cap", "ice_water"], perSquareCents: c(14), registrationFeeCents: c(350) }),
  warranty({ code: "tamsin_finish", manufacturer: "tamsin", name: "Tamsin Paint Finish warranty", materialYears: 30, workmanshipYears: 2, requiresBrandKinds: [], perSquareCents: 0, registrationFeeCents: 0 }),
  warranty({ code: "tamsin_weathertight", manufacturer: "tamsin", name: "Tamsin Weathertight warranty", materialYears: 40, workmanshipYears: 10, requiresBrandKinds: ["underlayment", "clips"], perSquareCents: c(12), registrationFeeCents: c(300) }),
];

const labor = (installShingle: number, installMetal: number, tear: number) => ({
  installPerSquareCents: { shingle: c(installShingle), metal: c(installMetal) },
  tearOffPerLayerPerSquareCents: c(tear),
  steepAdderPerSquareCents: { steep: c(20), verySteep: c(40) },
  storyAdderPerSquareCents: { two: c(10), threePlus: c(25) },
  deckingPerSheetCents: c(70),
  flashingPerLfCents: c(8),
  skylightEachCents: c(250),
  chimneyEachCents: c(300),
});

const zips = (prefix: string, from: number, to: number) => {
  const out: string[] = [];
  for (let i = from; i <= to; i++) out.push(prefix + String(i).padStart(2, "0"));
  return out;
};

export const SEED_MARKETS: Market[] = [
  {
    code: "north",
    name: "Calloway Springs metro",
    state: "TX",
    zips: zips("000", 10, 29),
    active: true,
    materialFreightBps: 300,
    materialsTaxBps: 825,
    permitFeeCents: c(350),
    disposalPerSquarePerLayerCents: c(12),
    minimumJobCents: c(6500),
    depositBps: 1000,
    depositMinCents: c(500),
    labor: labor(95, 220, 35),
  },
  {
    code: "gulf",
    name: "Ashby Crossing metro",
    state: "TX",
    zips: zips("000", 30, 49),
    active: true,
    materialFreightBps: 450,
    materialsTaxBps: 825,
    permitFeeCents: c(425),
    disposalPerSquarePerLayerCents: c(14),
    minimumJobCents: c(7000),
    depositBps: 1000,
    depositMinCents: c(500),
    labor: labor(100, 235, 38),
  },
];

/** The third metro, added through the admin in a later price-book version. */
export const THIRD_MARKET: Market = {
  code: "west",
  name: "Verdance metro",
  state: "TX",
  zips: zips("000", 50, 69),
  active: true,
  materialFreightBps: 600,
  materialsTaxBps: 825,
  permitFeeCents: c(300),
  disposalPerSquarePerLayerCents: c(11),
  minimumJobCents: c(6500),
  depositBps: 1000,
  depositMinCents: c(500),
  labor: labor(90, 210, 33),
};

export function seedPriceBook(): PriceBookDoc {
  return structuredClone({
    currency: "USD",
    quoteHoldDays: 30,
    verifyToleranceBps: 500,
    systems: [
      {
        code: "shingle",
        name: "Asphalt shingle",
        marginBps: 3800,
        minPitchRise: 2,
        requiredKinds: ["underlayment", "starter", "ridge_cap", "drip_edge", "ice_water", "fasteners", "pipe_boot", "flashing"],
        wasteTiersBps: [1000, 1400, 1800],
      },
      {
        code: "metal",
        name: "Metal",
        marginBps: 3500,
        minPitchRise: 1,
        requiredKinds: ["underlayment", "eave_trim", "rake_trim", "ridge_cap", "valley", "clips", "closures", "pipe_boot", "flashing"],
        wasteTiersBps: [800, 1100, 1500],
      },
    ],
    manufacturers: [
      { code: "kestrel", name: "Kestrel Bay Shingle Co." },
      { code: "wrenfield", name: "Wrenfield Roofing Products" },
      { code: "tamsin", name: "Tamsin Metal Panels" },
    ],
    products,
    components,
    warranties,
    markets: SEED_MARKETS,
  }) as PriceBookDoc;
}
