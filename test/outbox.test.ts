import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/pool.js";
import { drain, enqueue, type Handler, MAX_ATTEMPTS, type Topic } from "../src/services/outbox.js";
import { freshDb } from "./helpers.js";

const noop: Handler = async () => undefined;
const all = (h: Handler): Record<Topic, Handler> => ({
  "crm.upsert_contact": h,
  "crm.move_stage": h,
  "eagleview.order_report": h,
  "docusign.send_change_order": h,
  "acculynx.create_job": h,
});

describe("outbox", () => {
  let db: Db;
  beforeAll(async () => {
    db = await freshDb(false);
  });
  beforeEach(async () => {
    await db.query("truncate outbox");
  });
  afterAll(async () => {
    await db.end();
  });

  it("runs due messages in order and marks them done", async () => {
    const seen: number[] = [];
    await enqueue(db, "crm.move_stage", { n: 1 });
    await enqueue(db, "crm.move_stage", { n: 2 });
    const r = await drain(db, all(async (p) => void seen.push(p.n)));
    expect(r).toEqual({ done: 2, failed: 0, dead: 0 });
    expect(seen).toEqual([1, 2]);
    expect((await db.query("select count(*)::int as n from outbox where status = 'done'")).rows[0].n).toBe(2);
  });

  it("retries a failure later with backoff, then gives up after the last attempt", async () => {
    await enqueue(db, "acculynx.create_job", { contractId: "x" });
    const failing = all(async () => {
      throw new Error("vendor down");
    });
    expect(await drain(db, failing)).toEqual({ done: 0, failed: 1, dead: 0 });
    const row = (await db.query("select attempts, last_error, next_attempt_at > now() + interval '20 seconds' as later from outbox")).rows[0];
    expect(row).toMatchObject({ attempts: 1, last_error: "vendor down", later: true });
    // Not due yet, so nothing runs.
    expect(await drain(db, failing)).toEqual({ done: 0, failed: 0, dead: 0 });
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await db.query("update outbox set next_attempt_at = now()");
      await drain(db, failing);
    }
    expect((await db.query("select status, attempts from outbox")).rows[0]).toEqual({ status: "dead", attempts: MAX_ATTEMPTS });
  });

  it("rolls back a failed handler's writes but keeps the retry bookkeeping", async () => {
    await db.query("create table if not exists side_effects (n int)");
    await enqueue(db, "crm.move_stage", {});
    await drain(db, all(async (_p, tx) => {
      await tx.query("insert into side_effects values (1)");
      throw new Error("after the write");
    }));
    expect((await db.query("select count(*)::int as n from side_effects")).rows[0].n).toBe(0);
    expect((await db.query("select attempts from outbox")).rows[0].attempts).toBe(1);
  });

  it("never runs a message twice when two workers drain at once", async () => {
    for (let i = 0; i < 20; i++) await enqueue(db, "crm.move_stage", { n: i });
    const runs = new Map<number, number>();
    const slow = all(async (p) => {
      runs.set(p.n, (runs.get(p.n) ?? 0) + 1);
      await new Promise((r) => setTimeout(r, 5));
    });
    const [a, b] = await Promise.all([drain(db, slow), drain(db, slow)]);
    expect(a.done + b.done).toBe(20);
    expect([...runs.values()].every((v) => v === 1)).toBe(true);
    expect(runs.size).toBe(20);
    void noop;
  });
});
