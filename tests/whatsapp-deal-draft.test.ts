import { describe, expect, it, vi } from 'vitest';
import {
  advanceDraft,
  DRAFT_BUTTON,
  parseAmountToKobo,
  parseCounterparty,
  startDraft,
  type DealDraft,
  type DraftOutcome,
} from '../src/domain/whatsapp-deal-draft.js';
import { buttons, list, parseStoredInteractive, toCloudInteractive } from '../src/domain/whatsapp-interactive.js';
import { parseInteractiveCommand, parseWhatsAppIntent, WhatsAppCommandService } from '../src/services/whatsapp-command-service.js';
import type { Account } from '../src/repositories/account-repository.js';
import type { WhatsAppDraftStore } from '../src/repositories/whatsapp-draft-repository.js';

const SELLER_ONLY = ['SELLER'];
const BOTH = ['BUYER', 'SELLER'];
const found = { reference: 'VSP-654321', name: 'Ada Buyer' };
const deps = { findCounterparty: vi.fn().mockResolvedValue(found) };

function promptOf(outcome: DraftOutcome) {
  if (outcome.kind !== 'prompt') throw new Error(`expected a prompt, got ${outcome.kind}`);
  return outcome;
}

describe('parsing answers', () => {
  it.each([
    ['450000', 45_000_000],
    ['₦450,000', 45_000_000],
    ['450k', 45_000_000],
    ['1.2m', 120_000_000],
    ['1500.50', 150_050],
    ['450 naira', 45_000],
  ])('reads %s as kobo', (input, kobo) => {
    expect(parseAmountToKobo(input)).toBe(kobo);
  });

  it.each(['', 'abc', '-5', '1.234', '0', 'four hundred'])('rejects %s', (input) => {
    expect(parseAmountToKobo(input)).toBeNull();
  });

  it('reads references and normalises Nigerian numbers to 234...', () => {
    expect(parseCounterparty('vsp-654321')).toEqual({ reference: 'VSP-654321' });
    expect(parseCounterparty('0801 234 5678')).toEqual({ phone: '2348012345678' });
    expect(parseCounterparty('+234 801 234 5678')).toEqual({ phone: '2348012345678' });
    expect(parseCounterparty('call me')).toBeNull();
    expect(parseCounterparty('12345')).toBeNull();
  });
});

describe('deal draft flow', () => {
  it('skips the role question for a seller-only account', () => {
    expect(promptOf(startDraft(SELLER_ONLY)).draft).toEqual({ step: 'title', data: { role: 'SELLER' } });
  });

  it('asks selling or buying when the account can do both', () => {
    const outcome = promptOf(startDraft(BOTH));
    expect(outcome.draft.step).toBe('role');
    expect(outcome.interactive).toMatchObject({ type: 'buttons' });
  });

  it('walks a seller from item to a create request', async () => {
    let draft: DealDraft = promptOf(startDraft(SELLER_ONLY)).draft;
    draft = promptOf(await advanceDraft(draft, { text: 'iPhone 13 Pro, 256GB' }, SELLER_ONLY, deps)).draft;
    expect(draft.step).toBe('amount');
    draft = promptOf(await advanceDraft(draft, { text: '450k' }, SELLER_ONLY, deps)).draft;
    expect(draft.step).toBe('counterparty');
    const dispatch = promptOf(await advanceDraft(draft, { text: '08012345678' }, SELLER_ONLY, deps));
    expect(deps.findCounterparty).toHaveBeenCalledWith({ phone: '2348012345678' }, 'BUYER');
    expect(dispatch.interactive).toMatchObject({ type: 'list' });
    const confirm = promptOf(await advanceDraft(dispatch.draft, { buttonId: 'DRAFT:DAYS:2' }, SELLER_ONLY, deps));
    expect(confirm.text).toContain('Ada Buyer (VSP-654321)');
    expect(confirm.text).toContain('₦450,000');
    expect(confirm.text).toContain('You receive');
    const done = await advanceDraft(confirm.draft, { buttonId: DRAFT_BUTTON.create }, SELLER_ONLY, deps);
    expect(done).toEqual({
      kind: 'create',
      request: { role: 'SELLER', title: 'iPhone 13 Pro, 256GB', amountKobo: 45_000_000, counterpartyReference: 'VSP-654321', dispatchDays: 2 },
    });
  });

  it('keeps the step and explains when an answer is wrong', async () => {
    const draft: DealDraft = { step: 'amount', data: { role: 'SELLER', title: 'Shoes' } };
    const outcome = promptOf(await advanceDraft(draft, { text: 'a lot' }, SELLER_ONLY, deps));
    expect(outcome.draft).toEqual(draft);
    expect(outcome.text).toMatch(/number/);
  });

  it('says so when the other person has no verified account', async () => {
    const draft: DealDraft = { step: 'counterparty', data: { role: 'SELLER', title: 'Shoes', amountKobo: 1_000_000 } };
    const missing = { findCounterparty: vi.fn().mockResolvedValue(null) };
    const outcome = promptOf(await advanceDraft(draft, { text: 'VSP-000001' }, SELLER_ONLY, missing));
    expect(outcome.draft.step).toBe('counterparty');
    expect(outcome.text).toMatch(/could not find a verified Verispon buyer/);
  });

  it('refuses a role the account does not have', async () => {
    const outcome = promptOf(await advanceDraft({ step: 'role', data: {} }, { buttonId: DRAFT_BUTTON.sell }, ['BUYER'], deps));
    expect(outcome.draft.step).toBe('role');
    expect(outcome.text).toMatch(/not set up to sell/);
  });

  it('cancels from any step by button or by typing cancel', async () => {
    const draft: DealDraft = { step: 'title', data: { role: 'SELLER' } };
    expect(await advanceDraft(draft, { buttonId: DRAFT_BUTTON.cancel }, SELLER_ONLY, deps)).toEqual({ kind: 'cancelled' });
    expect(await advanceDraft(draft, { text: 'Cancel' }, SELLER_ONLY, deps)).toEqual({ kind: 'cancelled' });
  });

  it('does not create on anything but an explicit confirm', async () => {
    const data = { role: 'SELLER' as const, title: 'Shoes', amountKobo: 1_000_000, counterpartyReference: 'VSP-654321', counterpartyName: 'Ada', dispatchDays: 3 };
    const outcome = await advanceDraft({ step: 'confirm', data }, { text: 'ok maybe' }, SELLER_ONLY, deps);
    expect(outcome.kind).toBe('prompt');
  });
});

describe('interactive messages', () => {
  it('clips titles to the Cloud API limits', () => {
    const built = buttons({ id: 'A', title: 'A very long button title indeed' });
    expect(built).toEqual({ type: 'buttons', buttons: [{ id: 'A', title: 'A very long button …' }] });
  });

  it('rejects more than 3 buttons and more than 10 list rows', () => {
    expect(() => buttons(
      { id: '1', title: '1' }, { id: '2', title: '2' }, { id: '3', title: '3' }, { id: '4', title: '4' },
    )).toThrow();
    const rows = Array.from({ length: 11 }, (_, i) => ({ id: `R${i}`, title: `Row ${i}` }));
    expect(() => list('Pick', [{ rows }])).toThrow();
  });

  it('builds the Cloud API shape and survives a round trip through the outbox', () => {
    const built = buttons({ id: 'NEW', title: 'New deal' });
    expect(toCloudInteractive('Hi', built)).toEqual({
      type: 'button',
      body: { text: 'Hi' },
      action: { buttons: [{ type: 'reply', reply: { id: 'NEW', title: 'New deal' } }] },
    });
    expect(parseStoredInteractive(JSON.parse(JSON.stringify(built)))).toEqual(built);
    expect(parseStoredInteractive({ type: 'buttons', buttons: [] })).toBeNull();
    expect(parseStoredInteractive('junk')).toBeNull();
  });
});

describe('menu and button ids', () => {
  it('opens the menu on a greeting and starts a deal on NEW', () => {
    expect(parseWhatsAppIntent('Hello')).toEqual({ type: 'menu' });
    expect(parseWhatsAppIntent('hi!')).toEqual({ type: 'menu' });
    expect(parseWhatsAppIntent('new deal')).toEqual({ type: 'new' });
  });

  it('reads deal buttons and ignores forged ids', () => {
    expect(parseInteractiveCommand('DEAL:VSP-123456')).toEqual({ type: 'deal', reference: 'VSP-123456' });
    expect(parseInteractiveCommand('LINK:VSP-123456')).toEqual({ type: 'link', reference: 'VSP-123456' });
    expect(parseInteractiveCommand('CONFIRM:VSP-123456')).toEqual({ type: 'confirm', reference: 'VSP-123456' });
    expect(parseInteractiveCommand('RELEASE:VSP-123456')).toBeNull();
    expect(parseInteractiveCommand('DEAL:VSP-1; drop table')).toBeNull();
  });
});

describe('WhatsAppCommandService deal drafts', () => {
  const seller: Account = {
    id: 'seller-1', reference: 'VSP-111111', name: 'Tunde Seller', email: 's@example.com', phone: '2348000000001',
    passcodeHash: 'hash', roles: ['SELLER'], capabilities: [], emailVerifiedAt: null, phoneVerifiedAt: new Date(),
    frozenAt: null, whatsappConsentAt: new Date(), whatsappOptedOutAt: null,
  };

  function setup(stored: DealDraft | null) {
    let current = stored;
    const drafts: WhatsAppDraftStore = {
      get: vi.fn(async () => current),
      save: vi.fn(async (_id, draft) => { current = draft; }),
      clear: vi.fn(async () => { current = null; }),
      findCounterparty: vi.fn().mockResolvedValue(found),
    };
    const transactions = {
      list: vi.fn().mockResolvedValue({ transactions: [], total: 0 }),
      detail: vi.fn(),
      findIdByReferenceForParty: vi.fn(),
      create: vi.fn().mockResolvedValue({ reference: 'VSP-777777', checkout: { token: 'a'.repeat(32) } }),
    };
    const enqueue = vi.fn();
    const service = new WhatsAppCommandService(
      { accountByPhone: vi.fn().mockResolvedValue(seller), setWhatsAppPreference: vi.fn() },
      transactions as never,
      { transition: vi.fn(), openDispute: vi.fn() },
      enqueue,
      drafts,
    );
    return { service, drafts, transactions, enqueue, current: () => current };
  }

  it('starts a draft on NEW and asks for the item with a cancel button', async () => {
    const { service, enqueue, current } = setup(null);
    await service.handle({ id: 'wamid.1', from: seller.phone!, type: 'interactive', interactiveId: 'NEW' });
    expect(current()).toEqual({ step: 'title', data: { role: 'SELLER' } });
    expect(enqueue.mock.calls[0]?.[1]).toMatch(/What is the item/);
    expect(enqueue.mock.calls[0]?.[5]).toMatchObject({ type: 'buttons' });
  });

  it('sends free text to the open draft', async () => {
    const { service, current } = setup({ step: 'title', data: { role: 'SELLER' } });
    await service.handle({ id: 'wamid.2', from: seller.phone!, type: 'text', text: 'Black leather shoes, size 43' });
    expect(current()?.step).toBe('amount');
  });

  it('still answers explicit commands while a draft is open', async () => {
    const { service, current, enqueue } = setup({ step: 'title', data: { role: 'SELLER' } });
    await service.handle({ id: 'wamid.3', from: seller.phone!, type: 'text', text: 'menu' });
    expect(current()?.step).toBe('title');
    expect(enqueue.mock.calls[0]?.[1]).toMatch(/welcome to Verispon/);
  });

  it('creates through the repository with the message id as idempotency key, then clears the draft', async () => {
    const { service, transactions, enqueue, current } = setup({
      step: 'confirm',
      data: { role: 'SELLER', title: 'Shoes', amountKobo: 2_000_000, counterpartyReference: 'VSP-654321', counterpartyName: 'Ada', dispatchDays: 2 },
    });
    await service.handle({ id: 'wamid.create', from: seller.phone!, type: 'interactive', interactiveId: DRAFT_BUTTON.create });
    expect(transactions.create).toHaveBeenCalledWith(
      seller.id,
      { title: 'Shoes', amountKobo: 2_000_000, initiatorRole: 'SELLER', counterpartyReference: 'VSP-654321', dispatchDays: 2 },
      expect.objectContaining({ key: 'wamid.create', endpoint: 'whatsapp.create' }),
    );
    expect(current()).toBeNull();
    expect(enqueue.mock.calls[0]?.[1]).toContain(`/checkout/${'a'.repeat(32)}`);
    expect(enqueue.mock.calls[0]?.[1]).toMatch(/Do not send the item/);
  });

  it('reports a refused create in plain words and clears the draft', async () => {
    const { service, transactions, enqueue, current } = setup({
      step: 'confirm',
      data: { role: 'SELLER', title: 'Shoes', amountKobo: 2_000_000, counterpartyReference: 'VSP-654321', counterpartyName: 'Ada' },
    });
    transactions.create.mockRejectedValueOnce(new Error('INITIATOR_NOT_VERIFIED'));
    await service.handle({ id: 'wamid.x', from: seller.phone!, type: 'text', text: 'create' });
    expect(enqueue.mock.calls[0]?.[1]).toMatch(/Verify your email or phone/);
    expect(current()).toBeNull();
  });

  it('tells the user when a draft button arrives after the draft expired', async () => {
    const { service, enqueue } = setup(null);
    await service.handle({ id: 'wamid.4', from: seller.phone!, type: 'interactive', interactiveId: DRAFT_BUTTON.create });
    expect(enqueue.mock.calls[0]?.[1]).toMatch(/expired/);
  });
});
