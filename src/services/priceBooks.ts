// The price book: one draft the admin screens edit, and numbered published versions that never change.
// Every quote, saved configuration and contract stores the version it was priced on.
import { z } from "zod";
import { type Db, inTx, maybeOne, one, type Queryable } from "../db/pool.js";
import type { PriceBookDoc } from "../pricing/types.js";

const cents = z.number().int().min(0).max(10_000_000_00);
const bps = (max: number) => z.number().int().min(0).max(max);
const code = z.string().regex(/^[a-z0-9_]{2,40}$/, "codes are lowercase letters, digits and underscores");
const systemCode = z.enum(["shingle", "metal"]);
const kinds = z.enum([
  "underlayment", "starter", "ridge_cap", "drip_edge", "ice_water", "fasteners", "pipe_boot", "flashing",
  "eave_trim", "rake_trim", "valley", "clips", "closures", "ridge_vent", "ice_water_eaves", "skylight_kit", "chimney_cricket",
]);

const productSchema = z.object({
  code,
  manufacturer: code,
  system: systemCode,
  name: z.string().min(2).max(120),
  unit: z.enum(["bundle", "square"]),
  unitsPerSquare: z.number().positive().max(10),
  unitCostCents: cents,
  colors: z.array(z.object({ code, name: z.string().min(1).max(60), hex: z.string().regex(/^#[0-9a-f]{6}$/i) })).min(1),
  markets: z.array(code),
  active: z.boolean(),
});

const componentSchema = z.object({
  code,
  kind: kinds,
  manufacturer: code.nullable(),
  system: systemCode,
  name: z.string().min(2).max(120),
  unitLabel: z.string().min(1).max(30),
  unitCostCents: cents,
  basis: z.enum(["roof_sq", "eaves_rakes_lf", "ridges_hips_lf", "eaves_lf", "rakes_lf", "ridges_lf", "valleys_lf", "wall_lf", "pipe_boots", "per_job"]),
  coveragePerUnit: z.number().positive().max(1000),
  wasteBps: bps(5000),
  isDefault: z.boolean(),
  optional: z.boolean(),
  active: z.boolean(),
});

const warrantySchema = z.object({
  code,
  manufacturer: code,
  name: z.string().min(2).max(120),
  materialYears: z.number().int().min(1).max(100),
  workmanshipYears: z.number().int().min(0).max(100),
  requiresBrandKinds: z.array(kinds),
  perSquareCents: cents,
  registrationFeeCents: cents,
  active: z.boolean(),
});

const marketSchema = z.object({
  code,
  name: z.string().min(2).max(80),
  state: z.string().regex(/^[A-Z]{2}$/),
  zips: z.array(z.string().regex(/^\d{5}$/)),
  active: z.boolean(),
  materialFreightBps: bps(5000),
  materialsTaxBps: bps(2000),
  permitFeeCents: cents,
  disposalPerSquarePerLayerCents: cents,
  minimumJobCents: cents,
  depositBps: bps(5000),
  depositMinCents: cents,
  labor: z.object({
    installPerSquareCents: z.object({ shingle: cents, metal: cents }),
    tearOffPerLayerPerSquareCents: cents,
    steepAdderPerSquareCents: z.object({ steep: cents, verySteep: cents }),
    storyAdderPerSquareCents: z.object({ two: cents, threePlus: cents }),
    deckingPerSheetCents: cents,
    flashingPerLfCents: cents,
    skylightEachCents: cents,
    chimneyEachCents: cents,
  }),
});

const systemSchema = z.object({
  code: systemCode,
  name: z.string().min(2).max(60),
  marginBps: bps(8000),
  minPitchRise: z.number().min(0).max(12),
  requiredKinds: z.array(kinds).min(1),
  wasteTiersBps: z.tuple([bps(5000), bps(5000), bps(5000)]),
});

export const priceBookSchema = z
  .object({
    currency: z.literal("USD"),
    quoteHoldDays: z.number().int().min(1).max(120),
    verifyToleranceBps: bps(2000),
    systems: z.array(systemSchema).min(1),
    manufacturers: z.array(z.object({ code, name: z.string().min(2).max(80) })),
    products: z.array(productSchema),
    components: z.array(componentSchema),
    warranties: z.array(warrantySchema),
    markets: z.array(marketSchema),
  })
  .superRefine((doc, ctx) => {
    const issue = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
    for (const key of ["systems", "manufacturers", "products", "components", "warranties", "markets"] as const) {
      const seen = new Set<string>();
      (doc[key] as { code: string }[]).forEach((item, i) => {
        if (seen.has(item.code)) issue(`duplicate code ${item.code}`, [key, i, "code"]);
        seen.add(item.code);
      });
    }
    const makers = new Set(doc.manufacturers.map((m) => m.code));
    const markets = new Set(doc.markets.map((m) => m.code));
    doc.products.forEach((p, i) => {
      if (!makers.has(p.manufacturer)) issue(`unknown manufacturer ${p.manufacturer}`, ["products", i, "manufacturer"]);
      for (const m of p.markets) if (!markets.has(m)) issue(`unknown market ${m}`, ["products", i, "markets"]);
    });
    doc.warranties.forEach((w, i) => {
      if (!makers.has(w.manufacturer)) issue(`unknown manufacturer ${w.manufacturer}`, ["warranties", i, "manufacturer"]);
    });
    const zipOwner = new Map<string, string>();
    doc.markets.forEach((m, i) => {
      if (!m.active) return;
      for (const zip of m.zips) {
        const other = zipOwner.get(zip);
        if (other) issue(`ZIP ${zip} is already in market ${other}`, ["markets", i, "zips"]);
        zipOwner.set(zip, m.code);
      }
    });
    for (const s of doc.systems) {
      const makersInSystem = new Set(doc.products.filter((p) => p.active && p.system === s.code).map((p) => p.manufacturer));
      for (const kind of s.requiredKinds) {
        if (kind === "underlayment") continue;
        const defaults = doc.components.filter((c) => c.active && c.system === s.code && c.kind === kind && !c.optional && c.isDefault);
        if (defaults.some((c) => c.manufacturer === null)) continue;
        for (const maker of makersInSystem) {
          if (!defaults.some((c) => c.manufacturer === maker)) issue(`${s.code} needs an active default ${kind} for ${maker} products`, ["components"]);
        }
      }
      if (!doc.components.some((c) => c.active && c.system === s.code && c.kind === "underlayment")) {
        issue(`${s.code} needs at least one active underlayment`, ["components"]);
      }
    }
  });

export type Edit =
  | { op: "set"; path: (string | number)[]; value: unknown }
  | { op: "add"; collection: Collection; item: Record<string, unknown> };

const COLLECTIONS = ["systems", "manufacturers", "products", "components", "warranties", "markets"] as const;
export type Collection = (typeof COLLECTIONS)[number];

export class PriceBookError extends Error {
  constructor(
    public status: number,
    message: string,
    public issues: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

/** Applies one edit to a copy of the document. Array items are addressed by their code. */
export function applyEdit(doc: PriceBookDoc, edit: Edit): { doc: PriceBookDoc; path: string; oldValue: unknown } {
  const next = structuredClone(doc) as unknown as Record<string, unknown>;
  if (edit.op === "add") {
    if (!COLLECTIONS.includes(edit.collection)) throw new PriceBookError(400, `unknown collection ${edit.collection}`);
    (next[edit.collection] as unknown[]).push(edit.item);
    return { doc: next as unknown as PriceBookDoc, path: `${edit.collection}/${String(edit.item.code)}`, oldValue: null };
  }
  if (edit.path.length === 0) throw new PriceBookError(400, "empty path");
  let node: unknown = next;
  const shown: string[] = [];
  for (let i = 0; i < edit.path.length - 1; i++) {
    const seg = edit.path[i];
    shown.push(String(seg));
    if (Array.isArray(node)) {
      const item = (node as { code?: string }[]).find((x) => x.code === seg);
      if (!item) throw new PriceBookError(404, `nothing with code ${String(seg)} at ${shown.join("/")}`);
      node = item;
    } else if (node && typeof node === "object" && seg in (node as object)) {
      node = (node as Record<string, unknown>)[seg as string];
    } else {
      throw new PriceBookError(404, `no field ${shown.join("/")}`);
    }
  }
  const last = edit.path[edit.path.length - 1];
  shown.push(String(last));
  if (!node || typeof node !== "object" || Array.isArray(node) || !(String(last) in (node as object))) {
    throw new PriceBookError(404, `no field ${shown.join("/")}`);
  }
  const oldValue = (node as Record<string, unknown>)[last as string];
  (node as Record<string, unknown>)[last as string] = edit.value;
  return { doc: next as unknown as PriceBookDoc, path: shown.join("/"), oldValue };
}

export function validate(doc: unknown): PriceBookDoc {
  const parsed = priceBookSchema.safeParse(doc);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({ path: i.path.join("/"), message: i.message }));
    throw new PriceBookError(422, "the price book has problems", issues);
  }
  return parsed.data as PriceBookDoc;
}

// Published versions never change, so they can be cached forever in each process.
const versionCache = new Map<number, PriceBookDoc>();

/** Only for tests that rebuild the database inside one process. */
export function clearVersionCache(): void {
  versionCache.clear();
}

export async function latestVersion(q: Queryable): Promise<number> {
  const row = await maybeOne<{ v: number | null }>(q, "select max(version) as v from price_books");
  if (!row?.v) throw new PriceBookError(503, "no price book has been published yet");
  return row.v;
}

export async function getVersion(q: Queryable, version: number): Promise<PriceBookDoc> {
  const cached = versionCache.get(version);
  if (cached) return cached;
  const row = await maybeOne<{ document: PriceBookDoc }>(q, "select document from price_books where version = $1", [version]);
  if (!row) throw new PriceBookError(404, `price book version ${version} doesn't exist`);
  versionCache.set(version, row.document);
  return row.document;
}

export async function getPublished(q: Queryable): Promise<{ version: number; doc: PriceBookDoc }> {
  const version = await latestVersion(q);
  return { version, doc: await getVersion(q, version) };
}

export async function publishDocument(db: Db, doc: PriceBookDoc, actor: string, note: string): Promise<number> {
  const valid = validate(doc);
  return inTx(db, async (tx) => {
    await tx.query("lock table price_books in exclusive mode");
    const row = await one<{ v: number }>(tx, "select coalesce(max(version), 0) + 1 as v from price_books");
    await tx.query("insert into price_books (version, document, note, published_by) values ($1, $2, $3, $4)", [row.v, valid, note, actor]);
    await tx.query(
      `insert into price_book_draft (id, base_version, document) values (1, $1, $2)
       on conflict (id) do update set base_version = excluded.base_version, document = excluded.document, updated_at = now()`,
      [row.v, valid],
    );
    return row.v;
  });
}

export async function getDraft(db: Db): Promise<{ baseVersion: number; doc: PriceBookDoc; updatedAt: string }> {
  let row = await maybeOne<{ base_version: number; document: PriceBookDoc; updated_at: Date }>(
    db,
    "select base_version, document, updated_at from price_book_draft where id = 1",
  );
  if (!row) {
    const { version, doc } = await getPublished(db);
    row = await one(db, "insert into price_book_draft (id, base_version, document) values (1, $1, $2) returning *", [version, doc]);
  }
  return { baseVersion: row!.base_version, doc: row!.document, updatedAt: new Date(row!.updated_at).toISOString() };
}

export async function editDraft(db: Db, actor: string, edit: Edit): Promise<PriceBookDoc> {
  await getDraft(db);
  return inTx(db, async (tx) => {
    const row = await one<{ document: PriceBookDoc }>(tx, "select document from price_book_draft where id = 1 for update");
    const applied = applyEdit(row.document, edit);
    const valid = validate(applied.doc);
    await tx.query("update price_book_draft set document = $1, updated_at = now() where id = 1", [valid]);
    await tx.query(
      "insert into price_book_edits (actor, op, path, old_value, new_value) values ($1, $2, $3, $4, $5)",
      [actor, edit.op, applied.path, JSON.stringify(applied.oldValue ?? null), JSON.stringify(edit.op === "set" ? edit.value : edit.item)],
    );
    return valid;
  });
}

export async function publishDraft(db: Db, actor: string, note: string): Promise<number> {
  if (!note.trim()) throw new PriceBookError(400, "a publish note is required");
  const draft = await getDraft(db);
  const latest = await latestVersion(db);
  if (draft.baseVersion !== latest) {
    throw new PriceBookError(409, `the draft was started from version ${draft.baseVersion}, but version ${latest} has been published since`);
  }
  return publishDocument(db, draft.doc, actor, note);
}

export interface Change {
  path: string;
  from: unknown;
  to: unknown;
}

/** Field-level differences, with array items matched by code so reordering isn't a change. */
export function diff(a: unknown, b: unknown, path = ""): Change[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const isCoded = (x: unknown) => Array.isArray(x) && x.every((i) => i && typeof i === "object" && "code" in i);
  if (isCoded(a) && isCoded(b)) {
    const byCode = (arr: { code: string }[]) => new Map(arr.map((i) => [i.code, i]));
    const ma = byCode(a as { code: string }[]);
    const mb = byCode(b as { code: string }[]);
    const out: Change[] = [];
    for (const [k, v] of ma) out.push(...(mb.has(k) ? diff(v, mb.get(k), `${path}/${k}`) : [{ path: `${path}/${k}`, from: v, to: null }]));
    for (const [k, v] of mb) if (!ma.has(k)) out.push({ path: `${path}/${k}`, from: null, to: v });
    return out;
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}/${k}`));
  }
  return [{ path: path || "/", from: a ?? null, to: b ?? null }];
}
