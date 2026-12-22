# Partial ID tags

A partial ID tag is a 4x6 label for one container of a finished quantity. With **Print partial ID tags** on, Log Completed splits the logged quantity into containers, saves one `partialIdTag` row per container and prints each. The tag's QR code opens its job. The ERP lists a job's tags, read-only.

## The rules are the test titles

```bash
cd apps/mes && pnpm exec vitest list app/utils/partialIdTags app/services/models.partial-id-tags
cd tests && pnpm exec vitest list integration/mes/partial-id-tag integration/mes/complete-result integration/production/partial-id-tags integration/settings/settings-operations
cd packages/documents && pnpm exec vitest list src/zpl/partialIdTagZPL
```

- That only the server saves a tag, that any employee reads one, that no API caller saves, updates or deletes one, and that only the server records a print: `tests/integration/sql/partial-id-tag-policies.test.sql`.
- There are no browser tests for the MES.

## Rules no test proves yet

- The tag route does not check that the lines add up to the logged quantity: it cannot see it. Only the dialog holds the lines to the total (`linesMatch` disables Log, and the tag fields say why: no quantity, no quantity per container, or a line at 0).
- The download routes in `apps/mes/app/routes/file+/partial-id-tag+/` print at most `MAX_PARTIAL_ID_TAGS`, always at 4x6.
- A tag prints at 4x6 whatever the printer's media size (`renderPartialIdTagLabels`).
- A serial part shows no switch and no Partial ID Tags item. The assembly view saves tags, but only the operation view's More actions lists them: there, a failed print offers the PDF and ZPL downloads of the saved tags.

## Where to start reading

- The dialog: `PartialIdTagFields.tsx` (`usePartialIdTagDraft`, `PartialIdTagFields`), under the switch in `QuantityModal.tsx`; the save after the log, `usePartialIdTagSave` (`hooks/`), and its outcome, `PartialIdTagsOutcome.tsx`. What the dialog does with the log's answer: `afterLog`. The split and the line checks: `apps/mes/app/utils/partialIdTags.ts`.
- The log's answer: with `returnResult` set, `completeOperationQuantity` (`apps/mes/app/services/complete.server.ts`) answers `completed`, `redirectTo` and any `warning` instead of a redirect (a failure after the quantity is recorded, such as the material issue, is a logged quantity with a warning, never a refused log), so the dialog stays open to save its tags. The operation and assembly pages skip their reload after a log that finishes and after the tag save (`keepsPageForPartialIdTags`), and a realtime reload while the dialog holds the page (`holdPageForPartialIdTags`, from submit until Close after a finishing log; any other answer releases it, `holdsPageAfterLog`): a finished last operation completes the job, and the reload's floor rule would leave the page first.
- The save: `savePartialIdTags` (`apps/mes/app/services/partial-id-tags.server.ts`), from `x+/partial-id-tags.new.tsx`. It reads the operation and the lot as the operator, inserts the rows as the service role (no API caller writes a tag: a policy could check where each reference lives, not that they belong together), then queues one print job per tag.
- The list, Reprint and Void: `PartialIdTagsModal.tsx`, from More actions in `JobOperation.tsx`. The void: `voidPartialIdTag` (`apps/mes/app/services/partial-id-tags.service.ts`).
- The label, for the print queue and the downloads: `loadPartialIdTagLabels` (`packages/lib/src/partial-id-tag-label.server.ts`), then `renderPartialIdTagLabels` (`packages/lib/src/partial-id-tag-render.server.ts`), which draws the one 4x6 layout (`partialIdTagLines`, `@carbon/documents`) as ZPL or PDF for the print queue and the downloads alike. Both read as the service role: the label prints the job's customer, which takes the Sales module to read. The downloads go through `readPartialIdTagDownload` (`partial-id-tags.server.ts`), which answers a logged 500 when the label read fails.
- Who printed a tag: `recordPartialIdTagPrints` (`packages/lib/src/partial-id-tag-print.server.ts`), from the print task's `recordPrint`, from `readPartialIdTagDownload` and from the Print Manager's reprint (`reprintPrintJob`). The MES tag list reads every print with the tags; the ERP view reads each tag's print count and newest print.
- The ERP view: `getJobPartialIdTags` (`apps/erp/app/modules/production/production.server.ts`), `PartialIdTagsTable.tsx`.
- The access rules: `partialIdTag` and `partialIdTagPrint` in `packages/database/src/authz/manifest.ts`. The statuses: `partialIdTagStatus`.

## Domain terms

- Partial ID tag — one `partialIdTag` row per container, numbered by the company's `partialIdTag` sequence (PT000001) and "n of N". The number always comes from the sequence: a number an insert sends is replaced, except in a backup restore. It names the job, the operation, the operation's part (a sub-assembly operation tags its own part) and, for a batch part, the open lot. A tag is never written through the API: the MES save makes it, and its only change is a void. Deleting its job removes it.
- Void — Active to Void (`partialIdTagStatus`), with `voidedBy` and `voidedAt`. Any operator voids a tag from the list. The void route writes as the service role, because no API caller may update a tag. A Void tag stays in the list, a new print of it fails (`resolvePartialIdTagData`), and the Print Manager refuses to reprint its job (`reprintPrintJob`). The Print Manager also refuses, as not found, to reprint the job of a tag that no longer exists.
- The second request — the tags save in their own request, after the log. A failed save keeps the logged quantity, and Try again sends only the tags. One save is in flight at a time (`createTagSaveGate`): a second tap is refused before the busy state renders. Each log's save carries a key (`saveKey`) that Try again sends again: a save that committed but whose answer was lost answers the tags it saved, and queues no print again. Close waits for the log and the tag save (`mayCloseLogDialog`).
- Download — the printer choice that queues nothing. The dialog then links one PDF and one ZPL file of the new tags, and so does a failed print.
- Remarks — at most `MAX_PARTIAL_ID_TAG_REMARKS` characters: the two lines the label prints.
- Print record — one `partialIdTagPrint` row per tag each time it goes to a printer (after its label renders, with the printer's name and print job; or as the Print Manager reprints its job) or into a PDF or ZPL download: who and when. Only the server writes one; a reprint adds a row, and a void tag's failed reprint adds none.

## How it connects

- printing — the `partialIdTag` document type, source `PartialIdTag`, a fixed 4x6 tag: `packages/printing/docs/printing-system.md`.
- production (ERP) — the job's Partial ID Tags view, read-only.
- The QR code holds `/x/partial-id-tag/<id>`, which redirects to the job (`x+/partial-id-tag.$id.tsx`).
