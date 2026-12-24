-- A service job can carry one edit of how its estimate PDF prints.
-- documentEdit has no foreign key, so this CHECK names every document type.
SET lock_timeout = '5s';

ALTER TABLE "documentEdit" DROP CONSTRAINT IF EXISTS "documentEdit_documentType_check";
ALTER TABLE "documentEdit" ADD CONSTRAINT "documentEdit_documentType_check" CHECK ("documentType" IN (
  'purchaseOrder', 'purchaseReturnOrder', 'purchasingRfq', 'quote',
  'salesOrder', 'salesReturnOrder', 'salesInvoice', 'packingSlip',
  'stockTransfer', 'jobTraveler', 'issue', 'productionRecord',
  'rentalAgreementInvoice', 'serviceJobEstimate'
));

-- The edit goes with its service job.
DROP TRIGGER IF EXISTS "delete_document_edit" ON "serviceJob";
CREATE TRIGGER "delete_document_edit" AFTER DELETE ON "serviceJob"
  FOR EACH ROW EXECUTE FUNCTION public.delete_document_edit('serviceJobEstimate');

RESET lock_timeout;
