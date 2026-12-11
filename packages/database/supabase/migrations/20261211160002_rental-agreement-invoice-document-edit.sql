-- A rental agreement can carry one edit of how the invoices it drafts print.
-- documentEdit has no foreign key, so this CHECK names every document type.
SET lock_timeout = '5s';

ALTER TABLE "documentEdit" DROP CONSTRAINT IF EXISTS "documentEdit_documentType_check";
ALTER TABLE "documentEdit" ADD CONSTRAINT "documentEdit_documentType_check" CHECK ("documentType" IN (
  'purchaseOrder', 'purchaseReturnOrder', 'purchasingRfq', 'quote',
  'salesOrder', 'salesReturnOrder', 'salesInvoice', 'packingSlip',
  'stockTransfer', 'jobTraveler', 'issue', 'productionRecord',
  'rentalAgreementInvoice'
));

-- The edit goes with its agreement. Its own trigger name keeps
-- "delete_document_edit" to one trigger per printed record's table.
DROP TRIGGER IF EXISTS "delete_rental_agreement_invoice_document_edit" ON "rentalAgreement";
CREATE TRIGGER "delete_rental_agreement_invoice_document_edit" AFTER DELETE ON "rentalAgreement"
  FOR EACH ROW EXECUTE FUNCTION public.delete_document_edit('rentalAgreementInvoice');

RESET lock_timeout;
