import { randomInt, randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { calculateFees, koboToJson, parseKobo } from '../domain/money.js';
import { allowedTransitions, DISPATCH_DAYS_DEFAULT, ENGINE_ONLY_STATES, type TransactionState } from '../domain/escrow.js';
import { checkoutExpiresAt, newCheckoutToken } from '../domain/checkout.js';
import { assignTransactionParties } from '../domain/transaction-parties.js';
import { beginIdempotentTransaction, type IdempotencyContext } from '../db/idempotency.js';
import { disputeDecisionDueAt, presentLockedTerms } from '../domain/dispute-deadlines.js';
import { nextSteps } from '../domain/next-steps.js';

export interface TransactionListItem {
  id: string;
  reference: string;
  title: string;
  state: TransactionState;
  role: 'buyer' | 'seller';
  counterparty_name: string;
  amount_kobo: number;
  buyer_fee_kobo: number;
  seller_fee_kobo: number;
  buyer_total_kobo: number;
  seller_net_kobo: number;
  delivery_method: string | null;
  delivery_outcome: string | null;
  actions: Array<{ id: string; to: TransactionState; label: string }>;
  created_at: string;
  updated_at: string;
}

interface TransactionRow extends QueryResultRow {
  id: string;
  reference: string;
  title: string;
  description: string | null;
  buyer_account_id: string;
  buyer_name: string;
  buyer_reference: string;
  buyer_verified: boolean;
  seller_account_id: string;
  seller_name: string;
  seller_reference: string;
  seller_verified: boolean;
  amount_kobo: string;
  buyer_fee_kobo: string;
  seller_fee_kobo: string;
  buyer_total_kobo: string;
  seller_net_kobo: string;
  state: TransactionState;
  delivery_method: string | null;
  rider_name: string | null;
  rider_reference: string | null;
  rider_verified_at: Date | null;
  pickup_address: string | null;
  destination_address: string | null;
  delivery_window: string | null;
  delivery_fees_kobo: string | null;
  delivery_outcome: string | null;
  failure_reason: string | null;
  refunded_kobo: string;
  photos_enabled: boolean;
  checkout_token: string | null;
  checkout_expires_at: Date | null;
  checkout_opened_at: Date | null;
  terms_snapshot: Record<string, unknown> | null;
  terms_locked_at: Date | null;
  created_at: Date;
  updated_at: Date;
  payment_checkout_url?: string | null;
  payment_status?: string | null;
  has_dispute?: boolean;
}

function accountRole(row: TransactionRow, accountId: string): 'buyer' | 'seller' | null {
  if (row.buyer_account_id === accountId) return 'buyer';
  if (row.seller_account_id === accountId) return 'seller';
  return null;
}

function safeKobo(value: string): number {
  return koboToJson(BigInt(value));
}

function clientActions(
  state: TransactionState,
  role: 'buyer' | 'seller',
  hasDispute: boolean,
): Array<{ id: string; to: TransactionState; label: string }> {
  const permitted = role === 'buyer'
    ? ['AWAITING_PAYMENT', 'BUYER_INSPECTION', 'RELEASED', 'CANCELLED']
    : ['AWAITING_BUYER_VERIFICATION', 'SELLER_PROCESSING', 'SHIPPED', 'DELIVERY_FAILED', 'CANCELLED'];
  const actions: Array<{ id: string; to: TransactionState; label: string }> = allowedTransitions(state)
    .filter((next) => !ENGINE_ONLY_STATES.has(next) && permitted.includes(next))
    .map((next) => ({ id: next, to: next, label: next.replaceAll('_', ' ').toLowerCase() }));
  if (state === 'SHIPPED' && !hasDispute) {
    actions.push({ id: 'DELIVERED', to: 'DELIVERED', label: role === 'buyer' ? "i've received it" : 'mark delivered' });
  }
  if (role === 'buyer' && !hasDispute && allowedTransitions(state).includes('DISPUTED')) {
    actions.push({ id: 'RAISE_DISPUTE', to: 'DISPUTED', label: 'raise dispute' });
  }
  return actions;
}

export class PostgresTransactionRepository {
  constructor(private readonly pool: Pool) {}

  async create(
    initiatorAccountId: string,
    input: {
      title: string;
      description?: string;
      amountKobo: number;
      initiatorRole: 'BUYER' | 'SELLER';
      counterpartyReference: string;
      delivery?: {
        method: 'SELLER_RIDER' | 'INTEGRATED_COURIER' | 'BUYER_ARRANGED';
        pickup_address?: string;
        destination_address?: string;
        delivery_window?: string;
      };
      photosEnabled?: boolean;
      dispatchDays?: number;
    },
    idempotency: IdempotencyContext,
  ): Promise<Record<string, unknown>> {
    const amountKobo = parseKobo(input.amountKobo);
    const fees = calculateFees(amountKobo);
    if (input.initiatorRole === 'BUYER' && input.delivery) throw new Error('DELIVERY_SELLER_ONLY');
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const execution = await beginIdempotentTransaction(client, idempotency, async () => {
        const initiator = await client.query<QueryResultRow & {
          id: string; name: string; reference: string; roles: string[];
          email_verified_at: Date | null; phone_verified_at: Date | null;
        }>(
          `select id, name, reference, roles, email_verified_at, phone_verified_at
           from accounts where id = $1 and deleted_at is null and frozen_at is null for update`,
          [initiatorAccountId],
        );
        if (!initiator.rows[0] || !initiator.rows[0].roles.includes(input.initiatorRole)) {
          throw new Error('INITIATOR_ROLE_REQUIRED');
        }
        if (!initiator.rows[0].email_verified_at && !initiator.rows[0].phone_verified_at) {
          throw new Error('INITIATOR_NOT_VERIFIED');
        }
        const counterparty = await client.query<QueryResultRow & { id: string; name: string; reference: string; roles: string[] }>(
          `select id, name, reference, roles from accounts
           where reference = $1 and deleted_at is null and frozen_at is null
             and $2::account_role = any(roles)
             and (email_verified_at is not null or phone_verified_at is not null)
           limit 1`,
          [input.counterpartyReference, input.initiatorRole === 'BUYER' ? 'SELLER' : 'BUYER'],
        );
        if (!counterparty.rows[0] || counterparty.rows[0].id === initiatorAccountId) {
          throw new Error('COUNTERPARTY_NOT_FOUND');
        }
        const { buyer, seller } = assignTransactionParties(initiator.rows[0], counterparty.rows[0], input.initiatorRole);

        const id = randomUUID();
        const reference = `VSP-${randomInt(100_000, 1_000_000)}`;
        // Every transaction gets a payment link at creation, not on request.
        // A buyer who has to ask for one is a buyer who never pays, and the
        // token is issued once and never rotated so a link already sitting in a
        // WhatsApp thread keeps working.
        const checkoutToken = newCheckoutToken();
        const checkoutDeadline = checkoutExpiresAt();
        const created = await client.query<{ created_at: Date }>(
          `insert into transactions (
             id, reference, title, description, buyer_account_id, buyer_name, buyer_reference,
             seller_account_id, seller_name, seller_reference, amount_kobo, buyer_fee_kobo, seller_fee_kobo,
             photos_enabled, checkout_token, checkout_expires_at, delivery_method, pickup_address,
             destination_address, delivery_window, dispatch_days
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
           returning created_at`,
          [id, reference, input.title.trim(), input.description?.trim() ?? null,
            buyer.id, buyer.name, buyer.reference,
            seller.id, seller.name, seller.reference,
            amountKobo.toString(), fees.buyerFeeKobo.toString(), fees.sellerFeeKobo.toString(),
            input.photosEnabled ?? false, checkoutToken, checkoutDeadline.toISOString(),
            input.delivery?.method ?? null, input.delivery?.pickup_address ?? null,
            input.delivery?.destination_address ?? null, input.delivery?.delivery_window ?? null,
            input.dispatchDays ?? DISPATCH_DAYS_DEFAULT],
        );
        await client.query(
          `insert into transaction_events (transaction_id, state, actor, actor_account_id, note)
           values ($1, 'CREATED', $2, $3, 'Transaction created')`,
          [id, input.initiatorRole.toLowerCase(), initiatorAccountId],
        );
        await client.query(
          `insert into outbox_events (topic, transaction_id, payload)
           values ('transaction.created', $1, $2)`,
          [id, JSON.stringify({ reference, buyer_account_id: buyer.id, seller_account_id: seller.id })],
        );
        return {
          id, reference, title: input.title.trim(), description: input.description?.trim() ?? null,
          state: 'CREATED', amount_kobo: koboToJson(amountKobo),
          photos_enabled: input.photosEnabled ?? false,
          dispatch_days: input.dispatchDays ?? DISPATCH_DAYS_DEFAULT,
          delivery: input.delivery ? {
            method: input.delivery.method,
            pickup_address: input.delivery.pickup_address ?? null,
            destination_address: input.delivery.destination_address ?? null,
            delivery_window: input.delivery.delivery_window ?? null,
          } : null,
          checkout: { token: checkoutToken, expires_at: checkoutDeadline.toISOString() },
          fees: { buyer_fee_kobo: koboToJson(fees.buyerFeeKobo), seller_fee_kobo: koboToJson(fees.sellerFeeKobo), buyer_total_kobo: koboToJson(fees.buyerTotalKobo), seller_net_kobo: koboToJson(fees.sellerNetKobo) },
          created_at: created.rows[0]!.created_at.toISOString(),
        };
      });
      await client.query('commit');
      return execution.result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async list(accountId: string, options: { states: TransactionState[]; search?: string; limit: number; offset: number }): Promise<{ transactions: TransactionListItem[]; total: number }> {
    const params: unknown[] = [accountId];
    let filters = '(t.buyer_account_id = $1 or t.seller_account_id = $1)';
    if (options.states.length) {
      params.push(options.states);
      filters += ` and t.state = any($${params.length}::transaction_state[])`;
    }
    if (options.search?.trim()) {
      params.push(`%${options.search.trim()}%`);
      filters += ` and (t.title ilike $${params.length} or t.reference ilike $${params.length})`;
    }
    const count = await this.pool.query<{ total: string }>(`select count(*)::text as total from transactions t where ${filters}`, params);
    const pageParams = [...params, options.limit, options.offset];
    const rows = await this.pool.query<TransactionRow>(
      `select t.*, exists(select 1 from disputes d where d.transaction_id = t.id) as has_dispute
       from transactions t where ${filters}
       order by t.updated_at desc limit $${pageParams.length - 1} offset $${pageParams.length}`,
      pageParams,
    );
    const transactions = rows.rows.map((row) => {
      const role = row.buyer_account_id === accountId ? 'buyer' : 'seller';
      return {
        id: row.id,
        reference: row.reference,
        title: row.title,
        state: row.state,
        role,
        counterparty_name: role === 'buyer' ? row.seller_name : row.buyer_name,
        amount_kobo: safeKobo(row.amount_kobo),
        buyer_fee_kobo: safeKobo(row.buyer_fee_kobo),
        seller_fee_kobo: safeKobo(row.seller_fee_kobo),
        buyer_total_kobo: safeKobo(row.buyer_total_kobo),
        seller_net_kobo: safeKobo(row.seller_net_kobo),
        delivery_method: row.delivery_method,
        delivery_outcome: row.delivery_outcome,
        actions: clientActions(row.state, role, row.has_dispute === true),
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
      } satisfies TransactionListItem;
    });
    return { transactions, total: Number(count.rows[0]!.total) };
  }

  async detail(accountId: string, id: string): Promise<Record<string, unknown> | null> {
    const result = await this.pool.query<TransactionRow>(
      `select t.*, p.checkout_url as payment_checkout_url, p.status as payment_status,
         (buyer.email_verified_at is not null or buyer.phone_verified_at is not null) as buyer_verified,
         (seller.email_verified_at is not null or seller.phone_verified_at is not null) as seller_verified
       from transactions t
       join accounts buyer on buyer.id = t.buyer_account_id
       join accounts seller on seller.id = t.seller_account_id
      left join payment_intents p on p.transaction_id = t.id
       where t.id = $1 and (t.buyer_account_id = $2 or t.seller_account_id = $2)`,
      [id, accountId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const role = accountRole(row, accountId);
    if (!role) return null;
    const counterparty = role === 'buyer'
      ? { id: row.seller_account_id, reference: row.seller_reference, name: row.seller_name, verified: row.seller_verified }
      : { id: row.buyer_account_id, reference: row.buyer_reference, name: row.buyer_name, verified: row.buyer_verified };
    const [evidence, dispute, disputeResponses, timeline, delivery] = await Promise.all([
      this.pool.query<QueryResultRow>(
        `select id, type, stage, uploader_name, content_type, bytes, description, created_at
         from evidence where transaction_id = $1 order by created_at`, [id]),
      this.pool.query<QueryResultRow>(
        // id and opened_by are part of the contract: a client needs the dispute
        // id to reference it and the opening party to attribute it. Omitting
        // them makes the dispute unusable to a UI that renders who opened it.
        `select id, reason, summary, status, resolution, refund_kobo, opened_by, opened_at, resolved_at
         from disputes where transaction_id = $1`, [id]),
      this.pool.query<QueryResultRow>(
        `select author_id, summary, created_at from dispute_responses
         where dispute_id = (select id from disputes where transaction_id = $1)
         order by created_at`, [id]),
      this.pool.query<QueryResultRow>(
        `select state, actor, note, at from transaction_events where transaction_id = $1 order by at`, [id]),
      this.pool.query<QueryResultRow>(
        `select type, at, reason, location, rider_verified, reported_by
         from delivery_events where transaction_id = $1 order by at, id`, [id]),
    ]);

    const ownFee = role === 'buyer'
      ? { buyer_fee_kobo: safeKobo(row.buyer_fee_kobo), buyer_total_kobo: safeKobo(row.buyer_total_kobo) }
      : { seller_fee_kobo: safeKobo(row.seller_fee_kobo), seller_net_kobo: safeKobo(row.seller_net_kobo) };
    const actions = clientActions(row.state, role, dispute.rows.length > 0);
    const steps = nextSteps({
      state: row.state,
      role,
      hasDispute: dispute.rows.length > 0,
      hasCheckout: row.checkout_token !== null,
    });

    return {
      id: row.id,
      reference: row.reference,
      title: row.title,
      description: row.description,
      state: row.state,
      counterparty: counterparty,
      role,
      amount_kobo: safeKobo(row.amount_kobo),
      photos_enabled: row.photos_enabled,
      // The token is a capability, so it is reachable only because the query
      // above already proved party membership. It is issued once, never rotated
      // and never extended — a rotated token is a link in an old WhatsApp
      // message that now 404s, and there is no way to tell the seller which.
      // It deliberately does not appear in the list projection above.
      checkout: row.checkout_token ? {
        token: row.checkout_token,
        url: `/checkout/${row.checkout_token}`,
        expires_at: row.checkout_expires_at ? row.checkout_expires_at.toISOString() : null,
        opened_at: row.checkout_opened_at ? row.checkout_opened_at.toISOString() : null,
      } : null,
      fees: {
        ...ownFee,
        buyer_fee_kobo: safeKobo(row.buyer_fee_kobo),
        seller_fee_kobo: safeKobo(row.seller_fee_kobo),
        buyer_total_kobo: safeKobo(row.buyer_total_kobo),
        seller_net_kobo: safeKobo(row.seller_net_kobo),
      },
      payment: role === 'buyer' && row.state === 'AWAITING_PAYMENT'
        ? { checkout_url: row.payment_checkout_url ?? null, status: row.payment_status ?? 'PENDING' }
        : null,
      delivery: {
        method: row.delivery_method,
        rider_name: row.rider_name,
        rider_reference: row.rider_reference,
        rider_verified: row.rider_verified_at !== null,
        pickup_address: row.pickup_address,
        destination_address: row.destination_address,
        delivery_window: row.delivery_window,
        delivery_fees_kobo: row.delivery_fees_kobo === null ? null : safeKobo(row.delivery_fees_kobo),
        outcome: row.delivery_outcome,
        failure_reason: row.failure_reason,
        events: delivery.rows.map((event) => ({
          type: event.type,
          at: (event.at as Date).toISOString(),
          reason: event.reason,
          location: event.location,
          rider_verified: event.rider_verified,
          reported_by: event.reported_by,
        })),
      },
      evidence: evidence.rows.map((item) => ({
        id: item.id,
        type: item.type,
        stage: item.stage,
        uploader_name: item.uploader_name,
        content_type: item.content_type,
        bytes: item.bytes,
        description: item.description,
        created_at: (item.created_at as Date).toISOString(),
        url: `/api/evidence/${row.id}/${item.id}`,
      })),
      locked_terms: presentLockedTerms(row.id, row.terms_snapshot, row.terms_locked_at),
      dispute: dispute.rows[0] ? {
        ...dispute.rows[0],
        decision_due_at: disputeDecisionDueAt(dispute.rows[0].opened_at as Date).toISOString(),
        refund_kobo: dispute.rows[0].refund_kobo === null ? null : safeKobo(String(dispute.rows[0].refund_kobo)),
        responses: disputeResponses.rows.map((response) => ({
          author_id: response.author_id,
          summary: response.summary,
          created_at: (response.created_at as Date).toISOString(),
        })),
      } : null,
      timeline: timeline.rows.map((event) => ({ state: event.state, actor: event.actor, note: event.note, at: (event.at as Date).toISOString() })),
      actions,
      next_steps: steps,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
    };
  }

  async findIdByReferenceForParty(reference: string, accountId: string): Promise<string | null> {
    const result = await this.pool.query<{ id: string }>(
      `select id from transactions where reference = $1
       and (buyer_account_id = $2 or seller_account_id = $2)`,
      [reference.toUpperCase(), accountId],
    );
    return result.rows[0]?.id ?? null;
  }
}