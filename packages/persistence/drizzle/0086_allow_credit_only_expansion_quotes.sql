ALTER TABLE expansion_license_purchase_receipts
  DROP CONSTRAINT IF EXISTS expansion_license_receipts_prices_check;
--> statement-breakpoint
ALTER TABLE expansion_license_purchase_receipts
  ADD CONSTRAINT expansion_license_receipts_prices_check
  CHECK (credit_price >= 0 AND credential_price >= 0);
