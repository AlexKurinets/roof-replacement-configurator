import { canonicalJson, sha256Hex } from "./hash.js";
import { findMarket, resolveSelections } from "./rules.js";
import type {
  Answers,
  Basis,
  LineGroup,
  PriceBookDoc,
  Quote,
  QuoteLine,
  RoofMeasurement,
  Selections,
} from "./types.js";

export interface PriceInput {
  version: number;
  book: PriceBookDoc;
  marketCode: string;
  measurement: RoofMeasurement;
  answers: Answers;
  selections: Selections;
}

const GROUP_ORDER: LineGroup[] = [
  "Roofing system",
  "Underlayment and accessories",
  "Warranty",
  "Labor",
  "Tear-off, decking and disposal",
  "Permit and taxes",
  "Adjustments",
];

/** Complexity is linear feet of hips and valleys per square: more cuts, more waste. */
export function complexityTier(squares: number, hipsFt: number, valleysFt: number): 0 | 1 | 2 {
  if (squares <= 0) return 0;
  const ratio = (hipsFt + valleysFt) / squares;
  if (ratio < 3) return 0;
  if (ratio < 6) return 1;
  return 2;
}

export function roofSquares(m: RoofMeasurement): number {
  return round2(m.facets.reduce((s, f) => s + f.areaSqFt, 0) / 100);
}

export function predominantPitch(m: RoofMeasurement): number {
  let best = m.facets[0];
  for (const f of m.facets) if (f.areaSqFt > best.areaSqFt) best = f;
  return best ? best.pitchRise : 0;
}

export function deckingSheets(squares: number, softSpots: Answers["softSpots"]): number {
  if (softSpots === "some") return Math.ceil(squares / 10);
  if (softSpots === "many") return Math.ceil(squares / 4);
  return 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Sell price for a cost at a gross margin: price = cost / (1 - margin). */
export function withMargin(costCents: number, marginBps: number): number {
  return Math.round((costCents * 10_000) / (10_000 - marginBps));
}

/** Deposit rounded to the nearest $10, never under the market's minimum or over the total. */
export function depositFor(totalCents: number, depositBps: number, minCents: number): number {
  const raw = Math.round((totalCents * depositBps) / 10_000 / 1000) * 1000;
  return Math.min(totalCents, Math.max(minCents, raw));
}

export function priceConfiguration(input: PriceInput): Quote {
  const { book, measurement: m, answers, selections } = input;
  const market = findMarket(book, input.marketCode);
  const resolved = resolveSelections(book, market.code, selections);
  const { system, product, warranty } = resolved;

  const squares = roofSquares(m);
  const tier = complexityTier(squares, m.hipsFt, m.valleysFt);
  const wasteBps = system.wasteTiersBps[tier];
  const squaresWithWaste = round2(squares * (1 + wasteBps / 10_000));
  const stories = answers.stories ?? m.stories;
  const freight = 1 + market.materialFreightBps / 10_000;

  const lines: QuoteLine[] = [];
  const marginExempt = new Set<string>();
  const add = (line: Omit<QuoteLine, "priceCents">) => {
    if (line.qty > 0 && line.costCents > 0) lines.push({ ...line, priceCents: 0 });
  };

  // Roofing product: shingles in whole bundles, metal panels in whole squares.
  const productUnits = Math.ceil(squaresWithWaste * product.unitsPerSquare);
  const color = product.colors.find((c) => c.code === resolved.colorCode)!;
  add({
    group: "Roofing system",
    code: product.code,
    description: `${product.name}, ${color.name}`,
    qty: productUnits,
    unit: product.unit === "bundle" ? "bundles" : "squares",
    costCents: Math.round(productUnits * product.unitCostCents * freight),
  });

  const basis: Record<Basis, number> = {
    roof_sq: squares,
    eaves_rakes_lf: m.eavesFt + m.rakesFt,
    ridges_hips_lf: m.ridgesFt + m.hipsFt,
    eaves_lf: m.eavesFt,
    rakes_lf: m.rakesFt,
    ridges_lf: m.ridgesFt,
    valleys_lf: m.valleysFt,
    wall_lf: m.wallFlashingFt,
    pipe_boots: answers.pipeBoots,
    per_job: 1,
  };
  for (const c of resolved.components) {
    const amount = basis[c.basis];
    if (amount <= 0) continue;
    const qty = Math.ceil((amount * (1 + c.wasteBps / 10_000)) / c.coveragePerUnit - 1e-9);
    add({
      group: "Underlayment and accessories",
      code: c.code,
      description: c.name,
      qty,
      unit: c.unitLabel,
      costCents: Math.round(qty * c.unitCostCents * freight),
    });
  }

  const materialsCost = lines.reduce((s, l) => s + l.costCents, 0);

  add({
    group: "Warranty",
    code: warranty.code,
    description: `${warranty.name} (${warranty.materialYears}-year materials, ${warranty.workmanshipYears}-year workmanship)`,
    qty: 1,
    unit: "registration",
    costCents: Math.round(squares * warranty.perSquareCents) + warranty.registrationFeeCents,
  });

  // Labor, with adders for steep facets and taller homes.
  const labor = market.labor;
  add({
    group: "Labor",
    code: "labor_install",
    description: `${system.name} installation`,
    qty: squares,
    unit: "squares",
    costCents: Math.round(squares * labor.installPerSquareCents[system.code]),
  });
  const steepSq = round2(m.facets.filter((f) => f.pitchRise >= 7 && f.pitchRise < 10).reduce((s, f) => s + f.areaSqFt, 0) / 100);
  const verySteepSq = round2(m.facets.filter((f) => f.pitchRise >= 10).reduce((s, f) => s + f.areaSqFt, 0) / 100);
  add({
    group: "Labor",
    code: "labor_steep",
    description: "Steep-slope labor (7/12 to 9/12)",
    qty: steepSq,
    unit: "squares",
    costCents: Math.round(steepSq * labor.steepAdderPerSquareCents.steep),
  });
  add({
    group: "Labor",
    code: "labor_very_steep",
    description: "Steep-slope labor (10/12 and steeper)",
    qty: verySteepSq,
    unit: "squares",
    costCents: Math.round(verySteepSq * labor.steepAdderPerSquareCents.verySteep),
  });
  const storyRate = stories >= 3 ? labor.storyAdderPerSquareCents.threePlus : stories === 2 ? labor.storyAdderPerSquareCents.two : 0;
  add({
    group: "Labor",
    code: "labor_stories",
    description: `${stories >= 3 ? "Three-story" : "Two-story"} access`,
    qty: squares,
    unit: "squares",
    costCents: Math.round(squares * storyRate),
  });
  add({
    group: "Labor",
    code: "labor_flashing",
    description: "Wall and step flashing",
    qty: m.wallFlashingFt,
    unit: "ft",
    costCents: Math.round(m.wallFlashingFt * labor.flashingPerLfCents),
  });
  add({
    group: "Labor",
    code: "labor_skylights",
    description: "Skylight reflashing",
    qty: answers.skylights,
    unit: "each",
    costCents: answers.skylights * labor.skylightEachCents,
  });
  add({
    group: "Labor",
    code: "labor_chimneys",
    description: "Chimney flashing",
    qty: answers.chimneys,
    unit: "each",
    costCents: answers.chimneys * labor.chimneyEachCents,
  });

  const layers = Math.max(1, Math.min(3, Math.round(answers.layersToRemove)));
  add({
    group: "Tear-off, decking and disposal",
    code: "tear_off",
    description: `Tear-off, ${layers} layer${layers > 1 ? "s" : ""}`,
    qty: round2(squares * layers),
    unit: "square-layers",
    costCents: Math.round(squares * layers * labor.tearOffPerLayerPerSquareCents),
  });
  add({
    group: "Tear-off, decking and disposal",
    code: "disposal",
    description: "Haul-off and disposal",
    qty: round2(squares * layers),
    unit: "square-layers",
    costCents: Math.round(squares * layers * market.disposalPerSquarePerLayerCents),
  });
  const sheets = deckingSheets(squares, answers.softSpots);
  add({
    group: "Tear-off, decking and disposal",
    code: "decking",
    description: "Decking replacement allowance",
    qty: sheets,
    unit: "sheets",
    costCents: sheets * labor.deckingPerSheetCents,
  });

  add({
    group: "Permit and taxes",
    code: "materials_tax",
    description: "Tax on materials",
    qty: 1,
    unit: "job",
    costCents: Math.round((materialsCost * market.materialsTaxBps) / 10_000),
  });
  add({
    group: "Permit and taxes",
    code: "permit",
    description: "Building permit and inspection",
    qty: 1,
    unit: "job",
    costCents: market.permitFeeCents,
  });
  marginExempt.add("permit");

  for (const line of lines) {
    line.priceCents = marginExempt.has(line.code) ? line.costCents : withMargin(line.costCents, system.marginBps);
  }

  let total = lines.reduce((s, l) => s + l.priceCents, 0);
  if (total < market.minimumJobCents) {
    lines.push({
      group: "Adjustments",
      code: "minimum_job",
      description: "Minimum job charge",
      qty: 1,
      unit: "job",
      costCents: 0,
      priceCents: market.minimumJobCents - total,
    });
    total = market.minimumJobCents;
  }

  const needsReview: string[] = [];
  const flat = m.facets.filter((f) => f.pitchRise < system.minPitchRise);
  if (flat.length > 0) {
    const area = Math.round(flat.reduce((s, f) => s + f.areaSqFt, 0));
    needsReview.push(`${area} sq ft of roof is flatter than ${system.minPitchRise}/12, so an estimator confirms the price before checkout`);
  }

  const groups = GROUP_ORDER.map((group) => ({
    group,
    priceCents: lines.filter((l) => l.group === group).reduce((s, l) => s + l.priceCents, 0),
  })).filter((g) => g.priceCents > 0);

  const depositCents = depositFor(total, market.depositBps, market.depositMinCents);
  const decking = { includedSheets: sheets, perSheetCents: withMargin(labor.deckingPerSheetCents, system.marginBps) };

  const quoteBody = {
    priceBookVersion: input.version,
    marketCode: market.code,
    system: system.code,
    roof: {
      squares,
      squaresWithWaste,
      wasteBps,
      complexity: (["simple", "moderate", "complex"] as const)[tier],
      predominantPitch: predominantPitch(m),
      stories,
    },
    lines,
    groups,
    adjustments: resolved.adjustments,
    needsReview,
    decking,
    totalCents: total,
    depositCents,
  };
  const hash = sha256Hex(canonicalJson({ ...quoteBody, measurement: m, answers, selections }));
  return { ...quoteBody, hash };
}
