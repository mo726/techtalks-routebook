-- Expected cash aggregates payments across the day and can exceed a single payment's limit.
ALTER TABLE routebook.reconciliations
  DROP CONSTRAINT reconciliations_expected_cash_cents_check,
  ADD CONSTRAINT reconciliations_expected_cash_cents_check CHECK (expected_cash_cents >= 0);
