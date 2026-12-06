import { describe, expect, it } from 'vitest';
import { nextSteps } from '../src/domain/next-steps.js';

const ids = (input: Parameters<typeof nextSteps>[0]) => nextSteps(input).map((step) => step.id);

describe('nextSteps: one list for the WhatsApp card and the web page', () => {
  it('offers the buyer Pay and the seller the payment link while unpaid', () => {
    expect(ids({ state: 'AWAITING_PAYMENT', role: 'buyer', hasDispute: false, hasCheckout: true })).toContain('PAY');
    expect(ids({ state: 'AWAITING_PAYMENT', role: 'seller', hasDispute: false, hasCheckout: true })).toEqual(
      expect.arrayContaining(['SHARE_PAYMENT_LINK', 'UPLOAD_EVIDENCE']),
    );
  });

  it('offers no payment step without a checkout link', () => {
    expect(ids({ state: 'AWAITING_PAYMENT', role: 'buyer', hasDispute: false, hasCheckout: false })).not.toContain('PAY');
  });

  it('lets the seller start processing once funded', () => {
    expect(ids({ state: 'FUNDED', role: 'seller', hasDispute: false, hasCheckout: true })).toEqual(
      expect.arrayContaining(['START_PROCESSING', 'ASSIGN_RIDER', 'UPLOAD_EVIDENCE']),
    );
  });

  it('lets either party record delivery from SHIPPED', () => {
    expect(ids({ state: 'SHIPPED', role: 'seller', hasDispute: false, hasCheckout: true })).toContain('RECORD_DELIVERY');
    expect(ids({ state: 'SHIPPED', role: 'buyer', hasDispute: false, hasCheckout: true })).toEqual(
      expect.arrayContaining(['RECORD_DELIVERY', 'TRACK_DELIVERY', 'RAISE_DISPUTE']),
    );
  });

  it('gives the buyer confirm and dispute during inspection', () => {
    expect(ids({ state: 'BUYER_INSPECTION', role: 'buyer', hasDispute: false, hasCheckout: true })).toEqual(
      ['CONFIRM_RECEIPT', 'RAISE_DISPUTE'],
    );
  });

  it('offers only a response once a dispute is open', () => {
    expect(ids({ state: 'DISPUTED', role: 'seller', hasDispute: true, hasCheckout: true })).toEqual(['RESPOND_TO_DISPUTE']);
    expect(ids({ state: 'BUYER_INSPECTION', role: 'buyer', hasDispute: true, hasCheckout: true })).toEqual(['RESPOND_TO_DISPUTE']);
  });

  it('offers nothing on a finished deal', () => {
    expect(ids({ state: 'COMPLETED', role: 'buyer', hasDispute: false, hasCheckout: true })).toEqual([]);
  });

  it('never offers the seller a dispute or the buyer a dispatch', () => {
    for (const state of ['FUNDED', 'SELLER_PROCESSING', 'SHIPPED', 'DELIVERED', 'BUYER_INSPECTION'] as const) {
      expect(ids({ state, role: 'seller', hasDispute: false, hasCheckout: true })).not.toContain('RAISE_DISPUTE');
      expect(ids({ state, role: 'buyer', hasDispute: false, hasCheckout: true })).not.toContain('MARK_DISPATCHED');
    }
  });
});
