export function assertMigrationConnection(databaseUrl: string): void {
  const url = new URL(databaseUrl);
  const host = url.hostname.toLowerCase();
  const isSupabasePooler = host.endsWith('pooler.supabase.com') || host.includes('.pooler.');

  if (isSupabasePooler && url.port !== '5432') {
    throw new Error(
      `DATABASE_URL points at a transaction-mode pooler (${host}:${url.port || 'default'}). ` +
      'Run migrations with the direct connection or Supabase session pooler on port 5432. ' +
      'Transaction pooling releases the server session between statements, so the ' +
      'session-scoped migration advisory lock would not be held.',
    );
  }
}
