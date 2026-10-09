import { describe, expect, it } from 'vitest';
import { assertMigrationConnection } from '../src/db/migration-connection.js';

describe('migration connection validation', () => {
  it('allows a direct database connection', () => {
    expect(() => assertMigrationConnection(
      'postgresql://postgres:secret@db.project.supabase.co:5432/postgres',
    )).not.toThrow();
  });

  it('allows the Supabase session pooler', () => {
    expect(() => assertMigrationConnection(
      'postgresql://postgres.project:secret@aws-0-region.pooler.supabase.com:5432/postgres',
    )).not.toThrow();
  });

  it('rejects transaction pooling because it cannot retain the advisory lock', () => {
    expect(() => assertMigrationConnection(
      'postgresql://postgres.project:secret@aws-0-region.pooler.supabase.com:6543/postgres',
    )).toThrow(/session pooler on port 5432/);
  });
});
