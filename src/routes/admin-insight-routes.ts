import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import type { ObjectStorage } from '../adapters/object-storage.js';
import { disputeAgeHours, disputeDecisionDueAt, disputeSlaStatus, presentLockedTerms } from '../domain/dispute-deadlines.js';

/**
 * Read-only admin views used by the standalone admin console: a summary for
 * the overview, a searchable transaction list, one deal's full record, its
 * evidence files, and refunds waiting for manual reconciliation.
 *
 * Mounted inside the admin router, so the ADMIN role and same-origin checks
 * already ran. Each route still checks its own capability.
 */

const TRANSACTION_STATES = [
  'CREATED', 'AWAITING_BUYER_VERIFICATION', 'AWAITING_PAYMENT', 'FUNDED', 'SELLER_PROCESSING', 'SHIPPED',
  'DELIVERED', 'BUYER_INSPECTION', 'DISPUTED', 'UNDER_REVIEW', 'DELIVERY_FAILED', 'RETURN_IN_PROGRESS',
  'RELEASED', 'COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CANCELLED',
] as const;

const HELD_STATES = [
  'FUNDED', 'SELLER_PROCESSING', 'SHIPPED', 'DELIVERED', 'BUYER_INSPECTION', 'DISPUTED', 'UNDER_REVIEW',
  'DELIVERY_FAILED', 'RETURN_IN_PROGRESS',
];

const listQuery = z.object({
  state: z.enum(TRANSACTION_STATES).optional(),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

function requireCapability(request: Request, response: Response, capability: string): boolean {
  if (request.account?.capabilities.includes(capability)) return true;
  response.status(403).json({ error: { code: 'FORBIDDEN', message: `${capability} capability required` } });
  return false;
}

function notFound(response: Response): void {
  response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Resource not found' } });
}

const kobo = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : value ?? null);

export function createAdminInsightRouter(pool: Pool, storage: ObjectStorage | null) {
  const router = Router();

  router.get('/summary', async (request, response, next) => {
    if (!requireCapability(request, response, 'transactions.read_all')) return;
    try {
      const [states, held, accounts, refunds, disputes] = await Promise.all([
        pool.query<{ state: string; count: string }>('select state, count(*)::text as count from transactions group by state'),
        pool.query<{ total: string | null; count: string }>(
          `select sum(amount_kobo)::text as total, count(*)::text as count
           from transactions where state = any($1::transaction_state[])`, [HELD_STATES]),
        pool.query<{ total: string; frozen: string; last_7d: string }>(
          `select count(*)::text as total,
                  count(*) filter (where frozen_at is not null)::text as frozen,
                  count(*) filter (where created_at > now() - interval '7 days')::text as last_7d
           from accounts where deleted_at is null`),
        pool.query<{ count: string }>(`select count(*)::text as count from refund_attempts where status in ('UNKNOWN', 'SUBMITTING')`),
        pool.query<{ opened_at: Date }>(`select opened_at from disputes where status in ('OPEN', 'UNDER_REVIEW')`),
      ]);
      const now = new Date();
      const sla = disputes.rows.map((row) => disputeSlaStatus(row.opened_at, now));
      response.status(200).json({
        transactions_by_state: Object.fromEntries(states.rows.map((row) => [row.state, Number(row.count)])),
        held: { amount_kobo: Number(held.rows[0]?.total ?? 0), count: Number(held.rows[0]?.count ?? 0) },
        accounts: {
          total: Number(accounts.rows[0]?.total ?? 0),
          frozen: Number(accounts.rows[0]?.frozen ?? 0),
          new_last_7_days: Number(accounts.rows[0]?.last_7d ?? 0),
        },
        disputes: {
          open: sla.length,
          at_risk: sla.filter((s) => s === 'at_risk').length,
          overdue: sla.filter((s) => s === 'overdue').length,
        },
        refunds_needing_reconciliation: Number(refunds.rows[0]?.count ?? 0),
      });
    } catch (error) { next(error); }
  });

  router.get('/transactions/search', async (request, response, next) => {
    if (!requireCapability(request, response, 'transactions.read_all')) return;
    try {
      const query = listQuery.parse(request.query);
      const search = query.search ?? '';
      const params = [query.state ?? null, search, `%${search}%`, query.limit, query.offset];
      const where = `($1::transaction_state is null or state = $1::transaction_state)
        and ($2 = '' or reference ilike $3 or title ilike $3 or buyer_name ilike $3 or seller_name ilike $3
             or buyer_reference ilike $3 or seller_reference ilike $3)`;
      const [rows, count] = await Promise.all([
        pool.query(
          `select id, reference, title, state, amount_kobo, buyer_name, buyer_reference,
                  seller_name, seller_reference, created_at, updated_at
           from transactions where ${where} order by updated_at desc limit $4 offset $5`, params),
        pool.query<{ total: string }>(`select count(*)::text as total from transactions where ${where}`, params.slice(0, 3)),
      ]);
      response.status(200).json({
        transactions: rows.rows.map((row) => ({ ...row, amount_kobo: Number(row.amount_kobo) })),
        total: Number(count.rows[0]?.total ?? 0),
      });
    } catch (error) { next(error); }
  });

  router.get('/transactions/:id', async (request, response, next) => {
    if (!requireCapability(request, response, 'transactions.read_all')) return;
    try {
      const id = z.string().uuid().parse(request.params.id);
      const result = await pool.query(`select * from transactions where id = $1`, [id]);
      const row = result.rows[0];
      if (!row) { notFound(response); return; }
      const [evidence, dispute, responses, timeline, delivery, ledger, refunds, payments] = await Promise.all([
        pool.query(`select id, type, stage, uploader_name, content_type, bytes, description, created_at
                    from evidence where transaction_id = $1 order by created_at`, [id]),
        pool.query(`select id, reason, summary, status, resolution, refund_kobo, opened_by, opened_at, resolved_at, resolved_by
                    from disputes where transaction_id = $1`, [id]),
        pool.query(`select r.author_id, a.name as author_name, r.summary, r.created_at
                    from dispute_responses r join accounts a on a.id = r.author_id
                    where r.dispute_id = (select id from disputes where transaction_id = $1) order by r.created_at`, [id]),
        pool.query(`select state, actor, note, at from transaction_events where transaction_id = $1 order by at`, [id]),
        pool.query(`select type, at, reason, location, rider_verified, reported_by
                    from delivery_events where transaction_id = $1 order by at, id`, [id]),
        pool.query(`select group_id, account, direction, amount_kobo, memo, actor, created_at
                    from ledger_entries where transaction_id = $1 order by created_at, id`, [id]),
        pool.query(`select id, amount_kobo, status, error_code, created_at, updated_at
                    from refund_attempts where transaction_id = $1 order by created_at`, [id]),
        pool.query(`select status, created_at, updated_at from payment_intents where transaction_id = $1 order by created_at`, [id]),
      ]);
      const disputeRow = dispute.rows[0];
      response.status(200).json({
        transaction: {
          id: row.id,
          reference: row.reference,
          title: row.title,
          description: row.description,
          state: row.state,
          previous_state: row.previous_state,
          buyer: { id: row.buyer_account_id, name: row.buyer_name, reference: row.buyer_reference },
          seller: { id: row.seller_account_id, name: row.seller_name, reference: row.seller_reference },
          amount_kobo: kobo(row.amount_kobo),
          buyer_fee_kobo: kobo(row.buyer_fee_kobo),
          seller_fee_kobo: kobo(row.seller_fee_kobo),
          buyer_total_kobo: kobo(row.buyer_total_kobo),
          seller_net_kobo: kobo(row.seller_net_kobo),
          refunded_kobo: kobo(row.refunded_kobo),
          dispatch_days: row.dispatch_days,
          dispatch_due_at: iso(row.dispatch_due_at),
          auto_release_at: iso(row.auto_release_at),
          payout_authorised_at: iso(row.payout_authorised_at),
          payout_reference: row.payout_reference,
          cancelled_at: iso(row.cancelled_at),
          cancellation_reason: row.cancellation_reason,
          delivery: {
            method: row.delivery_method,
            rider_name: row.rider_name,
            rider_phone: row.rider_phone,
            rider_verified: row.rider_verified_at !== null,
            pickup_address: row.pickup_address,
            destination_address: row.destination_address,
            delivery_window: row.delivery_window,
            outcome: row.delivery_outcome,
            failure_reason: row.failure_reason,
            events: delivery.rows.map((e) => ({ ...e, at: iso(e.at) })),
          },
          locked_terms: presentLockedTerms(row.id, row.terms_snapshot, row.terms_locked_at),
          created_at: iso(row.created_at),
          updated_at: iso(row.updated_at),
        },
        evidence: evidence.rows.map((item) => ({
          ...item,
          created_at: iso(item.created_at),
          url: `/api/admin/evidence/${id}/${item.id}`,
        })),
        dispute: disputeRow ? {
          ...disputeRow,
          refund_kobo: kobo(disputeRow.refund_kobo),
          opened_at: iso(disputeRow.opened_at),
          resolved_at: iso(disputeRow.resolved_at),
          decision_due_at: disputeDecisionDueAt(disputeRow.opened_at).toISOString(),
          age_hours: disputeAgeHours(disputeRow.opened_at),
          sla_status: disputeSlaStatus(disputeRow.opened_at),
          responses: responses.rows.map((r) => ({ ...r, created_at: iso(r.created_at) })),
        } : null,
        timeline: timeline.rows.map((e) => ({ ...e, at: iso(e.at) })),
        ledger: ledger.rows.map((l) => ({ ...l, amount_kobo: kobo(l.amount_kobo), created_at: iso(l.created_at) })),
        refunds: refunds.rows.map((r) => ({ ...r, amount_kobo: kobo(r.amount_kobo), created_at: iso(r.created_at), updated_at: iso(r.updated_at) })),
        payments: payments.rows.map((p) => ({ ...p, created_at: iso(p.created_at), updated_at: iso(p.updated_at) })),
      });
    } catch (error) { next(error); }
  });

  router.get('/evidence/:transactionId/:evidenceId', async (request, response, next) => {
    if (!requireCapability(request, response, 'transactions.read_all')) return;
    try {
      if (!storage) {
        response.status(503).json({ error: { code: 'STORAGE_UNAVAILABLE', message: 'Evidence storage is not configured' } });
        return;
      }
      const transactionId = z.string().uuid().parse(request.params.transactionId);
      const evidenceId = z.string().uuid().parse(request.params.evidenceId);
      const result = await pool.query<{ storage_key: string; content_type: string }>(
        'select storage_key, content_type from evidence where transaction_id = $1 and id = $2', [transactionId, evidenceId]);
      const item = result.rows[0];
      if (!item) { notFound(response); return; }
      const body = await storage.get(item.storage_key, item.content_type);
      response.setHeader('Content-Type', item.content_type);
      response.setHeader('Content-Disposition', `inline; filename="evidence-${randomUUID()}"`);
      response.setHeader('Cache-Control', 'private, no-store');
      Readable.fromWeb(body).pipe(response);
    } catch (error) { next(error); }
  });

  router.get('/refunds', async (request, response, next) => {
    if (!requireCapability(request, response, 'refunds.reconcile')) return;
    try {
      const result = await pool.query(
        `select r.id, r.transaction_id, t.reference, t.title, t.buyer_name, r.amount_kobo, r.status,
                r.error_code, r.provider_transaction_id, r.created_at, r.updated_at
         from refund_attempts r join transactions t on t.id = r.transaction_id
         where r.status in ('UNKNOWN', 'SUBMITTING') order by r.created_at asc limit 100`);
      response.status(200).json({
        refunds: result.rows.map((r) => ({ ...r, amount_kobo: kobo(r.amount_kobo), created_at: iso(r.created_at), updated_at: iso(r.updated_at) })),
      });
    } catch (error) { next(error); }
  });

  return router;
}
