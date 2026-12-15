CREATE OR REPLACE FUNCTION public.check_purchase_invoice_document(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Ramp gets a purchase invoice's files on its bill and cannot give one back,
  -- so Documents alone must not put one there (attachGate in the ERP). Reads the
  -- request role, as check_employee_type_change does: the server may.
  IF p_operation NOT IN ('INSERT', 'UPDATE')
     OR (p_new->>'sourceDocument') IS DISTINCT FROM 'Purchase Invoice'
     OR current_setting('role', true) IN ('anon', 'authenticated') IS NOT TRUE THEN
    RETURN;
  END IF;

  -- Documents is enough to rename, share or trash a file that is there. A policy
  -- cannot tell that apart: it does not see the old row.
  IF p_operation = 'UPDATE'
     AND (p_new->>'sourceDocument') IS NOT DISTINCT FROM (p_old->>'sourceDocument')
     AND (p_new->>'sourceDocumentId') IS NOT DISTINCT FROM (p_old->>'sourceDocumentId')
     AND (p_new->>'path') IS NOT DISTINCT FROM (p_old->>'path')
     AND (p_new->>'companyId') IS NOT DISTINCT FROM (p_old->>'companyId') THEN
    RETURN;
  END IF;

  IF (p_new->>'companyId') = ANY (
       get_companies_with_employee_permission('invoicing.purchaseInvoices_update')
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Adding a file to a purchase invoice needs permission to edit purchase invoices'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$function$;
