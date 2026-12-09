# @carbon/files

## The rules are the test titles

- No browser flow tests an upload. Uploads are checked by hand.

## Rules no test proves yet

- A picked HEIC file is converted to JPEG before upload, and two files that end with the same name are refused (`MediaUploader`).
- Node codecs load their wasm from the bundle, never from disk (`initNodeImageCodecs`).

## Domain terms

- Company bucket — the private bucket whose id is the company id. Every private file is in it; there is no shared private bucket. Each key starts with the company id.
- `private` in a URL — `PRIVATE_PREVIEW_ALIAS` is a stored URL segment, not a bucket. It is served from the caller's own company bucket.
- Document keys and other keys — `storage` is the contract for document keys. Backups and the audit archive share the bucket under their own keys and use the plain Supabase storage client.
- HEIC is never stored — every upload converts first. The preview routes' read-time transform is a safety net for older files, not a reason to skip the conversion. An upload through the API is converted by `insertUploadedDocument` before its row exists.
- Formula-safe CSV — `encodeCsv` strips formula prefixes from every string cell. `formulaSafe: false` is only for CSV a program reads.
- One PDF engine per bundle — the browser uses the `pdfjs-dist` that `react-pdf` imports; the server uses the build inside `unpdf`. Both apps swap `unpdf/pdfjs` for a stub in the client build only (`clientOnlyAlias`). A new app that reads PDFs in the browser needs the same plugin.

## Never

- Import `@carbon/files/media/node` from code that can reach the browser.
- Resolve a codec's wasm from disk, or put the `unpdf/pdfjs` stub in `resolve.alias`. Both work in dev and fail in every deployed build.
- Upload a picked `File` raw, or store a `.heic` object. In the ERP a document panel uploads through `useFileUpload`.
- Write a local MIME map, CSV encoder, download anchor or key check. Use `getContentType`, `encodeCsv`, `downloadBlob` and `isUnsafeStoragePath`.
- Import `pdfjs-dist` at a call site, or set `GlobalWorkerOptions.workerSrc` outside `registerReactPdfWorker`.

## How it connects

- apps — the file routes serve bytes with `fileResponseHeaders`; every uploader and CSV export goes through this package. A component that renders a PDF calls `registerReactPdfWorker` at module load.
- @carbon/jobs and @carbon/ee — PDF text and image thumbnails on the server. A Node caller of the image pipeline calls `initNodeImageCodecs` first (Paperless Parts does).
- imgproxy — the storage image transform. It reads the storage volume with no RLS, so it must stay inside the Docker network. Report its failures through `imageTransformErrorMessage`.

## Design records

None. To add a file class: a folder under `packages/files/src` with an `index.ts`, and its sub-export in `package.json`.
