-- Forked from 20261123192913_base-currency-change-before-first-transaction.sql
CREATE OR REPLACE FUNCTION public.base_currency_data_blockers(p_company_id TEXT)
RETURNS TABLE ("reason" TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $$
  -- A journal line with an amount, in any status: the Draft opening trial
  -- balance, Provisional journals written before the cutover, Posted ones.
  SELECT 'ledger-has-amounts'
  WHERE EXISTS (
    SELECT 1 FROM "journalLine"
    WHERE "companyId" = p_company_id AND "amount" <> 0
  )
  UNION ALL
  -- A document that stores a currency and an exchange rate against the
  -- base, in any status. A base-currency document holds the old code at
  -- rate 1 and would read as a foreign document at par.
  SELECT 'has-documents'
  WHERE EXISTS (SELECT 1 FROM "quote" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "salesOrder" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "salesInvoice" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "salesReturnOrder" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "supplierQuote" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "purchaseOrder" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "purchaseInvoice" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "purchaseReturnOrder" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "receipt" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "shipment" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "payment" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "memo" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "charge" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "reimbursement" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "customerContract" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "rentalAgreement" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "lease" WHERE "companyId" = p_company_id)
     OR EXISTS (
       SELECT 1 FROM "intercompanyTransaction"
       WHERE "sourceCompanyId" = p_company_id OR "targetCompanyId" = p_company_id
     )
  UNION ALL
  -- Stock and cost: a receipt, shipment, adjustment, opening stock import,
  -- job issue or completion writes one of these.
  SELECT 'has-stock-or-costs'
  WHERE EXISTS (SELECT 1 FROM "itemLedger" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "costLedger" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "supplierLedger" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "projectLedger" WHERE "companyId" = p_company_id)
  UNION ALL
  SELECT 'has-fixed-assets'
  WHERE EXISTS (SELECT 1 FROM "fixedAsset" WHERE "companyId" = p_company_id)
  UNION ALL
  -- Statements and reconciliations can precede the first journal.
  SELECT 'has-bank-activity'
  WHERE EXISTS (SELECT 1 FROM "bankAccount" WHERE "companyId" = p_company_id AND "openingStatementBalance" <> 0)
     OR EXISTS (SELECT 1 FROM "bankStatement" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "bankReconciliation" WHERE "companyId" = p_company_id)
     OR EXISTS (SELECT 1 FROM "accountingCutoverBankItem" WHERE "companyId" = p_company_id);
$$;
