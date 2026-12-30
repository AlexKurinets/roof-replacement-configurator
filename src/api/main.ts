import { httpVendors } from "../adapters/vendors.js";
import { loadConfig } from "../config.js";
import { createPool, migrate } from "../db/pool.js";
import { buildApp } from "./app.js";

const config = loadConfig();
const db = createPool(config.databaseUrl);
await migrate(db);
const app = buildApp({ db, vendors: httpVendors(config.vendorBaseUrl), config });
await app.listen({ host: "0.0.0.0", port: config.apiPort });
console.log(`api listening on ${config.apiPort}`);
