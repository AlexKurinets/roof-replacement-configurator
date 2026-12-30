import {
  type Component,
  type ComponentKind,
  type Market,
  type PriceBookDoc,
  type Product,
  PricingError,
  type Selections,
  type SystemRules,
  type Warranty,
} from "./types.js";

export interface ResolvedSelections {
  system: SystemRules;
  product: Product;
  colorCode: string;
  warranty: Warranty;
  /** One component per required kind, then the optional accessories, in a stable order. */
  components: Component[];
  /** Plain-language notes on anything the rules changed, shown next to the price. */
  adjustments: string[];
}

export function findMarket(book: PriceBookDoc, marketCode: string): Market {
  const market = book.markets.find((m) => m.code === marketCode);
  if (!market || !market.active) throw new PricingError("market_unavailable", `No active market ${marketCode}`);
  return market;
}

export function marketForZip(book: PriceBookDoc, zip: string): Market | null {
  return book.markets.find((m) => m.active && m.zips.includes(zip)) ?? null;
}

/** Products a homeowner in this market may pick for a system. */
export function availableProducts(book: PriceBookDoc, marketCode: string, system: string): Product[] {
  return book.products.filter(
    (p) => p.active && p.system === system && (p.markets.length === 0 || p.markets.includes(marketCode)),
  );
}

function defaultFor(book: PriceBookDoc, system: string, kind: ComponentKind, manufacturer: string | null): Component | undefined {
  const pool = book.components.filter((c) => c.active && c.system === system && c.kind === kind && !c.optional);
  if (manufacturer) {
    return pool.find((c) => c.manufacturer === manufacturer && c.isDefault) ?? pool.find((c) => c.manufacturer === manufacturer);
  }
  return pool.find((c) => c.manufacturer === null && c.isDefault);
}

/**
 * Checks a homeowner's picks against the price book and fills in everything they don't pick.
 * A warranty tier that requires the manufacturer's own components swaps those in, and says so.
 */
export function resolveSelections(book: PriceBookDoc, marketCode: string, sel: Selections): ResolvedSelections {
  const system = book.systems.find((s) => s.code === sel.system);
  if (!system) throw new PricingError("unknown_system", `Unknown roofing system ${sel.system}`);

  const product = availableProducts(book, marketCode, sel.system).find((p) => p.code === sel.productCode);
  if (!product) throw new PricingError("product_unavailable", `${sel.productCode} is not sold in this market`);
  if (!product.colors.some((c) => c.code === sel.colorCode)) {
    throw new PricingError("color_unavailable", `${sel.colorCode} is not offered for ${product.name}`);
  }

  const warranty = book.warranties.find((w) => w.code === sel.warrantyCode && w.active);
  if (!warranty || warranty.manufacturer !== product.manufacturer) {
    throw new PricingError("warranty_unavailable", `${sel.warrantyCode} does not apply to ${product.name}`);
  }
  const brandKinds = new Set(warranty.requiresBrandKinds);
  const brandName = book.manufacturers.find((m) => m.code === product.manufacturer)?.name ?? product.manufacturer;

  const adjustments: string[] = [];
  const components: Component[] = [];

  for (const kind of system.requiredKinds) {
    let chosen: Component | undefined;
    if (kind === "underlayment") {
      chosen = book.components.find(
        (c) => c.code === sel.underlaymentCode && c.active && c.kind === "underlayment" && c.system === sel.system,
      );
      if (!chosen) throw new PricingError("underlayment_unavailable", `${sel.underlaymentCode} is not available`);
    }
    if (brandKinds.has(kind)) {
      if (!chosen || chosen.manufacturer !== product.manufacturer) {
        const branded = defaultFor(book, sel.system, kind, product.manufacturer);
        if (!branded) {
          throw new PricingError("warranty_unavailable", `${warranty.name} needs a ${brandName} ${kind} that isn't in the price book`);
        }
        if (chosen) adjustments.push(`${chosen.name} changed to ${branded.name}, which the ${warranty.name} requires`);
        else adjustments.push(`${branded.name} included, as the ${warranty.name} requires`);
        chosen = branded;
      }
    }
    // A generic default if there is one, otherwise the roofing product's own manufacturer's.
    chosen ??= defaultFor(book, sel.system, kind, null) ?? defaultFor(book, sel.system, kind, product.manufacturer);
    if (!chosen) throw new PricingError("price_book_incomplete", `No default ${kind} for ${sel.system}`);
    components.push(chosen);
  }

  const seen = new Set<string>();
  for (const code of [...sel.accessories].sort()) {
    if (seen.has(code)) continue;
    seen.add(code);
    const acc = book.components.find((c) => c.code === code && c.active && c.optional && c.system === sel.system);
    if (!acc) throw new PricingError("accessory_unavailable", `${code} is not an accessory for ${sel.system}`);
    components.push(acc);
  }

  return { system, product, colorCode: sel.colorCode, warranty, components, adjustments };
}
