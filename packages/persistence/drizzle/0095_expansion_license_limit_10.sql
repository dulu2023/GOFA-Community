ALTER TABLE expansion_license_purchase_receipts
  DROP CONSTRAINT IF EXISTS expansion_license_receipts_ordinal_check;

ALTER TABLE expansion_license_purchase_receipts
  ADD CONSTRAINT expansion_license_receipts_ordinal_check
  CHECK (ordinal BETWEEN 1 AND 10);

ALTER TABLE account_permanent_expansion_licenses
  DROP CONSTRAINT IF EXISTS account_permanent_expansion_licenses_ordinal_check;

ALTER TABLE account_permanent_expansion_licenses
  ADD CONSTRAINT account_permanent_expansion_licenses_ordinal_check
  CHECK (ordinal BETWEEN 1 AND 10);

ALTER TABLE seasonal_expansion_licenses
  DROP CONSTRAINT IF EXISTS seasonal_expansion_licenses_ordinal_check;

ALTER TABLE seasonal_expansion_licenses
  ADD CONSTRAINT seasonal_expansion_licenses_ordinal_check
  CHECK (ordinal BETWEEN 1 AND 10);
