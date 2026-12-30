import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

// bigint columns (cents) come back as numbers; amounts here stay far below 2^53.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = pg.Pool | pg.PoolClient;

export function createPool(databaseUrl: string): Db {
  return new pg.Pool({ connectionString: databaseUrl, max: 10 });
}

const here = dirname(fileURLToPath(import.meta.url));

export function schemaSql(): string {
  // src/db -> repo root, and dist/db -> repo root, both two levels up.
  return readFileSync(resolve(here, "..", "..", "db", "schema.sql"), "utf8");
}

export async function migrate(db: Db): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("select pg_advisory_lock(728301)");
    await client.query(schemaSql());
  } finally {
    await client.query("select pg_advisory_unlock(728301)").catch(() => undefined);
    client.release();
  }
}

export async function inTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  try {
    await tx.query("begin");
    const out = await fn(tx);
    await tx.query("commit");
    return out;
  } catch (err) {
    await tx.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    tx.release();
  }
}

export async function one<T = any>(q: Queryable, sql: string, params: unknown[] = []): Promise<T> {
  const res = await q.query(sql, params);
  if (res.rowCount !== 1) throw new Error(`expected one row, got ${res.rowCount}: ${sql.slice(0, 80)}`);
  return res.rows[0] as T;
}

export async function maybeOne<T = any>(q: Queryable, sql: string, params: unknown[] = []): Promise<T | null> {
  const res = await q.query(sql, params);
  return (res.rows[0] as T) ?? null;
}
