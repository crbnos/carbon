// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  type AccountingProvider,
  ATTACHMENT_ENTITY_TYPES,
  type AttachmentDocumentEntityType,
  getAccountingIntegration,
  getAttachmentBackfillFrom,
  getAttachmentBackfillRefusal,
  getProviderIntegration,
  isAttachmentSyncEnabled,
  ProviderID,
  type SyncContext,
  SyncFactory
} from "@carbon/ee/accounting";
import { getLogger } from "@carbon/logger";
import { chunkArray } from "@carbon/utils/arrays";
import { sql } from "kysely";
import z from "zod";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";
import {
  drainSyncOperations,
  enqueueSyncOperations,
  getSyncOperationActor
} from "./accounting-sync-operations";
import { loadIntegrationTopology } from "./topology";

const log = getLogger("jobs", "accounting-attachment-backfill");

const AttachmentBackfillPayloadSchema = z.object({
  companyId: z.string(),
  provider: z.enum(ProviderID)
});

export type AccountingAttachmentBackfillPayload = z.input<
  typeof AttachmentBackfillPayloadSchema
>;

const BATCH_SIZE = 25;

type BackfillPlan = {
  skippedReason: string | null;
  documents: {
    documentEntityType: AttachmentDocumentEntityType;
    ids: string[];
  }[];
};

/**
 * The documents of one type in the ledger and dated on or after `from` (the
 * issue date, else the posting date), oldest first. A voided document is left
 * out: its files have no use in the ledger.
 */
export async function listLedgerDocumentIds(
  database: SyncContext["database"],
  args: {
    companyId: string;
    integration: string;
    documentEntityType: AttachmentDocumentEntityType;
    from: string;
  }
): Promise<string[]> {
  const documentDate = sql<string>`coalesce("document"."dateIssued", "document"."postingDate")`;
  const mapped = database
    .selectFrom("externalIntegrationMapping as mapping")
    .where("mapping.companyId", "=", args.companyId)
    .where("mapping.integration", "=", args.integration)
    .where("mapping.entityType", "=", args.documentEntityType)
    .where("mapping.externalId", "is not", null);
  const rows =
    args.documentEntityType === "invoice"
      ? await mapped
          .innerJoin("salesInvoice as document", (join) =>
            join
              .onRef("document.id", "=", "mapping.entityId")
              .onRef("document.companyId", "=", "mapping.companyId")
          )
          .select("mapping.entityId")
          .where(documentDate, ">=", args.from)
          .where("document.status", "!=", "Voided")
          .orderBy(documentDate, "asc")
          .orderBy("mapping.entityId", "asc")
          .execute()
      : await mapped
          .innerJoin("purchaseInvoice as document", (join) =>
            join
              .onRef("document.id", "=", "mapping.entityId")
              .onRef("document.companyId", "=", "mapping.companyId")
          )
          .select("mapping.entityId")
          .where(documentDate, ">=", args.from)
          .where("document.status", "!=", "Voided")
          .orderBy(documentDate, "asc")
          .orderBy("mapping.entityId", "asc")
          .execute();
  return rows.map((row) => row.entityId);
}

/**
 * "Send files for earlier documents": queue the files of every invoice and
 * bill already in the ledger from the company's chosen date, and drain them.
 * Each document's operation reads the ledger's files first, so a file already
 * there is never sent twice, and a rerun only fills the gaps.
 */
export const accountingAttachmentBackfillFunction = inngest.createFunction(
  {
    id: "accounting-attachment-backfill",
    retries: 3,
    // One at a time per company: two runs would queue the same documents.
    concurrency: { key: "event.data.companyId", limit: 1 },
    triggers: { event: "carbon/accounting-attachment-backfill" }
  },
  async ({ event, step, runId }) => {
    const payload = AttachmentBackfillPayloadSchema.parse(event.data);
    const runScope = event.id ?? runId;

    const plan = await step.run(
      "list-documents",
      async (): Promise<BackfillPlan> => {
        const client = getCarbonServiceRole();
        const integration = await getAccountingIntegration(
          client,
          payload.companyId,
          payload.provider
        );
        const refusal = getAttachmentBackfillRefusal(integration.metadata);
        const from = getAttachmentBackfillFrom(integration.metadata);
        if (refusal || !from) {
          return {
            skippedReason: refusal ?? "no date to send files from",
            documents: []
          };
        }

        const documents: {
          documentEntityType: AttachmentDocumentEntityType;
          ids: string[];
        }[] = [];
        for (const documentEntityType of Object.keys(
          ATTACHMENT_ENTITY_TYPES
        ) as AttachmentDocumentEntityType[]) {
          if (
            !SyncFactory.supports(
              payload.provider,
              ATTACHMENT_ENTITY_TYPES[documentEntityType]
            )
          ) {
            continue;
          }
          documents.push({
            documentEntityType,
            ids: await listLedgerDocumentIds(getJobDatabaseClient(), {
              companyId: payload.companyId,
              integration: payload.provider,
              documentEntityType,
              from
            })
          });
        }
        return { skippedReason: null, documents };
      }
    );

    if (plan.skippedReason) {
      log.warning("Files backfill did not run", {
        companyId: payload.companyId,
        provider: payload.provider,
        reason: plan.skippedReason
      });
      return { skippedReason: plan.skippedReason };
    }

    const counts: Record<string, { queued: number; failedToQueue: number }> =
      {};
    for (const { documentEntityType, ids } of plan.documents) {
      const entityType = ATTACHMENT_ENTITY_TYPES[documentEntityType];
      const entityCounts = { queued: 0, failedToQueue: 0 };
      counts[entityType] = entityCounts;

      for (const [index, batch] of chunkArray(ids, BATCH_SIZE).entries()) {
        // One batch at a time: each step drains this integration's queue,
        // and parallel drains would spend the ledger's rate limit twice as fast.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const batchCounts = await step.run(
          `files-${documentEntityType}-${index}`,
          async () => {
            const client = getCarbonServiceRole();
            const integration = await getAccountingIntegration(
              client,
              payload.companyId,
              payload.provider
            );
            // Turned off mid-run: what is queued already still drains (the
            // syncer skips it), nothing more is queued.
            if (!isAttachmentSyncEnabled(integration.metadata)) {
              return { queued: 0, failedToQueue: 0 };
            }
            const outcomes = await enqueueSyncOperations(client, {
              companyId: payload.companyId,
              integration: payload.provider,
              trigger: "backfill",
              createdBy: getSyncOperationActor(integration),
              scope: runScope,
              requests: batch.map((entityId) => ({
                entityType,
                entityId,
                direction: "push-to-accounting" as const
              }))
            });
            const failed = outcomes.filter(
              (outcome) => outcome.outcome === "error"
            );
            for (const outcome of failed) {
              log.error("Failed to queue a document's files", {
                companyId: payload.companyId,
                entityType: outcome.entityType,
                entityId: outcome.entityId,
                error: outcome.error
              });
            }

            const provider = getProviderIntegration(
              client,
              payload.companyId,
              integration.id,
              integration.metadata
            ) as AccountingProvider;
            await drainSyncOperations({
              client,
              database: getJobDatabaseClient(),
              companyId: payload.companyId,
              integration: payload.provider,
              provider,
              integrationMetadata: integration.metadata,
              topology: await loadIntegrationTopology(client, payload.companyId)
            });
            return {
              queued: outcomes.length - failed.length,
              failedToQueue: failed.length
            };
          }
        );
        entityCounts.queued += batchCounts.queued;
        entityCounts.failedToQueue += batchCounts.failedToQueue;
      }
    }

    return { provider: payload.provider, counts };
  }
);
