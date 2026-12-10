# Edit document: add sections, reorder, header parts

Status: **Implemented** (on main)
Date: 2026-12-04
Builds on: `.ai/specs/implemented/2026-11-04-per-document-edits.md`, `.ai/specs/implemented/2026-12-04-production-record-document-edit.md`
Research: `.context/research-edit-add-reorder.md` (local codebase survey)

## TL;DR

- In Edit document, a user can **add a section** (text, key–value list, spacer, text field) to one document.
- A user can **drag sections into a new order** for one document.
- A user can **show or hide the header's parts** (logo, company details, title) for one document.
- This works for **every document type** with Edit document, not only the Production Record.
- The company name in every PDF header is now **left aligned**, not centered.
- Recorded values on the Production Record stay locked. The company template does not change.

## Problem

Edit document can only reword and hide what the company template already has. A user cannot add a note or a free-text section, cannot change the order, and cannot change the header. On a document with no logo, the company name floats in the middle of the left half of the header.

## Goals

1. Add a section to one document, and remove a section that was added to it.
2. Reorder the sections of one document.
3. Show or hide the header's logo, company details and title for one document.
4. Left-align the company details in the PDF header of every document.
5. Every locked document keeps printing exactly as it did. Changed 2026-12-04: a Production Record edit belongs to the job and is never locked (`.ai/specs/implemented/2026-12-04-production-record-document-edit.md`).

## Non-goals

| Not in this change | Why |
|---|---|
| Removing a built-in section from one document | Hiding it already does this. |
| Retyping the company name or address per document | Not asked. These come from the company record. |
| Changing the header section's rich content per document | Not asked. It stays company-wide. |
| Changing fonts, colors, or block options per document | Not asked. |
| Editing values on the Production Record | The user kept values locked. |
| Moving the job traveler's Materials table | It is not a block, so it stays last. |

## Design

### Storage (no migration)

`documentEdit.settings` gains three optional keys. `blocks` stays a record of per-block changes.

| Key | Shape | Meaning |
|---|---|---|
| `added` | `DocumentBlock[]` | Sections added to this document, with their content. |
| `order` | `string[]` (block ids) | The body order, set only when it differs from the template. |
| `headerOptions` | `{ showLogo?, showCompanyDetails?, showTitle? }` | Header parts that differ from the company template. |

An older app build strips unknown `settings` keys and prints the template layout, so a rollback is safe.

### Engine (`packages/documents/src/template/edit.ts`)

- `applyDocumentEdit` does these steps in order:
  1. Append `added` to the template's blocks.
  2. Sort the blocks by `order`.
  3. Put each template block that `order` does not name (one added to the template later) after its template neighbour.
  4. Keep `header` first.
  5. Run `keepSummaryWithLineItems`.
  6. Apply the per-block changes, as today.
- `diffDocumentEdit` emits `added` for draft blocks that the template does not have, and `order` when the draft order differs. It emits `headerOptions` for each header part that differs.
- `validateDocumentEdit` refuses an edit in these cases:
  - an added block of a built-in type;
  - an added block whose type the document does not support (`extensionSupport`);
  - an added block with a duplicate id;
  - an `order` with an unknown or repeated id.
- `validateDocumentEdit` reports a text problem on an added block, the same as on a template block.
- A locked document prints its saved edit, as today. Changed 2026-12-04: every Production Record version prints the company template with the job's edit, added blocks and order included. ~~A Confirmed version prints its frozen `printedTemplate`.~~

### Header

- `documentChrome` merges `settings.headerOptions` over the header section's options.
- The shared `Header` component (`packages/documents/src/pdf/components/Header.tsx`) left-aligns the company details. This affects every document. It reverses the centering from commit `4f46928db8`.

### Editor (`apps/erp/app/components/DocumentTemplateEditor/`)

- Document mode shows the Add menu with the types the document supports. It hides the links that leave the modal ("New shared section", "Manage custom fields"), because leaving loses the draft.
- Document mode allows drag in the body list. The header stays pinned under "Top of page".
- An added section has a Remove button. A template section has only the Hide switch, as today.
- Document mode shows the content panels of the added types (text, key–value, spacer, field).
- Selecting the Header in document mode shows three switches: Logo, Company details, Title.
- "Reset to template" also removes added sections, the order and the header switches.
- A locked document shows none of these controls.

### Production Record

- No special code. Its renderer walks blocks in order, so added sections print and the tables renumber by visible order.
- ~~A correction copies the edit with `copyDocumentEdit`.~~ Changed 2026-12-04: the job owns one edit, so every version prints the same `added`, `order` and `headerOptions`. Nothing is copied.

## Design Decisions

| Decision | Choice | Why |
|---|---|---|
| Which documents | All Edit document types | User's answer. |
| Values on the record | Locked | User's answer. |
| Header alignment | Left, for all documents | User's answer. |
| Header editing | Show or hide logo, company details, title | User's answer. |
| Storage | `added`, `order`, `headerOptions` in `documentEdit.settings` | No migration, and a rollback is safe. A key in `blocks` would break the parse. |
| What can be added | The types the company template editor offers for that document, less the links that leave the modal | Same menu as the template editor. |
| Removing template sections | Not allowed; Hide covers it | Keeps one way to drop a section. |
| Header position | Always first | It is the letterhead. The editor already pins it. |

## Acceptance criteria

1. On a draft sales invoice, a user adds a text section, types a sentence, drags it above Line Items, and saves. The invoice PDF prints the sentence above the lines.
2. The same invoice's editor reopens with the section in place. Remove deletes it after Save.
3. On a job's Production Record (live or any version), a user adds a text section between Steps and Scrap, moves Output above Materials, hides the logo, and saves. The PDF shows the new order. The tables renumber, and the text section has no number. The logo is gone.
4. ~~Confirm that version, then change the company template. The version's PDF does not change.~~ Changed 2026-12-04: a Confirmed version prints the current company template with the job's edit.
5. A correction (the next version) prints the added section, the order and the hidden logo, because the job owns the edit.
6. "Reset to template" removes the added section, the order and the header switches.
7. A crafted save that adds a `recordMaterials` block, or that orders an unknown id, is refused.
8. Every PDF header prints the company details left aligned.
9. The document snapshot tests, the edit unit tests and the document-edit integration tests pass. The `erp` typecheck passes.

## Open Questions (resolved)

- [x] Add and reorder for which documents? — **Answer:** all documents.
- [x] Values on the Production Record? — **Answer:** stay locked.
- [x] Header alignment where? — **Answer:** all documents.
- [x] What part of the header is editable? — **Answer:** show or hide the logo, company details and title.
- [x] Can a template section be removed per document? — **Decided:** no. Hide covers it. Research: the editor already has Hide, and remove would add a second way.

## Changelog

- 2026-12-04: written after the user's four answers.
- 2026-12-04: a Production Record edit is now one per job, always editable. No frozen template and no correction copy.

## Plan decisions

Plan: `.ai/plans/2026-12-04-edit-document-add-reorder.md`. These settle points the spec left open.

| Point | Decision | Why |
|---|---|---|
| Header part names | `headerOptions` uses the `HeaderOptions` keys: `showLogo`, `showCompanyDetails`, `showDocumentTitle`. The spec's `showTitle` is `showDocumentTitle`. | `documentChrome` merges them over the section config with no mapping. |
| Where `headerOptions` lives in the printed template | `documentSettingsSchema` gains `headerOptions`, as it holds `valueEdits`. `toDocumentTemplate` and `saveDocumentTemplate` strip it from a company template. | The save, the preview and the Confirm freeze then carry it with no route change. |
| MCP contract | `saveDocumentTemplate` takes `documentSettingsSchema`, so its input gains `headerOptions`. The final task runs `generate:mcp`. | The tool contract changed. |
| When a header part is stored | The editor stores a part only when it differs from the company's header section. The diff keeps each part the draft sets. | The server cannot see the section config in the diff. |
| What the Add menu offers on one document | Text field, Rich Text, Key-Value List, Spacer and the record's custom fields. Shared sections are left out. | The modal loads only the sections the template uses. The server still accepts an added shared block. |
| When `order` is stored | Only when the draft order differs from the template's blocks followed by the added ones. With an `order`, the header moves in front of the watermark. | The watermark prints behind the page, so its place does not matter. |
| Refusal code | One new `TextProblem` code, `invalidLayout`. The editor words it "This document cannot print this layout." and focuses no text. | The editor cannot make such a draft; only a crafted save can. |
| Header left-align | The details column changes from `items-center` to `items-start`. The row keeps its vertical centering against the logo. | The complaint was the horizontal centering only. |
| RFQ letterhead | It keeps its right-aligned contact block. Acceptance criterion 8 applies to the shared `Header`. | The RFQ letterhead does not use the shared `Header` and was never centered. |
| Snapshots | The snapshot test records text in content order, so the left-align should not change it. The plan updates a snapshot only when the diff is in a header. | A layout change moves no text in the content stream. |
| Reset to template | No code change. | `resetToTemplate` already sets the blocks and the settings to the template's. |
| Routes | No change. | Both actions post whole blocks and parse settings with `documentSettingsSchema`. |
| Migration | None. The guide notes the 3 keys, because the `documentEdit` columns have no comment. | No column comment exists to update. |
