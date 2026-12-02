-- Customer guarantees.
--
-- 1. Dispatch deadline: the seller picks 1-7 days (default 3) at creation. The
--    clock starts when the payment is confirmed. A funded deal that is not
--    dispatched by then is refunded to the buyer in full, fee included.
-- 2. Reminder bookkeeping so the worker sends each warning exactly once:
--    dispatch warnings at 50% and 90% of the window, and release reminders
--    24h, 6h and 1h before an automatic release.
-- 3. buyer_fee_refunded_kobo records the buyer fee returned on a refund, so
--    reporting can tell a retained fee from a returned one.

alter table transactions
  add column dispatch_days smallint not null default 3
    constraint transactions_dispatch_days_range check (dispatch_days between 1 and 7),
  add column dispatch_due_at timestamptz,
  add column dispatch_warning_stage smallint not null default 0,
  add column release_reminder_stage smallint not null default 0,
  add column buyer_fee_refunded_kobo bigint not null default 0
    constraint transactions_buyer_fee_refunded_nonnegative check (buyer_fee_refunded_kobo >= 0);

create index transactions_dispatch_due_idx
  on transactions (dispatch_due_at)
  where state in ('FUNDED', 'SELLER_PROCESSING');

create index transactions_auto_release_due_idx
  on transactions (auto_release_at)
  where state in ('DELIVERED', 'BUYER_INSPECTION');
