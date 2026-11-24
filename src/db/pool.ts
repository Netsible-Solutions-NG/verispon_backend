import { Pool } from 'pg';
import { config } from '../config.js';
import { databaseSsl } from './ssl.js';

export const pool = config.DATABASE_URL
  ? new Pool({
      connectionString: config.DATABASE_URL,
      ssl: databaseSsl(config.NODE_ENV, config.DATABASE_CA_CERT),
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    })
  : null;

export function requirePool(): Pool {
  if (!pool) {
    throw new Error('DATABASE_URL is required for this operation');
  }
  return pool;
}