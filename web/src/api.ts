export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: any,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await fetch(path, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = body?.message ?? body?.issues?.map((i: any) => `${i.path}: ${i.message}`).join("; ") ?? res.statusText;
    throw new ApiError(res.status, body?.error ?? "error", msg, body);
  }
  return body as T;
}

export function money(cents: number | null | undefined, whole = false): string {
  if (cents === null || cents === undefined) return "";
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  });
}

export interface Quote {
  quoteId: string;
  priceBookVersion: number;
  roof: { squares: number; squaresWithWaste: number; wasteBps: number; complexity: string; predominantPitch: number; stories: number };
  lines: { group: string; code: string; description: string; qty: number; unit: string; priceCents: number }[];
  groups: { group: string; priceCents: number }[];
  adjustments: string[];
  needsReview: string[];
  decking: { includedSheets: number; perSheetCents: number };
  totalCents: number;
  depositCents: number;
}

export interface Selections {
  system: "shingle" | "metal";
  productCode: string;
  colorCode: string;
  underlaymentCode: string;
  accessories: string[];
  warrantyCode: string;
}
