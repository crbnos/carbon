-- Who gets a hidden copy of every invoice email: an automated send and a
-- send that names no BCC take these; the Send and Post dialogs start with
-- them. Invoices only, unlike defaultCustomerCc.
ALTER TABLE "companySettings"
ADD COLUMN IF NOT EXISTS "defaultInvoiceBcc" TEXT[] NOT NULL DEFAULT '{}';
