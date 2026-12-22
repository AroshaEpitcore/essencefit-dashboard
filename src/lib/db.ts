import sql, { getPool, makeRequest, isTransientDbError } from "@/lib/sqlShim";

/*
 * mssql-compatible pool facade. Callers do:
 *   const db = await getDb();
 *   const res = await db.request().input("X", sql.Int, 1).query("... @X");
 *   res.recordset
 * Backed by `pg` via the shim (see src/lib/sqlShim.ts).
 */

/*
 * Transparent retry for a query that hit a DEAD connection (Supabase's pooler
 * recycles idle server connections; pg can hand one out before noticing). The
 * query never ran, so re-running on a fresh connection is safe — this is why
 * the symptom was "fails once, works on refresh". Every .query()/.queryRaw()
 * goes through here, so the whole app self-heals, not just one screen.
 */
async function execWithRetry(text: string, values: unknown[]) {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await getPool().query(text, values);
    } catch (err) {
      if (!isTransientDbError(err)) throw err;
      lastErr = err;
      console.warn(`[db] transient connection error, retry ${attempt + 1}/2:`, (err as Error)?.message);
      await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
    }
  }
  throw lastErr;
}

export async function getDb() {
  return {
    request: () => makeRequest(execWithRetry),
    _pool: getPool(),
  };
}

// Re-export the `sql` namespace so `import { getDb, sql } from "@/lib/db"`
// keeps working across the data layer.
export { sql };
