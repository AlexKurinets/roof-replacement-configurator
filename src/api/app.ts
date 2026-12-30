import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { VendorError } from "../adapters/vendors.js";
import { contractPdf, contractView, createDeposit, financingView, startCheckout, startFinancing } from "../services/checkout.js";
import { HttpError } from "../services/errors.js";
import {
  catalogForLead,
  createLead,
  type Ctx,
  leadView,
  listConfigurations,
  priceForLead,
  resumeConfiguration,
  saveAnswers,
  saveConfiguration,
} from "../services/homeowner.js";
import { diff, type Edit, editDraft, getDraft, getVersion, PriceBookError, publishDraft } from "../services/priceBooks.js";
import { measurementAccuracy, pipeline } from "../services/reports.js";
import { listSampleHomes, visualize } from "../services/visualize.js";
import { handleWebhook } from "../services/webhooks.js";
import { sampleHomePng } from "../visualize/sampleHomes.js";
import type { Provider } from "../webhooks/signatures.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
  }
}

const here = dirname(fileURLToPath(import.meta.url));

export function buildApp(ctx: Ctx, opts: { serveWeb?: boolean } = {}): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 12 * 1024 * 1024 });

  // Keep the raw body: webhook signatures are computed over the exact bytes received.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch (err) {
      (err as { statusCode?: number }).statusCode = 400;
      done(err as Error, undefined);
    }
  });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    if (err instanceof PriceBookError) return reply.status(err.status).send({ error: "price_book", message: err.message, issues: err.issues });
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: "invalid_request", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    }
    if (err instanceof VendorError) return reply.status(502).send({ error: "vendor_unavailable", message: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: "bad_request", message: err.message });
    console.error(err);
    return reply.status(500).send({ error: "internal", message: "Something went wrong" });
  });

  const admin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.authorization !== `Bearer ${ctx.config.adminToken}`) {
      return reply.status(401).send({ error: "unauthorized", message: "Admin token required" });
    }
  };
  const actor = (req: FastifyRequest) => String(req.headers["x-admin-user"] ?? "admin");

  app.get("/healthz", async () => {
    await ctx.db.query("select 1");
    return { ok: true };
  });

  // ---------------------------------------------------------------- homeowner
  app.post("/api/leads", async (req, reply) => reply.status(201).send(await createLead(ctx, req.body)));
  app.get<{ Params: { id: string } }>("/api/leads/:id", async (req) => leadView(ctx, req.params.id));
  app.put<{ Params: { id: string } }>("/api/leads/:id/answers", async (req) => saveAnswers(ctx, req.params.id, req.body));
  app.get<{ Params: { id: string } }>("/api/leads/:id/catalog", async (req) => catalogForLead(ctx, req.params.id));
  app.post<{ Params: { id: string } }>("/api/leads/:id/quotes", async (req) => {
    const q = await priceForLead(ctx, req.params.id, req.body);
    return { quoteId: q.id, ...q.quote };
  });
  app.post<{ Params: { id: string } }>("/api/leads/:id/configurations", async (req, reply) =>
    reply.status(201).send(await saveConfiguration(ctx, req.params.id, req.body)),
  );
  app.get<{ Params: { id: string } }>("/api/leads/:id/configurations", async (req) => listConfigurations(ctx, req.params.id));
  app.get<{ Params: { token: string } }>("/api/configurations/resume/:token", async (req) => resumeConfiguration(ctx, req.params.token));
  app.post<{ Params: { id: string } }>("/api/configurations/:id/checkout", async (req, reply) =>
    reply.status(201).send(await startCheckout(ctx, req.params.id)),
  );
  app.post<{ Params: { id: string } }>("/api/configurations/:id/financing", async (req, reply) =>
    reply.status(201).send(await startFinancing(ctx, req.params.id)),
  );
  app.get<{ Params: { id: string } }>("/api/configurations/:id/financing", async (req) => financingView(ctx, req.params.id));
  app.get<{ Params: { id: string } }>("/api/contracts/:id", async (req) => contractView(ctx, req.params.id));
  app.get<{ Params: { id: string } }>("/api/contracts/:id/pdf", async (req, reply) =>
    reply.type("application/pdf").send(await contractPdf(ctx, req.params.id)),
  );
  app.post<{ Params: { id: string } }>("/api/contracts/:id/deposit", async (req) => createDeposit(ctx, req.params.id));

  app.get("/api/sample-homes", async () => listSampleHomes());
  app.get<{ Params: { id: string } }>("/api/sample-homes/:id.png", async (req, reply) => {
    try {
      return reply.type("image/png").send(await sampleHomePng(req.params.id));
    } catch {
      throw new HttpError(404, "sample_home_not_found", "No such sample home");
    }
  });
  app.post("/api/visualize", async (req) => visualize(ctx, req.body));

  // ---------------------------------------------------------------- webhooks
  for (const provider of ["eagleview", "docusign", "stripe", "financing"] as Provider[]) {
    app.post(`/webhooks/${provider}`, async (req) => handleWebhook(ctx.db, ctx.config, provider, req.rawBody ?? "", req.headers));
  }

  // ---------------------------------------------------------------- admin
  app.register(async (a) => {
    a.addHook("onRequest", admin);
    a.get("/api/admin/price-books", async () => {
      const res = await ctx.db.query("select version, note, published_by, published_at from price_books order by version desc");
      return res.rows;
    });
    a.get<{ Params: { version: string } }>("/api/admin/price-books/:version", async (req) => {
      const v = Number(req.params.version);
      return { version: v, document: await getVersion(ctx.db, v) };
    });
    a.get("/api/admin/draft", async () => getDraft(ctx.db));
    a.get("/api/admin/draft/diff", async () => {
      const draft = await getDraft(ctx.db);
      const base = await getVersion(ctx.db, draft.baseVersion);
      return { baseVersion: draft.baseVersion, changes: diff(base, draft.doc) };
    });
    a.post("/api/admin/draft/edits", async (req) => {
      const doc = await editDraft(ctx.db, actor(req), req.body as Edit);
      return { ok: true, document: doc };
    });
    a.post("/api/admin/draft/discard", async () => {
      await ctx.db.query("delete from price_book_draft");
      return getDraft(ctx.db);
    });
    a.post("/api/admin/draft/publish", async (req) => {
      const note = String((req.body as { note?: string })?.note ?? "");
      return { version: await publishDraft(ctx.db, actor(req), note) };
    });
    a.get("/api/admin/edits", async () => {
      const res = await ctx.db.query("select at, actor, op, path, old_value, new_value from price_book_edits order by id desc limit 100");
      return res.rows;
    });
    a.get("/api/admin/reports/measurement-accuracy", async () => measurementAccuracy(ctx.db));
    a.get("/api/admin/reports/pipeline", async () => pipeline(ctx.db));
  });

  // ---------------------------------------------------------------- web app
  const webDist = resolve(here, "..", "..", "web", "dist");
  if (opts.serveWeb !== false && existsSync(webDist)) {
    app.register(fastifyStatic, { root: webDist, prefix: "/" });
  }
  return app;
}
