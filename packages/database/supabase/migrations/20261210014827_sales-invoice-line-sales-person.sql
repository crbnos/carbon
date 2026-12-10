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
