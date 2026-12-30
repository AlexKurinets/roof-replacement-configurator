// Every setting the services read, with defaults that work for local runs.
// Names carry a ROOF_ prefix so nothing collides with variables already in a shell.

export interface Config {
  databaseUrl: string;
  apiPort: number;
  /** Where vendors (the stand-ins here) send webhooks; the API's public base URL. */
  publicApiUrl: string;
  /** Where the homeowner's browser is sent back to after signing or paying. */
  publicWebUrl: string;
  vendorBaseUrl: string;
  adminToken: string;
  secrets: {
    eagleview: string;
    docusign: string;
    stripe: string;
    financing: string;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiPort = Number(env.ROOF_API_PORT ?? 8380);
  const publicApiUrl = env.ROOF_PUBLIC_API_URL ?? `http://localhost:${apiPort}`;
  return {
    databaseUrl: env.ROOF_DATABASE_URL ?? "postgres://roof:roof@localhost:5662/roof",
    apiPort,
    publicApiUrl,
    publicWebUrl: env.ROOF_PUBLIC_WEB_URL ?? publicApiUrl,
    vendorBaseUrl: env.ROOF_VENDOR_URL ?? "http://localhost:8381",
    adminToken: env.ROOF_ADMIN_TOKEN ?? "local-admin-token",
    secrets: {
      eagleview: env.ROOF_EAGLEVIEW_SECRET ?? "local-eagleview-secret",
      docusign: env.ROOF_DOCUSIGN_SECRET ?? "local-docusign-secret",
      stripe: env.ROOF_STRIPE_SECRET ?? "local-stripe-secret",
      financing: env.ROOF_FINANCING_SECRET ?? "local-financing-secret",
    },
  };
}
