// Outbox handlers: the vendor calls nobody waits on. Each is safe to run twice: it checks whether its
// work is already recorded, and passes a reference the vendor can use to drop a repeat.
import type { Vendors } from "../adapters/vendors.js";
import type { Config } from "../config.js";
import { maybeOne, one } from "../db/pool.js";
import type { Handler, Topic } from "../services/outbox.js";

export function handlers(vendors: Vendors, config: Config): Record<Topic, Handler> {
  return {
    "crm.upsert_contact": async (p: { leadId: string; tags: string[] }, tx) => {
      const l = await one(tx, "select * from leads where id = $1", [p.leadId]);
      await vendors.ghl.upsertContact({
        firstName: l.first_name,
        lastName: l.last_name,
        email: l.email,
        phone: l.phone,
        address: `${l.street}, ${l.city}, ${l.state} ${l.zip}`,
        tags: p.tags,
        source: l.utm,
      });
    },

    "crm.move_stage": async (p: { leadId: string; stage: string; valueCents?: number }, tx) => {
      const l = await one<{ email: string }>(tx, "select email from leads where id = $1", [p.leadId]);
      await vendors.ghl.moveStage({ email: l.email, stage: p.stage, valueCents: p.valueCents });
    },

    "eagleview.order_report": async (p: { contractId: string }, tx) => {
      const c = await one<{ id: string; report_order_id: string | null; lead_id: string; street: string; zip: string }>(
        tx,
        `select c.id, c.report_order_id, l.id as lead_id, l.street, l.zip from contracts c
         join configurations cf on cf.id = c.configuration_id join leads l on l.id = cf.lead_id where c.id = $1 for update of c`,
        [p.contractId],
      );
      if (c.report_order_id) return;
      const order = await vendors.eagleview.orderReport({
        street: c.street,
        zip: c.zip,
        callbackUrl: `${config.publicApiUrl}/webhooks/eagleview`,
        reference: c.id,
      });
      await tx.query("update contracts set report_order_id = $2 where id = $1", [c.id, order.orderId]);
      await tx.query(
        `insert into measurements (lead_id, kind, status, provider_order_id, contract_id) values ($1, 'verified', 'pending', $2, $3)
         on conflict (provider_order_id) do nothing`,
        [c.lead_id, order.orderId, c.id],
      );
    },

    "docusign.send_change_order": async (p: { changeOrderId: string }, tx) => {
      const co = await one<{ id: string; status: string; pdf: Buffer; contract_id: string; first_name: string; last_name: string; email: string }>(
        tx,
        `select co.id, co.status, co.pdf, co.contract_id, l.first_name, l.last_name, l.email from change_orders co
         join contracts c on c.id = co.contract_id join configurations cf on cf.id = c.configuration_id
         join leads l on l.id = cf.lead_id where co.id = $1 for update of co`,
        [p.changeOrderId],
      );
      if (co.status !== "pending") return;
      const env = await vendors.docusign.createEnvelope({
        pdfBase64: co.pdf.toString("base64"),
        signerName: `${co.first_name} ${co.last_name}`,
        signerEmail: co.email,
        returnUrl: `${config.publicWebUrl}/#/contract/${co.contract_id}`,
        reference: co.id,
        subject: "Change order for your roof replacement",
      });
      await tx.query("update change_orders set envelope_id = $2, status = 'sent' where id = $1", [co.id, env.envelopeId]);
    },

    "acculynx.create_job": async (p: { contractId: string }, tx) => {
      const c = await maybeOne(
        tx,
        `select c.id, c.production_job_id, c.total_cents, q.body, l.first_name, l.last_name, l.street, l.city, l.state, l.zip
         from contracts c join quotes q on q.id = c.quote_id join configurations cf on cf.id = c.configuration_id
         join leads l on l.id = cf.lead_id where c.id = $1 for update of c`,
        [p.contractId],
      );
      if (!c || c.production_job_id) return;
      const job = await vendors.acculynx.createJob({
        contractId: c.id,
        customer: `${c.first_name} ${c.last_name}`,
        address: `${c.street}, ${c.city}, ${c.state} ${c.zip}`,
        totalCents: c.total_cents,
        scope: (c.body.lines as { description: string; qty: number; unit: string }[]).map((l) => `${l.description}: ${l.qty} ${l.unit}`),
      });
      await tx.query("update contracts set production_job_id = $2 where id = $1", [c.id, job.jobId]);
    },
  };
}
