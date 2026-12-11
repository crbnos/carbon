-- The rep each sales invoice line was billed for, kept on the line so that
-- editing the order, renaming the person or posting by someone else does not
-- change who sold it. Additive: every existing line stays uncaptured
-- (salesPersonCapturedAt NULL), posted history is not touched, and a caller
-- that does not know these columns still inserts an uncaptured line, which
-- posting initializes once from its sales order.
--
--   salesPersonCapturedAt NULL                 never captured
--   captured, salesPersonId NULL               deliberately blank
--   captured, salesPersonId + salesPersonName  the rep and their name then
--
-- salesPersonId is a snapshot of a person reference, not a foreign key: a
-- posted line keeps its rep even if the person is later removed.
ALTER TABLE "salesInvoiceLine"
  ADD COLUMN IF NOT EXISTS "salesPersonId" TEXT,
  ADD COLUMN IF NOT EXISTS "salesPersonName" TEXT,
  ADD COLUMN IF NOT EXISTS "salesPersonCapturedAt" TIMESTAMP WITH TIME ZONE;

ALTER TABLE "salesInvoiceLine"
  DROP CONSTRAINT IF EXISTS "salesInvoiceLine_salesPerson_captured";
ALTER TABLE "salesInvoiceLine"
  ADD CONSTRAINT "salesInvoiceLine_salesPerson_captured" CHECK (
    ("salesPersonId" IS NULL OR "salesPersonCapturedAt" IS NOT NULL)
    AND ("salesPersonName" IS NULL OR "salesPersonId" IS NOT NULL)
  );

COMMENT ON COLUMN "salesInvoiceLine"."salesPersonId" IS
  'The rep this line was billed for (a snapshot of the sales order''s salesPersonId when the line was created). NULL with salesPersonCapturedAt set: deliberately blank.';
COMMENT ON COLUMN "salesInvoiceLine"."salesPersonName" IS
  'The rep''s display name when captured; matched to the rep value in the accounting provider.';
COMMENT ON COLUMN "salesInvoiceLine"."salesPersonCapturedAt" IS
  'When the rep was captured. NULL: never captured (a line from before capture existed).';

-- Finance's Rillet sales rep Field (metadata.settings.salesRepField) changes
-- only through its own writer, which sets carbon.sales_rep_field_write for its
-- transaction. Every other write of the row sends the whole metadata it read
-- earlier, so a save that raced finance's choice would drop it, or bring back
-- one finance cleared: such a write keeps the stored choice instead. A backup
-- load (app.backup_load) brings its own value.
CREATE OR REPLACE FUNCTION keep_company_integration_sales_rep_field()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_stored jsonb := OLD.metadata::jsonb #> '{settings,salesRepField}';
  v_metadata jsonb := NEW.metadata::jsonb;
BEGIN
  IF current_setting('carbon.sales_rep_field_write', true) = 'on'
    OR current_setting('app.backup_load', true) = 'on'
    OR jsonb_typeof(v_metadata) IS DISTINCT FROM 'object'
    OR v_stored IS NOT DISTINCT FROM v_metadata #> '{settings,salesRepField}'
  THEN
    RETURN NEW;
  END IF;
  IF v_stored IS NULL THEN
    v_metadata := v_metadata #- '{settings,salesRepField}';
  ELSE
    IF jsonb_typeof(v_metadata -> 'settings') IS DISTINCT FROM 'object' THEN
      v_metadata := jsonb_set(v_metadata, '{settings}', '{}'::jsonb);
    END IF;
    v_metadata := jsonb_set(v_metadata, '{settings,salesRepField}', v_stored);
  END IF;
  NEW.metadata := v_metadata::json;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "keep_company_integration_sales_rep_field" ON "companyIntegration";
CREATE TRIGGER "keep_company_integration_sales_rep_field"
  BEFORE UPDATE OF metadata ON "companyIntegration"
  FOR EACH ROW
  WHEN (NEW.id = 'rillet')
  EXECUTE FUNCTION keep_company_integration_sales_rep_field();
