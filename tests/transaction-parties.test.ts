import { describe, expect, it } from 'vitest';
import { assignTransactionParties } from '../src/domain/transaction-parties.js';

describe('transaction party assignment', () => {
  const buyer = { id: 'buyer-1', name: 'Buyer', reference: 'VSP-123456', roles: ['BUYER'] };
  const seller = { id: 'seller-1', name: 'Seller', reference: 'VSP-654321', roles: ['SELLER'] };

  it('assigns parties for a buyer-initiated transaction', () => {
    expect(assignTransactionParties(buyer, seller, 'BUYER')).toEqual({ buyer, seller });
  });

  it('assigns parties for a seller-initiated transaction', () => {
    expect(assignTransactionParties(seller, buyer, 'SELLER')).toEqual({ buyer, seller });
  });

  it('requires the initiator to hold the explicitly selected role', () => {
    expect(() => assignTransactionParties(buyer, seller, 'SELLER')).toThrow('INITIATOR_ROLE_REQUIRED');
  });

  it('requires the counterparty to hold the opposite role', () => {
    expect(() => assignTransactionParties(buyer, { ...buyer, id: 'other' }, 'BUYER'))
      .toThrow('COUNTERPARTY_NOT_FOUND');
  });

  it('does not allow an account to be both parties to one transaction', () => {
    const dualRole = { ...buyer, roles: ['BUYER', 'SELLER'] };
    expect(() => assignTransactionParties(dualRole, dualRole, 'BUYER'))
      .toThrow('COUNTERPARTY_NOT_FOUND');
  });

  it('uses the explicit role when an account has both roles', () => {
    const dualRole = { ...buyer, roles: ['BUYER', 'SELLER'] };
    const otherBuyer = { ...buyer, id: 'buyer-2' };
    expect(assignTransactionParties(dualRole, otherBuyer, 'SELLER')).toEqual({
      buyer: otherBuyer,
      seller: dualRole,
    });
  });
});
