import { afterEach, describe, expect, it, vi } from 'vitest';

const PARENT = '11111111-1111-4111-8111-111111111111';
const SUB = '22222222-2222-4222-8222-222222222222';

async function adapterWith(subAccount: string | undefined) {
  vi.resetModules();
  vi.stubEnv('NOMBA_ACCOUNT_ID', PARENT);
  vi.stubEnv('NOMBA_SUBACCOUNT_ID', subAccount ?? '');
  vi.stubEnv('NOMBA_CLIENT_ID', 'client');
  vi.stubEnv('NOMBA_CLIENT_SECRET', 'secret');
  vi.stubEnv('NOMBA_WEBHOOK_SECRET', 'hook');
  const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : null });
    const data = url.includes('/auth/token/issue')
      ? { access_token: 'token', expiresAt: new Date(Date.now() + 3_600_000).toISOString() }
      : url.includes('/checkout/order')
        ? { checkoutLink: 'https://checkout.nomba.com/x', orderReference: 'ORD-1' }
        : url.includes('/transfers/bank')
          ? { id: 'transfer-1', status: 'SUCCESS' }
          : { id: 'txn-1', status: 'SUCCESS', amount: 1000 };
    return new Response(JSON.stringify({ code: '00', description: 'ok', data }), { status: 200 });
  }));
  const { NombaAdapter } = await import('../src/adapters/nomba.js');
  return { nomba: new NombaAdapter(), calls };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Nomba sub-account routing', () => {
  it('authenticates and calls with the parent id, deposits checkouts into the sub-account', async () => {
    const { nomba, calls } = await adapterWith(SUB);
    await nomba.createCheckout({ orderReference: 'ORD-1', amountKobo: 100_000n, customerEmail: 'b@example.com', transactionId: 't-1' });
    const token = calls.find((c) => c.url.includes('/auth/token/issue'))!;
    const order = calls.find((c) => c.url.includes('/checkout/order'))!;
    expect(token.headers.get('accountId')).toBe(PARENT);
    expect(order.headers.get('accountId')).toBe(PARENT);
    expect((order.body as { order: { accountId?: string } }).order.accountId).toBe(SUB);
  });

  it('pays out from and looks up in the sub-account', async () => {
    const { nomba, calls } = await adapterWith(SUB);
    await nomba.transferToBank({
      amountKobo: 50_000n, accountNumber: '0123456789', accountName: 'Ada', bankCode: '058', merchantTxRef: 'ref-1', narration: 'Payout',
    });
    await nomba.verifyTransaction('ORD-1');
    expect(calls.some((c) => c.url.endsWith(`/v2/transfers/bank/${SUB}`))).toBe(true);
    expect(calls.some((c) => c.url.includes(`/v1/transactions/accounts/${SUB}/single?orderReference=ORD-1`))).toBe(true);
  });

  it('keeps the parent-account paths when no sub-account is set', async () => {
    const { nomba, calls } = await adapterWith(undefined);
    await nomba.createCheckout({ orderReference: 'ORD-1', amountKobo: 100_000n, customerEmail: 'b@example.com', transactionId: 't-1' });
    await nomba.verifyTransaction('ORD-1');
    const order = calls.find((c) => c.url.includes('/checkout/order'))!;
    expect((order.body as { order: Record<string, unknown> }).order).not.toHaveProperty('accountId');
    expect(calls.some((c) => c.url.includes('/v1/transactions/accounts/single?orderReference=ORD-1'))).toBe(true);
  });
});
