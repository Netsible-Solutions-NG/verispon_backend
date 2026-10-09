export type TransactionInitiatorRole = 'BUYER' | 'SELLER';

export interface TransactionPartySnapshot {
  id: string;
  name: string;
  reference: string;
  roles: readonly string[];
}

export function assignTransactionParties(
  initiator: TransactionPartySnapshot,
  counterparty: TransactionPartySnapshot,
  initiatorRole: TransactionInitiatorRole,
): { buyer: TransactionPartySnapshot; seller: TransactionPartySnapshot } {
  if (!initiator.roles.includes(initiatorRole)) {
    throw new Error('INITIATOR_ROLE_REQUIRED');
  }
  const counterpartyRole = initiatorRole === 'BUYER' ? 'SELLER' : 'BUYER';
  if (!counterparty.roles.includes(counterpartyRole) || initiator.id === counterparty.id) {
    throw new Error('COUNTERPARTY_NOT_FOUND');
  }
  return initiatorRole === 'BUYER'
    ? { buyer: initiator, seller: counterparty }
    : { buyer: counterparty, seller: initiator };
}
