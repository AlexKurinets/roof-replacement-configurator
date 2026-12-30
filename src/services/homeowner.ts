// The homeowner's side before checkout: lead, measurement, questionnaire, live quotes, saved configurations.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Vendors } from "../adapters/vendors.js";
import type { Config } from "../config.js";
import { type Db, inTx, maybeOne, one, type Queryable } from "../db/pool.js";
import {
  estimatedMeasurement,
  type InstantResult,
  instantMeasurement,
  type PropertyRecord,
} from "../measurement/instant.js";
import { priceConfiguration } from "../pricing/engine.js";
import { canonicalJson, sha256Hex } from "../pricing/hash.js";
import { availableProducts, marketForZip } from "../pricing/rules.js";
import { type Answers, type PriceBookDoc, PricingError, type Quote, type RoofMeasurement, type Selections } from "../pricing/types.js";
import { HttpError } from "./errors.js";
import { enqueue } from "./outbox.js";
import { getPublished, getVersion } from "./priceBooks.js";

export interface Ctx {
  db: Db;
  vendors: Vendors;
  config: Config;
}

export const leadInput = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.email().max(120),
  phone: z.string().trim().regex(/^[0-9 ()+.-]{7,20}$/),
  street: z.string().trim().min(3).max(120),
  city: z.string().trim().min(2).max(60),
  state: z.string().trim().regex(/^[A-Za-z]{2}$/),
  zip: z.string().trim().regex(/^\d{5}$/),
  consent: z.literal(true, { message: "consent to be contacted is required" }),
  utm: z.record(z.string(), z.string().max(200)).default({}),
});

export const answersInput = z.object({
  layersToRemove: z.number().int().min(1).max(3),
  softSpots: z.enum(["none", "some", "many"]),
  pipeBoots: z.number().int().min(0).max(20),
  skylights: z.number().int().min(0).max(10),
  chimneys: z.number().int().min(0).max(5),
  roofShape: z.enum(["gable", "hip", "cut_up"]),
  steepSections: z.enum(["none", "some", "most"]),
  pitchGuess: z.enum(["low", "medium", "steep"]),
  stories: z.number().int().min(1).max(4).optional(),
});

export const selectionsInput = z.object({
  system: z.enum(["shingle", "metal"]),
  productCode: z.string().min(1),
  colorCode: z.string().min(1),
  underlaymentCode: z.string().min(1),
  accessories: z.array(z.string()).max(20).default([]),
  warrantyCode: z.string().min(1),
});

interface LeadRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  market_code: string | null;
  property: Partial<PropertyRecord>;
  answers: Answers | null;
}

export async function getLead(q: Queryable, leadId: string): Promise<LeadRow> {
  const lead = await maybeOne<LeadRow>(q, "select * from leads where id = $1", [leadId]);
  if (!lead) throw new HttpError(404, "lead_not_found", "No such lead");
  return lead;
}

export async function createLead(ctx: Ctx, raw: unknown) {
  const input = leadInput.parse(raw);
  const address = await ctx.vendors.address.validate({ street: input.street, city: input.city, state: input.state.toUpperCase(), zip: input.zip });
  if (!address.deliverable) throw new HttpError(422, "address_not_found", "We couldn't confirm that address");
  const property = await ctx.vendors.property.lookup(address);
  const { doc } = await getPublished(ctx.db);
  const market = marketForZip(doc, address.zip);

  const lead = await inTx(ctx.db, async (tx) => {
    const row = await one<{ id: string }>(
      tx,
      `insert into leads (first_name, last_name, email, phone, street, city, state, zip, lat, lng, market_code, property, utm, consent_at)
       values ($1, $2, lower($3), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now()) returning id`,
      [input.firstName, input.lastName, input.email, input.phone, address.street, address.city, address.state, address.zip,
       address.lat, address.lng, market?.code ?? null, property ?? {}, input.utm],
    );
    await enqueue(tx, "crm.upsert_contact", { leadId: row.id, tags: market ? ["quote-started"] : ["out-of-area"] });
    return row;
  });

  if (market) {
    // The instant order is the one vendor call a homeowner waits on; the questionnaire hides the wait.
    try {
      const order = await ctx.vendors.eagleview.orderPropertyData({
        street: address.street,
        zip: address.zip,
        callbackUrl: `${ctx.config.publicApiUrl}/webhooks/eagleview`,
        reference: lead.id,
      });
      await ctx.db.query(
        "insert into measurements (lead_id, kind, status, provider_order_id) values ($1, 'instant', 'pending', $2)",
        [lead.id, order.orderId],
      );
    } catch {
      await ctx.db.query("insert into measurements (lead_id, kind, status) values ($1, 'instant', 'failed')", [lead.id]);
    }
  }
  return leadView(ctx, lead.id);
}

export async function leadView(ctx: Ctx, leadId: string) {
  const lead = await getLead(ctx.db, leadId);
  const m = await maybeOne<{ status: string; result: InstantResult | null }>(
    ctx.db,
    "select status, result from measurements where lead_id = $1 and kind = 'instant' order by id desc limit 1",
    [leadId],
  );
  const { doc } = await getPublished(ctx.db);
  const market = lead.market_code ? doc.markets.find((x) => x.code === lead.market_code) : undefined;
  return {
    id: lead.id,
    firstName: lead.first_name,
    address: { street: lead.street, city: lead.city, state: lead.state, zip: lead.zip },
    serviceable: Boolean(market?.active),
    market: market ? { code: market.code, name: market.name } : null,
    property: lead.property,
    measurement: m
      ? { status: m.status, squares: m.result?.squares ?? null, pitchRise: m.result?.predominantPitchRise ?? null }
      : { status: "none", squares: null, pitchRise: null },
    answers: lead.answers,
  };
}

export async function saveAnswers(ctx: Ctx, leadId: string, raw: unknown) {
  const answers = answersInput.parse(raw);
  await getLead(ctx.db, leadId);
  await ctx.db.query("update leads set answers = $2 where id = $1", [leadId, answers]);
  return answers;
}

/** The measurement a homeowner's quote is priced on: instant data, or an estimate when there is none. */
export async function quoteMeasurement(q: Queryable, lead: LeadRow): Promise<{ measurement: RoofMeasurement; measurementId: number | null }> {
  if (!lead.answers) throw new HttpError(409, "answers_needed", "Answer the roof questions first");
  const m = await maybeOne<{ id: number; status: string; result: InstantResult | null }>(
    q,
    "select id, status, result from measurements where lead_id = $1 and kind = 'instant' order by id desc limit 1",
    [lead.id],
  );
  const property = lead.property as PropertyRecord;
  if (m?.status === "pending") throw new HttpError(409, "measuring", "Still measuring the roof");
  if (m?.status === "ready" && m.result) {
    if (!property.footprintSqFt) throw new HttpError(422, "no_property_record", "No property record for this address");
    return { measurement: instantMeasurement(m.result, property, lead.answers), measurementId: m.id };
  }
  if (property.footprintSqFt) return { measurement: estimatedMeasurement(property, lead.answers), measurementId: null };
  throw new HttpError(422, "needs_estimator", "We couldn't measure this roof online; an estimator will follow up");
}

export function quoteHash(quote: Omit<Quote, "hash">, measurement: RoofMeasurement, answers: Answers, selections: Selections): string {
  return sha256Hex(canonicalJson({ ...quote, measurement, answers, selections }));
}

export interface StoredQuote {
  id: string;
  version: number;
  quote: Quote;
}

export async function insertQuote(
  q: Queryable,
  leadId: string,
  version: number,
  measurementId: number | null,
  measurement: RoofMeasurement,
  answers: Answers,
  selections: Selections,
  quote: Quote,
): Promise<string> {
  const row = await one<{ id: string }>(
    q,
    `insert into quotes (lead_id, price_book_version, measurement_id, measurement, answers, selections, body, hash, total_cents)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [leadId, version, measurementId, measurement, answers, selections, quote, quote.hash, quote.totalCents],
  );
  return row.id;
}

function pricingError(err: unknown): never {
  if (err instanceof PricingError) throw new HttpError(422, err.code, err.message);
  throw err;
}

export async function priceForLead(ctx: Ctx, leadId: string, rawSelections: unknown, version?: number): Promise<StoredQuote> {
  const selections = selectionsInput.parse(rawSelections) as Selections;
  const lead = await getLead(ctx.db, leadId);
  if (!lead.market_code) throw new HttpError(422, "out_of_area", "We don't serve this address yet");
  const { measurement, measurementId } = await quoteMeasurement(ctx.db, lead);
  const book = version ? { version, doc: await getVersion(ctx.db, version) } : await getPublished(ctx.db);
  let quote: Quote;
  try {
    quote = priceConfiguration({ version: book.version, book: book.doc, marketCode: lead.market_code, measurement, answers: lead.answers!, selections });
  } catch (err) {
    pricingError(err);
  }
  const id = await insertQuote(ctx.db, leadId, book.version, measurementId, measurement, lead.answers!, selections, quote);
  return { id, version: book.version, quote };
}

/** What a homeowner in this lead's market can choose from, straight from the published price book. */
export async function catalogForLead(ctx: Ctx, leadId: string) {
  const lead = await getLead(ctx.db, leadId);
  const { version, doc } = await getPublished(ctx.db);
  if (!lead.market_code) throw new HttpError(422, "out_of_area", "We don't serve this address yet");
  return catalog(doc, version, lead.market_code);
}

export function catalog(doc: PriceBookDoc, version: number, marketCode: string) {
  const makers = new Map(doc.manufacturers.map((m) => [m.code, m.name]));
  return {
    version,
    systems: doc.systems.map((s) => {
      const products = availableProducts(doc, marketCode, s.code);
      const brands = new Set(products.map((p) => p.manufacturer));
      return {
        code: s.code,
        name: s.name,
        products: products.map((p) => ({ code: p.code, name: p.name, manufacturer: p.manufacturer, manufacturerName: makers.get(p.manufacturer), colors: p.colors })),
        underlayments: doc.components
          .filter((c) => c.active && c.system === s.code && c.kind === "underlayment" && (c.manufacturer === null || brands.has(c.manufacturer)))
          .map((c) => ({ code: c.code, name: c.name, manufacturer: c.manufacturer })),
        accessories: doc.components.filter((c) => c.active && c.system === s.code && c.optional).map((c) => ({ code: c.code, name: c.name })),
        warranties: doc.warranties
          .filter((w) => w.active && brands.has(w.manufacturer))
          .map((w) => ({
            code: w.code,
            name: w.name,
            manufacturer: w.manufacturer,
            materialYears: w.materialYears,
            workmanshipYears: w.workmanshipYears,
            requiresBrandKinds: w.requiresBrandKinds,
          })),
      };
    }),
  };
}

function token(): string {
  return randomBytes(18).toString("base64url");
}

async function holdDays(q: Queryable, version: number): Promise<number> {
  return (await getVersion(q, version)).quoteHoldDays;
}

export async function saveConfiguration(ctx: Ctx, leadId: string, raw: unknown) {
  const body = z.object({ name: z.string().trim().min(1).max(60), selections: selectionsInput }).parse(raw);
  const stored = await priceForLead(ctx, leadId, body.selections);
  const days = await holdDays(ctx.db, stored.version);
  const config = await inTx(ctx.db, async (tx) => {
    const row = await one<{ id: string; resume_token: string; held_until: Date }>(
      tx,
      `insert into configurations (lead_id, name, resume_token, quote_id, held_until)
       values ($1, $2, $3, $4, now() + make_interval(days => $5)) returning id, resume_token, held_until`,
      [leadId, body.name, token(), stored.id, days],
    );
    await enqueue(tx, "crm.move_stage", { leadId, stage: "Configuration saved", valueCents: stored.quote.totalCents });
    return row;
  });
  return { id: config.id, name: body.name, resumeToken: config.resume_token, heldUntil: config.held_until, quote: stored.quote };
}

export async function listConfigurations(ctx: Ctx, leadId: string) {
  const res = await ctx.db.query(
    `select c.id, c.name, c.resume_token, c.held_until, c.status, q.total_cents, q.price_book_version, q.selections
     from configurations c join quotes q on q.id = c.quote_id where c.lead_id = $1 order by c.created_at`,
    [leadId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    resumeToken: r.resume_token,
    heldUntil: r.held_until,
    status: r.status,
    totalCents: r.total_cents,
    priceBookVersion: r.price_book_version,
    selections: r.selections,
  }));
}

/**
 * Reopens a saved configuration. Inside its hold the price stands; after the hold it is repriced on
 * the current price book with the same selections, and the homeowner is shown the difference.
 */
export async function resumeConfiguration(ctx: Ctx, resumeToken: string) {
  const row = await maybeOne<{ id: string; lead_id: string; name: string; status: string; held_until: Date; quote_id: string; expired: boolean }>(
    ctx.db,
    "select id, lead_id, name, status, held_until, quote_id, held_until < now() as expired from configurations where resume_token = $1",
    [resumeToken],
  );
  if (!row) throw new HttpError(404, "configuration_not_found", "That link has expired or doesn't exist");
  const current = await one<{ body: Quote; selections: Selections; price_book_version: number }>(
    ctx.db,
    "select body, selections, price_book_version from quotes where id = $1",
    [row.quote_id],
  );
  if (!row.expired || row.status !== "saved") {
    return { id: row.id, leadId: row.lead_id, name: row.name, heldUntil: row.held_until, repriced: false, previousTotalCents: null, quote: current.body, selections: current.selections };
  }
  const stored = await priceForLead(ctx, row.lead_id, current.selections);
  const days = await holdDays(ctx.db, stored.version);
  const updated = await one<{ held_until: Date }>(
    ctx.db,
    "update configurations set quote_id = $2, held_until = now() + make_interval(days => $3), updated_at = now() where id = $1 returning held_until",
    [row.id, stored.id, days],
  );
  return {
    id: row.id,
    leadId: row.lead_id,
    name: row.name,
    heldUntil: updated.held_until,
    repriced: true,
    previousTotalCents: current.body.totalCents,
    quote: stored.quote,
    selections: current.selections,
  };
}
