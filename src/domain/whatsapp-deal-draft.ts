import { calculateFees } from './money.js';
import { DISPATCH_DAYS_DEFAULT, DISPATCH_DAYS_MAX, DISPATCH_DAYS_MIN } from './escrow.js';
import { buttons, list, type WhatsAppInteractive } from './whatsapp-interactive.js';

/**
 * Creating a deal in WhatsApp, one question at a time.
 *
 * This only collects answers. The final step hands a create request to the
 * same repository path the website uses, which re-checks every rule (roles,
 * verification, counterparty, amount). Nothing here can move money.
 */

export type DraftStep = 'role' | 'title' | 'amount' | 'counterparty' | 'dispatch' | 'confirm';
export type DraftRole = 'SELLER' | 'BUYER';

export interface DealDraft {
  step: DraftStep;
  data: {
    role?: DraftRole;
    title?: string;
    amountKobo?: number;
    counterpartyReference?: string;
    counterpartyName?: string;
    dispatchDays?: number;
  };
}

export interface Counterparty { reference: string; name: string }

export interface DraftInput { text?: string; buttonId?: string }

export interface DraftDeps {
  /** Looks up a verified account with the given role by reference or phone; never the caller. */
  findCounterparty(identifier: { reference?: string; phone?: string }, role: DraftRole): Promise<Counterparty | null>;
}

export interface CreateRequest {
  role: DraftRole;
  title: string;
  amountKobo: number;
  counterpartyReference: string;
  dispatchDays: number;
}

export type DraftOutcome =
  | { kind: 'prompt'; draft: DealDraft; text: string; interactive?: WhatsAppInteractive }
  | { kind: 'cancelled' }
  | { kind: 'create'; request: CreateRequest };

export const DRAFT_BUTTON = {
  sell: 'DRAFT:ROLE:SELLER',
  buy: 'DRAFT:ROLE:BUYER',
  cancel: 'DRAFT:CANCEL',
  create: 'DRAFT:CREATE',
  restart: 'DRAFT:RESTART',
} as const;

const DAYS_PREFIX = 'DRAFT:DAYS:';
/** Largest single deal accepted in chat (₦50m). Bigger deals go through the website. */
const CHAT_MAX_KOBO = 5_000_000_000;
const CHAT_MIN_KOBO = 100_00;

const cancelButton = { id: DRAFT_BUTTON.cancel, title: 'Cancel' };

export function naira(kobo: number): string {
  const whole = Math.floor(kobo / 100);
  const fraction = kobo % 100;
  return `₦${whole.toLocaleString('en-NG')}${fraction ? `.${String(fraction).padStart(2, '0')}` : ''}`;
}

/** "450000", "₦450,000", "450k", "1.2m", "450000.50" → kobo. Null if unclear. */
export function parseAmountToKobo(input: string): number | null {
  const text = input.trim().toLowerCase().replace(/[₦,\s]|naira|ngn/g, '');
  const match = /^(\d+(?:\.\d{1,2})?)(k|m)?$/.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  const multiplier = match[2] === 'k' ? 1_000 : match[2] === 'm' ? 1_000_000 : 1;
  const kobo = Math.round(value * multiplier * 100);
  return Number.isSafeInteger(kobo) && kobo > 0 ? kobo : null;
}

/** A Verispon reference, or a Nigerian/international number normalised to digits (234…). */
export function parseCounterparty(input: string): { reference?: string; phone?: string } | null {
  const text = input.trim();
  const reference = /^VSP-\d{6}$/i.exec(text);
  if (reference) return { reference: text.toUpperCase() };
  const digits = text.replace(/[\s()+-]/g, '');
  if (!/^\d+$/.test(digits)) return null;
  if (/^0\d{10}$/.test(digits)) return { phone: `234${digits.slice(1)}` };
  if (/^234\d{10}$/.test(digits)) return { phone: digits };
  if (/^\d{11,15}$/.test(digits)) return { phone: digits };
  return null;
}

function other(role: DraftRole): DraftRole {
  return role === 'SELLER' ? 'BUYER' : 'SELLER';
}

function prompt(draft: DealDraft, text: string, interactive?: WhatsAppInteractive): DraftOutcome {
  return { kind: 'prompt', draft, text, ...(interactive ? { interactive } : {}) };
}

export function askRole(): DraftOutcome {
  return prompt(
    { step: 'role', data: {} },
    'New deal. Are you selling or buying?',
    buttons({ id: DRAFT_BUTTON.sell, title: "I'm selling" }, { id: DRAFT_BUTTON.buy, title: "I'm buying" }, cancelButton),
  );
}

function askTitle(data: DealDraft['data']): DraftOutcome {
  return prompt(
    { step: 'title', data },
    'What is the item? Describe it the way you agreed it, for example:\n"iPhone 13 Pro, 256GB, UK used, no scratches"',
    buttons(cancelButton),
  );
}

function askAmount(data: DealDraft['data']): DraftOutcome {
  return prompt(
    { step: 'amount', data },
    'What is the agreed price in naira? For example 450000 or 450k.',
    buttons(cancelButton),
  );
}

function askCounterparty(data: DealDraft['data']): DraftOutcome {
  const who = data.role === 'SELLER' ? 'buyer' : 'seller';
  return prompt(
    { step: 'counterparty', data },
    `Who is the ${who}? Send their Verispon reference (like VSP-123456) or their WhatsApp number.\nThey need a verified Verispon account.`,
    buttons(cancelButton),
  );
}

function askDispatch(data: DealDraft['data']): DraftOutcome {
  const rows = [];
  for (let days = DISPATCH_DAYS_MIN; days <= DISPATCH_DAYS_MAX; days += 1) {
    rows.push({
      id: `${DAYS_PREFIX}${days}`,
      title: `${days} day${days === 1 ? '' : 's'}`,
      ...(days === DISPATCH_DAYS_DEFAULT ? { description: 'Most sellers pick this' } : {}),
    });
  }
  return prompt(
    { step: 'dispatch', data },
    'How many days after payment do you need to send the item? If you miss it, the buyer is refunded in full.',
    list('Choose days', [{ title: 'Dispatch within', rows }]),
  );
}

export function confirmText(data: DealDraft['data']): string {
  const fees = calculateFees(BigInt(data.amountKobo ?? 0));
  const role = data.role ?? 'SELLER';
  const yourSide = role === 'SELLER'
    ? `You receive ${naira(Number(fees.sellerNetKobo))} after the ${naira(Number(fees.sellerFeeKobo))} fee.`
    : `You pay ${naira(Number(fees.buyerTotalKobo))}, including the ${naira(Number(fees.buyerFeeKobo))} fee.`;
  return [
    'Check the deal:',
    `Item: ${data.title}`,
    `Price: ${naira(data.amountKobo ?? 0)}`,
    `${role === 'SELLER' ? 'Buyer' : 'Seller'}: ${data.counterpartyName} (${data.counterpartyReference})`,
    `Dispatch within: ${data.dispatchDays ?? DISPATCH_DAYS_DEFAULT} day(s) of payment`,
    yourSide,
    'These terms are locked when the buyer pays.',
  ].join('\n');
}

function askConfirm(data: DealDraft['data']): DraftOutcome {
  return prompt(
    { step: 'confirm', data },
    confirmText(data),
    buttons({ id: DRAFT_BUTTON.create, title: 'Create deal' }, { id: DRAFT_BUTTON.restart, title: 'Start again' }, cancelButton),
  );
}

/**
 * Starts a draft. An account with one role skips the selling/buying question.
 */
export function startDraft(roles: readonly string[]): DraftOutcome {
  const canSell = roles.includes('SELLER');
  const canBuy = roles.includes('BUYER');
  if (canSell && !canBuy) return askTitle({ role: 'SELLER' });
  if (canBuy && !canSell) return askTitle({ role: 'BUYER' });
  return askRole();
}

export async function advanceDraft(
  draft: DealDraft,
  input: DraftInput,
  roles: readonly string[],
  deps: DraftDeps,
): Promise<DraftOutcome> {
  const text = input.text?.trim() ?? '';
  const button = input.buttonId ?? '';
  if (button === DRAFT_BUTTON.cancel || /^(cancel|stop deal|exit)$/i.test(text)) return { kind: 'cancelled' };
  if (button === DRAFT_BUTTON.restart) return startDraft(roles);
  const data = { ...draft.data };

  switch (draft.step) {
    case 'role': {
      const role: DraftRole | null = button === DRAFT_BUTTON.sell || /^sell/i.test(text) ? 'SELLER'
        : button === DRAFT_BUTTON.buy || /^buy/i.test(text) ? 'BUYER' : null;
      if (!role) return askRole();
      if (!roles.includes(role)) {
        return prompt(draft, `Your account is not set up to ${role === 'SELLER' ? 'sell' : 'buy'}. Choose the other option or update your account on the website.`,
          buttons({ id: DRAFT_BUTTON.sell, title: "I'm selling" }, { id: DRAFT_BUTTON.buy, title: "I'm buying" }, cancelButton));
      }
      return askTitle({ ...data, role });
    }
    case 'title': {
      if (button || text.length < 3 || text.length > 140) {
        return prompt(draft, 'Describe the item in 3 to 140 characters.', buttons(cancelButton));
      }
      return askAmount({ ...data, title: text.replace(/\s+/g, ' ') });
    }
    case 'amount': {
      const kobo = parseAmountToKobo(text);
      if (kobo === null) return prompt(draft, 'Send the price as a number, for example 450000 or 450k.', buttons(cancelButton));
      if (kobo < CHAT_MIN_KOBO) return prompt(draft, `The smallest deal is ${naira(CHAT_MIN_KOBO)}.`, buttons(cancelButton));
      if (kobo > CHAT_MAX_KOBO) {
        return prompt(draft, `Deals above ${naira(CHAT_MAX_KOBO)} must be created on the website.`, buttons(cancelButton));
      }
      return askCounterparty({ ...data, amountKobo: kobo });
    }
    case 'counterparty': {
      const identifier = parseCounterparty(text);
      const role = data.role ?? 'SELLER';
      if (!identifier) {
        return prompt(draft, 'Send a Verispon reference like VSP-123456, or a WhatsApp number like 08012345678.', buttons(cancelButton));
      }
      const found = await deps.findCounterparty(identifier, other(role));
      if (!found) {
        const who = role === 'SELLER' ? 'buyer' : 'seller';
        return prompt(
          draft,
          `I could not find a verified Verispon ${who} with that ${identifier.reference ? 'reference' : 'number'}. Ask them to sign up at verispon.app, then send it again.`,
          buttons(cancelButton),
        );
      }
      const next = { ...data, counterpartyReference: found.reference, counterpartyName: found.name };
      return role === 'SELLER' ? askDispatch(next) : askConfirm({ ...next, dispatchDays: DISPATCH_DAYS_DEFAULT });
    }
    case 'dispatch': {
      const fromButton = button.startsWith(DAYS_PREFIX) ? Number(button.slice(DAYS_PREFIX.length)) : Number.NaN;
      const fromText = /^\d$/.test(text) ? Number(text) : Number.NaN;
      const days = Number.isInteger(fromButton) ? fromButton : fromText;
      if (!Number.isInteger(days) || days < DISPATCH_DAYS_MIN || days > DISPATCH_DAYS_MAX) return askDispatch(data);
      return askConfirm({ ...data, dispatchDays: days });
    }
    case 'confirm': {
      if (button !== DRAFT_BUTTON.create && !/^(create|yes|confirm)$/i.test(text)) return askConfirm(data);
      if (!data.role || !data.title || !data.amountKobo || !data.counterpartyReference) return startDraft(roles);
      return {
        kind: 'create',
        request: {
          role: data.role,
          title: data.title,
          amountKobo: data.amountKobo,
          counterpartyReference: data.counterpartyReference,
          dispatchDays: data.dispatchDays ?? DISPATCH_DAYS_DEFAULT,
        },
      };
    }
  }
}
