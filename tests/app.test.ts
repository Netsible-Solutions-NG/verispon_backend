import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `pool` is built at module load from DATABASE_URL, so the environment has to be
// controlled before the app module is imported. Without this the assertions
// below silently depend on whether the developer happens to have a DATABASE_URL
// exported in their shell.
async function appWithoutDatabase() {
  vi.resetModules();
  vi.doUnmock('../src/db/pool.js');
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', '');
  vi.stubEnv('CLOUDINARY_API_KEY', '');
  vi.stubEnv('CLOUDINARY_API_SECRET', '');
  const { createApp } = await import('../src/app.js');
  return createApp();
}

async function appWithDatabase(query: (sql: string) => Promise<{ rows: Array<{ applied?: string }> }>, cloudinaryConfigured = true) {
  vi.resetModules();
  vi.stubEnv('DATABASE_URL', 'postgresql://example.invalid/verispon');
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', cloudinaryConfigured ? 'test-cloud' : '');
  vi.stubEnv('CLOUDINARY_API_KEY', cloudinaryConfigured ? 'test-key' : '');
  vi.stubEnv('CLOUDINARY_API_SECRET', cloudinaryConfigured ? 'test-secret' : '');
  const fakePool = { query: vi.fn(query) };
  vi.doMock('../src/db/pool.js', () => ({
    pool: fakePool,
    requirePool: () => fakePool,
  }));
  const { createApp } = await import('../src/app.js');
  return createApp();
}

describe('health endpoint', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('returns an ok status', async () => {
    const app = await appWithoutDatabase();
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('reports readiness as not ready without a configured database', async () => {
    const response = await request(await appWithoutDatabase()).get('/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.reason).toBe('database_not_configured');
  });

  it('reports a missing database as a configuration fault rather than a 404', async () => {
    // With no DATABASE_URL no API route is mounted. A bare 404 here would read
    // as a wrong path rather than a missing variable.
    const response = await request(await appWithoutDatabase()).get('/api/transactions');

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('reports database connectivity failures separately from missing migrations', async () => {
    const app = await appWithDatabase(async () => {
      throw new Error('database unavailable');
    });
    const response = await request(app).get('/health/ready');
    expect(response.status).toBe(503);
    expect(response.body.reason).toBe('database_unavailable');
  });

  it('reports an absent migration table as incomplete migrations', async () => {
    const app = await appWithDatabase(async (sql) => {
      if (sql === 'select 1') return { rows: [] };
      throw Object.assign(new Error('missing schema_migrations'), { code: '42P01' });
    });
    const response = await request(app).get('/health/ready');
    expect(response.status).toBe(503);
    expect(response.body.reason).toBe('database_migrations_incomplete');
  });

  it('reports an insufficient migration count as incomplete migrations', async () => {
    const app = await appWithDatabase(async (sql) => ({
      rows: sql === 'select 1' ? [] : [{ applied: '11' }],
    }));
    const response = await request(app).get('/health/ready');
    expect(response.status).toBe(503);
    expect(response.body.reason).toBe('database_migrations_incomplete');
  });

  it('requires object storage after database and migrations are ready', async () => {
    const app = await appWithDatabase(async (sql) => ({
      rows: sql === 'select 1' ? [] : [{ applied: '13' }],
    }), false);
    const response = await request(app).get('/health/ready');
    expect(response.status).toBe(503);
    expect(response.body.reason).toBe('object_storage_not_configured');
  });

  it('reports ready only when the database, migrations, and object storage are configured', async () => {
    const app = await appWithDatabase(async (sql) => ({
      rows: sql === 'select 1' ? [] : [{ applied: '13' }],
    }));
    const response = await request(app).get('/health/ready');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ready' });
  });
});