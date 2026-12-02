-- A deal being built step by step in WhatsApp. One open draft per account.
-- Drafts hold only what the user typed so far; nothing here is a transaction
-- until the confirm step calls the same create path as the website.
-- Abandoned drafts are ignored after 30 minutes and overwritten by the next one.

create table whatsapp_deal_drafts (
  account_id uuid primary key references accounts(id) on delete cascade,
  step text not null check (step in ('role', 'title', 'amount', 'counterparty', 'dispatch', 'confirm')),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table whatsapp_deal_drafts enable row level security;
