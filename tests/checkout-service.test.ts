import { describe, expect, it, vi } from 'vitest';
import { CheckoutService } from '../src/services/checkout-service.js';

describe('checkout service', () => {
  it('returns only privacy-limited delivery data and stamps the first open', async () => {
    const repository = {
      findByToken: vi.fn(async () => ({
        id: 'transaction-id',
        reference: 'VSP-123456',
        title: 'Test item',
        description: null,
        state: 'CREATED',
        amount_kobo: '10000',
        buyer_fee_kobo: '200',
        buyer_total_kobo: '10200',
        checkout_expires_at: new Date('2026-10-09T12:00:00.000Z'),
        checkout_opened_at: null,
        delivery_method: 'SELLER_RIDER',
        delivery_window: 'Tomorrow morning',
      })),
      stampOpened: vi.fn(async () => undefined),
    };
    const checkout = new CheckoutService(repository);

    const result = await checkout.view('a'.repeat(32), new Date('2026-10-08T12:00:00.000Z'));

    expect(result).toMatchObject({
      reference: 'VSP-123456',
      availability: 'open',
      delivery: { method: 'SELLER_RIDER', delivery_window: 'Tomorrow morning' },
    });
    expect(result).not.toHaveProperty('buyer');
    expect(result).not.toHaveProperty('seller');
    expect(result?.delivery).not.toHaveProperty('pickup_address');
    expect(result?.delivery).not.toHaveProperty('destination_address');
    expect(repository.stampOpened).toHaveBeenCalledWith('transaction-id');
  });

  it('does not look up a malformed checkout token', async () => {
    const repository = {
      findByToken: vi.fn(),
      stampOpened: vi.fn(),
    };
    const checkout = new CheckoutService(repository);

    await expect(checkout.view('not-a-token')).resolves.toBeNull();
    expect(repository.findByToken).not.toHaveBeenCalled();
  });
});
