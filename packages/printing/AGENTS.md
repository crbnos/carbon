# @carbon/printing

Printing: which printer a document goes to, the print job queue's types and reads, delivery to a printer, and the print buttons.

## The rules are the test titles

```bash
cd packages/printing && pnpm exec vitest list
```

- Only the pick label's print permission has a test here (`src/registry.test.ts`). `tests/integration/settings/settings-operations.test.ts` covers the printer settings operations. `tests/integration/mes/partial-id-tag-print.test.ts` covers the delivery of a partial ID tag's job (`deliverPrintJob`): its tag check and its print record. Nothing covers routing, the cache or any other delivery.

## Rules no test proves yet

- The print functions never retry (`retries` is 0 in both). A retried delivery would print the paper twice. `print-job-deliver` runs once per print job id (`idempotency`).
- An automatic job is dropped when the same document was queued automatically in the last 30 seconds.
- A printer change clears the company's cached configuration (`invalidatePrinterCache`).
- Which printer a context resolves to is one function for the server cache and the browser (`resolveContextAssignment`).
- A failed automatic print never fails the operation that asked for it.

## Where to start reading

- Document to context to printer: `getPrinterContextForSource`, `resolveContextAssignment` in `src/assignments.ts`.
- What can be printed for a source document: `documentTypeRegistry` (`packages/printing/src/registry.ts`).
- The cached answer the server uses: `getCachedPrinterConfig` (`packages/printing/src/cache.server.ts`).
- Making and delivering a job: `packages/jobs/src/inngest/functions/tasks/print-job/index.tsx` and `packages/jobs/src/inngest/functions/tasks/print-job-deliver.ts`. Each document type's read and render: `documentTypePrinters` (`packages/jobs/src/inngest/functions/tasks/print-job/printers.tsx`).
- The browser side: `PrintingProvider` (`packages/printing/src/ui/PrintingProvider.tsx`), `usePrinting` (`packages/printing/src/ui/PrintingProvider.tsx`), `PrintButton` (`packages/printing/src/ui/PrintButton.tsx`).

## Domain terms

- Printer route — one configured printer (`printerRoute`).
- Context — the reason for a print, which picks the printer (`printerContexts`). A source document maps to one context.
- Origin — why a job exists: automatic, manual or a reprint (`PrintJobOrigin`). Only automatic jobs are de-duplicated.
- Auto-print — a setting per context (`autoPrint`). Manual and automatic prints both go through the same job.
- Job status — generating, queued, printing, then completed or failed (`PrintJobStatus`).
- ProxyBox — the device a job's content is sent to (`sendToProxyBox`).
- BinderyPress — renders a label from the company's label template (`renderWithBinderyPress`).

## Never

- Give a print function retries.
- Import `@carbon/printing/printing.server` from browser code. It reaches Redis and the printer.
- Let a print failure stop the business operation that queued it.
- Change a printer route or assignment without clearing the cache.
- Add a source document to the registry, or change how an assignment resolves, without asking.

## How it connects

- packages/jobs — generates and delivers jobs. It starts with `trigger` and `print-job`.
- apps — the manual print routes `apps/erp/app/routes/x+/print.tsx` and `apps/mes/app/routes/x+/print.tsx`; the settings page `apps/erp/app/routes/x+/settings+/printing.tsx`. The inventory module queues the automatic prints. The MES tag route `apps/mes/app/routes/x+/partial-id-tags.new.tsx` queues one print job per partial ID tag it saves (`savePartialIdTags`).
- @carbon/kv — the configuration cache.
- @carbon/documents — the PDF and ZPL renderers.
- The root export must stay free of server imports: the browser loads it.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/printing
```

## Design records

- `packages/printing/docs/printing-system.md` — the architecture and the request flow.

## Feature guides

- `packages/printing/docs/printing-system.md`: Printing system
