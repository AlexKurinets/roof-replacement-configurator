// Read-only reports for the admin screens.
import type { Queryable } from "../db/pool.js";

/**
 * Instant squares against the full report, for every lead that has both. A miss is more than the
 * given share away from the report, in either direction.
 */
export async function measurementAccuracy(q: Queryable, withinPct = 5) {
  const res = await q.query(
    `select i.result->>'squares' as instant, v.result as report, l.property
     from measurements i
     join measurements v on v.lead_id = i.lead_id and v.kind = 'verified' and v.status = 'ready'
     join leads l on l.id = i.lead_id
     where i.kind = 'instant' and i.status = 'ready'`,
  );
  const errors: { errPct: number; shape: string; trees: boolean }[] = res.rows.map((r) => {
    const verified = (r.report.facets as { areaSqFt: number }[]).reduce((s, f) => s + f.areaSqFt, 0) / 100;
    return {
      errPct: (Math.abs(Number(r.instant) - verified) / verified) * 100,
      shape: r.property?.history?.shape ?? "unknown",
      trees: Boolean(r.property?.history?.treeCover),
    };
  });
  const jobs = errors.length;
  const within = errors.filter((e) => e.errPct <= withinPct).length;
  const sorted = errors.map((e) => e.errPct).sort((a, b) => a - b);
  const median = jobs ? sorted[Math.floor((jobs - 1) / 2)] : null;
  const misses = errors.filter((e) => e.errPct > withinPct);
  return {
    jobs,
    withinPct,
    withinCount: within,
    withinShare: jobs ? Math.round((within / jobs) * 1000) / 1000 : null,
    medianAbsErrorPct: median === null ? null : Math.round(median * 10) / 10,
    misses: {
      total: misses.length,
      cutUpRoofs: misses.filter((e) => e.shape === "cut_up").length,
      treeCover: misses.filter((e) => e.trees).length,
      cutUpOrTrees: misses.filter((e) => e.shape === "cut_up" || e.trees).length,
    },
  };
}

export async function pipeline(q: Queryable) {
  const contracts = await q.query("select status, count(*)::int as n, coalesce(sum(total_cents), 0) as cents from contracts group by status order by status");
  const outbox = await q.query("select topic, status, count(*)::int as n from outbox group by topic, status order by topic, status");
  const dead = await q.query("select id, topic, attempts, last_error, created_at from outbox where status = 'dead' order by id desc limit 20");
  const leads = await q.query("select count(*)::int as n, count(market_code)::int as serviceable from leads where utm->>'source' is distinct from 'history'");
  return { leads: leads.rows[0], contracts: contracts.rows, outbox: outbox.rows, deadLetters: dead.rows };
}
