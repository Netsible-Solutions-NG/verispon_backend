import { describe, expect, it } from 'vitest';
import { databaseSsl } from '../src/db/ssl.js';

describe('databaseSsl', () => {
  it('uses no TLS options outside production', () => {
    expect(databaseSsl('development', undefined)).toBeUndefined();
  });

  it('verifies the server against the configured CA in production', () => {
    expect(databaseSsl('production', 'line1\\nline2')).toEqual({ ca: 'line1\nline2', rejectUnauthorized: true });
  });

  it('still verifies against the default trust store when no CA is configured', () => {
    expect(databaseSsl('production', undefined)).toEqual({ rejectUnauthorized: true });
  });
});
