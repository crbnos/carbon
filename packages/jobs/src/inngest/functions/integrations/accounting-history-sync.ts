// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Sends a company's history to its accounting provider from the go-live date
 * (`postingSync.syncFromDate`): what `collectHistoryCandidates` lists, handed
 * to the same reconciler the sweep and the event path use, then drained.
 *
 * The outbound sweep only looks back a week, so a company that turned sync on
 * with earlier invoices, bills and payments had them never reach the ledger,
 * and a payment of one of them waited for ever. Refuses without a go-live
 * date: no silent push of a whole ledger.
 */
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  collectHistoryCandidates,
  getAccountingIntegration,
  getProviderIntegration,
  type HistoryCandidates,
  historyScope,
  isAccountingSyncEnabled,
  ProviderID,
  resolvePostingSyncSettings
} from "@carbon/ee/accounting";
import { getLogger } from "@carbon/logger";
import z from "zod";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";
import {
  drainSyncOperations,
  getSyncOperationActor
} from "./accounting-sync-operations";
import type { ReconcileRef } from "./reconcile";
import { type ReconcileSummary, reconcileEntities } from "./reconcile-executor";
import { loadIntegrationTopology } from "./topology";

const logger = getLogger("jobs", "accounting-history-sync");

/** Refs per reconcileEntities call: bounds the executor's .in() lists. */
const RECONCILE_BATCH_SIZE = 200;

const HistorySyncPayloadSchema = z.object({
  companyId: z.string(),
  provider: z.nativeEnum(ProviderID)
});

/**
 * The order history goes out in: documents before the payments that settle
 * them, so a payment finds its document mapped instead of pushing it itself.
 */
export function historyRefs(candidates: HistoryCandidates): ReconcileRef[] {
  const order = [
    "invoice",
    "bill",
    "creditMemo",
    "supplierCredit",
    "journalEntry",
    "payment"
  ] as const;
  return order.flatMap((entityType) =>
    candidates[entityType].map((entityId) => ({ entityType, entityId }))
  );
}

export const accountingHistorySyncFunction = inngest.createFunction(
  {
    id: "accounting-history-sync",
    retries: 1,
    // One at a time per company: two runs would reconcile the same records.
    concurrency: { key: "event.data.companyId", limit: 1 },
    triggers: { event: "carbon/accounting-history-sync" }
  },
  async ({ event, step, runId }) => {
    const payload = HistorySyncPayloadSchema.parse(event.data);
    const scope = `history-${event.id ?? runId}`;

    const reconciled = await step.run("reconcile-history", async () => {
      const client = getCarbonServiceRole();
      const integration = await getAccountingIntegration(
        client,
        payload.companyId,
        payload.provider
      );
      if (!isAccountingSyncEnabled(integration.metadata)) {
        return { skippedReason: "sync is turned off for this integration" };
      }
      const fromDate = resolvePostingSyncSettings(
        integration.metadata
      ).syncFromDate?.slice(0, 10);
      if (!fromDate) {
        return { skippedReason: "no go-live date is set" };
      }

      const candidates = await collectHistoryCandidates(client, {
        companyId: payload.companyId,
        fromDate,
        scope: historyScope(integration.metadata, payload.provider)
      });

      const refs = historyRefs(candidates);
      const summary = await reconcileHistoryRefs({
        companyId: payload.companyId,
        provider: payload.provider,
        integrationMetadata: integration.metadata,
        createdBy: getSyncOperationActor(integration),
        scope,
        refs
      });
      logger.info("History reconciled", {
        companyId: payload.companyId,
        provider: payload.provider,
        fromDate,
        ...summary
      });
      return { fromDate, summary, paymentIds: candidates.payment };
    });

    if ("skippedReason" in reconciled) return reconciled;

    const drain = await step.run("drain-history", () =>
      drainHistory(payload.companyId, payload.provider)
    );

    // A payment drained before its document parks UNSYNCED_DOCUMENT; with the
    // document now linked, the reconciler re-drives it.
    const redrive = await step.run("redrive-history-payments", async () => {
      if (reconciled.paymentIds.length === 0) return null;
      const client = getCarbonServiceRole();
      const integration = await getAccountingIntegration(
        client,
        payload.companyId,
        payload.provider
      );
      const summary = await reconcileHistoryRefs({
        companyId: payload.companyId,
        provider: payload.provider,
        integrationMetadata: integration.metadata,
        createdBy: getSyncOperationActor(integration),
        scope: `${scope}-payments`,
        refs: reconciled.paymentIds.map((entityId) => ({
          entityType: "payment" as const,
          entityId
        }))
      });
      if (summary.redriven === 0) return { summary, drain: null };
      return {
        summary,
        drain: await drainHistory(payload.companyId, payload.provider)
      };
    });

    return {
      fromDate: reconciled.fromDate,
      summary: reconciled.summary,
      drain,
      redrive
    };
  }
);

async function reconcileHistoryRefs(args: {
  companyId: string;
  provider: ProviderID;
  integrationMetadata: unknown;
  createdBy: string;
  scope: string;
  refs: ReconcileRef[];
}): Promise<ReconcileSummary> {
  const client = getCarbonServiceRole();
  const database = getJobDatabaseClient();
  const topology = await loadIntegrationTopology(client, args.companyId);
  const summary: ReconcileSummary = {
    considered: 0,
    enqueued: 0,
    recordedTerminal: 0,
    redriven: 0,
    nothing: 0,
    errors: 0
  };
  for (let start = 0; start < args.refs.length; start += RECONCILE_BATCH_SIZE) {
    const result = await reconcileEntities({
      topology,
      client,
      database,
      companyId: args.companyId,
      providerId: args.provider,
      integrationMetadata: args.integrationMetadata,
      createdBy: args.createdBy,
      scope: args.scope,
      refs: args.refs.slice(start, start + RECONCILE_BATCH_SIZE),
      includeBeforeGoLive: true
    });
    summary.considered += result.considered;
    summary.enqueued += result.enqueued;
    summary.recordedTerminal += result.recordedTerminal;
    summary.redriven += result.redriven;
    summary.nothing += result.nothing;
    summary.errors += result.errors;
  }
  return summary;
}

async function drainHistory(companyId: string, providerId: ProviderID) {
  const client = getCarbonServiceRole();
  const integration = await getAccountingIntegration(
    client,
    companyId,
    providerId
  );
  const result = await drainSyncOperations({
    client,
    database: getJobDatabaseClient(),
    companyId,
    integration: providerId,
    provider: getProviderIntegration(
      client,
      companyId,
      integration.id,
      integration.metadata
    ),
    integrationMetadata: integration.metadata,
    topology: await loadIntegrationTopology(client, companyId)
  });
  return {
    claimed: result.claimed,
    completed: result.completed,
    failed: result.failed,
    skipped: result.skipped
  };
}
