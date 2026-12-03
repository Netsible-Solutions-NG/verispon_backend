-- A dispute being reported step by step in WhatsApp: which deal, which reason.
-- The dispute itself is only opened when the buyer sends a description, through
-- the same engine call as the website. Ignored after 30 minutes.

create table whatsapp_dispute_drafts (
  account_id uuid primary key references accounts(id) on delete cascade,
  transaction_reference text not null check (transaction_reference ~ '^VSP-\d{6}$'),
  reason text check (reason is null or reason in (
    'ITEM_NOT_AS_DESCRIBED', 'ITEM_NOT_RECEIVED', 'ITEM_DAMAGED',
    'PAYMENT_PROBLEM', 'DELIVERY_PROBLEM', 'OTHER'
  )),
  updated_at timestamptz not null default now()
);

alter table whatsapp_dispute_drafts enable row level security;
