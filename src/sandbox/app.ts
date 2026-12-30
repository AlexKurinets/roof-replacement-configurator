// Stand-ins for every vendor the configurator talks to: address validation and property records,
// EagleView (instant property data and full reports), DocuSign, Stripe, GoHighLevel, AccuLynx,
// a lender's prequalification, and a roof segmentation model. Each speaks a small subset of the
// real API's shape, keeps its state in memory, and signs its webhooks the way the vendor does.
// Nothing here talks to a real vendor.
import Fastify, { type FastifyInstance } from "fastify";
import type { RoofPolygon } from "../adapters/vendors.js";
import { pointInPolygon } from "../visualize/composite.js";
import { pixelFingerprint, SAMPLE_HOMES, sampleHomePng } from "../visualize/sampleHomes.js";
import { type Provider, SIGNATURE_HEADER, sign } from "../webhooks/signatures.js";
import { addressKey, instantFor, rng, trueRoof } from "./roofWorld.js";

export interface SandboxOptions {
  publicUrl: string;
  /** Base URL of the configurator API, for DocuSign, Stripe and lender webhooks. */
  webhookUrl: string;
  secrets: Record<Provider, string>;
  /** Milliseconds before EagleView calls back; negative means only on /_control/eagleview/deliver. */
  instantDelayMs: number;
  reportDelayMs: number;
}

interface Order {
  orderId: string;
  kind: "property" | "report";
  key: string;
  callbackUrl: string;
  reference: string;
  delivered: boolean;
}

const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;max-width:520px;margin:40px auto;padding:0 16px;color:#1d2733}
.box{border:1px solid #cdd6e0;border-radius:10px;padding:20px}.tag{font-size:12px;color:#6b7785;text-transform:uppercase;letter-spacing:.06em}
button{font-size:16px;padding:10px 18px;border-radius:8px;border:0;margin:6px 6px 0 0;cursor:pointer}
.go{background:#1f6feb;color:#fff}.no{background:#e8edf2;color:#1d2733}</style></head>
<body><div class="tag">Vendor stand-in (synthetic)</div><div class="box">${body}</div></body></html>`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

export async function buildSandbox(opts: SandboxOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024 });
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  let seq = 0;
  const id = (prefix: string) => `${prefix}_${(++seq).toString().padStart(5, "0")}`;
  const orders = new Map<string, Order>();
  const reportByReference = new Map<string, string>();
  const envelopes = new Map<string, any>();
  const intents = new Map<string, any>();
  const contacts = new Map<string, any>();
  const jobs = new Map<string, any>();
  const applications = new Map<string, any>();
  const webhookLog: { provider: Provider; url: string; status: number; type: string }[] = [];
  const failNext: Record<string, number> = {};

  const fingerprints = new Map<string, RoofPolygon[]>();
  for (const h of SAMPLE_HOMES) fingerprints.set(await pixelFingerprint(await sampleHomePng(h.id)), h.polygons);

  async function send(provider: Provider, url: string, payload: Record<string, unknown>): Promise<number> {
    const body = JSON.stringify(payload);
    let status = 0;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", [SIGNATURE_HEADER[provider]]: sign(provider, opts.secrets[provider], body) },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
    } catch {
      status = 0;
    }
    webhookLog.push({ provider, url, status, type: String(payload.type ?? payload.status ?? payload.decision ?? "") });
    return status;
  }

  function maybeFail(vendor: string) {
    if ((failNext[vendor] ?? 0) > 0) {
      failNext[vendor]--;
      const err = new Error(`${vendor} stand-in: simulated outage`) as Error & { statusCode: number };
      err.statusCode = 503;
      throw err;
    }
  }

  async function deliver(order: Order, attempt = 1): Promise<number> {
    if (order.delivered) return 200;
    const roof = trueRoof(order.key);
    let payload: Record<string, unknown>;
    if (order.kind === "property") {
      const inst = instantFor(roof, order.key);
      payload = inst
        ? { eventId: `ev_${order.orderId}`, type: "property_data.completed", orderId: order.orderId, reference: order.reference, result: inst }
        : { eventId: `ev_${order.orderId}`, type: "property_data.no_result", orderId: order.orderId, reference: order.reference };
    } else {
      payload = { eventId: `ev_${order.orderId}`, type: "report.completed", orderId: order.orderId, reference: order.reference, result: roof.report };
    }
    const status = await send("eagleview", order.callbackUrl, payload);
    if (status >= 200 && status < 300) order.delivered = true;
    else if (attempt < 5) setTimeout(() => void deliver(order, attempt + 1), 2000 * attempt).unref();
    return status;
  }

  function schedule(order: Order, delay: number) {
    if (delay >= 0) setTimeout(() => void deliver(order), delay).unref();
  }

  app.get("/healthz", async () => ({ ok: true }));

  // ---------------------------------------------------------------- address and property
  app.post("/address/validate", async (req) => {
    maybeFail("address");
    const a = req.body as { street: string; city: string; state: string; zip: string };
    const key = addressKey(a.street, a.zip);
    const next = rng(`geo:${key}`);
    const title = (s: string) => s.trim().replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      street: title(a.street),
      city: title(a.city),
      state: a.state.trim().toUpperCase(),
      zip: a.zip.trim(),
      lat: 30 + next() * 3,
      lng: -98 + next() * 3,
      deliverable: /^\d+\s+\S+/.test(a.street.trim()) && /^\d{5}$/.test(a.zip.trim()),
    };
  });
  app.post("/property/lookup", async (req) => {
    const a = req.body as { street: string; zip: string };
    return { found: true, record: trueRoof(addressKey(a.street, a.zip)).property };
  });

  // ---------------------------------------------------------------- EagleView
  app.post("/eagleview/property-data/orders", async (req) => {
    maybeFail("eagleview");
    const b = req.body as { street: string; zip: string; callbackUrl: string; reference: string };
    const order: Order = { orderId: id("pd"), kind: "property", key: addressKey(b.street, b.zip), callbackUrl: b.callbackUrl, reference: b.reference, delivered: false };
    orders.set(order.orderId, order);
    schedule(order, opts.instantDelayMs);
    return { orderId: order.orderId };
  });
  app.post("/eagleview/reports/orders", async (req) => {
    maybeFail("eagleview");
    const b = req.body as { street: string; zip: string; callbackUrl: string; reference: string };
    const existing = reportByReference.get(b.reference);
    if (existing) return { orderId: existing, duplicate: true };
    const order: Order = { orderId: id("rpt"), kind: "report", key: addressKey(b.street, b.zip), callbackUrl: b.callbackUrl, reference: b.reference, delivered: false };
    orders.set(order.orderId, order);
    reportByReference.set(b.reference, order.orderId);
    schedule(order, opts.reportDelayMs);
    return { orderId: order.orderId };
  });

  // ---------------------------------------------------------------- DocuSign
  app.post("/docusign/envelopes", async (req) => {
    maybeFail("docusign");
    const b = req.body as any;
    const envelopeId = id("env");
    envelopes.set(envelopeId, { ...b, envelopeId, status: "sent" });
    return { envelopeId, signingUrl: `${opts.publicUrl}/docusign/sign/${envelopeId}` };
  });
  app.get<{ Params: { id: string } }>("/docusign/envelopes/:id/document", async (req, reply) => {
    const env = envelopes.get(req.params.id);
    if (!env) return reply.status(404).send({ error: "not_found" });
    return reply.type("application/pdf").send(Buffer.from(env.pdfBase64, "base64"));
  });
  app.get<{ Params: { id: string } }>("/docusign/sign/:id", async (req, reply) => {
    const env = envelopes.get(req.params.id);
    if (!env) return reply.status(404).type("text/html").send(page("Not found", "<p>No such envelope.</p>"));
    const done = env.status !== "sent";
    return reply.type("text/html").send(
      page(
        "Sign your document",
        `<h2>${esc(env.subject)}</h2><p>Signer: ${esc(env.signerName)} (${esc(env.signerEmail)})</p>
         <p><a href="/docusign/envelopes/${env.envelopeId}/document" target="_blank">Review the document (PDF)</a></p>
         ${done ? `<p>This envelope is ${esc(env.status)}.</p>` : `<form method="post" action="/docusign/sign/${env.envelopeId}/completed" style="display:inline"><button class="go">Sign</button></form>
         <form method="post" action="/docusign/sign/${env.envelopeId}/declined" style="display:inline"><button class="no">Decline</button></form>`}`,
      ),
    );
  });
  async function finishEnvelope(envelopeId: string, status: "completed" | "declined") {
    const env = envelopes.get(envelopeId);
    if (!env) return { found: false, delivered: 0 };
    if (env.status === "sent") env.status = status;
    const delivered = await send("docusign", `${opts.webhookUrl}/webhooks/docusign`, {
      eventId: `${envelopeId}-${status}`,
      envelopeId,
      // The requested status, even if the envelope already finished: lets tests send late events.
      status,
      completedAt: new Date().toISOString(),
    });
    return { found: true, env, delivered };
  }
  app.post<{ Params: { id: string; status: "completed" | "declined" } }>("/docusign/sign/:id/:status", async (req, reply) => {
    const out = await finishEnvelope(req.params.id, req.params.status);
    if (!out.found) return reply.status(404).send({ error: "not_found" });
    return reply.redirect(out.env.returnUrl, 303);
  });
  app.post<{ Params: { id: string; status: "completed" | "declined" } }>("/_control/docusign/:id/:status", async (req, reply) => {
    const out = await finishEnvelope(req.params.id, req.params.status);
    if (!out.found) return reply.status(404).send({ error: "not_found" });
    return { delivered: out.delivered };
  });
  app.post<{ Params: { id: string } }>("/_control/docusign/:id/redeliver", async (req, reply) => {
    const env = envelopes.get(req.params.id);
    if (!env) return reply.status(404).send({ error: "not_found" });
    const delivered = await send("docusign", `${opts.webhookUrl}/webhooks/docusign`, { eventId: `${env.envelopeId}-${env.status}`, envelopeId: env.envelopeId, status: env.status });
    return { delivered };
  });

  // ---------------------------------------------------------------- Stripe
  app.post("/stripe/payment_intents", async (req) => {
    maybeFail("stripe");
    const b = req.body as { amountCents: number; contractId: string; email: string; returnUrl: string };
    const intentId = id("pi");
    intents.set(intentId, { ...b, intentId, status: "requires_payment_method" });
    return { intentId, checkoutUrl: `${opts.publicUrl}/stripe/checkout/${intentId}` };
  });
  app.get<{ Params: { id: string } }>("/stripe/checkout/:id", async (req, reply) => {
    const pi = intents.get(req.params.id);
    if (!pi) return reply.status(404).type("text/html").send(page("Not found", "<p>No such payment.</p>"));
    const ach = Math.min(500, Math.round(pi.amountCents * 0.008));
    const card = Math.round(pi.amountCents * 0.029) + 30;
    return reply.type("text/html").send(
      page(
        "Pay your deposit",
        `<h2>Deposit ${money(pi.amountCents)}</h2><p>${esc(pi.email)}</p>
         ${pi.status === "succeeded" ? "<p>Paid.</p>" : `<form method="post" action="/stripe/checkout/${pi.intentId}/pay?method=us_bank_account" style="display:inline"><button class="go">Pay by bank (ACH)</button></form>
         <form method="post" action="/stripe/checkout/${pi.intentId}/pay?method=card" style="display:inline"><button class="no">Pay by card</button></form>
         <p style="font-size:13px;color:#6b7785">Processing cost to the roofer at standard rates: ${money(ach)} by bank, ${money(card)} by card.</p>`}`,
      ),
    );
  });
  async function pay(intentId: string, method: string, opt: { amountCents?: number; fail?: boolean } = {}) {
    const pi = intents.get(intentId);
    if (!pi) return { found: false, delivered: 0 };
    pi.status = opt.fail ? "requires_payment_method" : "succeeded";
    const delivered = await send("stripe", `${opts.webhookUrl}/webhooks/stripe`, {
      id: id("evt"),
      type: opt.fail ? "payment_intent.payment_failed" : "payment_intent.succeeded",
      data: { object: { id: intentId, amount: opt.amountCents ?? pi.amountCents, payment_method_type: method, metadata: { contractId: pi.contractId } } },
    });
    return { found: true, pi, delivered };
  }
  app.post<{ Params: { id: string }; Querystring: { method?: string } }>("/stripe/checkout/:id/pay", async (req, reply) => {
    const out = await pay(req.params.id, req.query.method ?? "card");
    if (!out.found) return reply.status(404).send({ error: "not_found" });
    return reply.redirect(out.pi.returnUrl, 303);
  });
  app.post<{ Params: { id: string } }>("/_control/stripe/:id/pay", async (req, reply) => {
    const b = (req.body ?? {}) as { method?: string; amountCents?: number; fail?: boolean };
    const out = await pay(req.params.id, b.method ?? "card", b);
    if (!out.found) return reply.status(404).send({ error: "not_found" });
    return { delivered: out.delivered };
  });

  // ---------------------------------------------------------------- GoHighLevel and AccuLynx
  app.post("/ghl/contacts", async (req) => {
    maybeFail("ghl");
    const b = req.body as any;
    const existing = contacts.get(b.email);
    const contact = { ...(existing ?? { contactId: id("ghl"), stages: [] }), ...b };
    contacts.set(b.email, contact);
    return { contactId: contact.contactId };
  });
  app.post("/ghl/opportunities/stage", async (req, reply) => {
    maybeFail("ghl");
    const b = req.body as { email: string; stage: string; valueCents?: number };
    const c = contacts.get(b.email);
    if (!c) return reply.status(404).send({ error: "contact_not_found" });
    c.stages.push({ stage: b.stage, valueCents: b.valueCents ?? null });
    return { ok: true };
  });
  app.post("/acculynx/jobs", async (req) => {
    maybeFail("acculynx");
    const b = req.body as any;
    const existing = jobs.get(b.contractId);
    if (existing) return { jobId: existing.jobId, duplicate: true };
    const job = { ...b, jobId: id("job") };
    jobs.set(b.contractId, job);
    return { jobId: job.jobId };
  });

  // ---------------------------------------------------------------- lender prequalification
  app.post("/financing/applications", async (req) => {
    maybeFail("financing");
    const b = req.body as any;
    const applicationId = id("fin");
    applications.set(applicationId, { ...b, applicationId, status: "started" });
    return { applicationId, url: `${opts.publicUrl}/financing/apply/${applicationId}` };
  });
  app.get<{ Params: { id: string } }>("/financing/apply/:id", async (req, reply) => {
    const a = applications.get(req.params.id);
    if (!a) return reply.status(404).type("text/html").send(page("Not found", "<p>No such application.</p>"));
    return reply.type("text/html").send(
      page(
        "Check your rate",
        `<h2>Financing for ${money(a.amountCents)}</h2><p>${esc(a.name)}. Checking your rate is a soft credit pull and doesn't affect your score.</p>
         <form method="post" action="/financing/apply/${a.applicationId}/submit"><button class="go">Check my rate</button></form>`,
      ),
    );
  });
  async function decide(applicationId: string, decision?: string) {
    const a = applications.get(applicationId);
    if (!a) return { found: false, delivered: 0 };
    const d = decision ?? (a.amountCents <= 6_500_000 ? "approved" : "declined");
    const aprBps = 999;
    const months = 120;
    const r = aprBps / 10_000 / 12;
    const monthly = Math.round((a.amountCents * r) / (1 - Math.pow(1 + r, -months)));
    a.status = d;
    const delivered = await send("financing", `${opts.webhookUrl}/webhooks/financing`, {
      eventId: `${applicationId}-${d}`,
      applicationId,
      decision: d,
      terms: d === "approved" ? { aprBps, termMonths: months, monthlyPaymentCents: monthly } : null,
    });
    return { found: true, a, delivered };
  }
  app.post<{ Params: { id: string } }>("/financing/apply/:id/submit", async (req, reply) => {
    const out = await decide(req.params.id);
    if (!out.found) return reply.status(404).send({ error: "not_found" });
    return reply.redirect(out.a.returnUrl, 303);
  });
  app.post<{ Params: { id: string } }>("/_control/financing/:id/decide", async (req, reply) => {
    const out = await decide(req.params.id, (req.body as { decision?: string } | undefined)?.decision);
    if (!out.found) return reply.status(404).send({ error: "not_found" });
    return { delivered: out.delivered };
  });

  // ---------------------------------------------------------------- segmentation model
  app.post("/segment", async (req, reply) => {
    maybeFail("segmentation");
    const b = req.body as { imageBase64: string; points?: { x: number; y: number }[] };
    const polygons = fingerprints.get(await pixelFingerprint(Buffer.from(b.imageBase64, "base64")));
    if (!polygons) return reply.status(422).send({ error: "no_roof_found" });
    const pts = b.points ?? [];
    const chosen = pts.length ? polygons.filter((p) => pts.some((pt) => pointInPolygon(pt.x, pt.y, p.points))) : polygons;
    return { polygons: chosen };
  });

  // ---------------------------------------------------------------- control
  app.post("/_control/eagleview/deliver", async () => {
    let delivered = 0;
    for (const o of orders.values()) if (!o.delivered && (await deliver(o)) < 300) delivered++;
    return { delivered };
  });
  app.post<{ Params: { orderId: string } }>("/_control/eagleview/:orderId/redeliver", async (req, reply) => {
    const o = orders.get(req.params.orderId);
    if (!o) return reply.status(404).send({ error: "not_found" });
    o.delivered = false;
    return { status: await deliver(o) };
  });
  app.post<{ Params: { vendor: string } }>("/_control/fail/:vendor", async (req) => {
    failNext[req.params.vendor] = Number((req.body as { count?: number } | undefined)?.count ?? 1);
    return { failNext };
  });
  app.get("/_control/state", async () => ({
    contacts: [...contacts.values()],
    jobs: [...jobs.values()].map(({ scope, ...j }) => ({ ...j, scopeLines: scope?.length ?? 0 })),
    envelopes: [...envelopes.values()].map(({ pdfBase64, ...e }) => e),
    intents: [...intents.values()],
    orders: [...orders.values()],
    applications: [...applications.values()],
    webhooks: webhookLog,
  }));

  return app;
}
