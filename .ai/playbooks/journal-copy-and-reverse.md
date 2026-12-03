# Journal Entry: Copy Entry and Reverse on a date

Last tested: 2026-12-01
Route: /x/journal-entry/{journalId}/details

## Prerequisites
- The company has an accounting cutover (the dev seed's Carbon Development does: 2026-01-01).
- A Posted manual journal. The dev seed has JE-SEED-002 (with two dimension values on its 6060 line)
  and JE-SEED-003. Find ids: `select id, "journalEntryId" from journal where "sourceType"='Manual' and status='Posted'`.
- A reversal can be done once per journal, so pick a journal not yet Reversed (or Copy one, Post the copy, and reverse that).
- Reverse needs Edit on journal entries; the dev test user has it.

## Steps
### 1. Copy Entry
- Open the journal page, click the header's "More options" button (⋯), pick menuitem "Copy Entry".
- Verify: the URL changes to a new journal's details page; it is Draft, dated company today, with the
  original's description, lines, amounts and dimension chips. The original is still Posted.
- On a Draft, edit the description without saving, then Copy Entry: a "Save before copying" dialog
  opens. "Save Draft" saves; Copy Entry then copies the saved entry, edits included.

### 2. Reverse dialog and date guard
- On a Posted journal, ⋯ → "Reverse Entry". A dialog "Reverse {JE}" opens with a "Reversal Date" field
  defaulting to today.
- Open the calendar ("Open calendar Reversal Date"), go back to the original's month: days before the
  original's posting date are disabled; its posting date reads "First available date". Days after the end of
  the current month (or of the original's month, when later) are disabled too.

### 3. Reverse on a chosen date
- In the calendar, click the day gridcell (e.g. "…, November 30, 2026").
- Check the DIALOG's input: `document.querySelector('[role=dialog] input[name=postingDate]').value`.
- Submit with requestSubmit on the dialog's form (`[role=dialog] form`), NOT a click.
- Verify: the dialog closes, the status reads Reversed, Documents lists the "Reversing entry".
  In the database the reversal is Posted on the chosen date with negated lines and the same dimensions.

## Selector Notes
- The page's own journal form also has an `input[name=postingDate]`: always scope to `[role=dialog]`.
- At a 1280×577 viewport the calendar popover opens upward and its month header is cut off;
  `agent-browser set viewport 1280 1000` first.
- Day gridcells are found in a full `agent-browser snapshot` (not `-i`).

## Common Failures
- Reading `document.querySelector('input[name=postingDate]')` returns the journal's own date, not the
  reversal date — scope to the dialog.
- The copy's success toast fades within a few seconds; check it right after the click.
