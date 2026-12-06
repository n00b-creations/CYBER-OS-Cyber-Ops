import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const migrationDirectory = fileURLToPath(new URL('../../../infrastructure/database/', import.meta.url));
const lockKey = '7418529630147852';

type AppliedMigration = { name: string; checksum: string };

async function runMigrations(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required to run migrations');

  const pool = new Pool({
    connectionString,
    max: 1,
    ssl: process.env.DB_SSL === 'false' ? false : { rejectUnauthorized: true },
  });
  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await client.query('select pg_advisory_lock($1::bigint)', [lockKey]);
    lockAcquired = true;
    await client.query(`
      create table if not exists public.jarvis_schema_migrations (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `);

    const files = (await readdir(migrationDirectory))
      .filter((name) => /^[0-9]+_[a-z0-9_-]+[.]sql$/.test(name))
      .sort();

    if (files.length === 0) throw new Error(`No SQL migrations found in ${migrationDirectory}`);

    const applied = await client.query<AppliedMigration>(
      'select name, checksum from public.jarvis_schema_migrations order by name',
    );
    const appliedByName = new Map(applied.rows.map((row) => [row.name, row.checksum]));

    for (const name of files) {
      const sql = await readFile(join(migrationDirectory, name), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existingChecksum = appliedByName.get(name);

      if (existingChecksum) {
        if (existingChecksum !== checksum) {
          throw new Error(`Applied migration ${name} has changed; create a new migration instead of editing history`);
        }
        console.info(`migration already applied: ${name}`);
        continue;
      }

      await client.query('begin');
      try {
        await client.query(sql);
        await client.query(
          'insert into public.jarvis_schema_migrations (name, checksum) values ($1, $2)',
          [name, checksum],
        );
        await client.query('commit');
        console.info(`migration applied: ${name}`);
      } catch (error) {
        await client.query('rollback');
        throw new Error(`Migration ${name} failed; transaction rolled back`, { cause: error });
      }
    }
  } finally {
    if (lockAcquired) {
      await client.query('select pg_advisory_unlock($1::bigint)', [lockKey]).catch(() => undefined);
    }
    client.release();
    await pool.end();
  }
}

runMigrations().catch((error: unknown) => {
  console.error('JARVIS-SEC database migration failed:', error);
  process.exitCode = 1;
});
