// Synthetic seed: two published price-book versions (the second adds a third metro, the way the
// operations manager did it in the admin) and 400 past deposited jobs that have both an instant
// measurement and a full report, for the measurement accuracy report. Safe to run repeatedly.
import { type Db, inTx, one } from "../db/pool.js";
import { marketForZip } from "../pricing/rules.js";
import { seedPriceBook, THIRD_MARKET } from "../pricing/seedBook.js";
import { applyEdit, publishDocument } from "../services/priceBooks.js";
import { addressKey, instantFor, trueRoof } from "../sandbox/roofWorld.js";

const STREETS = ["Larkspur Bend", "Quarry Hollow Rd", "Tanager Way", "Fieldstone Ct", "Wicklow Ln", "Marlowe Dr", "Saddlebrook Trl", "Pinnacle Run"];
const FIRST = ["Avery", "Jordan", "Riley", "Morgan", "Casey", "Quinn", "Rowan", "Emerson", "Hayden", "Sawyer"];
const LAST = ["Whitlock", "Ferrante", "Okonkwo", "Lindqvist", "Marchetti", "Brannigan", "Castellanos", "Dunmore"];
export const HISTORY_JOBS = 400;

/** The past jobs' addresses: deterministic, and the instant source has data for every one kept. */
export function historyAddresses(): { street: string; zip: string; city: string }[] {
  const out: { street: string; zip: string; city: string }[] = [];
  for (let i = 0; out.length < HISTORY_JOBS && i < 1000; i++) {
    const street = `${100 + i * 7} ${STREETS[i % STREETS.length]}`;
    const zipN = 10 + (i % 40);
    const zip = `000${String(zipN).padStart(2, "0")}`;
    const key = addressKey(street, zip);
    if (!instantFor(trueRoof(key), key)) continue; // no imagery: these jobs never had an instant price
    out.push({ street, zip, city: zipN < 30 ? "Calloway Springs" : "Ashby Crossing" });
  }
  return out;
}

export async function seed(db: Db, log: (s: string) => void = () => undefined): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("select pg_advisory_lock(728302)");
    const { n } = await one<{ n: number }>(client, "select count(*)::int as n from price_books");
    if (n === 0) {
      const v1 = seedPriceBook();
      await publishDocument(db, v1, "seed: estimator", "Launch price book, two metros");
      // Version 2 is what the operations manager did in the admin: add the metro, then offer it the same lines.
      let v2 = applyEdit(v1, { op: "add", collection: "markets", item: { ...THIRD_MARKET } as unknown as Record<string, unknown> }).doc;
      for (const code of ["kestrel_summit", "tamsin_ribbed"]) {
        v2 = applyEdit(v2, { op: "set", path: ["products", code, "markets"], value: ["north", "west"] }).doc;
      }
      await publishDocument(db, v2, "seed: operations manager", "Add Verdance metro");
      log("published price book versions 1 and 2");
    }
    const { h } = await one<{ h: number }>(client, "select count(*)::int as h from leads where utm->>'source' = 'history'");
    if (h === 0) {
      const book = seedPriceBook();
      await inTx(db, async (tx) => {
        let i = 0;
        for (const a of historyAddresses()) {
          const key = addressKey(a.street, a.zip);
          const roof = trueRoof(key);
          const inst = instantFor(roof, key)!;
          const market = marketForZip(book, a.zip);
          const first = FIRST[i % FIRST.length];
          const last = LAST[(i * 3) % LAST.length];
          const lead = await one<{ id: string }>(
            tx,
            `insert into leads (first_name, last_name, email, phone, street, city, state, zip, market_code, property, utm, consent_at, created_at)
             values ($1, $2, $3, $4, $5, $6, 'TX', $7, $8, $9, '{"source":"history"}', now(), now() - make_interval(days => $10)) returning id`,
            [first, last, `${first}.${last}.${i}@example.com`.toLowerCase(), `512-555-01${String(i % 100).padStart(2, "0")}`, a.street, a.city, a.zip,
             market?.code ?? null, { ...roof.property, history: { shape: roof.shape, treeCover: roof.treeCover } }, 400 - Math.floor(i * 0.9)],
          );
          await tx.query(
            "insert into measurements (lead_id, kind, status, provider_order_id, result, received_at) values ($1, 'instant', 'ready', $2, $3, now())",
            [lead.id, `hist_pd_${i}`, inst],
          );
          await tx.query(
            "insert into measurements (lead_id, kind, status, provider_order_id, result, received_at) values ($1, 'verified', 'ready', $2, $3, now())",
            [lead.id, `hist_rpt_${i}`, roof.report],
          );
          i++;
        }
      });
      log(`seeded ${HISTORY_JOBS} past jobs with instant and verified measurements`);
    }
  } finally {
    await client.query("select pg_advisory_unlock(728302)").catch(() => undefined);
    client.release();
  }
}
