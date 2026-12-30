// Webhook signing in each vendor's style. The API verifies; the stand-ins sign.
import { createHmac, timingSafeEqual } from "node:crypto";

export type Provider = "eagleview" | "docusign" | "stripe" | "financing";

export const SIGNATURE_HEADER: Record<Provider, string> = {
  eagleview: "x-ev-signature",
  docusign: "x-docusign-signature-1",
  stripe: "stripe-signature",
  financing: "x-signature",
};

/** Stripe-style signatures carry a timestamp; older than this and the event is refused. */
export const STRIPE_TOLERANCE_S = 300;

function hmac(secret: string, body: string): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

function same(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sign(provider: Provider, secret: string, body: string, nowS = Math.floor(Date.now() / 1000)): string {
  switch (provider) {
    case "docusign":
      return hmac(secret, body).toString("base64");
    case "stripe":
      return `t=${nowS},v1=${hmac(secret, `${nowS}.${body}`).toString("hex")}`;
    default:
      return hmac(secret, body).toString("hex");
  }
}

export function verify(
  provider: Provider,
  secret: string,
  body: string,
  header: string | undefined,
  nowS = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  try {
    switch (provider) {
      case "docusign":
        return same(Buffer.from(header, "base64"), hmac(secret, body));
      case "stripe": {
        const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]));
        const t = Number(parts.t);
        if (!Number.isFinite(t) || Math.abs(nowS - t) > STRIPE_TOLERANCE_S || !parts.v1) return false;
        return same(Buffer.from(parts.v1, "hex"), hmac(secret, `${t}.${body}`));
      }
      default:
        return same(Buffer.from(header, "hex"), hmac(secret, body));
    }
  } catch {
    return false;
  }
}
