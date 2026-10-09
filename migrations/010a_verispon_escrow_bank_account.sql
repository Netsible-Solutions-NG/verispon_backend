-- Add the enum value in its own migration transaction so later migrations can
-- safely use it in INSERT statements.
alter type ledger_account add value if not exists 'verispon_escrow_bank';
