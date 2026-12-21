---
paths:
  - "apps/erp/app/**"
  - "apps/mes/app/**"
  - "packages/react/src/**"
  - "packages/form/src/**"
  - "packages/jobs/src/**"
  - "packages/utils/src/**"
---

# Date and time handling

Applies whenever code parses, formats, compares or does arithmetic on a date or time.

## Do

- Use `@internationalized/date` and the `@carbon/utils` date helpers for every parse, format and calculation. A JS `Date` applies the runtime time zone: a date stored as midnight UTC shows a day early west of UTC, and `setMonth` on Jan 31 overflows to March.
- Show a date with `formatDate(value, options?, locale)` (`@carbon/utils`). It parses with `parseDate`, so there is no time-zone shift. A PDF or its email uses `formatDocumentDate(value, formats)` (`@carbon/documents/utils`) instead: it prints in the company's format, not the reader's.
- Parse a timestamp with `parseAbsolute(str, timeZone)`; parse a `YYYY-MM-DD` with `parseDate(str)`.
- Add time with `.add({ days })`, `.add({ months })` or `.add({ years })`; it clamps month-ends.
- Compare with `a.compare(b)`; get the weekday with `getDayOfWeek(date, "en-US")` (0 is Sunday).
- Get a day boundary with `fromDate(d, tz).set({ hour: 0, minute: 0, second: 0, millisecond: 0 })`.
- Write an instant column with `zdt.toAbsoluteString()`, or `datetime.timestamp()` for now.
- In server code (`*.service.ts`, `*.server.ts`, `packages/jobs`, route `loader` and `action` bodies) use `datetime` from `@carbon/utils`: `datetime.timestamp()` for an instant, `datetime.today(tz)` and `datetime.now(tz)` in an explicit time zone, `datetime.businessDay(instant, tz)` for the day an instant falls on, `datetime.weekBounds(tz, offset?)` for a Monday-to-Sunday window.
- Resolve the zone with `getCompanyTimeZone` for ledger dates (posting dates, periods, sequences, aging) or `getLocationTimeZone` for operations (scheduling, shifts, MES, expiry). Both are in `@carbon/database` and take a Supabase client or a Kysely handle.
- In SQL, use `company_today(company_id)` or `location_today(location_id, company_id)` for a business date. A read-only view that shows "overdue" may still compare against `CURRENT_DATE`.
- In the browser, `today(getLocalTimeZone())` is right for display and pickers. A form default that is saved as a business date (`postingDate`, `orderDate`, `dateIssued`, …) uses `useCompanyToday()` from `~/hooks`.
- For a `timestamptz` column that holds a date (stored as midnight UTC, such as `nextDueAt`), take the date part first: `value.slice(0, 10)` for `formatDate` and for a `DatePicker`'s value.
- Carry a `ZonedDateTime` through recurring-date arithmetic.
- Build an instant from a local wall time with `toZoned` and its default `"compatible"` disambiguation: a time in a spring-forward gap moves forward, and one in a fall-back overlap takes the first occurrence. Pass another disambiguation only when the domain needs it.
- Keep Inngest crons on UTC and work out each company's or location's day inside the run. A job that must fire at a local wall time computes its next instant per zone with `toZoned`.
- Normalize a timestamp read through Kysely before you send, slice or compare it: it is a JS `Date` although the types say `string`. DATE columns arrive as strings (`numeric-precision.md` → "Runtime type decoding").

## Never

- Never use `new Date(...)`, `toLocaleDateString`, `setDate`/`setMonth`/`setFullYear`/`setHours`, `getDay` or `<` on `Date`s for anything a user reads as a date.
- Never build midnight by string-joining `T00:00:00` and an offset. In some zones midnight does not exist on the transition day; `CalendarDate.toDate(tz)` gives the day's real first instant.
- Never assume a day is 24 hours or a week 168. Do duration arithmetic on instants or calendar arithmetic on `CalendarDate`, never a mix.
- Never hand-roll a week window; use `datetime.weekBounds`.

### Narrow exception

A raw `new Date()` or epoch milliseconds is acceptable only to compare absolute instants that do not depend on a zone, such as `Date.parse(isoTimestamp)` to order events by when they happened. Never for anything a user reads as a calendar date.

## Enforced by a check

- No `getLocalTimeZone()` or `toISOString()` day-slicing in server code: `no-local-timezone`. Route modules are scanned without their client parts (`ci/checks/src/sources/server-files.ts`).

## Copy from

- A date column in a table: `formatDate` in `JournalEntriesTable`.
- A date stored as a timestamp, seeded into a picker: `apps/erp/app/routes/x+/resources+/scheduled-maintenance.$scheduleId.tsx`.
- Day boundaries in a zone: `startOfDay` / `endOfDay` in `apps/mes/app/utils/display.ts`.
- A week window: `getWeeklyHoursForEmployees` in `apps/erp/app/modules/people/people.service.ts`.
- Recurring dates: `advanceByFrequency` in `packages/jobs/src/inngest/functions/scheduled/dispatch.ts`.
- Normalizing a Kysely date: `toPostingDateString` in `packages/ee/src/accounting/core/posting.ts`.
- The time-zone edge cases: "DST and exotic-zone stress" in `packages/utils/src/datetime.test.ts`.

## See also

- `.claude/rules/numeric-precision.md` — runtime type decoding
- `packages/utils/AGENTS.md`
