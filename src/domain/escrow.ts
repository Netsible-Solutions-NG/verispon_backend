export const TRANSACTION_STATES = [
  'CREATED', 'AWAITING_BUYER_VERIFICATION', 'AWAITING_PAYMENT', 'FUNDED',
  'SELLER_PROCESSING', 'SHIPPED', 'DELIVERED', 'BUYER_INSPECTION', 'RELEASED',
  'COMPLETED', 'CANCELLED', 'DELIVERY_FAILED', 'RETURN_IN_PROGRESS', 'DISPUTED',
  'UNDER_REVIEW', 'REFUNDED', 'PARTIALLY_REFUNDED',
] as const;

export type TransactionState = typeof TRANSACTION_STATES[number];
export type ActorKind = 'buyer' | 'seller' | 'system' | 'admin';

export const ENGINE_ONLY_STATES = new Set<TransactionState>([
  'FUNDED', 'DELIVERED', 'COMPLETED', 'UNDER_REVIEW', 'REFUNDED', 'PARTIALLY_REFUNDED',
  'RETURN_IN_PROGRESS',
]);

export const TERMINAL_STATES = new Set<TransactionState>([
  'COMPLETED', 'CANCELLED', 'REFUNDED',
]);

export const FUNDS_HELD_STATES = new Set<TransactionState>([
  'FUNDED', 'SELLER_PROCESSING', 'SHIPPED', 'DELIVERED', 'BUYER_INSPECTION',
  'DELIVERY_FAILED', 'RETURN_IN_PROGRESS', 'DISPUTED', 'UNDER_REVIEW',
]);

const transitions: Record<TransactionState, readonly TransactionState[]> = {
  CREATED: ['AWAITING_BUYER_VERIFICATION', 'CANCELLED'],
  AWAITING_BUYER_VERIFICATION: ['AWAITING_PAYMENT', 'CANCELLED'],
  AWAITING_PAYMENT: ['FUNDED', 'CANCELLED'],
  // Cancellation stops being a cancellation once money has arrived and becomes
  // a refund, which is why it is offered here and nowhere further along. Past
  // FUNDED the seller is holding the goods, so a buyer who backs out is
  // disputing, not cancelling.
  // REFUNDED from FUNDED / SELLER_PROCESSING is the dispatch-deadline refund.
  // REFUNDED is engine-only, so neither party can take this path by request.
  FUNDED: ['SELLER_PROCESSING', 'DELIVERY_FAILED', 'DISPUTED', 'CANCELLED', 'REFUNDED'],
  SELLER_PROCESSING: ['SHIPPED', 'DELIVERY_FAILED', 'DISPUTED', 'REFUNDED'],
  SHIPPED: ['DELIVERED', 'DELIVERY_FAILED', 'DISPUTED'],
  DELIVERED: ['BUYER_INSPECTION', 'DELIVERY_FAILED', 'DISPUTED'],
  BUYER_INSPECTION: ['RELEASED', 'DISPUTED'],
  RELEASED: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
  DELIVERY_FAILED: ['SELLER_PROCESSING', 'RETURN_IN_PROGRESS', 'DISPUTED'],
  RETURN_IN_PROGRESS: ['DELIVERY_FAILED', 'DISPUTED', 'REFUNDED'],
  DISPUTED: ['UNDER_REVIEW'],
  UNDER_REVIEW: ['RELEASED', 'REFUNDED', 'PARTIALLY_REFUNDED'],
  REFUNDED: [],
  PARTIALLY_REFUNDED: ['RELEASED'],
};

/**
 * Customer guarantees, stated once so the engine, the worker and the copy agree.
 * - The buyer has RELEASE_WINDOW_HOURS after delivery is recorded; silence releases.
 * - Reminders go out this many hours before an automatic release.
 * - The seller picks a dispatch window in days; missing it refunds the buyer in full.
 */
export const RELEASE_WINDOW_HOURS = 48;
export const RELEASE_REMINDER_HOURS = [24, 6, 1] as const;
export const DISPATCH_DAYS_MIN = 1;
export const DISPATCH_DAYS_MAX = 7;
export const DISPATCH_DAYS_DEFAULT = 3;
/** Share of the dispatch window that has passed when each warning is sent. */
export const DISPATCH_WARNING_FRACTIONS = [0.5, 0.9] as const;

/** States in which the seller still owes a dispatch. */
export const AWAITING_DISPATCH_STATES = new Set<TransactionState>(['FUNDED', 'SELLER_PROCESSING']);

/**
 * Which release reminder is due, as a 1-based stage, given the hours left
 * before auto-release and the last stage already sent. Returns 0 when none is
 * due. Sends only the most urgent missed one, so a worker that was down does
 * not fire three reminders at once.
 */
export function dueReleaseReminderStage(hoursLeft: number, sentStage: number): number {
  let due = 0;
  RELEASE_REMINDER_HOURS.forEach((threshold, index) => {
    if (hoursLeft <= threshold) due = index + 1;
  });
  return due > sentStage ? due : 0;
}

/** Same idea for dispatch warnings, from the share of the window elapsed. */
export function dueDispatchWarningStage(elapsedFraction: number, sentStage: number): number {
  let due = 0;
  DISPATCH_WARNING_FRACTIONS.forEach((fraction, index) => {
    if (elapsedFraction >= fraction) due = index + 1;
  });
  return due > sentStage ? due : 0;
}

export class InvalidTransitionError extends Error {
  constructor(readonly from: TransactionState, readonly to: TransactionState) {
    super(`Cannot transition transaction from ${from} to ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export class EngineOnlyTransitionError extends Error {
  constructor(readonly to: TransactionState) {
    super(`Transition to ${to} is reserved for the transaction engine`);
    this.name = 'EngineOnlyTransitionError';
  }
}

export function canTransition(from: TransactionState, to: TransactionState): boolean {
  return transitions[from].includes(to);
}

export function assertTransition(from: TransactionState, to: TransactionState): void {
  if (!canTransition(from, to)) {
    throw new InvalidTransitionError(from, to);
  }
}

export function assertClientTransition(to: TransactionState): void {
  if (ENGINE_ONLY_STATES.has(to)) {
    throw new EngineOnlyTransitionError(to);
  }
}

export function allowedTransitions(from: TransactionState): readonly TransactionState[] {
  return transitions[from];
}