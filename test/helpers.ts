import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { httpVendors } from "../src/adapters/vendors.js";
import { buildApp } from "../src/api/app.js";
import { type Config, loadConfig } from "../src/config.js";
import { createPool, type Db, migrate } from "../src/db/pool.js";
import { buildSandbox, type SandboxOptions } from "../src/sandbox/app.js";
import { seed } from "../src/seed/seed.js";
import type { Ctx } from "../src/services/homeowner.js";
import { drain } from "../src/services/outbox.js";
import { clearVersionCache } from "../src/services/priceBooks.js";
import { handlers } from "../src/worker/handlers.js";

export const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgres://roof:roof@localhost:5663/roof_test";

export async function freshDb(withSeed = true): Promise<Db> {
  const db = createPool(TEST_DB);
  await db.query("drop schema if exists public cascade; create schema public;");
  clearVersionCache();
  await migrate(db);
  if (withSeed) await seed(db);
  return db;
}

export interface Stack {
  db: Db;
  ctx: Ctx;
  config: Config;
  api: FastifyInstance;
  apiUrl: string;
  vendorUrl: string;
  get: (path: string) => Promise<{ status: number; body: any }>;
  post: (path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  put: (path: string, body: unknown) => Promise<{ status: number; body: any }>;
  vendor: (path: string, body?: unknown) => Promise<any>;
  drainOutbox: () => Promise<{ done: number; failed: number; dead: number }>;
  close: () => Promise<void>;
}

async function json(res: Response) {
  const text = await res.text();
  try {
    return { status: res.status, body: text ? JSON.parse(text) : null };
  } catch {
    return { status: res.status, body: text };
  }
}

/** API and vendor stand-ins in this process, on free ports, against a freshly seeded database. */
export async function startStack(): Promise<Stack> {
  const db = await freshDb();
  const base = loadConfig({});
  const sbOpts: SandboxOptions = { publicUrl: "", webhookUrl: "", secrets: base.secrets, instantDelayMs: -1, reportDelayMs: -1 };
  const sandbox = await buildSandbox(sbOpts);
  await sandbox.listen({ host: "127.0.0.1", port: 0 });
  const vendorUrl = `http://127.0.0.1:${(sandbox.server.address() as AddressInfo).port}`;
  const config: Config = { ...base, databaseUrl: TEST_DB, vendorBaseUrl: vendorUrl, publicApiUrl: "", publicWebUrl: "http://web.example.com" };
  const ctx: Ctx = { db, vendors: httpVendors(vendorUrl), config };
  const api = buildApp(ctx, { serveWeb: false });
  await api.listen({ host: "127.0.0.1", port: 0 });
  const apiUrl = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
  // Both sides read these at call time, so filling them in after listen is enough.
  config.publicApiUrl = apiUrl;
  sbOpts.publicUrl = vendorUrl;
  sbOpts.webhookUrl = apiUrl;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${apiUrl}${path}`, {
      method,
      headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(json);
  return {
    db,
    ctx,
    config,
    api,
    apiUrl,
    vendorUrl,
    get: (p) => call("GET", p),
    post: (p, b, h) => call("POST", p, b ?? {}, h),
    put: (p, b) => call("PUT", p, b),
    vendor: async (p, b) => {
      const res = await fetch(`${vendorUrl}${p}`, {
        method: b === undefined ? "GET" : "POST",
        headers: b === undefined ? {} : { "content-type": "application/json" },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      return (await json(res)).body;
    },
    drainOutbox: () => drain(db, handlers(ctx.vendors, config)),
    close: async () => {
      await api.close();
      await sandbox.close();
      await db.end();
    },
  };
}

export const ANSWERS = {
  layersToRemove: 1,
  softSpots: "none",
  pipeBoots: 3,
  skylights: 0,
  chimneys: 0,
  roofShape: "hip",
  steepSections: "none",
  pitchGuess: "medium",
};

export const SHINGLE = {
  system: "shingle",
  productCode: "kestrel_heritage",
  colorCode: "weathered_slate",
  underlaymentCode: "und_synthetic",
  accessories: [],
  warrantyCode: "kestrel_standard",
};

export function leadBody(street: string, zip: string, extra: Record<string, unknown> = {}) {
  return {
    firstName: "Avery",
    lastName: "Whitlock",
    email: `avery.${zip}.${street.split(" ")[0]}@example.com`,
    phone: "512-555-0142",
    street,
    city: "Calloway Springs",
    state: "TX",
    zip,
    consent: true,
    utm: { utm_source: "website", utm_campaign: "spring-roofs" },
    ...extra,
  };
}
