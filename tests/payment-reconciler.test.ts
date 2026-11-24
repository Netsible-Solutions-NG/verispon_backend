import { describe, expect, it, vi } from 'vitest';
import { reconcilePayments, type ReconcileDeps } from '../src/services/payment-reconciler.js';

const intent = { transaction_id: 't1', provider_order_reference: 'ord-1', amount_kobo: '168000' };

function deps(overrides: Partial<ReconcileDeps> = {}): ReconcileDeps {
  return {
    findOpen: async () => [intent],
    verify: async () => ({ status: 'SUCCESS', amount: '1680.00', id: 'nomba-tx-1' }),
    confirmFunding: vi.fn(async () => true),
    warn: vi.fn(),
    ...overrides,
  };
}

describe('reconcilePayments', () => {
  it('funds a payment Nomba confirms, with a reconcile event id', async () => {
    const d = deps();
    expect(await reconcilePayments(d)).toBe(1);
    expect(d.confirmFunding).toHaveBeenCalledWith('t1', 168000n, 'reconcile:ord-1', 'nomba-tx-1', 'ord-1');
  });

  it('leaves unpaid checkouts alone', async () => {
    const d = deps({ verify: async () => ({ status: 'PENDING' }) });
    expect(await reconcilePayments(d)).toBe(0);
    expect(d.confirmFunding).not.toHaveBeenCalled();
  });

  it('refuses an amount that does not match and warns', async () => {
    const d = deps({ verify: async () => ({ status: 'SUCCESS', amount: '100.00' }) });
    expect(await reconcilePayments(d)).toBe(0);
    expect(d.confirmFunding).not.toHaveBeenCalled();
    expect(d.warn).toHaveBeenCalledOnce();
  });

  it('keeps going after one intent fails', async () => {
    const second = { ...intent, transaction_id: 't2', provider_order_reference: 'ord-2' };
    const d = deps({
      findOpen: async () => [intent, second],
      verify: async (reference) => {
        if (reference === 'ord-1') throw new Error('not found');
        return { status: 'SUCCESS', amount: '1680.00' };
      },
    });
    expect(await reconcilePayments(d)).toBe(1);
    expect(d.warn).toHaveBeenCalledOnce();
  });
});
