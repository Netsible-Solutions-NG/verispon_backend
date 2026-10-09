import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requirePool } from '../src/db/pool.js';
import { config } from '../src/config.js';
import { assertMigrationConnection } from '../src/db/migration-connection.js';

const databaseUrl = config.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to run migrations');

const migrationsDirectory = fileURLToPath(new URL('../migrations/', import.meta.url));
assertMigrationConnection(databaseUrl);
const pool = requirePool();
const client = await pool.connect();

try {
  await client.query('select pg_advisory_lock(734219104)');
  await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const applied = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map((row) => row.name));
  const files = (await readdir(migrationsDirectory)).filter((name) => name.endsWith('.sql')).sort();

  for (const name of files) {
    if (applied.has(name)) continue;
    const sql = await readFile(join(migrationsDirectory, name), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('insert into schema_migrations (name) values ($1)', [name]);
      await client.query('COMMIT');
      console.log(`Applied ${name}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
} finally {
  await client.query('select pg_advisory_unlock(734219104)');
  client.release();
  await pool.end();
}