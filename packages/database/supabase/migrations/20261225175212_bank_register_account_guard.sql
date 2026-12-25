-- A register can share its GL account with other companies in its group.
-- Lock the posting account before linking it, just as upsertBankAccount does.
CREATE OR REPLACE FUNCTION util.check_bank_register_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  PERFORM 1
  FROM public."account" a
  JOIN public."company" c ON c."companyGroupId" = a."companyGroupId"
  WHERE c.id = NEW."companyId" AND a.id = NEW."glAccountId"
    AND a.active AND NOT a."isGroup"
    AND a."accountType" IN ('Bank', 'Cash', 'Credit Card')
  FOR SHARE OF a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Select an active Bank, Cash or Credit Card account in this chart.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "bankAccount_glAccount_guard" ON public."bankAccount";
CREATE TRIGGER "bankAccount_glAccount_guard"
  BEFORE INSERT OR UPDATE OF "glAccountId", "companyId", active ON public."bankAccount"
  FOR EACH ROW WHEN (NEW.active)
  EXECUTE FUNCTION util.check_bank_register_account();

-- Chart editors need not be able to read a sibling company's registers.
-- Check the original account only and disclose no register or company details.
CREATE OR REPLACE FUNCTION util.protect_bank_register_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_RELID <> 'public.account'::regclass THEN
    RAISE EXCEPTION 'This trigger is only for chart accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."bankAccount" b
    WHERE b."glAccountId" = OLD.id AND b.active
  ) THEN
    RAISE EXCEPTION 'An active bank register needs an active Bank, Cash or Credit Card posting account in this chart.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "account_active_bank_register_guard" ON public."account";
CREATE TRIGGER "account_active_bank_register_guard"
  BEFORE UPDATE OF "accountType", "isGroup", active, "companyGroupId" ON public."account"
  FOR EACH ROW WHEN (
    NEW.active IS NOT TRUE OR NEW."isGroup" IS NOT FALSE
    OR NEW."accountType" IS NULL OR NEW."accountType" NOT IN ('Bank', 'Cash', 'Credit Card')
    OR NEW."companyGroupId" IS DISTINCT FROM OLD."companyGroupId"
  )
  EXECUTE FUNCTION util.protect_bank_register_account();
