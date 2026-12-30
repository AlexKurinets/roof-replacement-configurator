import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/pool.js";
import { seedPriceBook } from "../src/pricing/seedBook.js";
import {
  applyEdit,
  diff,
  editDraft,
  getDraft,
  getPublished,
  getVersion,
  PriceBookError,
  publishDraft,
  validate,
} from "../src/services/priceBooks.js";
import { freshDb } from "./helpers.js";

const issuesOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as PriceBookError).issues.map((i) => i.message);
  }
  return [];
};

describe("price book validation", () => {
  it("accepts the seed price book", () => {
    expect(() => validate(seedPriceBook())).not.toThrow();
  });

  it("rejects negative costs, a ZIP in two markets, an unknown manufacturer and a missing default", () => {
    const neg = applyEdit(seedPriceBook(), { op: "set", path: ["products", "kestrel_heritage", "unitCostCents"], value: -100 }).doc;
    expect(issuesOf(() => validate(neg)).length).toBeGreaterThan(0);

    const zip = applyEdit(seedPriceBook(), { op: "set", path: ["markets", "gulf", "zips"], value: ["00030", "00012"] }).doc;
    expect(issuesOf(() => validate(zip))).toContain("ZIP 00012 is already in market north");

    const maker = applyEdit(seedPriceBook(), { op: "set", path: ["products", "kestrel_heritage", "manufacturer"], value: "nobody" }).doc;
    expect(issuesOf(() => validate(maker))).toContain("unknown manufacturer nobody");

    // Without the generic starter, each shingle maker's own starter becomes the default...
    const noGeneric = applyEdit(seedPriceBook(), { op: "set", path: ["components", "starter_generic", "active"], value: false }).doc;
    expect(issuesOf(() => validate(noGeneric))).toEqual([]);
    // ...so a maker with neither leaves its products without one.
    const noStarter = applyEdit(noGeneric, { op: "set", path: ["components", "starter_wrenfield", "active"], value: false }).doc;
    expect(issuesOf(() => validate(noStarter))).toEqual(["shingle needs an active default starter for wrenfield products"]);
  });

  it("addresses array items by code and refuses paths that don't exist", () => {
    const { doc, path, oldValue } = applyEdit(seedPriceBook(), { op: "set", path: ["markets", "north", "labor", "tearOffPerLayerPerSquareCents"], value: 4000 });
    expect(path).toBe("markets/north/labor/tearOffPerLayerPerSquareCents");
    expect(oldValue).toBe(3500);
    expect(doc.markets[0].labor.tearOffPerLayerPerSquareCents).toBe(4000);
    expect(() => applyEdit(seedPriceBook(), { op: "set", path: ["products", "nope", "unitCostCents"], value: 1 })).toThrow(PriceBookError);
    expect(() => applyEdit(seedPriceBook(), { op: "set", path: ["markets", "north", "made_up_field"], value: 1 })).toThrow(/no field/);
  });

  it("diffs by code, so reordering a list isn't a change", () => {
    const a = seedPriceBook();
    const b = structuredClone(a);
    b.products.reverse();
    expect(diff(a, b)).toEqual([]);
    b.products[0].unitCostCents += 100;
    expect(diff(a, b).map((c) => c.path)).toEqual([`/products/${b.products[0].code}/unitCostCents`]);
  });
});

describe("draft and published versions", () => {
  let db: Db;
  beforeAll(async () => {
    db = await freshDb();
  });
  afterAll(async () => {
    await db.end();
  });

  it("seeds two published versions, the second adding the third metro", async () => {
    const latest = await getPublished(db);
    expect(latest.version).toBe(2);
    expect(latest.doc.markets.map((m) => m.code)).toEqual(["north", "gulf", "west"]);
    expect((await getVersion(db, 1)).markets.map((m) => m.code)).toEqual(["north", "gulf"]);
  });

  it("edits the draft, logs each edit, and publishes a new version without touching the old ones", async () => {
    await editDraft(db, "estimator@example.com", { op: "set", path: ["products", "kestrel_heritage", "unitCostCents"], value: 4100 });
    await editDraft(db, "estimator@example.com", { op: "set", path: ["systems", "shingle", "marginBps"], value: 3700 });
    const d = await getDraft(db);
    expect(d.baseVersion).toBe(2);
    expect(diff(await getVersion(db, 2), d.doc).map((c) => c.path).sort()).toEqual(["/products/kestrel_heritage/unitCostCents", "/systems/shingle/marginBps"]);
    const v = await publishDraft(db, "estimator@example.com", "Shingle cost increase");
    expect(v).toBe(3);
    expect((await getVersion(db, 2)).products.find((p) => p.code === "kestrel_heritage")!.unitCostCents).toBe(3800);
    expect((await getVersion(db, 3)).products.find((p) => p.code === "kestrel_heritage")!.unitCostCents).toBe(4100);
    const edits = await db.query("select actor, path, old_value, new_value from price_book_edits order by id");
    expect(edits.rows[0]).toMatchObject({ actor: "estimator@example.com", path: "products/kestrel_heritage/unitCostCents", old_value: 3800, new_value: 4100 });
  });

  it("refuses an invalid edit and leaves the draft as it was", async () => {
    await expect(editDraft(db, "x", { op: "set", path: ["markets", "north", "depositBps"], value: 9000 })).rejects.toMatchObject({ status: 422 });
    expect((await getDraft(db)).doc.markets[0].depositBps).toBe(1000);
  });

  it("refuses to publish without a note, or from a draft older than the latest version", async () => {
    await expect(publishDraft(db, "x", " ")).rejects.toMatchObject({ status: 400 });
    await db.query("update price_book_draft set base_version = 2");
    await expect(publishDraft(db, "x", "stale")).rejects.toMatchObject({ status: 409 });
  });
});
