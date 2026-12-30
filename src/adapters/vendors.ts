// One adapter per vendor, behind interfaces the services use. In production each pointed at the
// vendor's API; here every one points at the stand-in service (src/sandbox), which speaks a small,
// similar subset. Swapping a vendor means writing one adapter, not touching the services.
import type { PropertyRecord } from "../measurement/instant.js";

export class VendorError extends Error {
  constructor(
    public vendor: string,
    public status: number,
    message: string,
  ) {
    super(`${vendor}: ${message}`);
  }
}

export interface AddressInput {
  street: string;
  city: string;
  state: string;
  zip: string;
}

export interface ValidatedAddress extends AddressInput {
  lat: number;
  lng: number;
  deliverable: boolean;
}

export interface Point {
  x: number;
  y: number;
}

export interface RoofPolygon {
  id: string;
  label: string;
  points: [number, number][];
}

export interface Vendors {
  address: { validate(a: AddressInput): Promise<ValidatedAddress> };
  property: { lookup(a: AddressInput): Promise<PropertyRecord | null> };
  eagleview: {
    orderPropertyData(o: { street: string; zip: string; callbackUrl: string; reference: string }): Promise<{ orderId: string }>;
    orderReport(o: { street: string; zip: string; callbackUrl: string; reference: string }): Promise<{ orderId: string }>;
  };
  docusign: {
    createEnvelope(e: {
      pdfBase64: string;
      signerName: string;
      signerEmail: string;
      returnUrl: string;
      reference: string;
      subject: string;
    }): Promise<{ envelopeId: string; signingUrl: string }>;
  };
  stripe: {
    createPaymentIntent(p: { amountCents: number; contractId: string; email: string; returnUrl: string }): Promise<{ intentId: string; checkoutUrl: string }>;
  };
  ghl: {
    upsertContact(c: { firstName: string; lastName: string; email: string; phone: string; address: string; tags: string[]; source: Record<string, string> }): Promise<{ contactId: string }>;
    moveStage(m: { email: string; stage: string; valueCents?: number }): Promise<void>;
  };
  acculynx: {
    createJob(j: { contractId: string; customer: string; address: string; totalCents: number; scope: string[] }): Promise<{ jobId: string }>;
  };
  financing: {
    startApplication(a: { amountCents: number; reference: string; name: string; email: string; returnUrl: string }): Promise<{ applicationId: string; url: string }>;
  };
  segmentation: {
    segment(s: { imageBase64: string; points: Point[] }): Promise<{ polygons: RoofPolygon[] }>;
  };
}

async function call<T>(vendor: string, url: string, body?: unknown, timeoutMs = 10_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new VendorError(vendor, 0, (err as Error).message);
  }
  const text = await res.text();
  if (!res.ok) throw new VendorError(vendor, res.status, text.slice(0, 300));
  return (text ? JSON.parse(text) : {}) as T;
}

export function httpVendors(baseUrl: string): Vendors {
  const u = (p: string) => `${baseUrl.replace(/\/$/, "")}${p}`;
  return {
    address: { validate: (a) => call("address", u("/address/validate"), a) },
    property: {
      lookup: async (a) => {
        const r = await call<{ found: boolean; record?: PropertyRecord }>("property", u("/property/lookup"), a);
        return r.found && r.record ? r.record : null;
      },
    },
    eagleview: {
      orderPropertyData: (o) => call("eagleview", u("/eagleview/property-data/orders"), o),
      orderReport: (o) => call("eagleview", u("/eagleview/reports/orders"), o),
    },
    docusign: { createEnvelope: (e) => call("docusign", u("/docusign/envelopes"), e) },
    stripe: { createPaymentIntent: (p) => call("stripe", u("/stripe/payment_intents"), p) },
    ghl: {
      upsertContact: (c) => call("ghl", u("/ghl/contacts"), c),
      moveStage: async (m) => {
        await call("ghl", u("/ghl/opportunities/stage"), m);
      },
    },
    acculynx: { createJob: (j) => call("acculynx", u("/acculynx/jobs"), j) },
    financing: { startApplication: (a) => call("financing", u("/financing/applications"), a) },
    segmentation: { segment: (s) => call("segmentation", u("/segment"), s, 30_000) },
  };
}
