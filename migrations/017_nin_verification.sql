-- Seller identity (NIN) verification through Dojah.
-- The full NIN is never stored: only an HMAC (to stop one NIN backing two
-- seller accounts) and the last 4 digits for display.
alter table accounts
  add column nin_verified_at timestamptz,
  add column nin_last4 text check (nin_last4 ~ '^\d{4}$'),
  add column nin_hash text;

create unique index accounts_nin_hash_unique on accounts (nin_hash) where nin_hash is not null;

-- Every paid lookup, for rate limiting and audit. No NIN, no response body.
create table nin_verification_attempts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id),
  outcome text not null check (outcome in ('VERIFIED', 'NAME_MISMATCH', 'DOB_MISMATCH', 'NOT_FOUND', 'DUPLICATE', 'PROVIDER_ERROR')),
  created_at timestamptz not null default now()
);
create index nin_attempts_account_idx on nin_verification_attempts (account_id, created_at desc);
alter table nin_verification_attempts enable row level security;
