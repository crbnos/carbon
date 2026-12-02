# Permission foundations — review fixes

> Source: `.context/review/thermo-nuclear-review.md` (and the slice files beside it).
> Branch: `fix/permission-foundations`. Nothing is committed.

## Decisions

| # | Decision |
|---|---|
| D1 | Role FK: drop the old single-column `employee_employeeTypeId_fkey` in `20261202093115`. The composite key is the only link. |
| D2 | MES timesheets: the posting admits your own time on company membership. Another person's time needs Projects › Projects: Edit, the rule the ERP operation uses. The MES keeps posting as the operator. |
| D3 | Complete and the end scan: the material issue is a side effect of Complete (cross-page rule 3). It posts as the system after the Complete gate passes. The end scan is gated on Complete, as the Complete form is. Reaching the target closes the operation under that gate; only Finish (close early) needs Edit. |

## Slices (one agent each, disjoint files)

- [x] **A — MES / console.** Blockers 1–3. `erpPosting` takes a required client; delete `erpPostingAs`. Remove the duplicate machine check. Move the MES shell PIN lookup after the access check. API-key callers of MES routes. Console id check `=== companyId` in the ERP layout. `system-status` for unpinned terminals. `companyHasPlan` `_client`. A test that fails if the operator-client wiring is reverted. Docs: `projects-system.md`, `mes-job-operation-ui.md`, `authentication-system.md`.
- [x] **B — grants and roles.** Blocker 6. One Admin-role helper. Split `writeAccessGrants` into named guards; always lock Admins first; `forNoKeyUpdate`. Self-lockout check only when the write touches the actor. Bulk: smaller step, actor claims once, one actor builder. `useLevelWord` from `LEVEL_ACTION`. Role editor loads one count. Remove `as any`. Rename `deactivate-employee.ts`. Cache-epoch test. Docs.
- [x] **C — exact reads, search, service functions.** `ctx.refusal(gate)` replaces `ctx.can` + `ctx.refuse`; one `forbidden` shape. One exact-page helper; remove the dead branch. MCP metadata for two-page gates. Expected RLS refusals log at warn. Search filters in the query; item page not from `tags[0]`. Narrow `journal-reads-reviewed`; delete `getJournalSyncCompleteness`. Real tests for the gate constants. Docs.
- [x] **D — cross-page writes, refusals, accounting.** Blocker 5 (run Documents reads only run journals) and blocker 7 (hide the drill-down without Journal Entries). One `needsAccess` sentence builder with `Intl.ListFormat`; move it out of `error-reason.ts`. One item create gate. Delete or wire `requireAffected`. Intercompany: one transaction, derive the source company, refuse source = target and debit = credit, test the foreign-account guard. `canClock`. `file+` refusals and refused POSTs. GL card on the hub. Docs and spec body.
- [x] **E — migrations and database.** Blocker 4 (D1). Admin role rename refused for API roles. Customer/supplier location read rule performance. Record the rows `084710` deletes. Fix the false comments. SQL test headers and the missing cases. Regenerate the authz migration and types. Docs.

## Lead-only, after the slices

- [x] `pnpm run generate:types` (if E changed schema), then `pnpm exec turbo run typecheck --filter=erp` and the other touched packages.
- [x] `pnpm run lint`, `pnpm exec oxfmt --check`, `pnpm --filter @carbon/checks exec vitest run src/run.test.ts`.
- [x] `pnpm generate:mcp`, `pnpm check:manifest`.
- [x] Scoped tests per slice.
