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
import type { GetStepTools } from "inngest";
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

/** What one drain of the ledger closed. */
export type HistoryDrain = {
  claimed: number;
  completed: number;
  failed: number;
  skipped: number;
};

/**
 * Drains passes at most: each pass is a step of its own, with its own retries
 * for the provider's rate limits, and one drain claims a bounded number of
 * operations.
 */
const MAX_DRAIN_PASSES = 40;

/**
 * Drain in steps of their own until a pass claims nothing. A pass that runs
 * out of retries ends the drain and is reported, not thrown: what it left
 * Pending goes with the next drain, and the run goes on to re-drive the
 * payments it parked.
 */
export async function drainInPasses(args: {
  step: Pick<GetStepTools<typeof inngest>, "run">;
  id: string;
  drain: () => Promise<HistoryDrain>;
  maxPasses?: number;
}): Promise<{ passes: HistoryDrain[]; stoppedBy: string | null }> {
  const passes: HistoryDrain[] = [];
  const maxPasses = args.maxPasses ?? MAX_DRAIN_PASSES;
  for (let pass = 0; pass < maxPasses; pass++) {
    let drained: HistoryDrain;
    try {
      drained = await args.step.run(`${args.id}-${pass}`, args.drain);
    } catch (error) {
      return {
        passes,
        stoppedBy: error instanceof Error ? error.message : String(error)
      };
    }
    passes.push(drained);
    if (drained.claimed === 0) break;
  }
  return { passes, stoppedBy: null };
}

export const accountingHistorySyncFunction = inngest.createFunction(
  {
    id: "accounting-history-sync",
    // A rate limit is a retry: a large send meets several.
    retries: 3,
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

    const drainCompany = () =>
      drainHistory(payload.companyId, payload.provider);
    const drain = await drainInPasses({
      step,
      id: "drain-history",
      drain: drainCompany
    });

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
      return reconcileHistoryRefs({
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
    });
    const redriveDrain =
      redrive && redrive.redriven > 0
        ? await drainInPasses({
            step,
            id: "drain-history-payments",
            drain: drainCompany
          })
        : null;

    for (const stopped of [drain.stoppedBy, redriveDrain?.stoppedBy]) {
      if (stopped) {
        logger.warning(
          "A history drain stopped early; the next drain sends the rest",
          {
            companyId: payload.companyId,
            provider: payload.provider,
            error: stopped
          }
        );
      }
    }

    return {
      fromDate: reconciled.fromDate,
      summary: reconciled.summary,
      drain,
      redrive,
      redriveDrain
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

async function drainHistory(
  companyId: string,
  providerId: ProviderID
): Promise<HistoryDrain> {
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
