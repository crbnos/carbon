-- Historical false final flags are ambiguous. Only new postings can prove
-- that a service invoice was an installment.
ALTER TABLE public."salesInvoiceLine"
  ADD COLUMN IF NOT EXISTS "serviceJobPartialBilling" BOOLEAN NOT NULL DEFAULT FALSE
    CHECK (NOT "serviceJobPartialBilling" OR ("serviceJobId" IS NOT NULL AND NOT "serviceJobFinalBilling"));

CREATE OR REPLACE FUNCTION public.guard_service_job_final_billing()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF current_setting('role', true) IN ('anon', 'authenticated') AND (
    (TG_OP = 'INSERT' AND (NEW."serviceJobFinalBilling" OR NEW."serviceJobPartialBilling")) OR
    (TG_OP = 'UPDATE' AND (
      NEW."serviceJobFinalBilling" IS DISTINCT FROM OLD."serviceJobFinalBilling" OR
      NEW."serviceJobPartialBilling" IS DISTINCT FROM OLD."serviceJobPartialBilling" OR
      ((OLD."serviceJobFinalBilling" OR OLD."serviceJobPartialBilling") AND (
        NEW."serviceJobId" IS DISTINCT FROM OLD."serviceJobId" OR
        NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" OR
        NEW."companyId" IS DISTINCT FROM OLD."companyId"
      ))
    ))
  ) THEN
    RAISE EXCEPTION 'Only the invoicing service can change service job billing evidence'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "guard_service_job_final_billing" ON "salesInvoiceLine";
CREATE TRIGGER "guard_service_job_final_billing"
  BEFORE INSERT OR UPDATE OF "serviceJobFinalBilling", "serviceJobPartialBilling", "serviceJobId", "invoiceId", "companyId"
  ON "salesInvoiceLine"
  FOR EACH ROW EXECUTE FUNCTION public.guard_service_job_final_billing();
