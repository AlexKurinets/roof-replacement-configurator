// Webhooks from EagleView, DocuSign, Stripe and the lender. Each one is checked against its signature,
// then written to the inbox in the same transaction that applies it, so a retried, duplicated or
// late event changes nothing the second time.
import type { Config } from "../config.js";
import { type Db, inTx, maybeOne, type Tx } from "../db/pool.js";
import type { InstantResult, ReportResult } from "../measurement/instant.js";
import { type Provider, SIGNATURE_HEADER, verify } from "../webhooks/signatures.js";
import { verifyContract } from "./checkout.js";
import { HttpError } from "./errors.js";
import { enqueue } from "./outbox.js";

export interface WebhookOutcome {
  duplicate: boolean;
  applied: string;
}

function eventIdentity(provider: Provider, e: any): { id: string; type: string } {
  switch (provider) {
    case "stripe":
      return { id: String(e.id ?? ""), type: String(e.type ?? "") };
    case "docusign":
      return { id: String(e.eventId ?? ""), type: `envelope-${String(e.status ?? "")}` };
    case "eagleview":
      return { id: String(e.eventId ?? ""), type: String(e.type ?? "") };
    case "financing":
      return { id: String(e.eventId ?? ""), type: `application.${String(e.decision ?? "")}` };
  }
}

export async function handleWebhook(
  db: Db,
  config: Config,
  provider: Provider,
  rawBody: string,
  headers: Record<string, string | string[] | undefined>,
): Promise<WebhookOutcome> {
  const header = headers[SIGNATURE_HEADER[provider]];
  if (!verify(provider, config.secrets[provider], rawBody, Array.isArray(header) ? header[0] : header)) {
    throw new HttpError(401, "bad_signature", "Signature check failed");
  }
  const event = JSON.parse(rawBody);
  const { id, type } = eventIdentity(provider, event);
  if (!id) throw new HttpError(400, "no_event_id", "Event has no id");
  return inTx(db, async (tx) => {
    const ins = await tx.query(
      "insert into webhook_inbox (provider, event_id, event_type, payload) values ($1, $2, $3, $4) on conflict do nothing",
      [provider, id, type, event],
    );
    if (ins.rowCount === 0) return { duplicate: true, applied: "duplicate" };
    const applied = await apply(tx, provider, event);
    return { duplicate: false, applied };
  });
}

async function apply(tx: Tx, provider: Provider, e: any): Promise<string> {
  switch (provider) {
    case "eagleview":
      return applyEagleView(tx, e);
    case "docusign":
      return applyDocuSign(tx, e);
    case "stripe":
      return applyStripe(tx, e);
    case "financing":
      return applyFinancing(tx, e);
  }
}

async function applyEagleView(tx: Tx, e: { type: string; orderId: string; result?: unknown }): Promise<string> {
  const m = await maybeOne<{ id: number; kind: string; status: string; contract_id: string | null }>(
    tx,
    "select id, kind, status, contract_id from measurements where provider_order_id = $1 for update",
    [e.orderId],
  );
  if (!m) return "unknown_order";
  if (m.status !== "pending") return "already_final";
  if (e.type === "property_data.completed") {
    await tx.query("update measurements set status = 'ready', result = $2, received_at = now() where id = $1", [m.id, e.result as InstantResult]);
    return "instant_ready";
  }
  if (e.type === "property_data.no_result") {
    await tx.query("update measurements set status = 'no_result', received_at = now() where id = $1", [m.id]);
    return "instant_no_result";
  }
  if (e.type === "report.completed" && m.kind === "verified" && m.contract_id) {
    await tx.query("update measurements set status = 'ready', result = $2, received_at = now() where id = $1", [m.id, e.result as ReportResult]);
    return verifyContract(tx, m.contract_id, e.result as ReportResult);
  }
  return "ignored";
}

async function applyDocuSign(tx: Tx, e: { envelopeId: string; status: string }): Promise<string> {
  const contract = await maybeOne<{ id: string; status: string; configuration_id: string; total_cents: number }>(
    tx,
    "select id, status, configuration_id, total_cents from contracts where envelope_id = $1 for update",
    [e.envelopeId],
  );
  if (contract) {
    if (contract.status !== "sent") return "already_final";
    const lead = await maybeOne<{ lead_id: string }>(tx, "select lead_id from configurations where id = $1", [contract.configuration_id]);
    if (e.status === "completed") {
      await tx.query("update contracts set status = 'signed', signed_at = now() where id = $1", [contract.id]);
      await enqueue(tx, "crm.move_stage", { leadId: lead!.lead_id, stage: "Contract signed", valueCents: contract.total_cents });
      return "contract_signed";
    }
    if (e.status === "declined") {
      await tx.query("update contracts set status = 'declined' where id = $1", [contract.id]);
      await enqueue(tx, "crm.move_stage", { leadId: lead!.lead_id, stage: "Contract declined" });
      return "contract_declined";
    }
    return "ignored";
  }
  const co = await maybeOne<{ id: string; status: string; contract_id: string; new_total_cents: number }>(
    tx,
    "select id, status, contract_id, new_total_cents from change_orders where envelope_id = $1 for update",
    [e.envelopeId],
  );
  if (!co) return "unknown_envelope";
  if (co.status !== "sent") return "already_final";
  const lead = await maybeOne<{ lead_id: string }>(
    tx,
    "select cf.lead_id from contracts c join configurations cf on cf.id = c.configuration_id where c.id = $1",
    [co.contract_id],
  );
  if (e.status === "completed") {
    await tx.query("update change_orders set status = 'signed', signed_at = now() where id = $1", [co.id]);
    await tx.query("update contracts set status = 'verified', verified_at = now(), total_cents = $2 where id = $1", [co.contract_id, co.new_total_cents]);
    await enqueue(tx, "acculynx.create_job", { contractId: co.contract_id });
    await enqueue(tx, "crm.move_stage", { leadId: lead!.lead_id, stage: "Sold", valueCents: co.new_total_cents });
    return "change_order_signed";
  }
  if (e.status === "declined") {
    await tx.query("update change_orders set status = 'declined' where id = $1", [co.id]);
    await tx.query("update contracts set status = 'declined' where id = $1", [co.contract_id]);
    await enqueue(tx, "crm.move_stage", { leadId: lead!.lead_id, stage: "Cancelled, deposit refund due" });
    return "change_order_declined";
  }
  return "ignored";
}

async function applyStripe(tx: Tx, e: { type: string; data: { object: { id: string; amount: number; payment_method_type?: string; metadata?: { contractId?: string } } } }): Promise<string> {
  const pi = e.data?.object;
  if (!pi?.id) return "ignored";
  const p = await maybeOne<{ id: string; contract_id: string; amount_cents: number; status: string }>(
    tx,
    "select id, contract_id, amount_cents, status from payments where intent_id = $1 for update",
    [pi.id],
  );
  if (!p) return "unknown_payment";
  if (p.status !== "pending") return "already_final";
  if (e.type === "payment_intent.payment_failed") {
    await tx.query("update payments set status = 'failed' where id = $1", [p.id]);
    return "payment_failed";
  }
  if (e.type !== "payment_intent.succeeded") return "ignored";
  const contract = await maybeOne<{ id: string; status: string; deposit_cents: number; configuration_id: string }>(
    tx,
    "select id, status, deposit_cents, configuration_id from contracts where id = $1 for update",
    [p.contract_id],
  );
  // The paid amount must be the contract's deposit, for this contract, or nothing moves.
  if (!contract || pi.amount !== p.amount_cents || pi.amount !== contract.deposit_cents || pi.metadata?.contractId !== contract.id) {
    await tx.query("update payments set status = 'amount_mismatch' where id = $1", [p.id]);
    return "amount_mismatch";
  }
  await tx.query("update payments set status = 'succeeded', paid_at = now(), method = $2 where id = $1", [p.id, pi.payment_method_type ?? "card"]);
  if (contract.status !== "signed") return "paid_after_status_change";
  await tx.query("update contracts set status = 'deposited', deposited_at = now() where id = $1", [contract.id]);
  const lead = await maybeOne<{ lead_id: string }>(tx, "select lead_id from configurations where id = $1", [contract.configuration_id]);
  await enqueue(tx, "eagleview.order_report", { contractId: contract.id });
  await enqueue(tx, "crm.move_stage", { leadId: lead!.lead_id, stage: "Deposit paid" });
  return "deposit_paid";
}

async function applyFinancing(tx: Tx, e: { applicationId: string; decision: string; terms?: unknown }): Promise<string> {
  const res = await tx.query(
    `update financing_applications set status = $2, terms = $3, decided_at = now()
     where provider_ref = $1 and status = 'started'`,
    [e.applicationId, e.decision === "approved" ? "approved" : "declined", e.terms ?? null],
  );
  return res.rowCount ? `financing_${e.decision}` : "already_final";
}
