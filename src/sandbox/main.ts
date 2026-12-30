import { loadConfig } from "../config.js";
import { buildSandbox } from "./app.js";

const config = loadConfig();
const port = Number(process.env.ROOF_SANDBOX_PORT ?? 8381);
const app = await buildSandbox({
  publicUrl: process.env.ROOF_SANDBOX_PUBLIC_URL ?? `http://localhost:${port}`,
  webhookUrl: process.env.ROOF_SANDBOX_WEBHOOK_URL ?? config.publicApiUrl,
  secrets: config.secrets,
  instantDelayMs: Number(process.env.ROOF_SANDBOX_INSTANT_DELAY_MS ?? 3000),
  reportDelayMs: Number(process.env.ROOF_SANDBOX_REPORT_DELAY_MS ?? 8000),
});
await app.listen({ host: "0.0.0.0", port });
console.log(`vendor stand-ins listening on ${port}`);
