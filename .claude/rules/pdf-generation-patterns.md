---
paths:
  - "packages/documents/src/pdf/**"
  - "packages/documents/src/qr/**"
  - "apps/*/app/routes/file+/**/*[.]pdf.tsx"
---

# PDF Generation Patterns

How to author and serve a PDF in `@carbon/documents`. PDFs are
[`@react-pdf/renderer`](https://react-pdf.org) (v3.4.5) React component trees,
styled with `react-pdf-tailwind`. This rule is the **authoring** view; the block
template engine that drives the customizable docs lives in
[document-template-customizer.md](document-template-customizer.md), and the
print-queue/ZPL side in [printing-system.md](printing-system.md).

## Three authoring styles

1. **Block-registry driven** (customizable docs + tracking label): the PDF file is
   a thin driver that resolves a `documentTemplate` and renders an ordered list of
   block components. Files: `SalesInvoicePDF`, `SalesOrderPDF`, `PurchaseOrderPDF`,
   `PurchaseReturnOrderPDF`, `PurchasingRfqPDF`, `QuotePDF`, `PackingSlipPDF`, `StockTransferPDF`, `JobTravelerPDF`, `IssuePDF`,
   `ProductLabelPDF` (trackingLabel). Add new ones via the template engine — see
   document-template-customizer.md. Every one is registered in
   `pdf/preview-documents.tsx` `DOCUMENT_PDFS[type] = { Component, sample }`.
2. **Hand-built React-PDF tree** (no template): a fixed `<Document>/<Page>` layout.
   Files: `KanbanLabelPDF.tsx`, `StorageUnitLabelPDF.tsx`. Use this only
   for fixed, non-customizable layouts.
3. **Hand-built body inside `Template`** (no `documentTemplate`): the shared
   `Template` + `Header` chrome with a fixed body. Files: `ContractFinancingRequestPDF.tsx`,
   `ProjectReaderPDF.tsx`, `BatchListPDF.tsx`, `ProductionRecordPDF.tsx` (a Job's
   Production Record; its route `file+/job+/$jobId.record[.]pdf.tsx` builds the rows
   from `productionRecordHeader` / `productionRecordSections`,
   `@carbon/database/production-record`, the model the page and the CSV use, and marks
   each column by its `key` as `fit` (ids, dates, units, quantities) or `fill` (text);
   `productionRecordColumnLayout` in the PDF leaves out a column empty on every row,
   keeps each header on one line and an id of up to 14 characters whole, and gives the
   rest of the row to the `fill` columns. A table's header is `fixed` (it repeats on
   each page), its title moves with the header (`minPresenceAhead`), and its spacing
   sits above the title: react-pdf moves a whole View that has a bottom margin to the
   next page instead of splitting it).

All PDF components are barrel-exported from `pdf/index.ts`.

## Shared chrome & components (`pdf/components/`)

- **`Template.tsx`** — the page shell every full-page doc wraps. Renders
  `<Document><Page size="A4">` with body padding, resolves the body font via
  `getSafeFontFamily` (falls back to Helvetica if unregistered), and mounts
  the fixed `<Footer>` + repeating `headerContent`. Props include `title`, `meta`,
  `theme`, `showFooter`, `showPageNumbers`, `pageNumberFormat`, `fontFamily`. It
  wraps children in `DocStyleProvider` so blocks read the themed `tw`.
- Other shared parts (barrel `pdf/components/index.ts`): `Header`, `Footer`,
  `LogoImage`, `Note`, `Summary`, `Watermark`. Labels use
  `components/labelGeometry.ts` `getLabelPdfGeometry(labelSize)` to size fonts/QR
  to a 203-dpi thermal baseline (geometric parity with the ZPL output).

## Styling — themed Tailwind, not StyleSheet (`pdf/blocks/tw.ts`)

Blocks style via `react-pdf-tailwind`, NOT raw `StyleSheet`. Inside a block:

```tsx
import { useTw } from "../tw";           // themed instance from context
const tw = useTw();
<View style={tw("border border-gray-200 mb-4")}>
  <Text style={tw("text-[9px] font-bold text-gray-600 uppercase")}>Ship To</Text>
```

`makeDocTw(theme)` remaps semantic grays to the document theme: `gray-600` =
`theme.heading`, `gray-800` = `theme.text`. Use those grays for headings/body so a
theme change recolors every block from one place. `useDocTheme()` reads the raw
theme for inline `theme.accent` styling. The standalone `tw` export is the unthemed
fallback (also the context default).

## Block component shape (block-driven docs)

A block is a pure component `({ block, data }) => JSX.Element | null` keyed in the
per-doc registry `pdf/blocks/<doc>/registry.tsx`. The driver builds **one** data
bag (`pdf/blocks/<doc>/types.ts`) plus merge vars (`vars.ts`) and hands the same
object to every block — no per-section prop drilling. The driver loop:

```tsx
{visibleBlocks.map((block) => {
  const render = registry[block.type];
  return render ? <Fragment key={block.id}>{render({ block, data })}</Fragment> : null;
})}
```

Registries are `Partial<Record<DocumentBlockType, BlockRenderer>>` and spread
`extensionBlocks` (richText/keyValue/spacer/shared/field/customField/watermark).
See document-template-customizer.md before adding a block **type**.

A part number or other id never gains a drawn hyphen: pass `hyphenationCallback`
`breakLongItemWord` (a line-item title) or `breakIdWord` (a narrow column of ids), both
in `pdf/blocks/itemText.ts`.

## QR codes & barcodes (`packages/documents/src/qr/`)

Generated **async, before render**, into base64 PNG data URLs (react-pdf renders an
`<Image src={dataUrl} />`). Both use `@bwip-js/node` (v4.9.0) — there is no `qrcode`
dependency.

- `src/qr/qr-code.ts` — `generateQRCode(text, size, color?): Promise<string>`
  (returns `data:image/png;base64,...`); also `generateQRCodeSVG(text, color?)`
  (a dotted SVG with the Carbon mark drawn in, served by the kanban QR route). There is a
  `generateQRCodeSync` that **throws "not supported"** — never call it.
- `src/qr/barcode.ts` — `generateBarcode(text, symbology, opts?)` where
  `symbology` is `"pdf417" | "code128" | "datamatrix" | "qrcode"`. 2D codes use
  `scale`, linear codes use `height` to avoid distortion.

Hand-built labels call these directly in JSX setup (e.g. `KanbanLabelPDF` color-codes
the QR by action). Block-driven labels generate inside the trackingLabel blocks.

## Fonts (`pdf/fonts.ts` + `pdf/fonts.data.ts`)

Every offered family is **bundled into the package** as base64 **woff** data URIs and
registered **in-process — no network at render**. (Earlier the Google families were
fetched from Google's CSS2 endpoint at render time; that failed intermittently on
Vercel and crashed with `Font family not registered: <font>`.) Helvetica /
Times-Roman / Courier are PDF built-ins (no registration).

- **Format is woff, NOT woff2.** react-pdf [only supports TTF/WOFF](https://react-pdf.org/fonts),
  and this fontkit's woff2/brotli decoder corrupts shared state when many woff2 fonts
  are decoded in one process (react-pdf preloads **every** registered font) →
  `Offset is outside the bounds of the DataView` at embed. woff (zlib) is stateless.
  Also avoid OpenType **variable** fonts — react-pdf can't subset them (PDF 2.0).
- `pdf/fonts.data.ts` — **generated, gitignored** `BUNDLED_FONTS` (base64 woff,
  ~1.4 MiB). Produced by `scripts/generate-fonts.mjs` from the `@fontsource/*`
  devDeps (static, numeric-weight instances — NOT the variable packages). The
  `@carbon/documents` **`build`** script is the single entry point; it runs:
  - on the **root `postinstall`** (`pnpm --filter @carbon/documents build`) — so the
    file exists after any `pnpm install`, including for `typecheck` (which has no
    `^build` dep, so install is the hook there);
  - as the turbo **`@carbon/documents#build`** task (outputs the file, cache-restored
    on hits) — so app builds get it via `^build`.

  Same pattern as the gitignored Lingui `.mjs`. Run `pnpm --filter @carbon/documents
  build` manually to refresh after changing the family list.
- `registerDocumentFonts()` — idempotent, synchronous; registers every bundled
  family (including the default, Inter) from local woff. No network. If the data is
  empty (generator never ran), every family degrades to Helvetica via
  `getSafeFontFamily` — no crash.
- `ensureFont(family)` — back-compat async wrapper (routes still `await` it); just
  calls `registerDocumentFonts()`. The `family` arg is ignored (all registered up front).
- **Two subsets per face.** Fontsource splits a face by unicode range and react-pdf
  has no unicode-range, so each family is registered twice: `Inter` (`latin`) and
  `Inter Latin Ext` (`latin-ext`: ś, ł, ő, č, ș…). With `latin` alone "Przemyśl"
  printed as "Przemy[" (react-pdf fell back to Helvetica, which cannot encode ś).
  The generator renames each Latin Ext face's PostScript name (`-LatinExt`,
  `renamePostScript`): pdfkit reuses an embedded font by that name, so two faces
  sharing one drew Latin Ext glyph ids from the latin subset — wrong letters.
- `getSafeFontFamily(family)` — returns a font **stack** (`string[]`): the family if
  built-in/registered (else `"Helvetica"`), then its Latin Ext face, `Inter` and
  `Inter Latin Ext`, registered names only. react-pdf picks the first font with a
  glyph per character, so built-ins and Lato (whose `latin-ext` is nearly empty)
  borrow Inter's letters. Pinned by `pdf/fonts.test.ts`. **Every render path must route the settings font through this**
  (both `Template` and the hand-built job traveler, `renderJobTravelerPdf` in
  `apps/erp/app/modules/production/production.pdf.tsx`, which both traveler routes call)
  so an unregistered family can never throw.

## Serving — the file route (`apps/*/app/routes/file+/<doc>+/$id[.]pdf.tsx`)

PDF routes return a `Response` of `application/pdf`. Canonical shape (verified against
`file+/sales-invoice+/$id[.]pdf.tsx`):

```tsx
const { client, companyId } = await requirePermissions(request, { view: "sales" });
const [company, ...data, documentTemplate] = await Promise.all([ /* parallel fetches */ ]);

const templateConfig = toDocumentTemplate(documentTemplate.data, "salesInvoice");
const resolved = resolveTemplate("salesInvoice", templateConfig);
const sections = await resolveSections(client, companyId, collectSectionIds(resolved));
await ensureFont(resolved.settings.fontFamily);                  // before render

const stream = await renderToStream(<SalesInvoicePDF template={templateConfig} sections={sections} ... />);
const body: Buffer = await new Promise((resolve, reject) => {
  const buffers: Uint8Array[] = [];
  stream.on("data", (d) => buffers.push(d));
  stream.on("end", () => resolve(Buffer.concat(buffers)));
  stream.on("error", reject);
});
return new Response(new Uint8Array(body), {
  status: 200,
  headers: new Headers({
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="${company.data.name} - ${id}.pdf"`,
  }),
});
```

Thumbnails are pre-fetched in the route as base64 (`getBase64ImageFromSupabase` from
`~/modules/shared` / `shared.service.ts`) via `Promise.all`, then passed as a
`thumbnails` map prop. `getRegistrationFooter` (+ other display helpers) come from
`packages/documents/src/utils/shared.ts`, used inside the PDF components.

## Gotchas

- **`@react-pdf/renderer` is v3.x** (pinned in the pnpm catalog), not v4 — its API
  differs; don't copy v4 examples.
- **Async work happens before render.** QR/barcodes/images/fonts are all resolved to
  data URLs / registered up front; the component tree itself is synchronous.
- **No `qrcode` package** — codes are `@bwip-js/node`.
- **`renderToStream`, not `renderToBuffer`.** Routes drain the Node stream into a
  Buffer manually, then wrap in `new Uint8Array(body)` for the `Response`.
- Style with `useTw()` semantic grays, not raw `StyleSheet` — that's what keeps
  themes consistent across every block.
- The template-preview route renders draft layouts via `DOCUMENT_PDFS`; a new
  block-driven doc must be added there too.

<!-- UNVERIFIED: per-doc data-fetch service fns vary by document; only the sales-invoice route was read in full -->

