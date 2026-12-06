import { allowedTransitions, ENGINE_ONLY_STATES, type TransactionState } from './escrow.js';

/**
 * What one party can do next on one deal: the single list behind the WhatsApp
 * deal card and the web deal page.
 *
 * Both channels used to decide their buttons separately, so they drifted: the
 * web offered nothing to pay with when it filtered its own list against the
 * transition-only `actions`, and the bot showed "Report a problem" by a rule of
 * its own. Offering is decided here; whether a request is *allowed* is still
 * decided by the escrow engine when it arrives.
 */
export type NextStepId =
  | 'PAY'
  | 'SHARE_PAYMENT_LINK'
  | 'SEND_TERMS'
  | 'VERIFY_TERMS'
  | 'START_PROCESSING'
  | 'MARK_DISPATCHED'
  | 'RECORD_DELIVERY'
  | 'START_INSPECTION'
  | 'CONFIRM_RECEIPT'
  | 'RAISE_DISPUTE'
  | 'RESPOND_TO_DISPUTE'
  | 'UPLOAD_EVIDENCE'
  | 'ASSIGN_RIDER'
  | 'TRACK_DELIVERY';

export const NEXT_STEP_IDS: ReadonlySet<NextStepId> = new Set<NextStepId>([
  'PAY', 'SHARE_PAYMENT_LINK', 'SEND_TERMS', 'VERIFY_TERMS', 'START_PROCESSING', 'MARK_DISPATCHED',
  'RECORD_DELIVERY', 'START_INSPECTION', 'CONFIRM_RECEIPT', 'RAISE_DISPUTE', 'RESPOND_TO_DISPUTE',
  'UPLOAD_EVIDENCE', 'ASSIGN_RIDER', 'TRACK_DELIVERY',
]);

export interface NextStep {
  id: NextStepId;
  /** The state this requests; absent for steps that open a link or a screen. */
  to?: TransactionState;
}

export interface NextStepInput {
  state: TransactionState;
  role: 'buyer' | 'seller';
  hasDispute: boolean;
  hasCheckout: boolean;
}

const PAYABLE = new Set<TransactionState>(['CREATED', 'AWAITING_BUYER_VERIFICATION', 'AWAITING_PAYMENT']);
const DISPUTE_OPEN = new Set<TransactionState>(['DISPUTED', 'UNDER_REVIEW']);
const SELLER_EVIDENCE = new Set<TransactionState>([
  'AWAITING_PAYMENT', 'FUNDED', 'SELLER_PROCESSING', 'SHIPPED', 'BUYER_INSPECTION',
]);

const BUYER_TRANSITIONS: Partial<Record<TransactionState, NextStepId>> = {
  AWAITING_PAYMENT: 'VERIFY_TERMS',
  BUYER_INSPECTION: 'START_INSPECTION',
  RELEASED: 'CONFIRM_RECEIPT',
};
const SELLER_TRANSITIONS: Partial<Record<TransactionState, NextStepId>> = {
  AWAITING_BUYER_VERIFICATION: 'SEND_TERMS',
  SELLER_PROCESSING: 'START_PROCESSING',
  SHIPPED: 'MARK_DISPATCHED',
};

export function nextSteps({ state, role, hasDispute, hasCheckout }: NextStepInput): NextStep[] {
  const steps: NextStep[] = [];
  const disputeOpen = hasDispute || DISPUTE_OPEN.has(state);

  if (hasCheckout && PAYABLE.has(state)) {
    steps.push({ id: role === 'buyer' ? 'PAY' : 'SHARE_PAYMENT_LINK' });
  }

  if (!disputeOpen) {
    const byTarget = role === 'buyer' ? BUYER_TRANSITIONS : SELLER_TRANSITIONS;
    for (const to of allowedTransitions(state)) {
      if (ENGINE_ONLY_STATES.has(to)) continue;
      const id = byTarget[to];
      if (id) steps.push({ id, to });
    }
    // DELIVERED is engine-only as a general rule, but recording the drop-off
    // from SHIPPED is open to either party, as it always has been.
    if (state === 'SHIPPED') steps.push({ id: 'RECORD_DELIVERY', to: 'DELIVERED' });
    if (role === 'buyer' && allowedTransitions(state).includes('DISPUTED')) {
      steps.push({ id: 'RAISE_DISPUTE', to: 'DISPUTED' });
    }
  } else {
    steps.push({ id: 'RESPOND_TO_DISPUTE' });
  }

  if (role === 'seller' && state === 'FUNDED') steps.push({ id: 'ASSIGN_RIDER' });
  if (role === 'buyer' && state === 'SHIPPED') steps.push({ id: 'TRACK_DELIVERY' });
  if (role === 'seller' && !disputeOpen && SELLER_EVIDENCE.has(state)) steps.push({ id: 'UPLOAD_EVIDENCE' });

  return steps;
}
