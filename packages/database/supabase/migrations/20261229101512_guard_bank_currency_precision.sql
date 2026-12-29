-- Reconciliation and close read the group's current scale, even for archived
-- registers. Check sibling companies without exposing their register details.
CREATE OR REPLACE FUNCTION util.protect_bank_currency_precision()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_RELID <> 'public.currency'::regclass THEN
    RAISE EXCEPTION 'This trigger is only for currencies.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."bankAccount" b
    JOIN public."company" c ON c.id = b."companyId"
    WHERE c."companyGroupId" = OLD."companyGroupId" AND b."currencyCode" = OLD.code
      AND (b."openingStatementBalance" <> 0
        OR EXISTS (SELECT 1 FROM public."bankStatement" s
          WHERE s."companyId" = b."companyId" AND s."bankAccountId" = b.id)
        OR EXISTS (SELECT 1 FROM public."bankReconciliation" r
          WHERE r."companyId" = b."companyId" AND r."bankAccountId" = b.id)
        OR EXISTS (SELECT 1 FROM public."accountingCutoverBankItem" i
          WHERE i."companyId" = b."companyId" AND i."bankAccountId" = b.id))
  ) THEN
    RAISE EXCEPTION 'Bank activity in this group locks the currency decimal places.'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'currency_bank_precision';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "currency_bank_precision" ON public."currency";
CREATE TRIGGER "currency_bank_precision"
  BEFORE UPDATE OF "decimalPlaces" ON public."currency"
  FOR EACH ROW WHEN (NEW."decimalPlaces" IS DISTINCT FROM OLD."decimalPlaces")
  EXECUTE FUNCTION util.protect_bank_currency_precision();
