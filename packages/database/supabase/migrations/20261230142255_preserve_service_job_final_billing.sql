-- A void releases the job for rebilling. Keep the final billing decision
-- for earlier cutoffs, including a fully discounted bill with no journal.
ALTER TABLE "salesInvoiceLine"
  ADD COLUMN IF NOT EXISTS "serviceJobFinalBilling" BOOLEAN NOT NULL DEFAULT FALSE;

-- Line editors may supply other fields through PostgREST. Only the server
-- can stamp a final bill or move that evidence to another job or invoice.
CREATE OR REPLACE FUNCTION public.guard_service_job_final_billing()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated') AND (
    (TG_OP = 'INSERT' AND NEW."serviceJobFinalBilling") OR
    (TG_OP = 'UPDATE' AND (
      NEW."serviceJobFinalBilling" IS DISTINCT FROM OLD."serviceJobFinalBilling" OR
      (OLD."serviceJobFinalBilling" AND (
        NEW."serviceJobId" IS DISTINCT FROM OLD."serviceJobId" OR
        NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" OR
        NEW."companyId" IS DISTINCT FROM OLD."companyId"
      ))
    ))
  ) THEN
    RAISE EXCEPTION 'Only the invoicing service can change final service job billing'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "guard_service_job_final_billing" ON "salesInvoiceLine";
CREATE TRIGGER "guard_service_job_final_billing"
  BEFORE INSERT OR UPDATE OF "serviceJobFinalBilling", "serviceJobId", "invoiceId", "companyId"
  ON "salesInvoiceLine"
  FOR EACH ROW EXECUTE FUNCTION public.guard_service_job_final_billing();
