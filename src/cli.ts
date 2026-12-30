// Operator commands: roof migrate | seed | worker --once | report accuracy | report pipeline
import { httpVendors } from "./adapters/vendors.js";
import { loadConfig } from "./config.js";
import { createPool, migrate } from "./db/pool.js";
import { seed } from "./seed/seed.js";
import { drain } from "./services/outbox.js";
import { measurementAccuracy, pipeline } from "./services/reports.js";
import { handlers } from "./worker/handlers.js";

const [cmd, arg] = process.argv.slice(2);
const config = loadConfig();
const db = createPool(config.databaseUrl);
try {
  switch (cmd) {
    case "migrate":
      await migrate(db);
      console.log("schema up to date");
      break;
    case "seed":
      await migrate(db);
      await seed(db, console.log);
      console.log("seed complete");
      break;
    case "worker":
      console.log(JSON.stringify(await drain(db, handlers(httpVendors(config.vendorBaseUrl), config))));
      break;
    case "report":
      console.log(JSON.stringify(arg === "pipeline" ? await pipeline(db) : await measurementAccuracy(db), null, 2));
      break;
    default:
      console.log("usage: node dist/cli.js migrate | seed | worker | report accuracy | report pipeline");
      process.exitCode = 1;
  }
} finally {
  await db.end();
}
