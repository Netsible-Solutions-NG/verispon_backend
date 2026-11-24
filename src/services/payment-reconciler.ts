import type { Pool } from 'pg';
import { nombaAmountToKobo, type NombaVerifiedTransaction } from '../adapters/nomba.js';

/**
 * Catches payments whose Nomba webhook never arrived.
 *
 * A buyer can pay and the webhook can be lost (provider outage, our deploy,
 * a timeout). Without this the money sits at Nomba and the deal stays
 * AWAITING_PAYMENT forever. Every few minutes this asks Nomba directly about
 * open checkouts and funds the ones it confirms, through the same
 * `confirmFunding` path the webhook uses (same amount check, same ledger
 * posting, idempotent by event id).
 */
export interface OpenPaymentIntent {
  transaction_id: string;
  provider_order_reference: string;
  amount_kobo: string;
}

export interface ReconcileDeps {
  findOpen(): Promise<OpenPaymentIntent[]>;
  verify(orderReference: string): Promise<NombaVerifiedTransaction>;
  confirmFunding(transactionId: string, amountKobo: bigint, eventId: string, providerTransactionId: string, orderReference: string): Promise<boolean>;
  warn(message: string, detail: Record<string, unknown>): void;
}

export async function reconcilePayments(deps: ReconcileDeps): Promise<number> {
  let funded = 0;
  for (const intent of await deps.findOpen()) {
    try {
      const verified = await deps.verify(intent.provider_order_reference);
      if (verified.status !== 'SUCCESS') continue;
      const paid = nombaAmountToKobo(verified.onlineCheckoutAmount ?? verified.amount);
      if (paid !== BigInt(intent.amount_kobo)) {
        deps.warn('Reconciled payment amount does not match the transaction total', {
          transactionId: intent.transaction_id, expected: intent.amount_kobo, paid: paid.toString(),
        });
        continue;
      }
      const applied = await deps.confirmFunding(
        intent.transaction_id,
        paid,
        `reconcile:${intent.provider_order_reference}`,
        verified.id ?? intent.provider_order_reference,
        intent.provider_order_reference,
      );
      if (applied) funded += 1;
    } catch (error) {
      // Most open checkouts were simply never paid; Nomba answers those with an
      // error. Log and move on so one bad intent cannot block the rest.
      deps.warn('Payment reconciliation check failed', {
        transactionId: intent.transaction_id, error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return funded;
}

/** Open checkouts at least 2 minutes old (give the webhook a chance) and under 3 days old. */
export async function findOpenPaymentIntents(pool: Pool): Promise<OpenPaymentIntent[]> {
  const result = await pool.query<OpenPaymentIntent>(
    `select p.transaction_id, p.provider_order_reference, p.amount_kobo::text as amount_kobo
     from payment_intents p join transactions t on t.id = p.transaction_id
     where p.status = 'READY' and t.state = 'AWAITING_PAYMENT'
       and p.created_at < now() - interval '2 minutes'
       and p.created_at > now() - interval '3 days'
     order by p.updated_at asc limit 25`,
  );
  return result.rows;
}
