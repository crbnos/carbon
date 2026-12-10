# Method editor UI: critique and a rebuild from scratch

**Spec:** `.ai/specs/2026-12-09-methods-editor-redesign.md` (§4, §8, UI Changes)
**Branch:** `dane/adoring-ptolemy-x4l7gi`
**Keeps:** the commit engine, drafts, history, snapshots, upgrades, all server rules and their tests. Only the editor UI and its read path change.

## Context

The user rejected the shipped editor UI ("this ui fucking sucks… you completely failed my objectives"). The audits confirm it. The UI copies the old Bill of Process accordion, which the spec set out to replace. It also breaks the user's standing engineering rules: it over-fetches, it re-plans the whole method on each edit, and the browser decides what the server should decide. This plan rebuilds the editor UI from nothing. The server engine stays, because its tests prove it.

## Part 1: the critique

### As a principal designer

| # | Failure | Evidence |
|---|---|---|
| D1 | It is the old Bill of Process with new paint. The spec asked for an outline beside a detail panel. The build is an accordion of cards, with a full form unfolded inside each card. | `Outline.tsx:135-145`, `RowShell` :255; spec §8 |
| D2 | No one sees the whole method. Steps, tools and parts hide inside each closed card. The fix for spec problem 3 is not there. | Screenshot 1: five closed cards |
| D3 | Unlabelled numbers. "0.75 Total Hours · 4 Hours/Piece · 3.5 Hours/Piece" does not say which is setup, labor or machine. A tool shows a bare quantity with no unit. | `Outline.tsx:422-428`, :686 |
| D4 | The editor is squeezed. It is one card in the centre of three panes, under a tool bar and above Corrections, Files and CAD. On a job it sits between Notes and Estimates. It is never a workspace. | data audit §5-§7 |
| D5 | The left BoM explorer repeats the parts list of the editor, a second time on the same screen. | Screenshot 3 |
| D6 | The review is not a review. It shows row names with a "Modified" pill. It has no side-by-side view and no before and after per labelled field, which the spec §4.4 asked for. | `ReviewDialog.tsx:223` |
| D7 | Conflicts show the raw column name ("`description` was changed by both of you") and no values. "Keep mine" and "Take theirs" choose blind. | `ReviewDialog.tsx:282-336` |
| D8 | History shows `field: before → after` with raw column names and `JSON.stringify` objects. | `HistoryPanel.tsx:181-226` |
| D9 | Part rows show "…" until the whole company item list arrives. The page lies on first paint. | `Outline.tsx:680, 718` |
| D10 | The disabled primary button is a grey slab that looks broken. The real state ("All changes saved") is small grey text. | Screenshot 1 |
| D11 | Rollout: "Upgrade Selected" stays enabled with 0 jobs, and a click does nothing. No count, no select all. | `RolloutDialog.tsx:111, 177` |
| D12 | The spec commands are missing: multi-select, cut and paste, ⌘↵ review, presence ("Alex is editing"), and the "v6 draft, r4" label. | UI audit §5 |
| D13 | Selection is dead state. `select()` exists and nothing reads it, so no keyboard path reaches a row. | `store.ts:39`, `AddRowDialog.tsx:153` |
| D14 | Drag handles show on a phone, where a drag cannot work well. | Screenshot 9 |

### As a principal engineer

| # | Failure | Evidence | Your rule it breaks |
|---|---|---|---|
| E1 | Every field edit re-runs `planMethodChange` on the whole changeset. That is about 990 lines of planning over the full document, so each edit costs O(document × changes). | `store.ts:144`, `apply-changes.ts:57` | DSA, efficient structures |
| E2 | `Outline` and 5 other components subscribe to the whole `working` object. No row is memoized, so one edit re-renders the full tree. | UI audit §3 | Staff-level React |
| E3 | One `ValidatedForm` per open row, keyed by `resetKey`. Undo remounts every form and loses focus. The forms exist only for the field context. | `RowFields.tsx:82-107` | Concise, no needless layers |
| E4 | Client validation is `z.looseObject({})`: there is none. A bad value appears only at commit time. | `items.models.ts:1677` | API is truth, UI hints |
| E5 | Item names come from the realtime list of every item in the company, with every supersession. It loads just to label up to 50 rows. Tools, procedures and work centers also load whole tables. | `stores/items.ts:93-105`; data audit §3 | No over-fetching |
| E6 | `readMethodDocument` selects `*` on every row table, so the document carries audit columns the UI never reads. It also has no display labels, which forces E5. | `items.service.ts:12276, 12335` | PlanetScale: read what you need |
| E7 | Route loaders still read the old operation and material lists (part, tool and service make routes) and `tags`, which the editor does not use. | data audit §1 | No over-fetching |
| E8 | The browser's planner decides refusals (shared part, part off operation) as the user edits. The server decides them again at commit. Two rule engines can drift. | `apply-changes.ts` | API is the source of truth |
| E9 | Undo merges every field edit of one row into one step, so one ⌘Z takes back several edits. There is no redo. | `store.ts` `apply` | Correctness |
| E10 | `useState` copies of derived data in 4 places. | UI audit §3 | No state copies |
| E11 | The same logic repeats: the "not deleted" filter 6 times, key splitting twice, the paged list twice. Files run 543 and 750 lines. | UI audit §10 | Concise |

## Part 2: the design

### Principles

1. The workspace is the method. It gets the full width of a route, not a card.
2. The whole method fits on one screen: operations and their steps, tools and parts as one dense tree.
3. One selection drives one inspector. Editing happens in one place.
4. The server decides. The browser shows hints and the server's answer.
5. Each edit costs O(1): no re-planning, no re-render of the tree.

### The screen

```
┌ BUS-STR-001 · Method  v1 draft · r7   ● Alex is editing     [⋯] [History] [Review 3 changes ⌘↵] ┐
├───────────────────────────────────────────────┬──────────────────────────────────────────────────┤
│ Filter…                 [Expand] [Collapse]   │ Operation 20 · Weld bracket assemblies   CHANGED │
│ ▾ 10  Machine structural panels   CNC  0.75h  │ ─ General ─────────────────────────────────────  │
│     · 1 Deburr edges                          │ Description  [Weld bracket assemblies       ]    │
│     · 2 Inspect edges     ⚒ TL-PROBE          │ Process      [Welding ▾]  Work center [TIG ▾]    │
│ ▾ 20  Weld bracket assemblies ●   TIG   2h/pc │ ─ Time ────────────────────────────────────────  │
│     · 1 Tack weld                             │ Setup 0.5 h total   Labor 2 h/pc   Machine 0     │
│     ▸ 2 Full weld          ⬡ M4×8 ×48         │ ─ Steps (2) · Tools (0) · Parts (1) ──────────── │
│ ▸ 30  Hard anodize (Type III)  Supplier       │ ─ Work instruction ────────────────────────────── │
│ ▸ 40  Final assembly            3h/pc         │                                                  │
│ ── Parts issued to the whole method (5) ──    │                                                  │
│   MAT-AL7075-PLT  Aluminum 7075  4.5 LB       │                                                  │
├───────────────────────────────────────────────┴──────────────────────────────────────────────────┤
│ 3 changes · Draft saved 2 s ago      Undo ⌘Z  Redo ⇧⌘Z  Discard                                  │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Area | Content |
|---|---|
| Route | `x+/method+/$rootType.$rootId.tsx`: a full-width workspace with no item, job or quote side panels. The item, quote and job pages show a read-only method summary and an "Edit Method" button that links here. |
| Header | Record id, "Method", `v{version} draft · r{revision}`, the status, presence avatars, History, ⋯ (Discard, Where Used, Rollout on an Active version), and the primary "Review N changes ⌘↵". It is disabled with the label "No changes" when there are none. |
| Tree (left, resizable) | A virtualized `TreeView` with roving focus. Rows: operation (order, description, process, work center, the largest time with its label), step (name, type, tool and part chips), part (id, name, quantity with unit). Dirty marks are a coloured left rail plus a text label. Kit parts show their point of use. |
| Inspector (right) | The selected row only. Sections with labelled fields that commit on blur. Steps, tools and parts of an operation show as compact lists you can select. |
| Footer bar | Change count, draft state, Undo, Redo, Discard. |
| Selection | In the URL: `?node=operation:lin_x`. A refresh keeps it. Shift+click and ⌘+click select several; the inspector then shows bulk actions (Move to operation, Delete). |
| Keyboard | ↑↓ move, ←→ fold, Enter goes to the inspector, Esc goes back to the tree, N adds a sibling, ⌘X/⌘V moves, ⌫ deletes, ⌘Z/⇧⌘Z, ⌘↵ review. All are listed in `ShortcutHelp`. |
| Drag | dnd-kit with `KeyboardSensor`, pointer only on wider screens; on a phone, Move To replaces drag. |
| Review | A full-screen sheet. It groups by operation, with a "Before" and an "After" column per labelled field. The server dry run lists refusals beside their rows. The commit message field and Save sit at the bottom. |
| Conflicts | The same sheet. Each conflict shows three values: base, theirs (with author and time) and yours. You pick one per field. Save stays disabled until all are picked. |
| History | A side sheet listing commits. A click opens that commit in the same diff view as Review. |
| Where Used | A second tree mode: parts and tools as rows, operations as labelled columns, with a sticky first column. |
| Rollout | A tab of the version page: a table with a select-all box and a selected count. "Upgrade N jobs" is disabled at 0. |

### The architecture

**Server (the source of truth)**

1. `readMethodDocument` selects named columns only, and adds display labels in the same round trips: item `readableIdWithRevision`, name and unit; process, work center, tool and procedure names. It uses joins on the existing FK indexes, not extra queries.
2. New `POST …/commits/preview` runs the same `planMethodChange` on the server in a read-only transaction. It returns `{ diff, refusals, conflicts }` and writes nothing. Review calls it. The browser stops planning.
3. New `GET api+/items.search?q=&types=&limit=20` for the pickers: a keyset-limited ILIKE on `readableId` and `name`, company-scoped. Check the trigram index first. If none exists, plan a migration for one and ask before adding it.
4. Remove the dead loader reads: the old operation and material lists, `tags`, and unused configuration reads.

**Browser state (O(1) per edit)**

1. A normalized store: `rows: Map<key, Row>` from the document, plus an overlay `edits: Map<key, Map<field, value>>` and a list of structural ops (create, move, delete). A row selector reads `row ⊕ overlay` for its own key only.
2. Every leaf component subscribes to its own key with a stable selector. A field edit re-renders that row and the inspector, nothing else.
3. Undo and redo are a command stack of inverse ops, one entry per field commit.
4. The changeset for the draft and the commit is built from the overlay on demand, not kept in sync.
5. The draft PUT stays debounced at 2 s in a store action. No `useEffect` for data flow.
6. Light zod hints per entity (required description, number ≥ 0) mark a field red. The server stays the gate.

**Removed:** `apply-changes.ts` planning in the browser, `RowFields.tsx` forms, the per-row `ValidatedForm`, `resetKey`, `useItems` in the editor, `useState` copies.

## Part 2b: the clarity pass (mockup round 2)

The user's feedback on round 1: "better, but I am still not clear on what I am seeing. Make sure this is crystal clear and intuitive so that we can easily figure out how to use this at a glance."

### Why round 1 is not clear at a glance

| # | Problem | Where |
|---|---|---|
| C1 | The page never says what it is. "Method" means nothing to a new user, and nothing summarizes the method. | Header |
| C2 | Bare numbers. "10", "1", "4 h / pc" and "Task" have no column names. An operation row and a step row look almost the same. | Tree |
| C3 | Change marks have no key. A coloured bar, "CHANGED", "MOVED" and a red triangle each need a guess. | Tree |
| C4 | Jargon: "v1 draft · r7", "r8", "Before (r7)", "Parts issued to the whole method", "Editor · API". | Header, Review, History |
| C5 | The way to work is not shown: select a row, edit on the right, then review and save. Nothing says that edits are not live yet. | Whole page |
| C6 | The tree and the inspector do not look linked. The selected row is only a grey band. | Tree and inspector |
| C7 | A refused change is visible only as a small triangle until you open Review. | Tree |
| C8 | Conflict cards do not look like choices. "Take theirs" and "Keep mine" are grey text. | Conflict sheet |
| C9 | The buttons do not say their result: "Review" (and then?), "Discard" (what?). | Header, footer |

### The fixes

1. **Header in plain words.** Title: "BUS-STR-001 · How it is made". Subtitle: "5 operations · 7 steps · 5 materials". Status pill: "Version 1 · Draft". Presence: "Alex Rivera is also editing".
2. **An unsaved-changes bar** under the header when the draft has changes: "4 unsaved changes. Nothing changes on the shop floor until you save." It holds a key of chips that also filter the tree: `● 2 edited` `● 1 new` `● 1 moved` `▲ 1 can't be saved`. The primary button becomes "Review and save".
3. **A first-visit guide** in the empty inspector: 1 Select an operation or step. 2 Change it here. 3 Review and save. It also shows when nothing is selected.
4. **Tree with column headers:** Operation, Work center, Time per piece, Steps. Operation rows get a light band and an "Op 10" prefix. Step rows hang from a vertical guide line, with a step-type icon and the type as text.
5. **Change marks in words:** "Edited", "New", "Moved from Op 40", "Can't be saved". Each has the same colour as its key chip. Hover shows the fields that changed.
6. **Visible selection link:** the selected row gets a solid left bar and a small arrow toward the inspector. The inspector heading reads "Editing Operation 20".
7. **Materials** replaces "Parts issued to the whole method", with an "Issued to" column (Whole method or Op 40).
8. **Review sheet:** title "Review and save 4 changes". Columns: "Saved now", "After you save". A one-line sentence explains each change ("Labor time per piece goes from 2 h to 1.75 h").
9. **Conflict sheet:** title "Alex Rivera changed the same field. Choose which value to keep." The choices become radio cards with button labels: "Keep the original", "Use Alex's", "Use yours".
10. **History:** "Revision 7", "in Carbon" or "through the API", and a plain summary per revision.
11. **Footer:** "Undo last change", "Redo", "Discard all changes" (with a confirm step). Shortcut keys move into tooltips and a "Keyboard shortcuts (?)" link.

### Proof that it is clear: a cold-read test

1. Give the new screenshots to a fresh subagent with no context.
2. Ask it what each screen is for, what every mark and number means, and how to change the labor time of op 20 and save it.
3. Fix each wrong or unsure answer in the mockup.
4. Repeat until the answers are right. Then send the screenshots to the user, with the subagent's answers as evidence.

## Part 2c: instructions, the shop floor preview and the partition (mockup round 3, approved)

The user asked for easier work-instruction editing and a preview that shows _exactly_ what operators see, with sample data to click through. The user then asked for better step lines and a draggable partition. The mockup was approved with both, and so was moving the operator screen into a shared package.

### Instruction editor

- Each operation and each step has one rich-text instruction, edited in the inspector with the existing tiptap editor (`@carbon/tiptap`).
- Toolbar: Heading, Bold, Numbered, Bullet, Caution, Photo, Tool or part (`@`). Caution and Photo reuse nodes the MES already renders. A mention names a tool or a part by its record.
- An instruction edit is one more field edit in the store: it saves with the draft and commits with the other changes.

### Shop floor preview

- A full-screen sheet opened from the header, from an operation or from a step. Left: a compact editor of the operation (instruction, steps with name, type, limits and their own instruction). Right: the operator screen in a tablet or phone frame, scaled to fit.
- The operator screen is drawn by `@carbon/shop-floor`, a new package with the MES Instructions view (`OperationInstructions`, `StepRow`, `WorkInstruction`). The MES renders the same components with its real handlers; the preview passes a sample job (J-1042, 25 pieces) and in-memory handlers. Nothing is recorded.
- The package components are presentational: data and callbacks in, no fetchers, no Supabase, no routes. The MES keeps its fetchers and passes them as callbacks.
- Measurement limits are checked by the same pure function in the package (`measurementInRange`), used by the MES and the preview.

### Tree rows and the partition

- One unbroken rail per operation, from its chevron through numbered step nodes to a dashed "Add step N" node.
- The tree and the inspector are split by a `role="separator"` partition. Drag resizes; past a threshold a pane snaps to a 48 px slice, at the edge it hides. Never both. A pane button and `[` / `]` collapse and restore; double-click or Enter resets; arrows move it.
- The list slice shows the operation numbers with change dots and selects on click. Layout is kept in `localStorage` (`method-editor-layout:v1`), read once.
- Columns drop by container width (`@container`), not by viewport.

## Part 3: tasks

Build order. Tasks 1–3, P and 4 are independent and run in parallel; the rest depend on them.

1. **Server read.** Named columns and labels in `readMethodDocument`. Test: the document has labels and no audit columns.
2. **Server preview.** `previewMethodCommit` and `POST …/commits/preview`: `planMethodChange` in a read-only transaction, returning `{ diff, refusals, conflicts }`. Test: a refused change returns the refusal and writes nothing.
3. **Item search.** `api+/items.search.ts`, company-scoped, limited, keyset ordered. Check the index first; ask before a migration.
P. **`@carbon/shop-floor`.** Move the MES Instructions view into the package as presentational components; the MES renders them with its handlers. Add the package to both Lingui catalogs. MES behaviour stays the same.
4. **Store.** `MethodEditor/state/`: rows map, field overlay, structural ops, command undo and redo, changeset on demand, debounced draft save. Pure tests.
5. **Workspace route.** `x+/method+/$rootType.$rootId.tsx`, permission by root type; summary card and "Edit method" on the item, quote and job pages.
6. **Tree and partition.** `MethodTree.tsx` (rail rows, roving focus, URL selection, drag) and `WorkspaceSplit.tsx`.
7. **Inspector and instruction editor.** One section per entity; fields commit on blur; the tiptap toolbar.
8. **Changes bar and commands.** Count chips, undo, redo, discard, shortcuts, multi-select.
9. **Review and conflicts** on the server preview.
10. **Shop floor preview** sheet on `@carbon/shop-floor`.
11. **History, Where Used and Rollout** on the shared diff view.
12. **Delete the old UI** and its imports.
13. **Docs and catalogs**: items `AGENTS.md`, spec §8, `lingui:extract`, translate.

## Verification

1. Typecheck `erp` and `mes` once, then `pnpm run generate:mcp` and the conformance gate.
2. `cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor`, and the package's tests.
3. `cd tests && pnpm exec vitest run integration/items integration/production integration/sales`.
4. Browser at 1440, 1024 and 390 px, when a stack can run: edit, add, keyboard, conflict, preview, partition.
5. One document read on first load; no item list loaded.
