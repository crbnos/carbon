---
paths:
  - "packages/documents/src/pdf/**"
  - "packages/documents/src/qr/**"
  - "apps/*/app/routes/file+/**"
---

# PDF generation

Applies when you write or change a PDF in `packages/documents/src/pdf/`, a QR code or barcode in `packages/documents/src/qr/`, or a `file+` route that serves a PDF. PDFs are `@react-pdf/renderer` trees styled with `react-pdf-tailwind`.

## Do

- Make a customizable document block-driven: a thin driver that resolves the document's template and renders its ordered blocks. Add one through the template engine (`packages/documents/docs/document-template-customizer.md`).
- Register every block-driven document in `DOCUMENT_PDFS` (`packages/documents/src/pdf/preview-documents.tsx`) with a sample, or the template preview cannot show it.
- Hand-build a fixed `<Document>`/`<Page>` tree only for a simple label nobody customizes.
- Export a new PDF component from `packages/documents/src/pdf/index.ts`.
- Print a date or a number with the document's `formats`, never the browser's locale: `formatDocumentDate`, `formatDocumentQuantity`, `numberLocale` (`@carbon/documents/utils`). Read them with `getPrintedDocument`, or `getCompanyFormats` for a document without a template (`@carbon/lib/document-edit.server`).
- Wrap a full-page document in `Template` (`pdf/components/Template.tsx`), the page shell with the footer, the repeating header and the themed `tw`.
- Write a block as `({ block, data }) => JSX.Element | null`, keyed in the document's `registry.tsx`. The driver builds one data bag and hands the same object to every block; do not drill props per section.
- Keep a part number or other id free of a drawn hyphen: pass `hyphenationCallback` `breakLongItemWord` (a line-item title) or `breakIdWord` (a narrow column of ids), both in `pdf/blocks/itemText.ts`.
- Style with `useTw()`, except a label whose PDF draws the layout its ZPL draws (`getPickLabelLayout`, `getKanbanLabelLayout`): place each line absolutely from that layout, so both print alike. Use the semantic grays (`gray-600` is the theme's heading colour, `gray-800` its text) so a theme change recolours every block; read `useDocTheme()` only for an inline accent.
- Size a label's fonts and QR code with `getLabelPdfGeometry(labelSize)`, unless its layout is shared with its ZPL.
- Do all async work before render: QR codes, barcodes, images and fonts become data URLs or registered fonts first. The tree itself is synchronous.
- Make QR codes with `generateQRCode` and barcodes with `generateBarcode` (`@bwip-js/node`). Give a 2D code a `scale` and a linear code a `height`.
- Route the font setting through `getSafeFontFamily` in every render path, so an unregistered family falls back instead of throwing.
- Call `ensureFont` (or `registerDocumentFonts`) before you render.
- After you change the bundled font list, run `pnpm --filter @carbon/documents build`.
- Serve a PDF from `apps/*/app/routes/file+/<doc>+/$id[.]pdf.tsx`: the loader calls `authorize(request, { "<module>.<page>": "View" })`, then the document's render function, and returns `application/pdf` with an `inline` disposition.
- Put a document's reads and render in its module's `{module}.pdf.tsx` (or in `@carbon/lib` when jobs render it too), so the file route, the email attachment and the edit preview print the same PDF.
- Read thumbnails before render, in parallel, as base64 (`getBase64ImageFromSupabase`), and pass them as a `thumbnails` map. Read them only when the template shows them (`templateShowsThumbnails`).
- Render to a Buffer through `renderPdfToBuffer` or `renderToStream`, then return `new Uint8Array(body)`.

## Never

- Copy a react-pdf v4 example: Carbon pins v3, a different API.
- Add the `qrcode` package, or call `generateQRCodeSync`: it throws.
- Bundle a woff2 or an OpenType variable font. Fonts are static woff from the `@fontsource/*` packages; woff2 decoding corrupts shared state across many fonts.
- Fetch a font over the network at render time.
- Commit `packages/documents/src/pdf/fonts.data.ts`: the build generates it.
- Add a block type without reading `packages/documents/docs/document-template-customizer.md` first.
- Put `wrap={false}` on a node that may be taller than a page: react-pdf draws it past the bottom and the text is lost. Decide it in a pure function like `keepListItemTogether`.

## Enforced by a check

- `pnpm --filter @carbon/documents test` — `preview-documents.test.ts` snapshots every word each sample document prints, and `fonts.test.ts` pins the font stack.

## Copy from

- A block-driven document's file route: `apps/erp/app/routes/file+/quote+/$id[.]pdf.tsx` (`loader`), and its render, `renderQuotePdf` (`apps/erp/app/modules/sales/sales.pdf.tsx`).
- A document jobs also render: `renderSalesInvoicePdf` (`packages/lib/src/sales-invoice-document.server.tsx`).
- A hand-built label and its route: `StorageUnitLabelPDF`, `apps/erp/app/routes/file+/storage-unit+/labels[.]pdf.tsx` (`loader`).
- A QR code coloured by action: `KanbanLabelPDF`.
- A label whose PDF and ZPL share one layout, its QR codes drawn before render: `PickLabelPDF` and `getPickLabelPages`.
- A block and its registry: `packages/documents/src/pdf/blocks/quote/`.
- The shell and themed styles: `Template`, `makeDocTw`, `useTw` (`packages/documents/src/pdf/blocks/tw.ts`).

## Terms

- Latin Ext face — each bundled family is registered twice, `latin` and `<family> Latin Ext`, because react-pdf has no unicode range. The generator renames the Latin Ext face's PostScript name, or pdfkit draws the wrong glyphs.

## See also

- `packages/documents/AGENTS.md` — the package map.
- `packages/documents/docs/document-template-customizer.md` — templates, blocks, texts.
- `packages/printing/docs/printing-system.md` — the print queue and ZPL.
