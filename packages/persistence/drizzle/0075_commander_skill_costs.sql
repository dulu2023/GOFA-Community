-- Widen only the receipt constraint. Preserve every historical price, balance,
-- level and receipt; the server charges the new price on future purchases.
ALTER TABLE commander_skill_allocation_receipts
  DROP CONSTRAINT commander_skill_allocation_receipts_cost_check,
  ADD CONSTRAINT commander_skill_allocation_receipts_cost_check CHECK (cost BETWEEN 1 AND 10);
