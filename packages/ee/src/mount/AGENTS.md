# Mount

The Mount quality system integration: Carbon pushes customers, suppliers and parts, and runs the NC loop, which sends issues to Mount as non-conformances and completes them in Carbon when Mount closes them.

## The rules are the test titles

```bash
cd packages/ee && pnpm exec vitest list src/mount
cd tests && pnpm exec vitest list integration/quality/issue-complete-with-disposition.test.ts
```

## Rules no test proves yet

- The NC loop runs only when `ncSync` is true and `metadata.nc` parses (`readMountNcConfig`). A missing value is off.
- NCs are sent from two minutes before the first run after the switch went on (`ncStartedAt`, set by `loadMountNcState`), never from the setup.
- A create that Mount answers 409 adopts the NC with that number (`findIssuesByIdentifier`), so a lost answer never sends twice.
- Each due completion reads its Mount NC again just before it runs (`prepareDueMountNcCompletions`).
- A completion refused by Carbon's rules becomes Ready to complete with the reason; an internal failure stays due and runs again next minute.

## Where to start reading

- Push: `runMountPublishBatch` (`packages/ee/src/mount/lib/run.ts`), `pushCompanyToMount` and `pushItemToMount` (`packages/ee/src/mount/lib/push.ts`).
- NC setup: `runMountNcSetup` (`packages/ee/src/mount/lib/nc-setup.ts`). The matches it stores are `MountNcConfigSchema` (`packages/ee/src/mount/lib/nc-types.ts`).
- What Carbon sends: `toCarbonNcForMount`, `buildCreateBody` and `buildOwnedFields` (`packages/ee/src/mount/lib/nc-payload.ts`).
- What a read of Mount decides: `decideMountNcRead` (`packages/ee/src/mount/lib/nc-read.ts`). It is pure and returns the new link and its effects.
- The run: `sendNewMountNcs`, `readMountNcs`, `prepareDueMountNcCompletions`, `recordMountNcCompletion` (`packages/ee/src/mount/lib/nc-run.ts`), called by `packages/jobs/src/inngest/functions/integrations/mount-nc-sync.ts`.
- The completion in Carbon: the `complete-issue-with-disposition` posting, `completeIssueWithDisposition` (`apps/erp/app/modules/quality/quality.service.ts`).

## Domain terms

- Link — an NC's `externalIntegrationMapping` row (`entityType` `nonConformance`). Its metadata is `MountNcLinkSchema`: Mount's last-read state, the completion, a flag, a send problem, a warning. An unsent NC with a failed send keeps a row with no external id.
- Owned fields — the fields Carbon writes after the create: parts, customer, supplier, quantity, serials. Sent again only when their hash changes. Title, description and severity are sent once.
- Closure disposition — a Mount enum field that setup creates. Each value maps to an action (`MOUNT_NC_DISPOSITION_ACTIONS`): Use As Is, Rework, Scrap of serial units, or a person.
- Ready to complete — a Mount close Carbon cannot act on: no disposition, an unmatched one, one that needs a person, or a refusal.

## Never

- Write an NC field a Mount user owns after the create.
- Set a disposition on a part a person already decided: the posting refuses the whole completion.
- Read a Mount issue by id: Mount refuses by-id GETs. Read through a list with `id eq` (`listIssues`).
- PATCH a production order's NC list without reading it first: the PATCH replaces the list.

## How it connects

- jobs — `mount-nc-sweep` fires `carbon/mount-nc-sync` every minute per enabled company; `mount-publish` and `mount-sweep` push records.
- erp — the integration page's Non-conformances tab and the issue page's Mount panel read `getMountNcOverview` and `getMountNcPanel` (`packages/ee/src/mount/lib/nc-status.ts`) through `apps/erp/app/routes/api+/integrations.mount.nc-overview.ts` and `apps/erp/app/routes/api+/integrations.mount.nc.$id.ts`.
