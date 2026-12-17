-- sales_invoice_agreement_automation (20261217140001) takes the company id
-- from its caller and reads across RLS: it now refuses a company the caller
-- is not an employee of before reading. A caller sees an invoice's row only
-- in its own companies, so the salesInvoices view never trips it. The
-- invoicing module check stays a filter: a reader without it gets null, not
-- an error that would fail their whole invoice list.
CREATE OR REPLACE FUNCTION public.sales_invoice_agreement_automation(p_invoice_id text, p_company_id text)
RETURNS "invoiceAutomation"
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM assert_company_access(p_company_id);

  RETURN (
    SELECT COALESCE(ra."invoiceAutomation", cs."invoiceAutomation")
    FROM "salesInvoiceLine" l
    JOIN "rentalAgreement" ra ON ra."id" = l."rentalAgreementId"
      AND ra."companyId" = l."companyId"
    JOIN "companySettings" cs ON cs."id" = ra."companyId"
    WHERE l."invoiceId" = p_invoice_id
      AND l."companyId" = p_company_id
      -- service_role and direct connections (jobs, Kysely) are already trusted.
      AND (
        current_setting('role', true) NOT IN ('anon', 'authenticated')
        OR p_company_id = ANY (get_companies_with_module_view(ARRAY['invoicing']::text[], '{}'::text[]))
      )
    ORDER BY l."rentalAgreementId"
    LIMIT 1
  );
END;
$$;
