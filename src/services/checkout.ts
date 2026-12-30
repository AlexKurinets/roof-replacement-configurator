// Checkout: contract and signature, deposit, the verified-measurement check, change orders, financing.
import { randomUUID } from "node:crypto";
import { renderChangeOrder, renderContract } from "../documents/contract.js";
import { maybeOne, one, type Queryable, type Tx } from "../db/pool.js";
import { type ReportResult, verifiedMeasurement, withinTolerance } from "../measurement/instant.js";
import { priceConfiguration } from "../pricing/engine.js";
import type { Answers, Quote, Selections } from "../pricing/types.js";
import { HttpError } from "./errors.js";
import { type Ctx, getLead, insertQuote, quoteHash } from "./homeowner.js";
import { enqueue } from "./outbox.js";
import { getVersion } from "./priceBooks.js";

interface QuoteRow {
  id: string;
  lead_id: string;
  price_book_version: number;
  measurement: any;
  answers: Answers;
  selections: Selections;
  body: Quote;
  hash: string;
}

async function getQuote(q: Queryable, id: string): Promise<QuoteRow> {
  return one<QuoteRow>(q, "select * from quotes where id = $1", [id]);
}

function customerOf(lead: { first_name: string; last_name: string; email: string; street: string; city: string; state: string; zip: string }) {
  return {
    name: `${lead.first_name} ${lead.last_name}`,
    email: lead.email,
    address: `${lead.street}, ${lead.city}, ${lead.state} ${lead.zip}`,
  };
}

/** Starts checkout from a saved configuration's stored quote, never from numbers sent by the browser. */
export async function startCheckout(ctx: Ctx, configurationId: string) {
  const config = await maybeOne<{ id: string; lead_id: string; quote_id: string; status: string; expired: boolean }>(
    ctx.db,
    "select id, lead_id, quote_id, status, held_until < now() as expired from configurations where id = $1",
    [configurationId],
  );
  if (!config) throw new HttpError(404, "configuration_not_found", "No such configuration");
  const existing = await maybeOne<{ id: string; status: string }>(ctx.db, "select id, status from contracts where configuration_id = $1", [config.id]);
  if (existing) throw new HttpError(409, "checkout_started", "Checkout has already started for this configuration", { contractId: existing.id });
  if (config.expired) throw new HttpError(409, "hold_expired", "The price hold has ended; reopen the configuration to reprice it");

  const quote = await getQuote(ctx.db, config.quote_id);
  const { hash: _ignored, ...body } = quote.body;
  if (quoteHash(body, quote.measurement, quote.answers, quote.selections) !== quote.hash || quote.hash !== quote.body.hash) {
    throw new HttpError(409, "quote_tampered", "The stored quote doesn't match its hash");
  }
  if (quote.body.needsReview.length) throw new HttpError(409, "needs_review", quote.body.needsReview.join("; "));

  const lead = await getLead(ctx.db, config.lead_id);
  const book = await getVersion(ctx.db, quote.price_book_version);
  const contractId = randomUUID();
  const customer = customerOf(lead);
  const pdf = await renderContract({ contractId, customer, quote: quote.body, toleranceBps: book.verifyToleranceBps });
  const envelope = await ctx.vendors.docusign.createEnvelope({
    pdfBase64: Buffer.from(pdf).toString("base64"),
    signerName: customer.name,
    signerEmail: customer.email,
    returnUrl: `${ctx.config.publicWebUrl}/#/contract/${contractId}`,
    reference: contractId,
    subject: "Your roof replacement agreement",
  });
  const client = await ctx.db.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into contracts (id, configuration_id, quote_id, quote_hash, total_cents, deposit_cents, status, envelope_id, pdf)
       values ($1, $2, $3, $4, $5, $6, 'sent', $7, $8)`,
      [contractId, config.id, quote.id, quote.hash, quote.body.totalCents, quote.body.depositCents, envelope.envelopeId, Buffer.from(pdf)],
    );
    await client.query("update configurations set status = 'checkout', updated_at = now() where id = $1", [config.id]);
    await enqueue(client, "crm.move_stage", { leadId: lead.id, stage: "Contract sent", valueCents: quote.body.totalCents });
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
  return { contractId, signingUrl: envelope.signingUrl, totalCents: quote.body.totalCents, depositCents: quote.body.depositCents };
}

export async function contractView(ctx: Ctx, contractId: string) {
  const c = await maybeOne(ctx.db, "select * from contracts where id = $1", [contractId]);
  if (!c) throw new HttpError(404, "contract_not_found", "No such contract");
  const payment = await maybeOne(ctx.db, "select status, amount_cents, method, paid_at from payments where contract_id = $1 order by created_at desc limit 1", [contractId]);
  const co = await maybeOne(ctx.db, "select id, status, previous_total_cents, new_total_cents from change_orders where contract_id = $1 order by created_at desc limit 1", [contractId]);
  return {
    id: c.id,
    status: c.status,
    totalCents: c.total_cents,
    depositCents: c.deposit_cents,
    signedAt: c.signed_at,
    depositedAt: c.deposited_at,
    verifiedAt: c.verified_at,
    productionJobId: c.production_job_id,
    payment,
    changeOrder: co,
  };
}

export async function contractPdf(ctx: Ctx, contractId: string): Promise<Buffer> {
  const c = await maybeOne<{ pdf: Buffer }>(ctx.db, "select pdf from contracts where id = $1", [contractId]);
  if (!c) throw new HttpError(404, "contract_not_found", "No such contract");
  return c.pdf;
}

/**
 * Creates the deposit payment, only once the contract is signed. The amount comes from the
 * contract row, so nothing the browser sends can change it. Calling again returns the same payment.
 */
export async function createDeposit(ctx: Ctx, contractId: string) {
  const c = await maybeOne<{ id: string; status: string; deposit_cents: number; configuration_id: string }>(
    ctx.db,
    "select id, status, deposit_cents, configuration_id from contracts where id = $1",
    [contractId],
  );
  if (!c) throw new HttpError(404, "contract_not_found", "No such contract");
  if (c.status === "sent") throw new HttpError(409, "not_signed", "The agreement hasn't been signed yet");
  if (c.status !== "signed") throw new HttpError(409, "deposit_closed", `No deposit is due for a contract that is ${c.status}`);
  const open = await maybeOne<{ intent_id: string; checkout_url: string }>(
    ctx.db,
    "select intent_id, checkout_url from payments where contract_id = $1 and status = 'pending'",
    [contractId],
  );
  const lead = await one<{ email: string }>(
    ctx.db,
    "select l.email from leads l join configurations cf on cf.lead_id = l.id where cf.id = $1",
    [c.configuration_id],
  );
  if (open) {
    return { intentId: open.intent_id, checkoutUrl: open.checkout_url, amountCents: c.deposit_cents };
  }
  const intent = await ctx.vendors.stripe.createPaymentIntent({
    amountCents: c.deposit_cents,
    contractId,
    email: lead.email,
    returnUrl: `${ctx.config.publicWebUrl}/#/contract/${contractId}`,
  });
  await ctx.db.query(
    "insert into payments (contract_id, intent_id, checkout_url, amount_cents, status) values ($1, $2, $3, $4, 'pending') on conflict (intent_id) do nothing",
    [contractId, intent.intentId, intent.checkoutUrl, c.deposit_cents],
  );
  return { intentId: intent.intentId, checkoutUrl: intent.checkoutUrl, amountCents: c.deposit_cents };
}

/**
 * Runs when the full measurement report arrives: reprice with the signed selections on the signed
 * price-book version, then either keep the signed price or raise a change order.
 */
export async function verifyContract(tx: Tx, contractId: string, report: ReportResult): Promise<"verified" | "change_order" | "ignored"> {
  const c = await maybeOne<{ id: string; status: string; quote_id: string; total_cents: number }>(
    tx,
    "select id, status, quote_id, total_cents from contracts where id = $1 for update",
    [contractId],
  );
  if (!c || c.status !== "deposited") return "ignored";
  const signed = await getQuote(tx, c.quote_id);
  const book = await getVersion(tx, signed.price_book_version);
  const measurement = verifiedMeasurement(report);
  const quote = priceConfiguration({
    version: signed.price_book_version,
    book,
    marketCode: signed.body.marketCode,
    measurement,
    answers: signed.answers,
    selections: signed.selections,
  });
  const quoteId = await insertQuote(tx, signed.lead_id, signed.price_book_version, null, measurement, signed.answers, signed.selections, quote);
  const leadId = signed.lead_id;
  if (withinTolerance(c.total_cents, quote.totalCents, book.verifyToleranceBps)) {
    await tx.query("update contracts set status = 'verified', verified_at = now() where id = $1", [c.id]);
    await enqueue(tx, "acculynx.create_job", { contractId: c.id });
    await enqueue(tx, "crm.move_stage", { leadId, stage: "Sold", valueCents: c.total_cents });
    return "verified";
  }
  const lead = await getLead(tx, leadId);
  const changeOrderId = randomUUID();
  const pdf = await renderChangeOrder({ changeOrderId, contractId: c.id, customer: customerOf(lead), previousTotalCents: c.total_cents, quote });
  await tx.query(
    `insert into change_orders (id, contract_id, quote_id, previous_total_cents, new_total_cents, pdf, status)
     values ($1, $2, $3, $4, $5, $6, 'pending')`,
    [changeOrderId, c.id, quoteId, c.total_cents, quote.totalCents, Buffer.from(pdf)],
  );
  await tx.query("update contracts set status = 'change_order' where id = $1", [c.id]);
  await enqueue(tx, "docusign.send_change_order", { changeOrderId });
  await enqueue(tx, "crm.move_stage", { leadId, stage: "Change order sent", valueCents: quote.totalCents });
  return "change_order";
}

export async function startFinancing(ctx: Ctx, configurationId: string) {
  const row = await maybeOne<{ id: string; total_cents: number; first_name: string; last_name: string; email: string }>(
    ctx.db,
    `select cf.id, q.total_cents, l.first_name, l.last_name, l.email
     from configurations cf join quotes q on q.id = cf.quote_id join leads l on l.id = cf.lead_id where cf.id = $1`,
    [configurationId],
  );
  if (!row) throw new HttpError(404, "configuration_not_found", "No such configuration");
  const app = await ctx.vendors.financing.startApplication({
    amountCents: row.total_cents,
    reference: row.id,
    name: `${row.first_name} ${row.last_name}`,
    email: row.email,
    returnUrl: `${ctx.config.publicWebUrl}/#/financing/${row.id}`,
  });
  await ctx.db.query(
    "insert into financing_applications (configuration_id, provider_ref, amount_cents, status) values ($1, $2, $3, 'started')",
    [row.id, app.applicationId, row.total_cents],
  );
  return { applicationId: app.applicationId, url: app.url };
}

export async function financingView(ctx: Ctx, configurationId: string) {
  const res = await ctx.db.query(
    "select provider_ref, amount_cents, status, terms, decided_at from financing_applications where configuration_id = $1 order by created_at desc limit 1",
    [configurationId],
  );
  return res.rows[0] ?? null;
}
