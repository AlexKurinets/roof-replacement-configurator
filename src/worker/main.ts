import { httpVendors } from "../adapters/vendors.js";
import { loadConfig } from "../config.js";
import { createPool } from "../db/pool.js";
import { drain } from "../services/outbox.js";
import { handlers } from "./handlers.js";

const config = loadConfig();
const db = createPool(config.databaseUrl);
const h = handlers(httpVendors(config.vendorBaseUrl), config);
const intervalMs = Number(process.env.ROOF_WORKER_INTERVAL_MS ?? 2000);
let stopping = false;
process.on("SIGTERM", () => (stopping = true));
console.log("outbox worker started");
while (!stopping) {
  try {
    const r = await drain(db, h);
    if (r.done || r.failed || r.dead) console.log(`outbox: ${r.done} done, ${r.failed} retrying, ${r.dead} dead`);
  } catch (err) {
    console.error("outbox drain failed", err);
  }
  await new Promise((res) => setTimeout(res, intervalMs));
}
await db.end();
