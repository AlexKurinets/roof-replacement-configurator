import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderChangeOrder, renderContract } from "../src/documents/contract.js";
import { priceConfiguration } from "../src/pricing/engine.js";
import { seedPriceBook } from "../src/pricing/seedBook.js";
import { backoffSeconds } from "../src/services/outbox.js";
import { type Provider, sign, STRIPE_TOLERANCE_S, verify } from "../src/webhooks/signatures.js";

describe("webhook signatures", () => {
  const body = JSON.stringify({ id: "evt_1", amount: 163000 });
  for (const p of ["eagleview", "docusign", "stripe", "financing"] as Provider[]) {
    it(`${p}: accepts its own signature and rejects a changed body or another secret`, () => {
      const header = sign(p, "s3cret", body, 1_800_000_000);
      expect(verify(p, "s3cret", body, header, 1_800_000_000)).toBe(true);
      expect(verify(p, "s3cret", body.replace("163000", "16300"), header, 1_800_000_000)).toBe(false);
      expect(verify(p, "other", body, header, 1_800_000_000)).toBe(false);
      expect(verify(p, "s3cret", body, undefined, 1_800_000_000)).toBe(false);
      expect(verify(p, "s3cret", body, "garbage", 1_800_000_000)).toBe(false);
    });
  }

  it("stripe: refuses a replayed signature older than the tolerance", () => {
    const header = sign("stripe", "s3cret", body, 1_800_000_000);
    expect(verify("stripe", "s3cret", body, header, 1_800_000_000 + STRIPE_TOLERANCE_S)).toBe(true);
    expect(verify("stripe", "s3cret", body, header, 1_800_000_000 + STRIPE_TOLERANCE_S + 1)).toBe(false);
  });
});

describe("contract documents", () => {
  const quote = priceConfiguration({
    version: 2,
    book: seedPriceBook(),
    marketCode: "north",
    measurement: { source: "verified", facets: [{ areaSqFt: 2800, pitchRise: 6 }], eavesFt: 210, rakesFt: 0, ridgesFt: 30, hipsFt: 80, valleysFt: 0, wallFlashingFt: 0, stories: 1 },
    answers: { layersToRemove: 1, softSpots: "some", pipeBoots: 3, skylights: 0, chimneys: 0, roofShape: "hip", steepSections: "none", pitchGuess: "medium" },
    selections: { system: "shingle", productCode: "kestrel_heritage", colorCode: "driftwood", underlaymentCode: "und_synthetic", accessories: [], warrantyCode: "kestrel_matched" },
  });
  const customer = { name: "Avery Whitlock", email: "avery@example.com", address: "41 Larkspur Bend, Calloway Springs, TX 00012" };

  it("renders a contract that carries the quote hash and is byte-stable for the same input", async () => {
    const a = await renderContract({ contractId: "c-1", customer, quote, toleranceBps: 500 });
    const b = await renderContract({ contractId: "c-1", customer, quote, toleranceBps: 500 });
    expect(Buffer.from(a).subarray(0, 5).toString()).toBe("%PDF-");
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const doc = await PDFDocument.load(a);
    expect(doc.getSubject()).toContain(quote.hash);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it("renders a change order", async () => {
    const pdf = await renderChangeOrder({ changeOrderId: "co-1", contractId: "c-1", customer, previousTotalCents: quote.totalCents - 90_000, quote });
    expect((await PDFDocument.load(pdf)).getSubject()).toContain("change order co-1");
  });
});

describe("outbox backoff", () => {
  it("grows with each attempt and caps at an hour", () => {
    expect([1, 2, 3, 4].map(backoffSeconds)).toEqual([30, 120, 270, 480]);
    expect(backoffSeconds(50)).toBe(3600);
  });
});
