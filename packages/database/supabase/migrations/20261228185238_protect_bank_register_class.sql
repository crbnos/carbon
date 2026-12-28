-- Forked from 20261228185237_bank_register_account_guard.sql
-- Reconciliation signs historical balances by the posting account's class.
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
    AND ((a.class = 'Asset' AND a."accountType" IN ('Bank', 'Cash'))
      OR (a.class = 'Liability' AND a."accountType" = 'Credit Card'))
  FOR SHARE OF a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Select an active Bank or Cash asset or a Credit Card liability in this chart.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Forked from 20261228185237_bank_register_account_guard.sql
-- Archived registers also retain their history. Reveal no sibling details.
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
    WHERE b."glAccountId" = OLD.id AND (b.active OR NEW.class IS DISTINCT FROM OLD.class)
  ) THEN
    RAISE EXCEPTION 'A bank register needs a posting account of the same class. Keep the account active and use Bank or Cash for assets or Credit Card for liabilities.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "account_active_bank_register_guard" ON public."account";
CREATE TRIGGER "account_active_bank_register_guard"
  BEFORE UPDATE OF class, "accountType", "isGroup", active, "companyGroupId" ON public."account"
  FOR EACH ROW WHEN (
    NEW.active IS NOT TRUE OR NEW."isGroup" IS NOT FALSE
    OR NEW.class IS DISTINCT FROM OLD.class
    OR ((NEW.class = 'Asset' AND NEW."accountType" IN ('Bank', 'Cash'))
      OR (NEW.class = 'Liability' AND NEW."accountType" = 'Credit Card')) IS NOT TRUE
    OR NEW."companyGroupId" IS DISTINCT FROM OLD."companyGroupId"
  )
  EXECUTE FUNCTION util.protect_bank_register_account();
