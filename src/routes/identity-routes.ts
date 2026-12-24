import { createHmac } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import { APPLICATION_SECRET } from '../config.js';
import { DojahAdapter, DojahNotConfiguredError, NinNotFoundError } from '../adapters/dojah.js';
import { checkIdentity } from '../domain/nin-match.js';
import { requireAuth } from '../middleware/auth.js';
import { requireSameOrigin } from '../middleware/same-origin.js';
import type { AuthService } from '../services/auth-service.js';

/**
 * Seller NIN verification: GET/POST /api/accounts/identity
 *
 * Sellers verify once on the website before their first payout. The full NIN
 * is sent to Dojah and then discarded: Verispon keeps an HMAC (one NIN, one
 * seller account) and the last 4 digits. Never collected over WhatsApp.
 */
export const MAX_ATTEMPTS_PER_DAY = 3;

const inputSchema = z.object({
  nin: z.string().regex(/^\d{11}$/, 'NIN must be 11 digits'),
  date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
});

export function ninHash(nin: string): string {
  return createHmac('sha256', APPLICATION_SECRET).update(`nin:${nin}`).digest('hex');
}

const MESSAGES: Record<string, string> = {
  NAME_MISMATCH: 'The name on this NIN does not match your Verispon account name. Update your account name to match your NIN, then try again.',
  DOB_MISMATCH: 'The date of birth does not match this NIN.',
  NOT_FOUND: 'We could not find this NIN. Check the 11 digits and try again.',
  DUPLICATE: 'This NIN is already linked to another Verispon seller account. Contact support if this is you.',
};

export function createIdentityRouter(pool: Pool, auth: AuthService, dojah = new DojahAdapter()) {
  const router = Router();
  router.use(requireAuth(auth));

  router.get('/', async (request, response, next) => {
    try {
      const result = await pool.query<{ nin_verified_at: string | null; nin_last4: string | null }>(
        'select nin_verified_at, nin_last4 from accounts where id = $1', [request.account!.id],
      );
      const row = result.rows[0];
      response.status(200).json({ identity: {
        nin_verified: Boolean(row?.nin_verified_at),
        nin_verified_at: row?.nin_verified_at ?? null,
        nin_last4: row?.nin_last4 ?? null,
        required_for_payout: request.account!.roles.includes('SELLER'),
      } });
    } catch (error) { next(error); }
  });

  router.post('/', requireSameOrigin, async (request, response, next) => {
    const accountId = request.account!.id;
    const record = (outcome: string) =>
      pool.query('insert into nin_verification_attempts (account_id, outcome) values ($1, $2)', [accountId, outcome]);
    const fail = async (status: number, outcome: string) => {
      await record(outcome);
      response.status(status).json({ error: { code: outcome, message: MESSAGES[outcome] } });
    };
    try {
      if (!request.account!.roles.includes('SELLER')) {
        response.status(403).json({ error: { code: 'SELLER_ROLE_REQUIRED', message: 'A seller role is required' } });
        return;
      }
      const input = inputSchema.parse(request.body);
      const account = (await pool.query<{ name: string; nin_verified_at: string | null }>(
        'select name, nin_verified_at from accounts where id = $1', [accountId],
      )).rows[0]!;
      if (account.nin_verified_at) {
        response.status(409).json({ error: { code: 'ALREADY_VERIFIED', message: 'Your NIN is already verified.' } });
        return;
      }
      const attempts = await pool.query<{ count: string }>(
        `select count(*)::text as count from nin_verification_attempts
         where account_id = $1 and created_at > now() - interval '24 hours'`, [accountId],
      );
      if (Number(attempts.rows[0]?.count ?? 0) >= MAX_ATTEMPTS_PER_DAY) {
        response.status(429).json({ error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts. Try again in 24 hours or contact support.' } });
        return;
      }
      const hash = ninHash(input.nin);
      const taken = await pool.query('select 1 from accounts where nin_hash = $1 and id <> $2', [hash, accountId]);
      if (taken.rowCount) { await fail(409, 'DUPLICATE'); return; }

      let identity;
      try {
        identity = await dojah.lookupNin(input.nin);
      } catch (error) {
        if (error instanceof NinNotFoundError) { await fail(422, 'NOT_FOUND'); return; }
        if (error instanceof DojahNotConfiguredError) {
          response.status(503).json({ error: { code: 'IDENTITY_UNAVAILABLE', message: 'Identity verification is not available right now.' } });
          return;
        }
        // Log the provider failure (status only, never the NIN) so a bad key or outage is visible.
        console.error('Dojah NIN lookup failed:', error instanceof Error ? error.message : error);
        await record('PROVIDER_ERROR');
        response.status(502).json({ error: { code: 'IDENTITY_PROVIDER_ERROR', message: 'Identity check failed. Please try again shortly.' } });
        return;
      }
      const outcome = checkIdentity(account.name, input.date_of_birth, identity);
      if (outcome !== 'VERIFIED') { await fail(422, outcome); return; }

      try {
        await pool.query(
          'update accounts set nin_verified_at = now(), nin_last4 = $2, nin_hash = $3 where id = $1',
          [accountId, input.nin.slice(-4), hash],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') { await fail(409, 'DUPLICATE'); return; }
        throw error;
      }
      await record('VERIFIED');
      response.status(200).json({ identity: { nin_verified: true, nin_last4: input.nin.slice(-4), required_for_payout: true } });
    } catch (error) { next(error); }
  });

  return router;
}
