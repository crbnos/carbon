-- The language, date format and number format a company's documents and their
-- emails print with. A document template may override each one, and one document
-- may override its template (documentTemplate.settings and documentEdit.settings,
-- key "formats"). Until now they followed the browser of whoever printed.
--
-- The defaults are what a US browser printed: "Dec 16, 2026" and "1,234.56".
-- Dates that printed as stored ("2026-12-16") on an issue, a production record
-- and a contract financing request now follow the format too. The values are DATE_FORMATS and NUMBER_FORMATS in
-- packages/documents/src/utils/formats.ts. "language" has no CHECK: the list of
-- languages grows with the app, and a value it does not know prints in English.

ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "language" TEXT NOT NULL DEFAULT 'en';

ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "dateFormat" TEXT NOT NULL DEFAULT 'MMM d, yyyy'
  CHECK ("dateFormat" IN (
    'MMM d, yyyy',
    'd MMM yyyy',
    'dd.MM.yyyy',
    'dd/MM/yyyy',
    'MM/dd/yyyy',
    'yyyy-MM-dd'
  ));

ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "numberFormat" TEXT NOT NULL DEFAULT '1,234.56'
  CHECK ("numberFormat" IN (
    '1,234.56',
    '1.234,56',
    '1 234,56',
    '1''234.56',
    '12,34,567.89'
  ));
