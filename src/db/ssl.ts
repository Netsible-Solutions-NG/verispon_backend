import type { ConnectionOptions } from 'node:tls';

/**
 * TLS options for the Postgres pool.
 *
 * Supabase signs its server certificates with its own root CA, which Node's
 * default trust store does not include, so a plain `ssl: true` connection
 * fails with SELF_SIGNED_CERT_IN_CHAIN. Set DATABASE_CA_CERT to the project's
 * CA (Supabase dashboard -> Database -> SSL Configuration -> Download
 * certificate) to verify the server against it. Verification is never
 * switched off.
 */
export function databaseSsl(nodeEnv: string, caCert: string | undefined): ConnectionOptions | undefined {
  if (nodeEnv !== 'production') return undefined;
  if (caCert) return { ca: caCert.replace(/\\n/g, '\n'), rejectUnauthorized: true };
  return { rejectUnauthorized: true };
}
