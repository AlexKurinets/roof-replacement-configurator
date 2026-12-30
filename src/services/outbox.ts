// Calls to vendors that a homeowner shouldn't wait on (CRM updates, report orders, production jobs).
// They are written in the same transaction as the change that causes them and drained by the worker,
// so a vendor outage delays a sync instead of failing a checkout, and nothing is sent for a change
// that rolled back.
import { type Db, inTx, type Queryable, type Tx } from "../db/pool.js";

export type Topic =
  | "crm.upsert_contact"
  | "crm.move_stage"
  | "eagleview.order_report"
  | "docusign.send_change_order"
  | "acculynx.create_job";

export const MAX_ATTEMPTS = 8;

export async function enqueue(q: Queryable, topic: Topic, payload: Record<string, unknown>): Promise<void> {
  await q.query("insert into outbox (topic, payload) values ($1, $2)", [topic, payload]);
}

/** Seconds until the next try after a failure: 30 s, 2 min, 4.5 min, ... capped at an hour. */
export function backoffSeconds(attempts: number): number {
  return Math.min(3600, 30 * attempts * attempts);
}

/** Writes a handler makes through tx commit together with marking the message done. */
export type Handler = (payload: any, tx: Tx) => Promise<void>;

export interface DrainResult {
  done: number;
  failed: number;
  dead: number;
}

/**
 * Runs due messages one at a time. Each is claimed with SKIP LOCKED inside its own transaction,
 * so several workers can drain the same table without sending anything twice.
 */
export async function drain(db: Db, handlers: Record<Topic, Handler>, limit = 50): Promise<DrainResult> {
  const result: DrainResult = { done: 0, failed: 0, dead: 0 };
  for (let i = 0; i < limit; i++) {
    const outcome = await inTx(db, async (tx) => {
      const res = await tx.query(
        `select id, topic, payload, attempts from outbox
         where status = 'pending' and next_attempt_at <= now()
         order by id limit 1 for update skip locked`,
      );
      const msg = res.rows[0];
      if (!msg) return null;
      try {
        const handler = handlers[msg.topic as Topic];
        if (!handler) throw new Error(`no handler for ${msg.topic}`);
        await tx.query("savepoint handler");
        await handler(msg.payload, tx);
        await tx.query("update outbox set status = 'done', done_at = now(), attempts = attempts + 1 where id = $1", [msg.id]);
        return "done" as const;
      } catch (err) {
        await tx.query("rollback to savepoint handler").catch(() => undefined);
        const attempts = msg.attempts + 1;
        const dead = attempts >= MAX_ATTEMPTS;
        await tx.query(
          `update outbox set attempts = $2, last_error = $3, status = $4,
             next_attempt_at = now() + make_interval(secs => $5) where id = $1`,
          [msg.id, attempts, String((err as Error).message).slice(0, 500), dead ? "dead" : "pending", backoffSeconds(attempts)],
        );
        return dead ? ("dead" as const) : ("failed" as const);
      }
    });
    if (outcome === null) break;
    result[outcome]++;
  }
  return result;
}
