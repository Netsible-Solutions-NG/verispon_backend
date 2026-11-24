import { Router } from 'express';
import type { Pool } from 'pg';

/**
 * Public seller trust profile: GET /api/public/sellers/:reference
 *
 * Unauthenticated by design: a buyer checking a seller from an Instagram bio
 * has no account yet. It returns trust signals only (verification, track
 * record), never contact details, so it cannot be used to harvest phones or
 * emails. Frozen, deleted and non-seller accounts are a flat 404.
 */
export interface SellerProfileRow {
  reference: string;
  name: string;
  phone_verified: boolean;
  email_verified: boolean;
  member_since: string;
  completed: string;
  disputed: string;
  refunded: string;
}

export interface SellerProfile {
  reference: string;
  display_name: string;
  phone_verified: boolean;
  email_verified: boolean;
  member_since: string;
  completed_deals: number;
  dispute_rate: number | null;
  refunded_deals: number;
  badge: 'PROTECTED' | 'NEW';
}

const REFERENCE = /^VSP-[A-Z0-9]{3,12}$/;

/** "Ada Okafor" -> "Ada O." so a public page never shows a full legal name. */
export function displayName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Verispon seller';
  const [first, ...rest] = parts;
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first!;
}

export function toSellerProfile(row: SellerProfileRow): SellerProfile {
  const completed = Number(row.completed);
  const disputed = Number(row.disputed);
  const settled = completed + Number(row.refunded);
  return {
    reference: row.reference,
    display_name: displayName(row.name),
    phone_verified: row.phone_verified,
    email_verified: row.email_verified,
    member_since: row.member_since,
    completed_deals: completed,
    dispute_rate: settled === 0 ? null : Math.round((disputed / settled) * 1000) / 1000,
    refunded_deals: Number(row.refunded),
    // A badge has to be earned: verified phone and at least 3 completed deals.
    badge: row.phone_verified && completed >= 3 ? 'PROTECTED' : 'NEW',
  };
}

export function createSellerProfileRouter(pool: Pool) {
  const router = Router();

  router.get('/sellers/:reference', async (request, response, next) => {
    try {
      const reference = String(request.params.reference).toUpperCase();
      if (!REFERENCE.test(reference)) {
        response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Seller not found.' } });
        return;
      }
      const result = await pool.query<SellerProfileRow>(
        `select a.reference, a.name,
                a.phone_verified_at is not null as phone_verified,
                a.email_verified_at is not null as email_verified,
                a.created_at as member_since,
                count(t.id) filter (where t.state = 'COMPLETED')::text as completed,
                count(distinct d.transaction_id)::text as disputed,
                count(t.id) filter (where t.state in ('REFUNDED', 'PARTIALLY_REFUNDED'))::text as refunded
         from accounts a
         left join transactions t on t.seller_account_id = a.id
         left join disputes d on d.transaction_id = t.id
         where a.reference = $1 and a.deleted_at is null and a.frozen_at is null
           and 'SELLER' = any(a.roles)
         group by a.id`,
        [reference],
      );
      const row = result.rows[0];
      if (!row) {
        response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Seller not found.' } });
        return;
      }
      response.setHeader('Cache-Control', 'public, max-age=300');
      response.status(200).json({ seller: toSellerProfile(row) });
    } catch (error) { next(error); }
  });

  return router;
}
