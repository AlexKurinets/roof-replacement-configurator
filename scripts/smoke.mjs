// End-to-end check against the running Compose stack, the way a homeowner and the estimator use it:
// address, instant measurement, questionnaire, live quote, save, resume, sign on the e-signature page,
// pay on the payment page, wait for the full report and the production job, then preview a roof,
// prequalify for financing, and publish a price change from the admin.
// Usage: node scripts/smoke.mjs   (reads ROOF_API_PORT, ROOF_VENDOR_PORT, ROOF_ADMIN_TOKEN)
const API = `http://localhost:${process.env.ROOF_API_PORT ?? 8380}`;
const VENDORS = `http://localhost:${process.env.ROOF_VENDOR_PORT ?? 8381}`;
const TOKEN = process.env.ROOF_ADMIN_TOKEN ?? "local-admin-token";
const run = Date.now().toString(36);

function check(cond, msg) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`ok   ${msg}`);
}

async function call(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    redirect: "manual",
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, json, text, location: res.headers.get("location") };
}
const get = (p, h) => call("GET", p.startsWith("http") ? p : API + p, undefined, h);
const post = (p, b = {}, h) => call("POST", p.startsWith("http") ? p : API + p, b, h);
const form = (url) => fetch(url, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "" });

async function until(what, fn, timeoutMs = 45_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) check(false, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const admin = { authorization: `Bearer ${TOKEN}`, "x-admin-user": "smoke@example.com" };

check((await get("/healthz")).status === 200, "API is healthy");
check((await get("/")).text.includes('<div id="root">'), "web app is served at /");
check((await get("/launcher.js")).text.includes("utm_"), "website launcher script is served");

const lead = await post("/api/leads", {
  firstName: "Avery", lastName: "Whitlock", email: `smoke.${run}@example.com`, phone: "512-555-0142",
  street: "41 Larkspur Bend", city: "Calloway Springs", state: "TX", zip: "00012", consent: true,
  utm: { utm_source: "smoke" },
});
check(lead.status === 201 && lead.json.serviceable, "lead created in a served market");
const id = lead.json.id;
const answers = { layersToRemove: 1, softSpots: "none", pipeBoots: 3, skylights: 0, chimneys: 0, roofShape: "hip", steepSections: "none", pitchGuess: "medium" };
check((await call("PUT", `${API}/api/leads/${id}/answers`, answers)).status === 200, "questionnaire saved while measuring");
const measured = await until("instant measurement", async () => {
  const l = (await get(`/api/leads/${id}`)).json;
  return l.measurement.status !== "pending" && l;
});
check(measured.measurement.status === "ready", `instant measurement arrived: ${measured.measurement.squares} squares`);

const catalog = (await get(`/api/leads/${id}/catalog`)).json;
const selections = { system: "shingle", productCode: "kestrel_heritage", colorCode: "driftwood", underlaymentCode: "und_synthetic", accessories: ["ridge_vent"], warrantyCode: "kestrel_matched" };
const quote = await post(`/api/leads/${id}/quotes`, selections);
check(quote.status === 200 && quote.json.totalCents > 0, `quote priced on version ${quote.json.priceBookVersion}: $${(quote.json.totalCents / 100).toFixed(2)}`);
check(quote.json.adjustments.length === 3, "system warranty swapped in the maker's components");
check(catalog.systems.length === 2, "catalog lists shingle and metal");

const saved = await post(`/api/leads/${id}/configurations`, { name: "Heritage in driftwood", selections });
check(saved.status === 201, "configuration saved");
check((await get(`/api/configurations/resume/${saved.json.resumeToken}`)).json.quote.totalCents === saved.json.quote.totalCents, "resume link returns the held price");

const checkout = await post(`/api/configurations/${saved.json.id}/checkout`);
check(checkout.status === 201, "checkout started");
const contractId = checkout.json.contractId;
const signingPage = await get(checkout.json.signingUrl);
check(signingPage.status === 200 && signingPage.text.includes("Sign"), "e-signature page renders");
check((await post(`/api/contracts/${contractId}/deposit`)).json.error === "not_signed", "deposit refused before signing");
const envelopeId = checkout.json.signingUrl.split("/").pop();
const signed = await form(`${VENDORS}/docusign/sign/${envelopeId}/completed`);
check(signed.status === 303, "signed on the e-signature page and sent back");
await until("signed contract", async () => (await get(`/api/contracts/${contractId}`)).json.status === "signed");

const deposit = await post(`/api/contracts/${contractId}/deposit`);
check(deposit.json.amountCents === saved.json.quote.depositCents, `deposit of $${(deposit.json.amountCents / 100).toFixed(2)} comes from the contract`);
check((await get(deposit.json.checkoutUrl)).text.includes("Pay by bank"), "payment page renders");
const paid = await form(`${VENDORS}/stripe/checkout/${deposit.json.intentId}/pay?method=us_bank_account`);
check(paid.status === 303, "paid by bank on the payment page");

const after = await until("full report and verification", async () => {
  const c = (await get(`/api/contracts/${contractId}`)).json;
  return ["verified", "change_order"].includes(c.status) && c;
}, 60_000);
if (after.status === "change_order") {
  await until("change order envelope", async () => {
    const env = (await get(`${VENDORS}/_control/state`)).json.envelopes.find((e) => e.reference === after.changeOrder.id);
    return env && (await post(`${VENDORS}/_control/docusign/${env.envelopeId}/completed`)).json.delivered === 200;
  });
}
const done = await until("production job", async () => {
  const c = (await get(`/api/contracts/${contractId}`)).json;
  return c.status === "verified" && c.productionJobId && c;
}, 30_000);
check(true, `contract verified (${after.status === "change_order" ? "after a change order" : "within tolerance"}), production job ${done.productionJobId}`);
const contact = (await get(`${VENDORS}/_control/state`)).json.contacts.find((c) => c.email === `smoke.${run}@example.com`);
check(contact.stages.at(-1).stage === "Sold", `CRM stages: ${contact.stages.map((s) => s.stage).join(" > ")}`);
const pdf = await fetch(`${API}/api/contracts/${contractId}/pdf`);
check(pdf.headers.get("content-type") === "application/pdf", "contract PDF downloads");

const preview = await post("/api/visualize", { sampleHomeId: "craftsman_porch", productCode: "kestrel_heritage", colorCode: "driftwood" });
check(preview.status === 200 && preview.json.polygons.length === 2, "roof preview rendered on a sample home");

const fin = await post(`/api/configurations/${saved.json.id}/financing`);
await form(`${VENDORS}/financing/apply/${fin.json.applicationId}/submit`);
const decision = await until("lender decision", async () => (await get(`/api/configurations/${saved.json.id}/financing`)).json?.status === "approved" && true);
check(decision, "lender prequalification approved by webhook");

check((await get("/api/admin/draft")).status === 401, "admin refuses requests without the token");
const before = (await get("/api/admin/price-books", admin)).json[0].version;
const draft = (await get("/api/admin/draft", admin)).json;
const cost = draft.doc.products.find((p) => p.code === "wrenfield_classic").unitCostCents;
check((await post("/api/admin/draft/edits", { op: "set", path: ["products", "wrenfield_classic", "unitCostCents"], value: cost + 100 }, admin)).status === 200, "draft price edited");
const pub = await post("/api/admin/draft/publish", { note: `smoke ${run}` }, admin);
check(pub.json.version === before + 1, `published price book version ${pub.json.version}`);

const acc = (await get("/api/admin/reports/measurement-accuracy", admin)).json;
check(acc.jobs >= 400 && acc.withinShare >= 0.84 && acc.withinShare <= 0.86, `measurement accuracy: ${acc.withinCount} of ${acc.jobs} within 5%`);
console.log("smoke passed");
