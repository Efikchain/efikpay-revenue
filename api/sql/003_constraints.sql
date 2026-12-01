ALTER TABLE wallets
  ADD CONSTRAINT wallets_balance_nonneg
  CHECK (balance >= 0 AND available_balance >= 0);
ALTER TABLE ledger_entries
  ADD CONSTRAINT ledger_amount_pos CHECK (amount > 0);
ALTER TABLE transfers
  ADD CONSTRAINT transfers_amount_pos CHECK (amount > 0),
  ADD CONSTRAINT transfers_not_self CHECK (sender_user_id <> receiver_user_id);
