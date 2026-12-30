// The homeowner's whole path against the real API and the vendor stand-ins, plus the failure cases
// checkout has to survive: duplicate and late webhooks, bad signatures, tampered amounts and quotes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sign } from "../src/webhooks/signatures.js";
import { addressKey, instantFor, trueRoof } from "../src/sandbox/roofWorld.js";
import { ANSWERS, leadBody, SHINGLE, type Stack, startStack } from "./helpers.js";

/** An address in the north market whose synthetic roof matches a condition. */
function findStreet(zip: string, pred: (roof: ReturnType<typeof trueRoof>, errPct: number | null) => boolean, avoid: string[] = []): string {
  for (let n = 1; n < 5000; n++) {
    const street = `${n} Tanager Way`;
    if (avoid.includes(street)) continue;
    const key = addressKey(street, zip);
    const roof = trueRoof(key);
    const inst = instantFor(roof, key);
    const t = roof.report.facets.reduce((s, f) => s + f.areaSqFt, 0);
    if (pred(roof, inst ? ((inst.roofAreaSqFt - t) / t) * 100 : null)) return street;
  }
  throw new Error("no address found");
}

const steadyHip = findStreet("00012", (r, e) => r.shape === "hip" && e !== null && Math.abs(e) < 0.8 && r.property.stories === 1);
const underMeasured = findStreet("00012", (r, e) => r.shape === "hip" && e !== null && e < -11, [steadyHip]);
const noImagery = findStreet("00012", (r, e) => e === null);

describe("homeowner flow", () => {
  let s: Stack;
  beforeAll(async () => {
    s = await startStack();
  });
  afterAll(async () => {
    await s.close();
  });

  async function measuredLead(street: string, email?: string) {
    const lead = await s.post("/api/leads", leadBody(street, "00012", email ? { email } : {}));
    expect(lead.status).toBe(201);
    await s.vendor("/_control/eagleview/deliver", {});
    expect((await s.put(`/api/leads/${lead.body.id}/answers`, ANSWERS)).status).toBe(200);
    return lead.body.id as string;
  }

  async function signedAndDeposited(leadId: string) {
    const saved = await s.post(`/api/leads/${leadId}/configurations`, { name: "Heritage in slate", selections: SHINGLE });
    const checkout = await s.post(`/api/configurations/${saved.body.id}/checkout`);
    expect(checkout.status).toBe(201);
    const contractId = checkout.body.contractId as string;
    const env = (await s.vendor("/_control/state")).envelopes.find((e: any) => e.reference === contractId);
    await s.vendor(`/_control/docusign/${env.envelopeId}/completed`, {});
    const dep = await s.post(`/api/contracts/${contractId}/deposit`);
    await s.vendor(`/_control/stripe/${dep.body.intentId}/pay`, { method: "us_bank_account" });
    return { contractId, envelopeId: env.envelopeId as string, intentId: dep.body.intentId as string, saved: saved.body };
  }

  it("goes from address to verified contract and production job", async () => {
    const lead = await s.post("/api/leads", leadBody(steadyHip, "00012"));
    expect(lead.status).toBe(201);
    expect(lead.body.serviceable).toBe(true);
    expect(lead.body.market.code).toBe("north");
    expect(lead.body.measurement.status).toBe("pending");
    const id = lead.body.id;

    // The questionnaire is answered while the measurement is running.
    expect((await s.put(`/api/leads/${id}/answers`, ANSWERS)).status).toBe(200);
    expect((await s.post(`/api/leads/${id}/quotes`, SHINGLE)).body.error).toBe("measuring");
    await s.vendor("/_control/eagleview/deliver", {});
    const measured = await s.get(`/api/leads/${id}`);
    expect(measured.body.measurement.status).toBe("ready");
    // EagleView delivering the same callback again changes nothing.
    const order = (await s.vendor("/_control/state")).orders.find((o: any) => o.reference === id);
    expect((await s.vendor(`/_control/eagleview/${order.orderId}/redeliver`, {})).status).toBe(200);
    expect((await s.db.query("select count(*)::int as n from webhook_inbox where event_id = $1", [`ev_${order.orderId}`])).rows[0].n).toBe(1);
    expect(measured.body.measurement.squares).toBeGreaterThan(10);

    const catalog = await s.get(`/api/leads/${id}/catalog`);
    expect(catalog.body.version).toBe(2);
    expect(catalog.body.systems.map((x: any) => x.code)).toEqual(["shingle", "metal"]);

    const q1 = await s.post(`/api/leads/${id}/quotes`, SHINGLE);
    expect(q1.status).toBe(200);
    expect(q1.body.priceBookVersion).toBe(2);
    const q2 = await s.post(`/api/leads/${id}/quotes`, { ...SHINGLE, warrantyCode: "kestrel_matched" });
    expect(q2.body.totalCents).toBeGreaterThan(q1.body.totalCents);
    expect(q2.body.adjustments.length).toBe(3);

    const saved = await s.post(`/api/leads/${id}/configurations`, { name: "Heritage in slate", selections: SHINGLE });
    expect(saved.status).toBe(201);
    const resumed = await s.get(`/api/configurations/resume/${saved.body.resumeToken}`);
    expect(resumed.body.repriced).toBe(false);
    expect(resumed.body.quote.totalCents).toBe(saved.body.quote.totalCents);

    const checkout = await s.post(`/api/configurations/${saved.body.id}/checkout`);
    expect(checkout.status).toBe(201);
    expect(checkout.body.totalCents).toBe(saved.body.quote.totalCents);
    const contractId = checkout.body.contractId;
    expect((await s.post(`/api/configurations/${saved.body.id}/checkout`)).status).toBe(409);

    // No deposit until the agreement is signed.
    expect((await s.post(`/api/contracts/${contractId}/deposit`)).body.error).toBe("not_signed");
    const env = (await s.vendor("/_control/state")).envelopes.find((e: any) => e.reference === contractId);
    expect(env.signingUrl ?? env.envelopeId).toBeTruthy();
    await s.vendor(`/_control/docusign/${env.envelopeId}/completed`, {});
    expect((await s.get(`/api/contracts/${contractId}`)).body.status).toBe("signed");

    const dep = await s.post(`/api/contracts/${contractId}/deposit`);
    expect(dep.body.amountCents).toBe(saved.body.quote.depositCents);
    expect((await s.post(`/api/contracts/${contractId}/deposit`)).body.intentId).toBe(dep.body.intentId);
    await s.vendor(`/_control/stripe/${dep.body.intentId}/pay`, { method: "us_bank_account" });
    const deposited = await s.get(`/api/contracts/${contractId}`);
    expect(deposited.body.status).toBe("deposited");
    expect(deposited.body.payment).toMatchObject({ status: "succeeded", method: "us_bank_account" });

    // The worker orders the full report and updates the CRM; the report's webhook reprices.
    await s.drainOutbox();
    expect((await s.db.query("select report_order_id from contracts where id = $1", [contractId])).rows[0].report_order_id).toMatch(/^rpt_/);
    await s.vendor("/_control/eagleview/deliver", {});
    const verified = await s.get(`/api/contracts/${contractId}`);
    expect(verified.body.status).toBe("verified");
    expect(verified.body.totalCents).toBe(saved.body.quote.totalCents);

    await s.drainOutbox();
    const state = await s.vendor("/_control/state");
    expect(state.jobs.find((j: any) => j.contractId === contractId)).toBeTruthy();
    const contact = state.contacts.find((c: any) => c.email === leadBody(steadyHip, "00012").email);
    expect(contact.tags).toEqual(["quote-started"]);
    expect(contact.source.utm_campaign).toBe("spring-roofs");
    expect(contact.stages.map((x: any) => x.stage)).toEqual(["Configuration saved", "Contract sent", "Contract signed", "Deposit paid", "Sold"]);
    expect((await s.get(`/api/contracts/${contractId}`)).body.productionJobId).toMatch(/^job_/);
  });

  it("sends a change order when the full report moves the price more than 5%", async () => {
    const id = await measuredLead(underMeasured, "under@example.com");
    const { contractId } = await signedAndDeposited(id);
    await s.drainOutbox();
    await s.vendor("/_control/eagleview/deliver", {});
    const c = await s.get(`/api/contracts/${contractId}`);
    expect(c.body.status).toBe("change_order");
    expect(c.body.changeOrder.new_total_cents).toBeGreaterThan(c.body.totalCents * 1.05);
    await s.drainOutbox();
    const co = await s.db.query("select envelope_id, status from change_orders where contract_id = $1", [contractId]);
    expect(co.rows[0].status).toBe("sent");
    await s.vendor(`/_control/docusign/${co.rows[0].envelope_id}/completed`, {});
    const after = await s.get(`/api/contracts/${contractId}`);
    expect(after.body.status).toBe("verified");
    expect(after.body.totalCents).toBe(c.body.changeOrder.new_total_cents);
    await s.drainOutbox();
    expect((await s.vendor("/_control/state")).jobs.some((j: any) => j.contractId === contractId)).toBe(true);
  });

  it("applies each webhook once, ignores late ones, and refuses bad signatures", async () => {
    const id = await measuredLead("7 Fieldstone Ct", "replay@example.com");
    const { contractId, envelopeId, intentId } = await signedAndDeposited(id);
    // The same DocuSign event delivered again is a no-op.
    const again = await s.vendor(`/_control/docusign/${envelopeId}/redeliver`, {});
    expect(again.delivered).toBe(200);
    const inbox = await s.db.query("select count(*)::int as n from webhook_inbox where provider = 'docusign' and event_id = $1", [`${envelopeId}-completed`]);
    expect(inbox.rows[0].n).toBe(1);
    // A decline arriving after the signature changes nothing.
    await s.vendor(`/_control/docusign/${envelopeId}/declined`, {});
    expect((await s.get(`/api/contracts/${contractId}`)).body.status).toBe("deposited");
    // A failure event after the payment succeeded changes nothing either.
    await s.vendor(`/_control/stripe/${intentId}/pay`, { fail: true });
    expect((await s.get(`/api/contracts/${contractId}`)).body.payment.status).toBe("succeeded");

    const body = JSON.stringify({ id: "evt_forged", type: "payment_intent.succeeded", data: { object: { id: intentId, amount: 1 } } });
    const forged = await fetch(`${s.apiUrl}/webhooks/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sign("stripe", "wrong-secret", body) }, body });
    expect(forged.status).toBe(401);
    const unsigned = await fetch(`${s.apiUrl}/webhooks/eagleview`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(unsigned.status).toBe(401);
  });

  it("holds the contract when the paid amount isn't the contract's deposit", async () => {
    const id = await measuredLead("19 Fieldstone Ct", "short@example.com");
    const saved = await s.post(`/api/leads/${id}/configurations`, { name: "x", selections: SHINGLE });
    const { body } = await s.post(`/api/configurations/${saved.body.id}/checkout`);
    const env = (await s.vendor("/_control/state")).envelopes.find((e: any) => e.reference === body.contractId);
    await s.vendor(`/_control/docusign/${env.envelopeId}/completed`, {});
    const dep = await s.post(`/api/contracts/${body.contractId}/deposit`);
    await s.vendor(`/_control/stripe/${dep.body.intentId}/pay`, { amountCents: 100 });
    const c = await s.get(`/api/contracts/${body.contractId}`);
    expect(c.body.status).toBe("signed");
    expect(c.body.payment.status).toBe("amount_mismatch");
  });

  it("refuses checkout when the stored quote no longer matches its hash", async () => {
    const id = await measuredLead("23 Fieldstone Ct", "tamper@example.com");
    const saved = await s.post(`/api/leads/${id}/configurations`, { name: "x", selections: SHINGLE });
    await s.db.query("update quotes set body = jsonb_set(body, '{totalCents}', '100') where id = (select quote_id from configurations where id = $1)", [saved.body.id]);
    const res = await s.post(`/api/configurations/${saved.body.id}/checkout`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("quote_tampered");
  });

  it("reprices a saved configuration after its hold ends, on the current price book", async () => {
    const id = await measuredLead("31 Fieldstone Ct", "hold@example.com");
    const saved = await s.post(`/api/leads/${id}/configurations`, { name: "x", selections: SHINGLE });
    const auth = { authorization: `Bearer ${s.config.adminToken}`, "x-admin-user": "estimator@example.com" };
    expect((await s.post("/api/admin/draft/edits", { op: "set", path: ["products", "kestrel_heritage", "unitCostCents"], value: 4200 }, auth)).status).toBe(200);
    expect((await s.post("/api/admin/draft/publish", { note: "Shingle increase" }, auth)).body.version).toBe(3);
    // Inside the hold the saved price stands.
    expect((await s.get(`/api/configurations/resume/${saved.body.resumeToken}`)).body.repriced).toBe(false);
    await s.db.query("update configurations set held_until = now() - interval '1 day' where id = $1", [saved.body.id]);
    const expired = await s.post(`/api/configurations/${saved.body.id}/checkout`);
    expect(expired.body.error).toBe("hold_expired");
    const r = await s.get(`/api/configurations/resume/${saved.body.resumeToken}`);
    expect(r.body.repriced).toBe(true);
    expect(r.body.previousTotalCents).toBe(saved.body.quote.totalCents);
    expect(r.body.quote.priceBookVersion).toBe(3);
    expect(r.body.quote.totalCents).toBeGreaterThan(saved.body.quote.totalCents);
  });

  it("prices from the footprint when there is no imagery, and turns away addresses outside every market", async () => {
    const id = await measuredLead(noImagery, "new@example.com");
    expect((await s.get(`/api/leads/${id}`)).body.measurement.status).toBe("no_result");
    const q = await s.post(`/api/leads/${id}/quotes`, SHINGLE);
    expect(q.status).toBe(200);
    const stored = await s.db.query("select measurement->>'source' as source from quotes where lead_id = $1", [id]);
    expect(stored.rows[0].source).toBe("estimate");

    const out = await s.post("/api/leads", leadBody("5 Harbor Rd", "00099"));
    expect(out.body.serviceable).toBe(false);
    expect(out.body.measurement.status).toBe("none");
    await s.put(`/api/leads/${out.body.id}/answers`, ANSWERS);
    expect((await s.post(`/api/leads/${out.body.id}/quotes`, SHINGLE)).body.error).toBe("out_of_area");
    expect((await s.post("/api/leads", { ...leadBody("5 Harbor Rd", "00012"), consent: false })).status).toBe(400);
  });

  it("retries CRM calls through the outbox when the CRM is down", async () => {
    await s.drainOutbox();
    await s.vendor("/_control/fail/ghl", { count: 2 });
    await s.post("/api/leads", leadBody("41 Larkspur Bend", "00012", { email: "outage@example.com" }));
    expect((await s.drainOutbox()).failed).toBe(1);
    for (let i = 0; i < 2; i++) {
      await s.db.query("update outbox set next_attempt_at = now() where status = 'pending'");
      await s.drainOutbox();
    }
    const row = await s.db.query("select status, attempts from outbox where topic = 'crm.upsert_contact' and payload->>'leadId' = (select id::text from leads where email = 'outage@example.com')");
    expect(row.rows[0]).toEqual({ status: "done", attempts: 3 });
  });

  it("starts lender prequalification and shows the decision", async () => {
    const id = await measuredLead("47 Fieldstone Ct", "loan@example.com");
    const saved = await s.post(`/api/leads/${id}/configurations`, { name: "x", selections: SHINGLE });
    const app = await s.post(`/api/configurations/${saved.body.id}/financing`);
    expect(app.status).toBe(201);
    await s.vendor(`/_control/financing/${app.body.applicationId}/decide`, {});
    const f = await s.get(`/api/configurations/${saved.body.id}/financing`);
    expect(f.body.status).toBe("approved");
    expect(f.body.terms.monthlyPaymentCents).toBeGreaterThan(0);
  });

  it("renders roof previews on sample homes and refuses photos it can't find a roof in", async () => {
    const homes = await s.get("/api/sample-homes");
    expect(homes.body.map((h: any) => h.id)).toEqual(["ranch_hip", "two_story_gable", "craftsman_porch"]);
    const v = await s.post("/api/visualize", { sampleHomeId: "two_story_gable", productCode: "tamsin_standing_seam", colorCode: "barn_red" });
    expect(v.status).toBe(200);
    expect(v.body.image).toMatch(/^data:image\/png;base64,/);
    expect(v.body.polygons.map((p: any) => p.id)).toEqual(["main", "porch"]);
    const again = await s.post("/api/visualize", { sampleHomeId: "two_story_gable", productCode: "tamsin_standing_seam", colorCode: "barn_red" });
    expect(again.body.image).toBe(v.body.image);
    const porchOnly = await s.post("/api/visualize", { sampleHomeId: "two_story_gable", productCode: "tamsin_standing_seam", colorCode: "barn_red", points: [{ x: 480, y: 390 }] });
    expect(porchOnly.body.polygons.map((p: any) => p.id)).toEqual(["porch"]);
    const blank = Buffer.from(await (await import("sharp")).default({ create: { width: 64, height: 48, channels: 3, background: "#888" } }).png().toBuffer()).toString("base64");
    const upload = await s.post("/api/visualize", { photo: `data:image/png;base64,${blank}`, productCode: "kestrel_heritage", colorCode: "driftwood" });
    expect(upload.status).toBe(422);
    expect(upload.body.error).toBe("no_roof_found");
    expect((await s.post("/api/visualize", { sampleHomeId: "ranch_hip", productCode: "kestrel_heritage", colorCode: "barn_red" })).body.error).toBe("color_unavailable");
  });

  it("keeps the admin behind a token and reports measurement accuracy from the past jobs", async () => {
    expect((await s.get("/api/admin/draft")).status).toBe(401);
    const auth = { authorization: `Bearer ${s.config.adminToken}` };
    const bad = await s.post("/api/admin/draft/edits", { op: "set", path: ["markets", "north", "materialsTaxBps"], value: -5 }, auth);
    expect(bad.status).toBe(422);
    expect(bad.body.issues.length).toBeGreaterThan(0);
    const acc = await fetch(`${s.apiUrl}/api/admin/reports/measurement-accuracy`, { headers: auth }).then((r) => r.json());
    expect(acc.jobs).toBeGreaterThanOrEqual(400);
    const history = await s.db.query(`select count(*)::int as n from leads where utm->>'source' = 'history'`);
    expect(history.rows[0].n).toBe(400);
  });
});
