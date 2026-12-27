# @carbon/files

File handling, one sub-export per file class: storage keys, MIME types, CSV, images, CAD formats, rich text as text, and PDF reading. Each question about a file has one answer here, shared by the browser and Node.

## The rules are the test titles

```bash
# Unit tests beside the code (one decodes a real HEIC file)
cd packages/files && pnpm exec vitest list
```

- One database test uses the package: `tests/integration/integrations/` (the bucket a model's source file is read from).
- No browser flow tests an upload. Uploads are checked by hand.

## Rules no test proves yet

- A picked HEIC file is converted to JPEG before upload, and two files that end with the same name are refused (`MediaUploader`).
- An image the wasm pipeline cannot decode falls back to the browser's own decoder, then to a storage round trip (`prepareImageUpload`).
- A download whose response failed throws and saves nothing (`downloadUrl`).
- Closing a PDF destroys its loading task (`closePdf`).
- In the browser the PDF engine is the one `react-pdf` already loads (`definePDFJSModule` in `packages/files/src/pdf/pdf.ts`).
- Node codecs load their wasm from the bundle, never from disk (`initNodeImageCodecs`).

## Where to start reading

- Every read and write of a company's files: `storage`.
- May this key be used: `isUnsafeStoragePath` (`packages/files/src/storage.ts`).
- Any picked file on its way to storage: `MediaUploader` (`packages/files/src/media/uploader.ts`).
- One image through the codecs: `processImage` (`packages/files/src/media/image-pipeline.ts`).
- Serving stored bytes: `getContentType`, `fileResponseHeaders` (`packages/files/src/media/media.ts`).
- Rich text to and from text: `TiptapText` (`packages/files/src/markdown/markdown.ts`).
- `@[part number]` in text to the editor's part link: `partMentionRefs`, `linkPartMentions` (same file). The part numbers resolve with `resolveItemRefs` (`@carbon/utils/items`) in `withPartLinks` (`apps/erp/app/modules/shared/shared.service.ts`).

## Domain terms

- Company bucket — the private bucket whose id is the company id. Every private file is in it; there is no shared private bucket. Each key starts with the company id.
- `private` in a URL — `PRIVATE_PREVIEW_ALIAS` is a stored URL segment, not a bucket. It is served from the caller's own company bucket.
- Document keys and other keys — `storage` is the contract for document keys. Backups and the audit archive share the bucket under their own keys and use the plain Supabase storage client.
- Stored document PDF — the PDF kept when a document is finalized, sent or posted, named by `storedDocumentPdfName`.
- Shape — what an image becomes (`ImageShapeOptions`): a center-cropped square for avatars, a padded square for item thumbnails, a fixed height for logos, or a format change only for attachments.
- HEIC is never stored — every upload converts first. The preview routes' read-time transform is a safety net for older files, not a reason to skip the conversion. An upload through the API is converted by `insertUploadedDocument` before its row exists.
- Formula-safe CSV — `encodeCsv` strips formula prefixes from every string cell. `formulaSafe: false` is only for CSV a program reads.
- One PDF engine per bundle — the browser uses the `pdfjs-dist` that `react-pdf` imports; the server uses the build inside `unpdf`. Both apps swap `unpdf/pdfjs` for a stub in the client build only (`clientOnlyAlias`). A new app that reads PDFs in the browser needs the same plugin.
- `media/node` — Node only, and usable only from a Vite build, because it imports wasm with `?inline`.

## Never

- Import `@carbon/files/media/node` from code that can reach the browser.
- Resolve a codec's wasm from disk, or put the `unpdf/pdfjs` stub in `resolve.alias`. Both work in dev and fail in every deployed build.
- Upload a picked `File` raw, or store a `.heic` object. In the ERP a document panel uploads through `useFileUpload`.
- Put a name (a picked file's, a company's) in a storage key as it is. Storage refuses any character outside its ASCII list (`Invalid key`): pass it through `safeStorageFileName`, or `stripSpecialCharacters` (`@carbon/utils/string`). `carbon/storage-key-file-name` fails a raw `.name`.
- Write a local MIME map, CSV encoder, download anchor or key check. Use `getContentType`, `encodeCsv`, `downloadBlob` and `isUnsafeStoragePath`.
- Import `pdfjs-dist` at a call site, or set `GlobalWorkerOptions.workerSrc` outside `registerReactPdfWorker`.

## How it connects

- apps — the file routes serve bytes with `fileResponseHeaders`; every uploader and CSV export goes through this package. A component that renders a PDF calls `registerReactPdfWorker` at module load.
- @carbon/react and @carbon/viewer — the dropzones, the rich text view and the model formats.
- @carbon/jobs and @carbon/ee — PDF text and image thumbnails on the server. A Node caller of the image pipeline calls `initNodeImageCodecs` first (Paperless Parts does).
- @carbon/documents — generates PDFs and labels. This package only reads PDFs; `renderLabelLogo` is the one label helper here.
- Never import an app, `@carbon/react` or `@carbon/auth`. This package depends only on `@carbon/database` and `@carbon/utils`.
- imgproxy — the storage image transform. It reads the storage volume with no RLS, so it must stay inside the Docker network. Report its failures through `imageTransformErrorMessage`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/files
```

## Design records

None. To add a file class: a folder under `packages/files/src` with an `index.ts`, and its sub-export in `package.json`.
