import type { Pool, PoolClient } from 'pg';

/**
 * A Postgres advisory lock shared by every test in `tests/integration`.
 *
 * These tests share one database and mutate schema: the migration round trips
 * add and drop columns on `retailer_configs`, and the upsert binding test
 * writes rows to it. Vitest runs test *files* in parallel threads, so without
 * serialisation one file drops a column while another is mid-INSERT. Measured
 * before this existed: 4 of 30 failing on five runs out of six, and passing in
 * the full-suite run purely because the scheduling happened to differ -- the
 * worst kind of flake, one that looks like someone else's bug.
 *
 * An advisory lock rather than vitest's `fileParallelism: false`, which would
 * serialise the whole 142-file suite to fix three files.
 */
const LOCK_ID = 299_028_001;

export async function acquireSchemaLock(pool: Pool): Promise<PoolClient> {
  const client = await pool.connect();
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
  return client;
}

export async function releaseSchemaLock(client: PoolClient | undefined): Promise<void> {
  if (!client) return;
  try {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
  } finally {
    client.release();
  }
}
