// Shapes shared by the pricing engine, the API and the admin screens.
// Money is always integer cents; rates are basis points (1% = 100 bps).

export type SystemCode = "shingle" | "metal";

export interface Facet {
  /** Sloped (true) roof area of the facet in square feet. */
  areaSqFt: number;
  /** Pitch as rise in inches per 12 inches of run. */
  pitchRise: number;
}

export interface RoofMeasurement {
  source: "instant" | "verified" | "estimate";
  facets: Facet[];
  eavesFt: number;
  rakesFt: number;
  ridgesFt: number;
  hipsFt: number;
  valleysFt: number;
  /** Roof-to-wall intersections that need step or apron flashing. */
  wallFlashingFt: number;
  stories: number;
}

export type RoofShape = "gable" | "hip" | "cut_up";

export interface Answers {
  layersToRemove: number; // 1-3
  softSpots: "none" | "some" | "many";
  pipeBoots: number;
  skylights: number;
  chimneys: number;
  /** Used to estimate eaves, rakes, ridges, hips and valleys until the full report arrives. */
  roofShape: RoofShape;
  /** Sections steeper than the main roof, which the instant data can't see. */
  steepSections: "none" | "some" | "most";
  /** Only used when no instant measurement exists for the address. */
  pitchGuess: "low" | "medium" | "steep";
  /** Optional override when the homeowner corrects the property record. */
  stories?: number;
}

export interface Selections {
  system: SystemCode;
  productCode: string;
  colorCode: string;
  underlaymentCode: string;
  /** Optional components the homeowner ticked (ridge vent, ice and water at eaves, ...). */
  accessories: string[];
  warrantyCode: string;
}

/** What a component's quantity is computed from. */
export type Basis =
  | "roof_sq" // squares including the system's waste factor
  | "eaves_rakes_lf"
  | "ridges_hips_lf"
  | "eaves_lf"
  | "rakes_lf"
  | "ridges_lf"
  | "valleys_lf"
  | "wall_lf"
  | "pipe_boots"
  | "per_job";

export interface Color {
  code: string;
  name: string;
  hex: string;
}

export interface Product {
  code: string;
  manufacturer: string;
  system: SystemCode;
  name: string;
  /** "bundle" for shingles (3 per square), "square" for metal panels. */
  unit: "bundle" | "square";
  unitsPerSquare: number;
  unitCostCents: number;
  colors: Color[];
  /** Market codes where the product is sold; empty means every market. */
  markets: string[];
  active: boolean;
}

export type ComponentKind =
  | "underlayment"
  | "starter"
  | "ridge_cap"
  | "drip_edge"
  | "ice_water"
  | "fasteners"
  | "pipe_boot"
  | "flashing"
  | "eave_trim"
  | "rake_trim"
  | "valley"
  | "clips"
  | "closures"
  | "ridge_vent"
  | "ice_water_eaves"
  | "skylight_kit"
  | "chimney_cricket";

export interface Component {
  code: string;
  kind: ComponentKind;
  /** null for generic components that carry no manufacturer's name. */
  manufacturer: string | null;
  system: SystemCode;
  name: string;
  unitLabel: string;
  unitCostCents: number;
  basis: Basis;
  /** How much of the basis one unit covers (10 squares a roll, 10 ft a piece, ...). */
  coveragePerUnit: number;
  /** Extra allowance for laps and cuts, in bps. */
  wasteBps: number;
  /** true for the default of a required kind; false for optional accessories. */
  isDefault: boolean;
  optional: boolean;
  active: boolean;
}

export interface Warranty {
  code: string;
  manufacturer: string;
  name: string;
  materialYears: number;
  workmanshipYears: number;
  /** Component kinds that must come from the same manufacturer as the roofing product. */
  requiresBrandKinds: ComponentKind[];
  perSquareCents: number;
  registrationFeeCents: number;
  active: boolean;
}

export interface SystemRules {
  code: SystemCode;
  name: string;
  marginBps: number;
  /** Facets flatter than this need an estimator's review before checkout. */
  minPitchRise: number;
  requiredKinds: ComponentKind[];
  /** Waste by complexity tier: [simple, moderate, complex] in bps. */
  wasteTiersBps: [number, number, number];
}

export interface MarketLabor {
  installPerSquareCents: Record<SystemCode, number>;
  tearOffPerLayerPerSquareCents: number;
  /** Adders per square for facets at 7-9/12 and at 10/12 or steeper. */
  steepAdderPerSquareCents: { steep: number; verySteep: number };
  /** Adders per square for two-story and three-plus-story homes. */
  storyAdderPerSquareCents: { two: number; threePlus: number };
  deckingPerSheetCents: number;
  flashingPerLfCents: number;
  skylightEachCents: number;
  chimneyEachCents: number;
}

export interface Market {
  code: string;
  name: string;
  state: string;
  zips: string[];
  active: boolean;
  materialFreightBps: number;
  materialsTaxBps: number;
  permitFeeCents: number;
  disposalPerSquarePerLayerCents: number;
  minimumJobCents: number;
  depositBps: number;
  depositMinCents: number;
  labor: MarketLabor;
}

export interface PriceBookDoc {
  currency: "USD";
  quoteHoldDays: number;
  /** Price movement after the verified measurement that the signed price absorbs, in bps. */
  verifyToleranceBps: number;
  systems: SystemRules[];
  manufacturers: { code: string; name: string }[];
  products: Product[];
  components: Component[];
  warranties: Warranty[];
  markets: Market[];
}

export type LineGroup =
  | "Roofing system"
  | "Underlayment and accessories"
  | "Warranty"
  | "Labor"
  | "Tear-off, decking and disposal"
  | "Permit and taxes"
  | "Adjustments";

export interface QuoteLine {
  group: LineGroup;
  code: string;
  description: string;
  qty: number;
  unit: string;
  costCents: number;
  priceCents: number;
}

export interface Quote {
  priceBookVersion: number;
  marketCode: string;
  system: SystemCode;
  roof: {
    squares: number;
    squaresWithWaste: number;
    wasteBps: number;
    complexity: "simple" | "moderate" | "complex";
    predominantPitch: number;
    stories: number;
  };
  lines: QuoteLine[];
  groups: { group: LineGroup; priceCents: number }[];
  adjustments: string[];
  needsReview: string[];
  decking: { includedSheets: number; perSheetCents: number };
  totalCents: number;
  depositCents: number;
  hash: string;
}

export class PricingError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
