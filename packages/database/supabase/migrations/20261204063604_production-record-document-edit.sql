-- A job can carry one edit of how its Production Record PDF prints.
-- documentEdit has no foreign key, so this CHECK names every document type.
SET lock_timeout = '5s';

ALTER TABLE "documentEdit" DROP CONSTRAINT IF EXISTS "documentEdit_documentType_check";
ALTER TABLE "documentEdit" ADD CONSTRAINT "documentEdit_documentType_check" CHECK ("documentType" IN (
  'purchaseOrder', 'purchaseReturnOrder', 'purchasingRfq', 'quote',
  'salesOrder', 'salesReturnOrder', 'salesInvoice', 'packingSlip',
  'stockTransfer', 'jobTraveler', 'issue', 'productionRecord'
));

-- The edit goes with its job, as the traveler's does. A second trigger on "job"
-- needs its own name: "delete_document_edit" already passes 'jobTraveler'.
DROP TRIGGER IF EXISTS "delete_production_record_document_edit" ON "job";
CREATE TRIGGER "delete_production_record_document_edit" AFTER DELETE ON "job"
  FOR EACH ROW EXECUTE FUNCTION public.delete_document_edit('productionRecord');

RESET lock_timeout;
