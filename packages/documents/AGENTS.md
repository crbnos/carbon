# @carbon/documents

## The rules are the test titles

- `src/pdf/preview-documents.test.ts` snapshots every word each sample document prints. Update a snapshot only for a change to what a document should print.

## Rules no test proves yet

- `generateQRCode`, `generateQRCodeSVG` and `generateBarcode` have no test. `generateQRCodeSync` throws: there is no synchronous QR code.
- Every render path takes its fonts from `getSafeFontFamily`. The function is tested; that every document calls it is not.
- `./utils` pulls in no react-pdf code.

## Where to start reading

- Which documents exist and their samples: `DOCUMENT_PDFS` in `src/pdf/preview-documents.tsx`. A new block-driven document registers there, or the template preview cannot show it.

## Domain terms

- Catalog text — a label a block prints, listed in `src/template/texts/` and read with `makeText`, so a company can change or hide it. A literal in a block cannot be edited.
- Variable — a record's value inside a catalog text, written `{name}`. A block does not print a value from code. Images, QR codes, barcodes, signatures and rich text are the exceptions, and so are the Production Record's values, which print from code because no document may change them.
- Async before render — the react-pdf tree renders synchronously. QR codes, barcodes, images and fonts are resolved to data URLs first.
- Patched renderer — every render in a process shares react-pdf's fonts and Yoga, so the repo patches two of its dependencies: `patches/fontkit@2.0.4.patch` (a glyph keeps the characters each document asked for, not the first document's) and `patches/@react-pdf__layout@3.13.0.patch` (renders started together load Yoga once). An upgrade of either checks the upstream fix first; `fonts.test.ts` proves the first.

## Never

- Style a PDF with a raw `StyleSheet`. Use `useTw`.
- Bundle a woff2 or variable font. react-pdf cannot read them.
- Import `./pdf` from browser code.
- Turn `src/utils/index.ts` into `export *`: the per-document files each define their own `getLineDescription`.

Ask before adding a block type, or changing the page shell or the font bundling.

## How it connects

- Imports no app code and no server package: a document is a function of its props.

## Feature guides

- `packages/documents/docs/document-template-customizer.md`: Document template customizer
