BEGIN;

ALTER TABLE routebook.customers
  DROP CONSTRAINT customers_opening_balance_provenance_check,
  ADD CONSTRAINT customers_opening_balance_provenance_check CHECK (
    (
      opening_balance_cents = 0
      AND opening_balance_source IS NULL
      AND opening_balance_verified_by IS NULL
      AND opening_balance_verified_at IS NULL
    )
    OR (
      opening_balance_source IS NOT NULL
      AND char_length(btrim(opening_balance_source)) BETWEEN 5 AND 500
      AND opening_balance_verified_by IS NOT NULL
      AND opening_balance_verified_at IS NOT NULL
    )
  );

COMMIT;
