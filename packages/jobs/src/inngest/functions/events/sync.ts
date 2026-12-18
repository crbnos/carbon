// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { EventSchema } from "@carbon/database/event";
import {
  isAccountingSyncEnabled,
  ProviderID,
  SpendProviderID
} from "@carbon/ee/accounting";
import { groupBy } from "@carbon/utils/object";
import { z } from "zod";
/**
 * SYNC event handler — v5 reconciler shape
 * (.ai/specs/implemented/2026-08-12-accounting-sync-reconciler-unification.md, D3).
 *
 * Events are HINTS, not decisions: a DB write on a subscribed table means
 * "reconcile this entity now". The handler maps table → entity type,
 * dedupes the batch into refs, and hands them to the SAME
 * `reconcileEntities` executor the outbound sweep uses — the decision of
 * whether anything should happen lives in ONE place
 * (computeReconcileDecision), derived from current state, never from the
 * event's old/new delta.
 *
 * Deleted with v5 (their failure classes are unrepresentable now):
 * - the completed-row cooldown on this path (an unchanged entity reconciles
 *   to nothing by state; a changed one enqueues immediately);
 * - `isStatusTransitionEvent` routing (no cooldown to bypass);
 * - the per-table journal/payment decision branches (state-shaped in D1).
 *
 * DELETEs remain logged-and-skipped (DELETE sync is unimplemented; a
 * deleted row also reconciles to nothing by construction).
 */
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";
import { runIsolatedCompanyStep } from "../integrations/accounting-auth-failure";
import {
  type DrainSummary,
  drainSyncOperations,
  getSyncOperationActor
} from "../integrations/accounting-sync-operations";
import type { ReconcileRef } from "../integrations/reconcile";
import {
  type ReconcileSummary,
  reconcileEntities
} from "../integrations/reconcile-executor";
import {
  type ResolvedSyncProvider,
  resolveSyncProvider
} from "../integrations/sync-provider";
import { loadIntegrationTopology } from "../integrations/topology";
import { getEntityTypeFromTable } from "./sync-tables";

type DrainStepSummary = DrainSummary & {
  followUp?: NonNullable<ResolvedSyncProvider["afterCreate"]>["event"];
};

const SyncRecordSchema = z.object({
  event: EventSchema,
  companyId: z.string(),
  handlerConfig: z.object({
    // Any sync provider, not just accounting: Ramp's outbound pushes run on
    // this handler too (its subscriptions carry `provider: "ramp"`).
    provider: z.union([z.nativeEnum(ProviderID), z.nativeEnum(SpendProviderID)])
  })
});

const SyncPayloadSchema = z.object({
  records: z.array(SyncRecordSchema)
});

export type SyncPayload = z.infer<typeof SyncPayloadSchema>;

export const syncFunction = inngest.createFunction(
  {
    id: "event-handler-sync",
    retries: 3,
    triggers: { event: "carbon/event-sync" }
  },
  async ({ event, step, runId, logger }) => {
    const payload = SyncPayloadSchema.parse(event.data);

    logger.info("Processing sync events", { count: payload.records.length });

    // Scopes the ledger idempotency keys to this delivery: Inngest retries
    // reuse the same event id (absorbed), later deliveries get fresh keys
    const reconcileScope = event.id ?? runId;

    const results = {
      reconciled: [] as Array<
        { companyId: string; provider: string } & ReconcileSummary
      >,
      drains: [] as Array<{
        companyId: string;
        provider: string;
        drain: DrainSummary["groups"];
      }>,
      failed: [] as { recordId: string; error: string }[],
      skipped: [] as { recordId: string; reason: string }[]
    };

    // Group records by (companyId, provider) for efficient batch processing
    const byCompanyProvider = groupBy(payload.records, (r) => {
      const companyId = r.companyId;
      const provider = r.handlerConfig.provider;
      return `${companyId}:${provider}`;
    });

    const kysely = getJobDatabaseClient();
    const client = getCarbonServiceRole();

    for (const [key, records] of Object.entries(byCompanyProvider)) {
      const [companyId, provider] = key.split(":");

      if (!companyId || companyId === "undefined" || !provider) {
        for (const r of records) {
          results.skipped.push({
            recordId: r.event.recordId,
            reason: "Missing companyId or provider"
          });
        }
        continue;
      }

      // Step 1: reconcile the hinted entities (checkpointed so a retry
      // replays the outcome; enqueue/terminal writes are idempotent by
      // ledger key, so re-runs cannot duplicate work)
      type ReconcileStepSummary = {
        aborted: boolean;
        summary: ReconcileSummary | null;
        failed: { recordId: string; error: string }[];
        skipped: { recordId: string; reason: string }[];
      };

      const reconcileSummary = (await step.run(
        `reconcile-${companyId}-${provider}`,
        async () => {
          const stepSummary: ReconcileStepSummary = {
            aborted: false,
            summary: null,
            failed: [],
            skipped: []
          };

          try {
            const resolved = await resolveSyncProvider(
              client,
              companyId,
              provider
            );
            if (!resolved) {
              for (const r of records) {
                stepSummary.skipped.push({
                  recordId: r.event.recordId,
                  reason: `Integration '${provider}' is not connected`
                });
              }
              return stepSummary;
            }
            // Sync is still off on this integration (it is being set up):
            // record nothing, so turning it on starts from a clean ledger.
            if (!isAccountingSyncEnabled(resolved.metadata)) {
              for (const r of records) {
                stepSummary.skipped.push({
                  recordId: r.event.recordId,
                  reason: `Sync is turned off for '${provider}'`
                });
              }
              return stepSummary;
            }

            const seen = new Set<string>();
            const refs: ReconcileRef[] = [];
            for (const r of records) {
              const entityType = getEntityTypeFromTable(
                r.event.table,
                (r.event.new ?? r.event.old ?? null) as Record<
                  string,
                  unknown
                > | null
              );
              if (!entityType) {
                stepSummary.skipped.push({
                  recordId: r.event.recordId,
                  reason: `Table '${r.event.table}' has no entity mapping`
                });
                continue;
              }
              if (r.event.operation === "DELETE") {
                stepSummary.skipped.push({
                  recordId: r.event.recordId,
                  reason: "DELETE operations not yet implemented"
                });
                continue;
              }
              if (
                r.event.operation !== "INSERT" &&
                r.event.operation !== "UPDATE"
              ) {
                continue;
              }
              const refKey = `${entityType}:${r.event.recordId}`;
              if (seen.has(refKey)) continue;
              seen.add(refKey);
              refs.push({
                entityType: entityType as ReconcileRef["entityType"],
                entityId: r.event.recordId
              });
            }

            stepSummary.summary = await reconcileEntities({
              client,
              topology: await loadIntegrationTopology(client, companyId),
              database: kysely,
              companyId,
              providerId: provider,
              integrationMetadata: resolved.metadata,
              // A spend provider's effective config lives on the provider, not
              // under `metadata.syncConfig` — see `reconcileEntities`.
              provider: resolved.provider,
              createdBy: getSyncOperationActor({
                updatedBy: resolved.updatedBy
              }),
              scope: reconcileScope,
              refs
            });
          } catch (error) {
            logger.error("Failed to reconcile sync events for {key}", {
              key,
              error
            });
            stepSummary.aborted = true;
            for (const r of records) {
              stepSummary.failed.push({
                recordId: r.event.recordId,
                error: error instanceof Error ? error.message : "Unknown error"
              });
            }
          }

          return stepSummary;
        }
      )) as ReconcileStepSummary;

      results.failed.push(...reconcileSummary.failed);
      results.skipped.push(...reconcileSummary.skipped);
      if (reconcileSummary.summary) {
        results.reconciled.push({
          companyId,
          provider,
          ...reconcileSummary.summary
        });
      }

      // The integration could not be resolved — there is nothing to drain
      // for this group (matches the pre-ledger behavior of recording the
      // failure without failing the run)
      if (reconcileSummary.aborted) continue;

      // Step 2: drain — claim Pending operations (including UI retries and
      // stale In Flight rows) and run the entity syncers. A throw re-runs
      // the step; claim/complete are idempotent so retries cannot
      // duplicate work. Isolated, so one integration's rate limit or dead
      // grant never stops the drains after it; the crons count a dead grant.
      const drained = await runIsolatedCompanyStep<DrainStepSummary>({
        step,
        client,
        id: `drain-${companyId}-${provider}`,
        target: { companyId, providerId: provider },
        countAuthFailure: false,
        fn: async () => {
          const resolved = await resolveSyncProvider(
            client,
            companyId,
            provider
          );
          if (!resolved)
            return {
              claimed: 0,
              completed: 0,
              failed: 0,
              skipped: 0,
              groups: []
            };

          const summary = await drainSyncOperations({
            client,
            database: kysely,
            companyId,
            integration: provider,
            provider: resolved.provider,
            integrationMetadata: resolved.metadata,
            topology: await loadIntegrationTopology(client, companyId),
            only: resolved.drainOnly
          });
          const { afterCreate } = resolved;
          const created = summary.groups.some(
            (group) =>
              group.entityType === afterCreate?.entityType &&
              group.result.results.some((item) => item.action === "created")
          );
          return {
            ...summary,
            followUp: created ? afterCreate?.event : undefined
          };
        }
      });
      if (!("groups" in drained)) continue;
      const drainSummary = drained;

      for (const group of drainSummary.groups) {
        logger.info("Sync result", {
          entityType: group.entityType,
          direction: group.direction,
          result: group.result
        });
      }

      if (drained.followUp) {
        await step.sendEvent(`follow-up-${companyId}-${provider}`, {
          name: drained.followUp,
          data: { companyId }
        });
      }

      results.drains.push({
        companyId,
        provider,
        drain: drainSummary.groups
      });
    }

    logger.info("Sync function completed", {
      reconciled: results.reconciled.length,
      failedCount: results.failed.length,
      skippedCount: results.skipped.length
    });

    return results;
  }
);
