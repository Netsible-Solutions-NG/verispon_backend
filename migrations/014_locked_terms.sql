-- Locked deal terms.
--
-- When a deal is paid, the terms the buyer paid against are frozen into
-- terms_snapshot: item, description, price, fees, dispatch window, delivery
-- details and the condition photos taken before payment. A dispute is judged
-- against this snapshot, not against screenshots or later edits.
--
-- A trigger writes it, so every path into FUNDED (webhook, reconciler, an
-- operator) locks the terms. Once written it can never be changed or cleared.

alter table transactions
  add column terms_snapshot jsonb,
  add column terms_locked_at timestamptz,
  add constraint terms_snapshot_is_paired
    check ((terms_snapshot is null) = (terms_locked_at is null));

create or replace function lock_transaction_terms() returns trigger
language plpgsql as $$
begin
  if old.terms_locked_at is not null then
    if new.terms_snapshot is distinct from old.terms_snapshot
       or new.terms_locked_at is distinct from old.terms_locked_at then
      raise exception 'Locked deal terms cannot be changed (transaction %)', old.id
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.state = 'FUNDED' and old.state is distinct from 'FUNDED' then
    new.terms_locked_at := now();
    new.terms_snapshot := jsonb_build_object(
      'version', 1,
      'title', new.title,
      'description', new.description,
      'amount_kobo', new.amount_kobo::text,
      'buyer_fee_kobo', new.buyer_fee_kobo::text,
      'seller_fee_kobo', new.seller_fee_kobo::text,
      'buyer_total_kobo', (new.amount_kobo + new.buyer_fee_kobo)::text,
      'dispatch_days', new.dispatch_days,
      'delivery_method', new.delivery_method,
      'pickup_address', new.pickup_address,
      'destination_address', new.destination_address,
      'delivery_window', new.delivery_window,
      'delivery_fees_kobo', new.delivery_fees_kobo::text,
      'buyer_name', new.buyer_name,
      'seller_name', new.seller_name,
      'condition_photos', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'evidence_id', e.id,
                 'storage_key', e.storage_key,
                 'checksum', e.checksum,
                 'description', e.description,
                 'uploaded_at', e.created_at)
               order by e.created_at)
        from evidence e
        where e.transaction_id = new.id and e.stage = 'before_payment'
      ), '[]'::jsonb)
    );
  elsif new.terms_snapshot is not null or new.terms_locked_at is not null then
    raise exception 'Deal terms are locked by payment only (transaction %)', old.id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger transactions_lock_terms
  before update on transactions
  for each row execute function lock_transaction_terms();
