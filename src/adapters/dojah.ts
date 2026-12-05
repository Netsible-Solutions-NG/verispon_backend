import { config } from '../config.js';

/**
 * Dojah KYC: NIN lookup (GET /api/v1/kyc/nin?nin=...).
 * Auth is two headers: AppId and Authorization (the secret key, no "Bearer").
 * Sandbox base URL: https://sandbox.dojah.io ; live: https://api.dojah.io
 */
export interface NinIdentity {
  firstName: string;
  middleName: string;
  lastName: string;
  dateOfBirth: string | null; // YYYY-MM-DD
}

export class DojahNotConfiguredError extends Error {
  constructor() { super('Dojah is not configured'); this.name = 'DojahNotConfiguredError'; }
}
export class NinNotFoundError extends Error {
  constructor() { super('No record found for this NIN'); this.name = 'NinNotFoundError'; }
}
export class DojahProviderError extends Error {
  constructor(readonly status: number) { super(`Dojah request failed (${status})`); this.name = 'DojahProviderError'; }
}

/** Dojah returns dates as YYYY-MM-DD or DD-MM-YYYY depending on the source. */
export function normaliseDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(v);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return null;
}

export class DojahAdapter {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  get configured(): boolean {
    return Boolean(config.DOJAH_APP_ID && config.DOJAH_SECRET_KEY);
  }

  async lookupNin(nin: string): Promise<NinIdentity> {
    if (!config.DOJAH_APP_ID || !config.DOJAH_SECRET_KEY) throw new DojahNotConfiguredError();
    const url = new URL('/api/v1/kyc/nin', config.DOJAH_API_BASE_URL);
    url.searchParams.set('nin', nin);
    const response = await this.fetcher(url, {
      headers: { AppId: config.DOJAH_APP_ID, Authorization: config.DOJAH_SECRET_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 404 || response.status === 400) throw new NinNotFoundError();
    if (!response.ok) throw new DojahProviderError(response.status);
    const body = await response.json() as { entity?: Record<string, unknown> };
    const e = body.entity;
    if (!e || typeof e.first_name !== 'string' || typeof e.last_name !== 'string') throw new NinNotFoundError();
    return {
      firstName: e.first_name,
      middleName: typeof e.middle_name === 'string' ? e.middle_name : '',
      lastName: e.last_name,
      dateOfBirth: normaliseDate(e.date_of_birth),
    };
  }
}
