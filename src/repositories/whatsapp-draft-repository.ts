import type { Pool } from 'pg';
import type { Counterparty, DealDraft, DraftRole, DraftStep } from '../domain/whatsapp-deal-draft.js';

export interface DisputeDraft { reference: string; reason: string | null }

export interface WhatsAppDraftStore {
  getDispute?(accountId: string): Promise<DisputeDraft | null>;
  saveDispute?(accountId: string, draft: DisputeDraft): Promise<void>;
  clearDispute?(accountId: string): Promise<void>;
  get(accountId: string): Promise<DealDraft | null>;
  save(accountId: string, draft: DealDraft): Promise<void>;
  clear(accountId: string): Promise<void>;
  findCounterparty(
    callerAccountId: string,
    identifier: { reference?: string; phone?: string },
    role: DraftRole,
  ): Promise<Counterparty | null>;
}

/** Drafts idle for longer than this are treated as abandoned. */
export const DRAFT_TTL_MINUTES = 30;

export class PostgresWhatsAppDraftStore implements WhatsAppDraftStore {
  constructor(private readonly pool: Pool) {}

  async get(accountId: string): Promise<DealDraft | null> {
    const result = await this.pool.query<{ step: DraftStep; data: DealDraft['data'] }>(
      `select step, data from whatsapp_deal_drafts
       where account_id = $1 and updated_at > now() - ($2 * interval '1 minute')`,
      [accountId, DRAFT_TTL_MINUTES],
    );
    const row = result.rows[0];
    return row ? { step: row.step, data: row.data ?? {} } : null;
  }

  async save(accountId: string, draft: DealDraft): Promise<void> {
    await this.pool.query(
      `insert into whatsapp_deal_drafts (account_id, step, data, updated_at) values ($1, $2, $3, now())
       on conflict (account_id) do update set step = excluded.step, data = excluded.data, updated_at = now()`,
      [accountId, draft.step, JSON.stringify(draft.data)],
    );
  }

  async clear(accountId: string): Promise<void> {
    await this.pool.query('delete from whatsapp_deal_drafts where account_id = $1', [accountId]);
  }

  /** Same eligibility as transaction creation: verified, not frozen, has the role, not the caller. */
  async findCounterparty(
    callerAccountId: string,
    identifier: { reference?: string; phone?: string },
    role: DraftRole,
  ): Promise<Counterparty | null> {
    if (!identifier.reference && !identifier.phone) return null;
    const result = await this.pool.query<Counterparty>(
      `select reference, name from accounts
       where ${identifier.reference ? 'reference = $1' : 'phone = $1'}
         and id <> $2 and deleted_at is null and frozen_at is null
         and $3::account_role = any(roles)
         and (email_verified_at is not null or phone_verified_at is not null)
       limit 1`,
      [identifier.reference ?? identifier.phone, callerAccountId, role],
    );
    return result.rows[0] ?? null;
  }

  async getDispute(accountId: string): Promise<DisputeDraft | null> {
    const result = await this.pool.query<{ transaction_reference: string; reason: string | null }>(
      `select transaction_reference, reason from whatsapp_dispute_drafts
       where account_id = $1 and updated_at > now() - ($2 * interval '1 minute')`,
      [accountId, DRAFT_TTL_MINUTES],
    );
    const row = result.rows[0];
    return row ? { reference: row.transaction_reference, reason: row.reason } : null;
  }

  async saveDispute(accountId: string, draft: DisputeDraft): Promise<void> {
    await this.pool.query(
      `insert into whatsapp_dispute_drafts (account_id, transaction_reference, reason, updated_at)
       values ($1, $2, $3, now())
       on conflict (account_id) do update
         set transaction_reference = excluded.transaction_reference, reason = excluded.reason, updated_at = now()`,
      [accountId, draft.reference, draft.reason],
    );
  }

  async clearDispute(accountId: string): Promise<void> {
    await this.pool.query('delete from whatsapp_dispute_drafts where account_id = $1', [accountId]);
  }
}
