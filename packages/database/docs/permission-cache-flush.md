# Permission cache flush

A migration can change anyone's claims, and it cannot reach the Redis claims cache. So every deploy asks the jobs to drop every cached claim after migrations apply. The cache itself is in `packages/auth/AGENTS.md`.

## The rules are the test titles

```bash
cd apps/erp && pnpm exec vitest list app/utils/inngest-self-sync
cd packages/auth && pnpm exec vitest list src/services/users-claims-cache
```

- The CI sends are tested with `node --test`: `ci/src/inngest.test.ts`.

## Rules no test proves yet

- The migrations step (`ci/src/migrations.ts`) queues the flush per workspace that has an Inngest event key, after the seed and the one-off scripts. The self-host `deploy.sh migrate` sends it too.
- The new ERP sends the flush again right after its boot Inngest self-sync succeeds (`syncInngestThenFlush`). The migrations step is not ordered against the apps deploy, so its event can reach an ERP with no `permission-cache-flush` function yet, and Inngest drops it. `sst deploy` does not wait for the new tasks, so the task that registered sends, not CI.
- The ERP's event id is `permission-cache-flush:<CARBON_COMMIT_SHA>`, so all tasks of one build give one flush (`permissionCacheFlushEvent`).
- A Vercel ERP has no self-sync: `ci/src/post-deploy.ts` sends its flush after the Inngest PUT succeeds.
- `crbn migrate` clears the local slot's Redis directly, with no event.
- A send that fails or is skipped only warns, at every send point. Cached claims expire within the hour.

## Where to start reading

- The event: `PERMISSION_CACHE_FLUSH_EVENT` (`packages/lib/src/events.ts`). `deploy.sh` and `ci/src/inngest.ts` spell its name out.
- The job: `permissionCacheFlushFunction` (`packages/jobs/src/inngest/functions/tasks/permission-cache-flush.ts`), which calls `flushAllClaims`.
- The CI send: `queuePermissionCacheFlush` (`ci/src/inngest.ts`).
