// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database, Json } from "@carbon/database";
import { fetchAllFromTable, getCompanyTimeZone } from "@carbon/database";
import { EPSILON, round } from "@carbon/database/precision";
import { storage } from "@carbon/files";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { pluckUnique } from "@carbon/utils/arrays";
import { buildBatchSplitRecords } from "@carbon/utils/batch-split";
import { datetime } from "@carbon/utils/datetime";
import { patchOf, pick } from "@carbon/utils/object";
import { requireAffected } from "@carbon/utils/require-affected";
import { resolveTrackedEntityBin } from "@carbon/utils/resolve-tracked-entity-bin";
import { searchFilter } from "@carbon/utils/supabase";
import { type CalendarDate, parseDate } from "@internationalized/date";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { GenericQueryFilters, Paging } from "~/utils/query";
import { listCount, setGenericQueryFilters } from "~/utils/query";
import { sanitize } from "~/utils/supabase";
import {
  calibrationFlags,
  calibrationInspectionStatusRefusal,
  compareInspectionFeatures,
  gaugeCalibrationStatusFromDates,
  receiptLotIssueType,
  samplingRuleForPlanType
} from "./quality.utils";

const logger = getLogger("erp", "quality");

import { openai } from "@ai-sdk/openai";

import type { PermissionRule } from "@carbon/api/permissions";
import {
  ConflictRefusal,
  InternalFailure,
  NotFoundRefusal,
  RuleRefusal,
  type ServiceError,
  ValidationRefusal
} from "@carbon/api/refusal";
import { type ServiceContext } from "@carbon/api/service-fn.server";
import {
  loadTrackedEntityStripes,
  trackedEntityStripe
} from "@carbon/api/stock-stripes";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { withTransaction } from "@carbon/database/client";
import { classify, DatabaseError } from "@carbon/database/database-error";
import {
  OPEN_FIRST_ARTICLE_STATUSES,
  evaluateFirstArticleDue,
  evaluateUnapprovedFirstArticle,
  resolveFirstArticleNeeds
} from "@carbon/database/first-article";
import type { FirstArticleReason } from "@carbon/database/first-article";
import {
  assertPostingStatusUnchanged,
  readPostingContext,
  resolveDefaultAccount
} from "@carbon/database/journal-posting-status";
import {
  firstArticleInspectionStatus,
  inspectionDocumentStatus,
  nonConformanceStatus,
  qualityDocumentStatus,
  trackedEntityStatus
} from "@carbon/database/lifecycle";
import {
  keepInspectionHeldStock,
  planHeldStockDraw
} from "@carbon/database/picked-consumption";
import { Result as QueryResult } from "@carbon/database/postgrest";
import * as engine from "@carbon/database/quality";
import {
  errResult,
  lockIssueDispositions,
  type Result,
  setInspectionRelease,
  withInspectionRelease
} from "@carbon/database/quality";
import {
  createFirstArticleInspections,
  loadFirstArticleNeedInput
} from "@carbon/database/quality";
import { inOrder, many, newIds } from "@carbon/database/rows";
import { maybeSingle } from "@carbon/database/rows";
import { openApprovalRequests } from "@carbon/ee/approvals/document.server";
import { notifyIssueCreated } from "@carbon/ee/notifications";
import { getDocumentType } from "@carbon/files";
import { trigger } from "@carbon/jobs";
import { NotificationEvent } from "@carbon/notifications";
import { stripSpecialCharacters } from "@carbon/utils/string";
import type { PostgrestError } from "@supabase/supabase-js";
import { generateText, Output } from "ai";
import { sql } from "kysely";
import template from "lodash.template";
import { nanoid } from "nanoid";
import { systemContext } from "~/modules/service-context.server";
import { getCachedCompanyIntegrations } from "~/modules/settings/settings.service";
import {
  type AdjustmentItemCost,
  assertCompanyRecords,
  bookAdjustment,
  createAdjustmentJournal,
  getCurrentAccountingPeriod,
  getExternalLink,
  getLocationTimeZone,
  getUntrackedBinStock,
  invokeCreate,
  invokePosting,
  lockUntrackedDraws,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { getUserDefaults } from "~/modules/users/users.service";
import { ERP_URL, path } from "~/utils/path";
import type { inspectionStatus } from "../shared/shared.models";
import { renderFirstArticleInspectionPdf } from "./firstArticle.pdf";
import type {
  gaugeCalibrationStatus,
  gaugeRole,
  gaugeTypeValidator,
  InspectionDocumentStatus,
  inspectionDocumentSamplingValidator,
  inspectionDocumentValidator,
  issueTypeValidator,
  issueWorkflowValidator,
  itemInspectionDocumentAssignmentValidator,
  nonConformanceReviewerValidator,
  qualityDocumentValidator,
  riskRegisterValidator,
  riskSource,
  riskStatus
} from "./quality.models";
import {
  nonConformanceApprovalRequirement,
  nonConformancePriority,
  nonConformanceSource
} from "./quality.models";
import {
  type BalloonRegionAnalysis,
  balloonRegionAnalysisResultSchema,
  type inspectionDispositionValidator,
  type inspectionSaveAnchorsPayloadValidator,
  type inspectionSaveBalloonsGeometryPayloadValidator,
  type inspectionSaveBalloonsPayloadValidator,
  type inspectionSaveFeaturesPayloadValidator,
  isIssueLocked
} from "./quality.models";
import type {
  certificateValidator,
  complianceStatementValidator,
  firstArticleCustomerApprovalValidator,
  firstArticleInspectionHeaderValidator,
  firstArticleInspectionProductValidator
} from "./quality.models";
import { dedupeLineageRows, findReceivedRoots } from "./quality.utils";
import type { CertificationLineageRow } from "./quality.utils";
import {
  buildForm3Rows,
  duplicateNumbers,
  indexPartType
} from "./quality.utils";
import type {
  FirstArticleFeature,
  FirstArticleMeasurement
} from "./quality.utils";
import { nonTrackedOrigin } from "./quality.utils";
import type { Certificate } from "./types";

const firstArticleLogger = getLogger("erp", "first-article");

export async function activateGauge(
  client: SupabaseClient<Database>,
  gaugeId: string
) {
  return requireAffected(
    client
      .from("gauges")
      .update({ gaugeStatus: "Active" })
      .eq("id", gaugeId)
      .select("id")
  );
}

export async function deactivateGauge(
  client: SupabaseClient<Database>,
  gaugeId: string
) {
  return requireAffected(
    client
      .from("gauges")
      .update({ gaugeStatus: "Inactive" })
      .eq("id", gaugeId)
      .select("id")
  );
}

export async function deleteCertificate(
  client: SupabaseClient<Database>,
  certificateId: string,
  companyId: string
) {
  return client
    .from("certificate")
    .delete()
    .eq("id", certificateId)
    .eq("companyId", companyId);
}

export async function deleteComplianceStatement(
  client: SupabaseClient<Database>,
  complianceStatementId: string,
  companyId: string
) {
  return client
    .from("complianceStatement")
    .delete()
    .eq("id", complianceStatementId)
    .eq("companyId", companyId);
}

export async function deleteGauge(
  client: SupabaseClient<Database>,
  gaugeId: string
) {
  return requireAffected(
    client.from("gauges").delete().eq("id", gaugeId).select("id")
  );
}

export async function deleteGaugeCalibrationRecord(
  client: SupabaseClient<Database>,
  gaugeCalibrationRecordId: string
) {
  return requireAffected(
    client
      .from("gaugeCalibrationRecord")
      .delete()
      .eq("id", gaugeCalibrationRecordId)
      .select("id")
  );
}

export async function deleteGaugeType(
  client: SupabaseClient<Database>,
  gaugeTypeId: string
) {
  return requireAffected(
    client.from("gaugeType").delete().eq("id", gaugeTypeId).select("id")
  );
}

export async function deleteIssue(
  ctx: ServiceContext,
  nonConformanceId: string
) {
  const companyId = ctx.company.id;
  try {
    return await requireAffected(
      withTransaction(ctx.asSystem.pg, async (trx) => {
        const issue = await trx
          .selectFrom("nonConformance")
          .select("id")
          .where("id", "=", nonConformanceId)
          .where("companyId", "=", companyId)
          .where("status", "!=", "Closed")
          .forUpdate()
          .executeTakeFirst();
        if (!issue) return { data: [], error: null };

        // The delete cascades both sets of links. Retain the first link time
        // for each unit so release can distinguish a later, unrelated hold.
        const links = await sql<{ trackedEntityId: string; linkedAt: string }>`
          SELECT "trackedEntityId", MIN("createdAt")::text AS "linkedAt"
          FROM (
            SELECT "trackedEntityId", "createdAt" FROM "nonConformanceTrackedEntity"
            WHERE "nonConformanceId" = ${nonConformanceId} AND "companyId" = ${companyId}
            UNION ALL
            SELECT "trackedEntityId", "createdAt" FROM "nonConformanceItemTrackedEntity"
            WHERE "nonConformanceId" = ${nonConformanceId} AND "companyId" = ${companyId}
          ) links
          GROUP BY "trackedEntityId"
        `.execute(trx);
        await lockIssueUnits(
          trx,
          companyId,
          links.rows.map((link) => link.trackedEntityId)
        );
        const removed = await trx
          .deleteFrom("nonConformance")
          .where("id", "=", nonConformanceId)
          .where("companyId", "=", companyId)
          .returning("id")
          .execute();
        await releaseAcceptedUnits(trx, companyId, links.rows);
        return { data: removed, error: null };
      })
    );
  } catch (error) {
    return { data: null, error };
  }
}

const issueAssociationTables = {
  items: "nonConformanceItem",
  customers: "nonConformanceCustomer",
  suppliers: "nonConformanceSupplier",
  jobOperations: "nonConformanceJobOperation",
  purchaseOrderLines: "nonConformancePurchaseOrderLine",
  salesOrderLines: "nonConformanceSalesOrderLine",
  shipmentLines: "nonConformanceShipmentLine",
  receiptLines: "nonConformanceReceiptLine",
  salesReturnOrderLines: "nonConformanceSalesReturnOrderLine",
  purchaseReturnOrderLines: "nonConformancePurchaseReturnOrderLine",
  trackedEntities: "nonConformanceTrackedEntity",
  inspections: "nonConformanceInspection"
} as const;

export async function deleteIssueAssociation(
  ctx: ServiceContext,
  type: keyof typeof issueAssociationTables,
  associationId: string
): Promise<Result<{ id: string }[]>> {
  const table = issueAssociationTables[type];
  const companyId = ctx.company.id;
  return withTransaction(ctx.asSystem.pg, async (trx) => {
    const association = await trx
      .selectFrom(table)
      .select("nonConformanceId")
      .where("id", "=", associationId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!association) return errResult("Issue association not found");
    const { status } = await lockIssueDispositions(trx, {
      nonConformanceId: association.nonConformanceId,
      companyId
    });
    if (status === "Closed")
      return errResult("Cannot modify a closed issue. Reopen it first.");

    if (type === "purchaseReturnOrderLines") {
      // The close uses this shipped quantity to avoid writing off stock twice.
      const line = await trx
        .selectFrom("nonConformancePurchaseReturnOrderLine as link")
        .innerJoin("purchaseReturnOrderLine as line", (join) =>
          join
            .onRef("line.id", "=", "link.purchaseReturnOrderLineId")
            .onRef("line.companyId", "=", "link.companyId")
        )
        .select("line.quantityShipped")
        .where("link.id", "=", associationId)
        .where("link.companyId", "=", companyId)
        .forUpdate("line")
        .executeTakeFirst();
      if (Number(line?.quantityShipped ?? 0) > 0) {
        return errResult(
          "Cannot remove this supplier-return link: quantity has already shipped against it, and the Issue's write-off depends on that coverage. Void the return shipment first."
        );
      }
    }
    // Deleting an item association also removes the units on its disposition
    // row. Keep the link times for the release check after the delete.
    const links =
      type === "trackedEntities" || type === "items"
        ? await trx
            .selectFrom(
              type === "trackedEntities"
                ? "nonConformanceTrackedEntity"
                : "nonConformanceItemTrackedEntity"
            )
            .select([
              "trackedEntityId",
              sql<string>`"createdAt"::text`.as("linkedAt")
            ])
            .where("companyId", "=", companyId)
            .where("nonConformanceId", "=", association.nonConformanceId)
            .where(
              type === "trackedEntities" ? "id" : "nonConformanceItemId",
              "=",
              associationId
            )
            .execute()
        : [];
    await lockIssueUnits(
      trx,
      companyId,
      links.map((link) => link.trackedEntityId)
    );
    const removed = await trx
      .deleteFrom(table)
      .where("id", "=", associationId)
      .where("companyId", "=", companyId)
      .where("nonConformanceId", "=", association.nonConformanceId)
      .returning("id")
      .execute();
    if (!removed.length) return errResult("Issue association not found");
    await releaseAcceptedUnits(trx, companyId, links);
    return { data: removed, error: null };
  });
}

export async function deleteIssueType(
  client: SupabaseClient<Database>,
  nonConformanceTypeId: string
) {
  return requireAffected(
    client
      .from("nonConformanceType")
      .delete()
      .eq("id", nonConformanceTypeId)
      .select("id")
  );
}

export async function deleteIssueWorkflow(
  client: SupabaseClient<Database>,
  nonConformanceWorkflowId: string
) {
  return requireAffected(
    client
      .from("nonConformanceWorkflow")
      .update({ active: false })
      .eq("id", nonConformanceWorkflowId)
      .select("id")
  );
}

export async function deleteRequiredAction(
  client: SupabaseClient<Database>,
  requiredActionId: string
) {
  return requireAffected(
    client
      .from("nonConformanceRequiredAction")
      .delete()
      .eq("id", requiredActionId)
      .select("id")
  );
}

export async function deleteQualityDocument(
  client: SupabaseClient<Database>,
  qualityDocumentId: string
) {
  return requireAffected(
    client
      .from("qualityDocument")
      .delete()
      .eq("id", qualityDocumentId)
      .select("id")
  );
}

export async function deleteRisk(
  client: SupabaseClient<Database>,
  riskId: string
) {
  return requireAffected(
    client.from("riskRegister").delete().eq("id", riskId).select("id")
  );
}

export async function getIssueFromExternalLink(
  client: SupabaseClient<Database>,
  id: string
) {
  return client
    .from("nonConformanceSupplier")
    .select("*, nonConformance(*)")
    .eq("id", id)
    .single();
}

/**
 * Certificates attached to any of the given receipt lines or job operations
 * (or with any of the given ids). Filters are OR-ed; a filter passed as an
 * empty array matches nothing.
 */
export async function getCertificates(
  client: SupabaseClient<Database>,
  companyId: string,
  args: {
    receiptLineIds?: string[];
    jobOperationIds?: string[];
    ids?: string[];
  } = {}
) {
  let query = client
    .from("certificate")
    .select("*, supplier(id, name), document(id, name, path)")
    .eq("companyId", companyId);

  const clauses: string[] = [];
  if (args.receiptLineIds?.length) {
    clauses.push(`receiptLineId.in.(${args.receiptLineIds.join(",")})`);
  }
  if (args.jobOperationIds?.length) {
    clauses.push(`jobOperationId.in.(${args.jobOperationIds.join(",")})`);
  }
  if (args.ids?.length) {
    clauses.push(`id.in.(${args.ids.join(",")})`);
  }

  const filtered =
    args.receiptLineIds !== undefined ||
    args.jobOperationIds !== undefined ||
    args.ids !== undefined;

  if (clauses.length > 0) {
    query = query.or(clauses.join(","));
  } else if (filtered) {
    query = query.in("id", []);
  }

  return query
    .order("createdAt", { ascending: true })
    .order("id", { ascending: true });
}

export async function getComplianceStatement(
  client: SupabaseClient<Database>,
  complianceStatementId: string,
  companyId: string
) {
  return client
    .from("complianceStatement")
    .select("*, complianceStatementAssignment(customerId, itemId)")
    .eq("id", complianceStatementId)
    .eq("companyId", companyId)
    .single();
}

export async function getComplianceStatements(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search: string | null }
) {
  let query = client
    .from("complianceStatement")
    .select("*, complianceStatementAssignment(customerId, itemId)", {
      count: "exact"
    })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, [
      { column: "name", ascending: true }
    ]);
  }

  return query;
}

/**
 * The active statements a shipment's certificate prints: every statement that
 * applies to all customers, plus those assigned to the customer or to any of
 * the shipped items — each once, ordered by name.
 */
export async function getComplianceStatementsForShipment(
  client: SupabaseClient<Database>,
  companyId: string,
  args: { customerId: string | null; itemIds: string[] }
) {
  const itemIds = [...new Set(args.itemIds)];
  const targets: string[] = [];
  if (args.customerId) targets.push(`customerId.eq.${args.customerId}`);
  if (itemIds.length > 0) targets.push(`itemId.in.(${itemIds.join(",")})`);

  let assignedIds: string[] = [];
  if (targets.length > 0) {
    const assignments = await client
      .from("complianceStatementAssignment")
      .select("complianceStatementId")
      .eq("companyId", companyId)
      .or(targets.join(","));
    if (assignments.error) return { data: null, error: assignments.error };
    assignedIds = [
      ...new Set(
        (assignments.data ?? []).map((row) => row.complianceStatementId)
      )
    ];
  }

  const applies =
    assignedIds.length > 0
      ? `appliesToAllCustomers.eq.true,id.in.(${assignedIds.join(",")})`
      : "appliesToAllCustomers.eq.true";

  return client
    .from("complianceStatement")
    .select("id, name, content")
    .eq("companyId", companyId)
    .eq("active", true)
    .or(applies)
    .order("name", { ascending: true });
}

type LineageSupplier = { id: string; name: string } | null;

/**
 * The certificates behind a set of tracked entities (CofC: the shipped lots)
 * or a job (FAI Form 2), per §2 of the CofC/FAI spec. Rows without a
 * certificate come back `missing: true` so the documents can say so.
 *
 * - Materials: the start entities are walked back through their lineage to
 *   the lots that were received; each receipt line yields its certificates,
 *   or a missing row.
 * - Job input only: Outside Processing operations yield the certificates on
 *   the receipt lines of their purchase order lines (outside-processing
 *   receipts write no tracked entities, so this path goes through the PO
 *   link) or the certificates attached to the operation itself, else a missing
 *   row; certificates on every operation of the job; and a missing row per
 *   untracked Material the make method consumes.
 */
export async function getCertificationLineage(
  client: SupabaseClient<Database>,
  companyId: string,
  input:
    | { trackedEntityIds: string[] }
    | { jobId: string; jobMakeMethodId?: string; trackedEntityId?: string }
): Promise<
  | { data: CertificationLineageRow[]; error: null }
  | { data: null; error: PostgrestError }
> {
  const rows: CertificationLineageRow[] = [];

  // ── start entities ────────────────────────────────────────────────────
  let startIds: string[];
  if ("trackedEntityIds" in input) {
    startIds = input.trackedEntityIds;
  } else if (input.jobMakeMethodId) {
    // One make method's own consumption: the inputs of the Consume activities
    // the issue path tags with it. A job-wide read would put another make
    // method's materials on a sub-assembly's Form 2 (itemLedger cannot narrow
    // it: the tracked-material ledger rows carry no documentLineId).
    const jobMakeMethodId = input.jobMakeMethodId;
    const consumed = await fetchAllFromTable<{
      trackedActivityInput: { trackedEntityId: string }[];
    }>(
      client,
      "trackedActivity",
      "trackedActivityInput(trackedEntityId)",
      (query) =>
        query
          .eq("companyId", companyId)
          .eq("type", "Consume")
          .eq("attributes->>Job Make Method", jobMakeMethodId)
          .order("id")
    );
    if (consumed.error) return { data: null, error: consumed.error };
    startIds = consumed.data.flatMap((activity) =>
      (activity.trackedActivityInput ?? []).map((row) => row.trackedEntityId)
    );
    if (input.trackedEntityId) startIds.push(input.trackedEntityId);
  } else {
    const consumed = await fetchAllFromTable<{ trackedEntityId: string }>(
      client,
      "itemLedger",
      "trackedEntityId",
      (query) =>
        query
          .eq("companyId", companyId)
          .eq("documentType", "Job Consumption")
          .eq("documentId", input.jobId)
          .not("trackedEntityId", "is", null)
          .order("id")
    );
    if (consumed.error) return { data: null, error: consumed.error };
    startIds = consumed.data.map((row) => row.trackedEntityId);
    if (input.trackedEntityId) startIds.push(input.trackedEntityId);
  }
  startIds = [...new Set(startIds)];

  // ── materials: lineage back to the received lots ──────────────────────
  if (startIds.length > 0) {
    const start = await client
      .from("trackedEntity")
      .select("id, attributes")
      .in("id", startIds)
      .eq("companyId", companyId);
    if (start.error) return { data: null, error: start.error };

    let walkError: PostgrestError | null = null;
    const roots = await findReceivedRoots(
      (start.data ?? []).map((entity) => ({
        id: entity.id,
        attributes: asAttributes(entity.attributes)
      })),
      async (ids) => {
        // Carbon names lineage from the assembly down: the "descendants" of an
        // entity are the inputs of the activity that produced it — the lots it
        // was consumed from, or the parent it was split from. That is the
        // backwards ("where from") direction this walk needs.
        const result = await client.rpc(
          "get_direct_descendants_of_tracked_entities_strict",
          { p_tracked_entity_ids: ids, p_company_id: companyId }
        );
        if (result.error) {
          walkError = result.error;
          return [];
        }
        return (result.data ?? []).map((edge) => ({
          sourceEntityId: edge.sourceEntityId,
          id: edge.id,
          attributes: asAttributes(edge.attributes)
        }));
      }
    );
    if (walkError) return { data: null, error: walkError };

    const receiptLineIds = [...roots.keys()];
    const rootIds = [...roots.values()].flat();

    if (receiptLineIds.length > 0) {
      const [certificates, receiptLines, rootEntities] = await Promise.all([
        getCertificates(client, companyId, { receiptLineIds }),
        client
          .from("receiptLine")
          .select("id, receipt(supplierId, supplier(id, name))")
          .in("id", receiptLineIds)
          .eq("companyId", companyId),
        client
          .from("trackedEntity")
          .select("id, item(name)")
          .in("id", rootIds)
          .eq("companyId", companyId)
      ]);
      if (certificates.error) return { data: null, error: certificates.error };
      if (receiptLines.error) return { data: null, error: receiptLines.error };
      if (rootEntities.error) return { data: null, error: rootEntities.error };

      const supplierByLine = new Map<string, LineageSupplier>(
        (receiptLines.data ?? []).map((line) => [
          line.id,
          line.receipt?.supplier ?? null
        ])
      );
      const itemNameByEntity = new Map(
        (rootEntities.data ?? []).map((entity) => [
          entity.id,
          entity.item?.name ?? null
        ])
      );

      for (const [receiptLineId, entityIds] of roots) {
        const name =
          entityIds
            .map((id) => itemNameByEntity.get(id))
            .find((itemName) => !!itemName) ?? "";
        const supplier = supplierByLine.get(receiptLineId) ?? null;
        const lineCertificates = (certificates.data ?? []).filter(
          (certificate) => certificate.receiptLineId === receiptLineId
        );

        if (lineCertificates.length === 0) {
          rows.push({
            kind: "Material",
            name,
            specification: null,
            supplierId: supplier?.id ?? null,
            supplierName: supplier?.name ?? null,
            certificateId: null,
            certificateNumber: null,
            documentId: null,
            receiptLineId,
            jobOperationId: null,
            trackedEntityIds: entityIds,
            missing: true
          });
          continue;
        }

        for (const certificate of lineCertificates) {
          rows.push(
            certificateLineageRow(certificate, {
              name,
              supplier,
              receiptLineId,
              jobOperationId: null,
              trackedEntityIds: entityIds
            })
          );
        }
      }
    }
  }

  if ("trackedEntityIds" in input) {
    return { data: dedupeLineageRows(rows), error: null };
  }

  // ── job: special processes, operation certificates, untracked materials ─
  let operationsQuery = client
    .from("jobOperation")
    .select("id, operationType, description, process(name)")
    .eq("jobId", input.jobId)
    .eq("companyId", companyId);
  let materialsQuery = client
    .from("jobMaterial")
    .select("id, item(name, type, itemTrackingType)")
    .eq("jobId", input.jobId)
    .eq("companyId", companyId);
  if (input.jobMakeMethodId) {
    operationsQuery = operationsQuery.eq(
      "jobMakeMethodId",
      input.jobMakeMethodId
    );
    materialsQuery = materialsQuery.eq(
      "jobMakeMethodId",
      input.jobMakeMethodId
    );
  }

  const [operations, materials] = await Promise.all([
    operationsQuery.order("order"),
    materialsQuery.order("order")
  ]);
  if (operations.error) return { data: null, error: operations.error };
  if (materials.error) return { data: null, error: materials.error };

  const operationIds = (operations.data ?? []).map((op) => op.id);
  const outsideOperations = (operations.data ?? []).filter(
    (op) => op.operationType === "Outside Processing"
  );
  const operationName = new Map(
    (operations.data ?? []).map((op) => [
      op.id,
      op.process?.name ?? op.description ?? ""
    ])
  );

  const [operationCertificates, purchaseOrderLines] = await Promise.all([
    getCertificates(client, companyId, { jobOperationIds: operationIds }),
    client
      .from("purchaseOrderLine")
      // The row type is given: inferring this nested embed is too deep for
      // the compiler on the current schema (TS5114).
      .select<
        string,
        {
          id: string;
          jobOperationId: string | null;
          purchaseOrder: {
            supplierId: string;
            supplier: { id: string; name: string } | null;
          } | null;
        }
      >("id, jobOperationId, purchaseOrder(supplierId, supplier(id, name))")
      .in(
        "jobOperationId",
        outsideOperations.map((op) => op.id)
      )
      .eq("companyId", companyId)
  ]);
  if (operationCertificates.error) {
    return { data: null, error: operationCertificates.error };
  }
  if (purchaseOrderLines.error) {
    return { data: null, error: purchaseOrderLines.error };
  }

  const purchaseOrderLineIds = (purchaseOrderLines.data ?? []).map(
    (line) => line.id
  );
  const processReceiptLines =
    purchaseOrderLineIds.length > 0
      ? await client
          .from("receiptLine")
          .select("id, lineId")
          .in("lineId", purchaseOrderLineIds)
          .eq("companyId", companyId)
      : { data: [] as { id: string; lineId: string | null }[], error: null };
  if (processReceiptLines.error) {
    return { data: null, error: processReceiptLines.error };
  }

  const processReceiptLineIds = (processReceiptLines.data ?? []).map(
    (line) => line.id
  );
  const processCertificates =
    processReceiptLineIds.length > 0
      ? await getCertificates(client, companyId, {
          receiptLineIds: processReceiptLineIds
        })
      : { data: [] as Certificate[], error: null };
  if (processCertificates.error) {
    return { data: null, error: processCertificates.error };
  }

  for (const operation of outsideOperations) {
    const name = operationName.get(operation.id) ?? "";
    const poLines = (purchaseOrderLines.data ?? []).filter(
      (line) => line.jobOperationId === operation.id
    );
    const poLineIds = new Set(poLines.map((line) => line.id));
    const receiptLineIds = new Set(
      (processReceiptLines.data ?? [])
        .filter((line) => line.lineId && poLineIds.has(line.lineId))
        .map((line) => line.id)
    );
    const supplier = poLines[0]?.purchaseOrder?.supplier ?? null;
    const certificates = (processCertificates.data ?? []).filter(
      (certificate) =>
        certificate.receiptLineId &&
        receiptLineIds.has(certificate.receiptLineId)
    );
    const attachedToOperation = (operationCertificates.data ?? []).some(
      (certificate) => certificate.jobOperationId === operation.id
    );

    for (const certificate of certificates) {
      rows.push(
        certificateLineageRow(certificate, {
          name,
          supplier,
          receiptLineId: certificate.receiptLineId,
          jobOperationId: operation.id,
          trackedEntityIds: []
        })
      );
    }

    if (certificates.length === 0 && !attachedToOperation) {
      rows.push({
        kind: "Special Process",
        name,
        specification: null,
        supplierId: supplier?.id ?? null,
        supplierName: supplier?.name ?? null,
        certificateId: null,
        certificateNumber: null,
        documentId: null,
        receiptLineId: null,
        jobOperationId: operation.id,
        trackedEntityIds: [],
        missing: true
      });
    }
  }

  for (const certificate of operationCertificates.data ?? []) {
    rows.push(
      certificateLineageRow(certificate, {
        name: operationName.get(certificate.jobOperationId ?? "") ?? "",
        supplier: null,
        receiptLineId: null,
        jobOperationId: certificate.jobOperationId,
        trackedEntityIds: []
      })
    );
  }

  for (const material of materials.data ?? []) {
    const item = material.item;
    if (
      !item ||
      item.type !== "Material" ||
      item.itemTrackingType === "Batch" ||
      item.itemTrackingType === "Serial"
    ) {
      continue;
    }
    rows.push({
      kind: "Material",
      name: item.name,
      specification: null,
      supplierId: null,
      supplierName: null,
      certificateId: null,
      certificateNumber: null,
      documentId: null,
      receiptLineId: null,
      jobOperationId: null,
      trackedEntityIds: [],
      missing: true
    });
  }

  return { data: dedupeLineageRows(rows), error: null };
}

function asAttributes(value: Json | null): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function certificateLineageRow(
  certificate: Certificate,
  context: {
    name: string;
    supplier: LineageSupplier;
    receiptLineId: string | null;
    jobOperationId: string | null;
    trackedEntityIds: string[];
  }
): CertificationLineageRow {
  // The certificate's own supplier wins over the receipt's / PO's.
  const supplier = certificate.supplier ?? context.supplier;
  return {
    kind: certificate.type,
    name: context.name,
    specification: certificate.specification,
    supplierId: supplier?.id ?? null,
    supplierName: supplier?.name ?? null,
    certificateId: certificate.id,
    certificateNumber: certificate.certificateNumber,
    documentId: certificate.documentId,
    receiptLineId: context.receiptLineId,
    jobOperationId: context.jobOperationId,
    trackedEntityIds: context.trackedEntityIds,
    missing: false
  };
}

/**
 * Whether each item's First Article is due (§5 of the CofC/FAI spec): the
 * latest Approved FAI per item and the item's latest completed job, excluding
 * the job being evaluated, run through `evaluateFirstArticleDue`.
 */
export async function getFirstArticleDue(
  client: SupabaseClient<Database>,
  companyId: string,
  args: { itemIds: string[]; excludeJobId?: string; today: string }
): Promise<
  | {
      data: Record<
        string,
        {
          due: boolean;
          reason: FirstArticleReason | null;
          latestFairId: string | null;
        }
      >;
      error: null;
    }
  | { data: null; error: PostgrestError }
> {
  const itemIds = [...new Set(args.itemIds)];
  if (itemIds.length === 0) return { data: {}, error: null };

  const [approved, completedJobs, timeZone] = await Promise.all([
    fetchAllFromTable<{ id: string; itemId: string; approvedAt: string }>(
      client,
      "firstArticleInspection",
      "id, itemId, approvedAt",
      (query) =>
        query
          .eq("companyId", companyId)
          .eq("status", "Approved")
          .in("itemId", itemIds)
          .not("approvedAt", "is", null)
          .order("approvedAt", { ascending: false })
          .order("id")
    ),
    fetchAllFromTable<{ itemId: string; completedDate: string }>(
      client,
      "job",
      "itemId, completedDate",
      (query) => {
        const filtered = query
          .eq("companyId", companyId)
          .in("status", ["Completed", "Closed"])
          .in("itemId", itemIds)
          .not("completedDate", "is", null);
        return (
          args.excludeJobId ? filtered.neq("id", args.excludeJobId) : filtered
        )
          .order("completedDate", { ascending: false })
          .order("id");
      }
    ),
    getCompanyTimeZone(client, companyId)
  ]);

  if (approved.error) return { data: null, error: approved.error };
  if (completedJobs.error) return { data: null, error: completedJobs.error };

  // Both reads are ordered newest first, so the first row per item is its latest.
  const latestApproval = new Map<string, { id: string; approvedAt: string }>();
  for (const row of approved.data) {
    if (!latestApproval.has(row.itemId)) latestApproval.set(row.itemId, row);
  }
  const lastCompletedJobDate = new Map<string, string>();
  for (const row of completedJobs.data) {
    if (!lastCompletedJobDate.has(row.itemId)) {
      lastCompletedJobDate.set(
        row.itemId,
        datetime.businessDay(row.completedDate, timeZone).toString()
      );
    }
  }

  const data: Record<
    string,
    {
      due: boolean;
      reason: FirstArticleReason | null;
      latestFairId: string | null;
    }
  > = {};
  for (const itemId of itemIds) {
    const approval = latestApproval.get(itemId);
    data[itemId] = {
      ...evaluateFirstArticleDue({
        latestApprovedAt: approval?.approvedAt ?? null,
        lastCompletedJobDate: lastCompletedJobDate.get(itemId) ?? null,
        today: args.today
      }),
      latestFairId: approval?.id ?? null
    };
  }

  return { data, error: null };
}

export type UnapprovedFirstArticle = {
  itemId: string;
  itemReadableId: string;
  /** Set when a requirement covers the part and it is due. */
  reason: FirstArticleReason | null;
  /** The part's open (Draft / Verified) first articles, on any job. */
  open: {
    id: string;
    inspectionReadableId: string;
    status: Database["public"]["Enums"]["firstArticleInspectionStatus"];
  }[];
};

/**
 * The parts of a shipment whose first article is not approved: a part with an
 * open first article, or a part a requirement covers that is due. A
 * requirement is the part's First Article slot, or the company setting or the
 * customer's flag for a part we make (a bought part has no first article of
 * ours). The shipment post's warning and the certificate's issue dialog both
 * read it, so the two cannot disagree.
 */
export async function getUnapprovedFirstArticles(
  client: SupabaseClient<Database>,
  companyId: string,
  args: { customerId: string | null; itemIds: string[]; today: string }
): Promise<
  | { data: UnapprovedFirstArticle[]; error: null }
  | { data: null; error: PostgrestError }
> {
  const itemIds = [...new Set(args.itemIds)];
  if (itemIds.length === 0) return { data: [], error: null };

  const [settings, customerShipping, slots, items, open] = await Promise.all([
    client
      .from("companySettings")
      .select("requireFirstArticle")
      .eq("id", companyId)
      .maybeSingle(),
    args.customerId
      ? client
          .from("customerShipping")
          .select("requiresFirstArticle")
          .eq("customerId", args.customerId)
          .eq("companyId", companyId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    client
      .from("itemInspectionDocumentAssignment")
      .select("itemId")
      .eq("usage", "First Article")
      .in("itemId", itemIds)
      .eq("companyId", companyId),
    client
      .from("item")
      .select("id, readableIdWithRevision, replenishmentSystem")
      .in("id", itemIds)
      .eq("companyId", companyId),
    client
      .from("firstArticleInspection")
      .select("id, itemId, status, inspection!inner(inspectionId, status)")
      .in("status", [...OPEN_FIRST_ARTICLE_STATUSES])
      .neq("inspection.status", "Failed")
      .in("itemId", itemIds)
      .eq("companyId", companyId)
      .order("createdAt")
  ]);
  const readError =
    settings.error ??
    customerShipping.error ??
    slots.error ??
    items.error ??
    open.error;
  if (readError) return { data: null, error: readError };

  const requirementSwitchOn =
    (settings.data?.requireFirstArticle ?? false) ||
    (customerShipping.data?.requiresFirstArticle ?? false);
  const slotted = new Set((slots.data ?? []).map((row) => row.itemId));
  const itemById = new Map((items.data ?? []).map((item) => [item.id, item]));

  const due = await getFirstArticleDue(client, companyId, {
    itemIds,
    today: args.today
  });
  if (due.error) return { data: null, error: due.error };

  const openByItem = new Map<string, UnapprovedFirstArticle["open"]>();
  for (const row of open.data ?? []) {
    openByItem.set(row.itemId, [
      ...(openByItem.get(row.itemId) ?? []),
      {
        id: row.id,
        inspectionReadableId: row.inspection?.inspectionId ?? row.id,
        status: row.status
      }
    ]);
  }

  return {
    data: itemIds.flatMap((itemId) => {
      const openOnes = openByItem.get(itemId) ?? [];
      const { unapproved, reason } = evaluateUnapprovedFirstArticle({
        requirementSwitchOn,
        slotted: slotted.has(itemId),
        bought: itemById.get(itemId)?.replenishmentSystem === "Buy",
        due: due.data[itemId]?.due ?? false,
        reason: due.data[itemId]?.reason ?? null,
        hasOpen: openOnes.length > 0
      });
      if (!unapproved) return [];
      return [
        {
          itemId,
          itemReadableId:
            itemById.get(itemId)?.readableIdWithRevision ?? itemId,
          reason,
          open: openOnes
        }
      ];
    }),
    error: null
  };
}

export async function getGauge(
  client: SupabaseClient<Database>,
  gaugeId: string
) {
  return client.from("gauges").select("*").eq("id", gaugeId).single();
}

export const GAUGES_PAGING: Paging = {
  defaultSorts: [{ column: "gaugeId", ascending: false }]
};

export async function getGauges(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("gauges")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(
      searchFilter(
        [
          "gaugeId",
          "description",
          "manufacturer",
          "modelNumber",
          "serialNumber"
        ],
        args.search
      )
    );
  }

  if (args) {
    query = setGenericQueryFilters(query, args, GAUGES_PAGING);
  }

  return query;
}

export async function getGaugesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return fetchAllFromTable<{
    id: string;
    name: string;
    gaugeId: string;
    description: string;
  }>(client, "gauge", "id, name:gaugeId, description", (query) =>
    query.eq("companyId", companyId)
  );
}

export async function getGaugeCalibrationRecord(
  client: SupabaseClient<Database>,
  id: string
) {
  return client
    .from("gaugeCalibrationRecords")
    .select("*")
    .eq("id", id)
    .single();
}

export const GAUGE_CALIBRATION_RECORDS_PAGING: Paging = {
  defaultSorts: [
    { column: "createdAt", ascending: false },
    { column: "dateCalibrated", ascending: false }
  ]
};

export async function getGaugeCalibrationRecords(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("gaugeCalibrationRecords")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(searchFilter(["gaugeId", "description"], args.search));
  }

  if (args) {
    query = setGenericQueryFilters(
      query,
      args,
      GAUGE_CALIBRATION_RECORDS_PAGING
    );
  }

  return query;
}

export async function getGaugeCalibrationRecordsByGaugeId(
  client: SupabaseClient<Database>,
  gaugeId: string
) {
  return client
    .from("gaugeCalibrationRecords")
    .select("*")
    .eq("gaugeId", gaugeId)
    .order("createdAt", { ascending: false });
}

export async function getGaugeTypesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("gaugeType")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
}

export async function getGaugeType(
  client: SupabaseClient<Database>,
  gaugeTypeId: string
) {
  return client.from("gaugeType").select("*").eq("id", gaugeTypeId).single();
}

export const GAUGE_TYPES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getGaugeTypes(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("gaugeType")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, GAUGE_TYPES_PAGING);
  }

  return query;
}

export async function getIssue(
  client: SupabaseClient<Database>,
  nonConformanceId: string
) {
  return client
    .from("nonConformance")
    .select("*")
    .eq("id", nonConformanceId)
    .single();
}

export const ISSUES_PAGING: Paging = {
  defaultSorts: [{ column: "nonConformanceId", ascending: false }]
};

export async function getIssues(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("issues")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(searchFilter(["nonConformanceId", "name"], args.search));
  }

  if (args) {
    query = setGenericQueryFilters(query, args, ISSUES_PAGING);
  }

  return query;
}

export async function getIssueWorkflow(
  client: SupabaseClient<Database>,
  nonConformanceWorkflowId: string
) {
  return client
    .from("nonConformanceWorkflow")
    .select("*")
    .eq("id", nonConformanceWorkflowId)
    .single();
}

export async function getIssueActionTasks(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string,
  supplierId?: string
) {
  let query = client
    .from("nonConformanceActionTask")
    .select(
      "*, ...nonConformanceRequiredAction(name), nonConformanceActionProcess(processId, ...process(name)), supplier(name)"
    )
    .eq("nonConformanceId", id)
    .eq("companyId", companyId);

  if (supplierId) {
    query = query.eq("supplierId", supplierId);
  }

  const result = await query;

  if (result.error || !result.data) {
    return result;
  }

  // Fetch Linear and Jira mappings for all action task IDs
  const taskIds = result.data.map((t) => t.id);
  let linearMappings: Map<string, unknown> = new Map();
  let jiraMappings: Map<string, unknown> = new Map();

  if (taskIds.length > 0) {
    const [{ data: linearData }, { data: jiraData }] = await Promise.all([
      client
        .from("externalIntegrationMapping")
        .select("entityId, metadata")
        .eq("entityType", "nonConformanceActionTask")
        .eq("integration", "linear")
        .eq("companyId", companyId)
        .in("entityId", taskIds),
      client
        .from("externalIntegrationMapping")
        .select("entityId, metadata")
        .eq("entityType", "nonConformanceActionTask")
        .eq("integration", "jira")
        .eq("companyId", companyId)
        .in("entityId", taskIds)
    ]);

    linearMappings = new Map(
      (linearData ?? []).map((m) => [m.entityId, m.metadata])
    );
    jiraMappings = new Map(
      (jiraData ?? []).map((m) => [m.entityId, m.metadata])
    );
  }

  return {
    ...result,
    data: result.data.map((task) => ({
      ...task,
      linearIssue: linearMappings.get(task.id) ?? null,
      jiraIssue: jiraMappings.get(task.id) ?? null
    }))
  };
}

export async function getIssueApprovalTasks(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("nonConformanceApprovalTask")
    .select("*")
    .eq("nonConformanceId", id)
    .eq("companyId", companyId)
    .order("approvalType", { ascending: true });
}

export async function getIssueItems(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("nonConformanceItem")
    .select("*, ...item(name)")
    .eq("nonConformanceId", id)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
}

export async function getIssueAssociations(
  client: SupabaseClient<Database>,
  nonConformanceId: string,
  companyId: string
) {
  const [
    items,
    jobOperations,
    jobsFromSteps,
    purchaseOrderLines,
    salesOrderLines,
    shipmentLines,
    receiptLines,
    salesReturnOrderLines,
    purchaseReturnOrderLines,
    trackedEntities,
    customers,
    suppliers,
    inspections
  ] = await Promise.all([
    // Items
    (client as any)
      .from("nonConformanceItem")
      .select(
        `
      id,
      itemId,
      disposition,
      quantity,
      createdAt,
      ...item(
        readableIdWithRevision
      ),
      links:nonConformanceItemTrackedEntity(
        id,
        quantity,
        trackedEntityId,
        trackedEntity(
          id,
          readableId,
          status,
          quantity,
          attributes
        )
      )
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId)
      .order("createdAt", { ascending: true }),
    // Job Operations
    client
      .from("nonConformanceJobOperation")
      .select(
        `
        id,
        jobOperationId,
        jobId,
        jobReadableId,
        jobOperation (
          id,
          process (
            name
          )
        )
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    client
      .from("jobOperationStep")
      .select(
        `
        id,
        nonConformanceActionTask!inner (
          nonConformanceId
        ),
        jobOperation!inner (
          id,
          jobId,
          job!inner (
            id,
            jobId
          ),
          process (
            name
          )
        )
      `
      )
      .eq("nonConformanceActionTask.nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Purchase Order Lines
    client
      .from("nonConformancePurchaseOrderLine")
      .select(
        `
        id,
        purchaseOrderLineId,
        purchaseOrderId,
        purchaseOrderReadableId
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Sales Order Lines
    client
      .from("nonConformanceSalesOrderLine")
      .select(
        `
        id,
        salesOrderLineId,
        salesOrderId,
        salesOrderReadableId
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Shipment Lines
    client
      .from("nonConformanceShipmentLine")
      .select(
        `
        id,
        shipmentLineId,
        shipmentId,
        shipmentReadableId
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Receipt Lines
    client
      .from("nonConformanceReceiptLine")
      .select(
        `
        id,
        receiptLineId,
        receiptId,
        receiptReadableId
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Sales Return Order Lines
    client
      .from("nonConformanceSalesReturnOrderLine")
      .select(
        `
        id,
        salesReturnOrderLineId,
        salesReturnOrderId,
        salesReturnOrderReadableId
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Purchase Return Order Lines
    client
      .from("nonConformancePurchaseReturnOrderLine")
      .select(
        `
        id,
        purchaseReturnOrderLineId,
        purchaseReturnOrderId,
        purchaseReturnOrderReadableId
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Tracked Entities
    client
      .from("nonConformanceTrackedEntity")
      .select(
        `
        id,
        trackedEntityId,
        trackedEntity:trackedEntity (
          id,
          readableId
        )
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Customers
    client
      .from("nonConformanceCustomer")
      .select(
        `
        id,
        customerId,
        customer:customer (
          id,
          name
        )
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Suppliers
    client
      .from("nonConformanceSupplier")
      .select(
        `
        id,
        supplierId,
        supplier:supplier (
          id,
          name
        )
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId),

    // Inbound Inspections
    (client as any)
      .from("nonConformanceInspection")
      .select(
        `
        id,
        inspectionId,
        inspection:inspection (
          id,
          inspectionId,
          itemReadableId,
          lotSize,
          status,
          sampleSize,
          acceptanceNumber
        )
      `
      )
      .eq("nonConformanceId", nonConformanceId)
      .eq("companyId", companyId)
  ]);

  return {
    items:
      items.data?.map((item: any) => ({
        type: "items",
        id: item.id,
        documentId: item.itemId,
        documentReadableId: item.readableIdWithRevision || "",
        documentLineId: "",
        disposition: item.disposition,
        quantity: item.quantity,
        createdAt: item.createdAt,
        links: item.links ?? []
      })) || [],
    jobOperations: [
      // Manually-associated job operations
      ...(jobOperations.data?.map((item) => ({
        type: "jobOperations",
        id: item.id,
        documentId: item.jobId ?? "",
        documentLineId: item.jobOperationId,
        documentReadableId: `${item.jobReadableId || ""} - ${
          item.jobOperation?.process?.name || ""
        }`
      })) || []),
      // Jobs from inspection steps
      ...(jobsFromSteps.data?.map((step) => ({
        type: "jobOperationsInspection",
        id: step.id,
        documentId: step.jobOperation?.job?.id ?? "",
        documentLineId: step.jobOperation?.id ?? "",
        documentReadableId: `${step.jobOperation?.job?.jobId || ""} - ${
          step.jobOperation?.process?.name || ""
        }`
      })) || [])
    ],
    purchaseOrderLines:
      purchaseOrderLines.data?.map((item) => ({
        id: item.id,
        type: "purchaseOrderLines",
        documentId: item.purchaseOrderId ?? "",
        documentLineId: item.purchaseOrderLineId,
        documentReadableId: item.purchaseOrderReadableId || ""
      })) || [],
    salesOrderLines:
      salesOrderLines.data?.map((item) => ({
        id: item.id,
        type: "salesOrderLines",
        documentId: item.salesOrderId ?? "",
        documentLineId: item.salesOrderLineId,
        documentReadableId: item.salesOrderReadableId || ""
      })) || [],
    shipmentLines:
      shipmentLines.data?.map((item) => ({
        id: item.id,
        type: "shipmentLines",
        documentId: item.shipmentId ?? "",
        documentLineId: item.shipmentLineId,
        documentReadableId: item.shipmentReadableId || ""
      })) || [],
    receiptLines:
      receiptLines.data?.map((item) => ({
        id: item.id,
        type: "receiptLines",
        documentId: item.receiptId ?? "",
        documentLineId: item.receiptLineId,
        documentReadableId: item.receiptReadableId || ""
      })) || [],
    salesReturnOrderLines:
      salesReturnOrderLines.data?.map((item) => ({
        id: item.id,
        type: "salesReturnOrderLines",
        documentId: item.salesReturnOrderId ?? "",
        documentLineId: item.salesReturnOrderLineId,
        documentReadableId: item.salesReturnOrderReadableId || ""
      })) || [],
    purchaseReturnOrderLines:
      purchaseReturnOrderLines.data?.map((item) => ({
        id: item.id,
        type: "purchaseReturnOrderLines",
        documentId: item.purchaseReturnOrderId ?? "",
        documentLineId: item.purchaseReturnOrderLineId,
        documentReadableId: item.purchaseReturnOrderReadableId || ""
      })) || [],
    trackedEntities:
      trackedEntities.data?.map((item) => ({
        id: item.id,
        type: "trackedEntities",
        documentId: item.trackedEntityId ?? "",
        documentLineId: "",
        documentReadableId:
          item.trackedEntity?.readableId ?? item.trackedEntityId ?? ""
      })) || [],
    customers:
      customers.data?.map((c) => ({
        id: c.id,
        type: "customers",
        documentId: c.customerId ?? "",
        documentLineId: "",
        documentReadableId: c.customer.name
      })) || [],
    suppliers:
      suppliers.data?.map((item) => ({
        id: item.id,
        type: "suppliers",
        documentId: item.supplierId ?? "",
        documentLineId: "",
        documentReadableId: item.supplier.name
      })) || [],
    inspections: ((inspections as any)?.data ?? []).map((link: any) => ({
      id: link.id,
      type: "inspections",
      documentId: link.inspectionId ?? "",
      documentLineId: "",
      documentReadableId: link.inspection?.inspectionId ?? "",
      quantity: link.inspection?.lotSize ?? 0,
      status: link.inspection?.status ?? null
    }))
  };
}

export async function getIssueReviewers(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("nonConformanceReviewer")
    .select("*")
    .eq("nonConformanceId", id)
    .eq("companyId", companyId)
    .order("id", { ascending: true });
}

export async function getIssueSuppliers(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("nonConformanceSupplier")
    .select("supplierId, externalLinkId")
    .eq("nonConformanceId", id)
    .eq("companyId", companyId)
    .order("id", { ascending: true });
}

export async function getIssueType(
  client: SupabaseClient<Database>,
  nonConformanceTypeId: string
) {
  return client
    .from("nonConformanceType")
    .select("*")
    .eq("id", nonConformanceTypeId)
    .single();
}

export async function getIssueTypeByName(
  client: SupabaseClient<Database>,
  companyId: string,
  name: string,
  excludeId?: string
) {
  // Case-insensitive exact match — escape LIKE wildcards in the name
  const pattern = name.replace(/([\\%_])/g, "\\$1");
  let query = client
    .from("nonConformanceType")
    .select("id")
    .eq("companyId", companyId)
    .ilike("name", pattern);

  if (excludeId) {
    query = query.neq("id", excludeId);
  }

  return query.limit(1).maybeSingle();
}

export const ISSUE_TYPES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getIssueTypes(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("nonConformanceType")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, ISSUE_TYPES_PAGING);
  }

  return query;
}

export const ISSUE_WORKFLOWS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getIssueWorkflows(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("nonConformanceWorkflow")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId)
    .eq("active", true);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, ISSUE_WORKFLOWS_PAGING);
  }

  return query;
}

export async function getIssueWorkflowsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("nonConformanceWorkflow")
    .select("*")
    .eq("companyId", companyId)
    .eq("active", true)
    .order("name");
}

export async function getIssueTypesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("nonConformanceType")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
}

export const QUALITY_ACTIONS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: false }]
};

export async function getQualityActions(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("qualityActions")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(
      searchFilter(
        ["readableNonConformanceId", "nonConformanceName"],
        args.search
      )
    );
  }

  if (args) {
    query = setGenericQueryFilters(query, args, QUALITY_ACTIONS_PAGING);
  }

  return query;
}

export async function getQualityDocument(
  client: SupabaseClient<Database>,
  id: string
) {
  return client
    .from("qualityDocument")
    .select("*, qualityDocumentStep(*)")
    .eq("id", id)
    .single();
}

export async function getQualityDocumentSteps(
  client: SupabaseClient<Database>,
  qualityDocumentId: string
) {
  return client
    .from("qualityDocumentStep")
    .select("*")
    .eq("qualityDocumentId", qualityDocumentId);
}

export async function getQualityDocumentVersions(
  client: SupabaseClient<Database>,
  qualityDocument: { name: string; version: number },
  companyId: string
) {
  return client
    .from("qualityDocument")
    .select("*")
    .eq("name", qualityDocument.name)
    .eq("companyId", companyId)
    .neq("version", qualityDocument.version)
    .order("version", { ascending: false });
}

export const QUALITY_DOCUMENTS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getQualityDocuments(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: { search?: string | null } & GenericQueryFilters
) {
  let query = client
    .from("qualityDocuments")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, QUALITY_DOCUMENTS_PAGING);
  }

  return query;
}

export async function getQualityFiles(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  const result = await storage(client)
    .company(companyId)
    .list(`${companyId}/quality/${id}`);
  return result.data ?? [];
}

export async function getRequiredActionsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("nonConformanceRequiredAction")
    .select("id, name")
    .eq("companyId", companyId)
    .eq("active", true)
    .order("name");
}

export const REQUIRED_ACTIONS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getRequiredActions(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("nonConformanceRequiredAction")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, REQUIRED_ACTIONS_PAGING);
  }

  return query;
}

export async function getRequiredAction(
  client: SupabaseClient<Database>,
  requiredActionId: string
) {
  return client
    .from("nonConformanceRequiredAction")
    .select("*")
    .eq("id", requiredActionId)
    .single();
}

export async function getRisk(
  client: SupabaseClient<Database>,
  riskId: string
) {
  return client.from("riskRegister").select("*").eq("id", riskId).single();
}

export const RISKS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: false }]
};

export async function getRisks(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & {
    search?: string | null;
    status?: (typeof riskStatus)[number][] | null;
    source?: (typeof riskSource)[number][] | null;
    // might be needed later for filtering by assignee
    assignee?: string[];
  }
) {
  let query = client
    .from("riskRegisters")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(searchFilter(["title", "description"], args.search));
  }

  if (args?.status && args.status.length > 0) {
    query = query.in("status", args.status);
  }

  if (args?.source && args.source.length > 0) {
    query = query.in("source", args.source);
  }

  if (args?.assignee && args.assignee.length > 0) {
    query = query.in("assignee", args.assignee);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, RISKS_PAGING);
  }

  return query;
}

export async function insertIssueReviewer(
  client: SupabaseClient<Database>,
  reviewer: z.infer<typeof nonConformanceReviewerValidator> & {
    nonConformanceId: string;
    companyId: string;
    createdBy: string;
  }
) {
  return client
    .from("nonConformanceReviewer")
    .insert(reviewer)
    .select("id")
    .single();
}

export async function updateIssueActionProcesses(
  client: SupabaseClient<Database>,
  args: {
    actionTaskId: string;
    processIds: string[];
    companyId: string;
    createdBy: string;
  }
) {
  const { actionTaskId, processIds, companyId, createdBy } = args;
  // Delete all existing process associations
  const deleteResult = await client
    .from("nonConformanceActionProcess")
    .delete()
    .eq("actionTaskId", actionTaskId);

  if (deleteResult.error) {
    return deleteResult;
  }

  // Insert new process associations
  if (processIds.length > 0) {
    return client.from("nonConformanceActionProcess").insert(
      processIds.map((processId) => ({
        actionTaskId: actionTaskId,
        processId,
        companyId: companyId,
        createdBy: createdBy
      }))
    );
  } else {
    return deleteResult;
  }
}

/** The bare status write; starting, reopening and closing an issue is `setIssueStatus` / `completeIssue`. */
export async function updateIssueStatus(
  client: SupabaseClient<Database>,
  update: {
    id: string;
    companyId: string;
    status: Database["public"]["Enums"]["nonConformanceStatus"];
    assignee: string | null | undefined;
    closeDate: string | null | undefined;
    updatedBy: string;
  }
) {
  const { id, companyId, ...row } = update;
  return client
    .from("nonConformance")
    .update(row)
    .eq("id", id)
    .eq("companyId", companyId)
    .in("status", nonConformanceStatus.from(row.status))
    .select("id");
}

/** The bare status write; the operation is `setIssueTaskStatus`, which also tells the integrations. */
export async function updateIssueTaskStatus(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    status: "Pending" | "Completed" | "Skipped" | "In Progress";
    type: "investigation" | "action" | "approval" | "review";
    userId?: string;
    assignee?: string | null;
  }
) {
  const { id, status, type, userId, assignee } = args;
  const table =
    type === "action" || type === "investigation"
      ? "nonConformanceActionTask"
      : type === "review"
        ? "nonConformanceReviewer"
        : "nonConformanceApprovalTask";

  const finalAssignee = assignee || userId;

  // Set completedDate to today when status is "Completed"
  const updateData = {
    status,
    updatedBy: userId,
    assignee: finalAssignee
  };

  if (status === "Completed") {
    const task = await client
      .from(table)
      .select("companyId")
      .eq("id", id)
      .maybeSingle();
    const timezone = task.data?.companyId
      ? await getCompanyTimeZone(client, task.data.companyId)
      : "UTC";
    // @ts-expect-error
    updateData.completedDate = datetime.today(timezone).toString();
  }

  return client
    .from(table)
    .update(updateData)
    .eq("id", id)
    .select("nonConformanceId")
    .single();
}

export async function updateIssueTaskContent(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    type: "action" | "approval" | "review";
    content: JSONContent;
  }
) {
  const { id, content, type } = args;
  const table =
    type === "action"
      ? "nonConformanceActionTask"
      : type === "review"
        ? "nonConformanceReviewer"
        : "nonConformanceApprovalTask";

  return client
    .from(table)
    .update({ notes: content })
    .eq("id", id)
    .select("nonConformanceId")
    .single();
}

export async function insertGauge(
  client: SupabaseClient<Database>,
  input: {
    companyId: string;
    createdBy: string;
    gaugeId?: string;
    gaugeTypeId: string;
    gaugeRole: (typeof gaugeRole)[number];
    gaugeCalibrationStatus: (typeof gaugeCalibrationStatus)[number];
    manufacturer?: string;
    modelNumber?: string;
    serialNumber?: string;
    description?: string;
    dateAcquired?: string;
    lastCalibrationDate?: string;
    nextCalibrationDate?: string;
    locationId?: string;
    storageUnitId?: string;
    calibrationIntervalInMonths?: number;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string; gaugeId: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  let gaugeId: string;
  if (input.gaugeId) {
    gaugeId = input.gaugeId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "gauge",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate gauge sequence"
          } as import("@supabase/supabase-js").PostgrestError)
      };
    }
    gaugeId = seq.data;
  }

  const gauge = await client
    .from("gauges")
    .insert({
      gaugeId,
      gaugeTypeId: input.gaugeTypeId,
      gaugeRole: input.gaugeRole,
      gaugeCalibrationStatus: input.gaugeCalibrationStatus,
      manufacturer: input.manufacturer ?? null,
      modelNumber: input.modelNumber ?? null,
      serialNumber: input.serialNumber ?? null,
      description: input.description ?? null,
      dateAcquired: input.dateAcquired ?? null,
      lastCalibrationDate: input.lastCalibrationDate ?? null,
      nextCalibrationDate: input.nextCalibrationDate ?? null,
      locationId: input.locationId ?? null,
      storageUnitId: input.storageUnitId ?? null,
      calibrationIntervalInMonths: input.calibrationIntervalInMonths ?? 6,
      customFields: input.customFields,
      companyId: input.companyId,
      createdBy: input.createdBy,
      updatedBy: input.createdBy
    })
    .select("id, gaugeId")
    .single();

  if (gauge.error) return { data: null, error: gauge.error };

  return {
    data: { id: gauge.data.id!, gaugeId: gauge.data.gaugeId! },
    error: null
  };
}

export async function updateGauge(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    updatedBy: string;
    gaugeId?: string;
    gaugeTypeId?: string;
    gaugeRole?: (typeof gaugeRole)[number];
    gaugeCalibrationStatus?: (typeof gaugeCalibrationStatus)[number];
    manufacturer?: string | null;
    modelNumber?: string | null;
    serialNumber?: string | null;
    description?: string | null;
    dateAcquired?: string | null;
    lastCalibrationDate?: string | null;
    nextCalibrationDate?: string | null;
    locationId?: string | null;
    storageUnitId?: string | null;
    calibrationIntervalInMonths?: number;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  const { id, ...rest } = input;
  const result = await client
    .from("gauges")
    .update(sanitize(rest))
    .eq("id", id)
    .select("id")
    .single();

  if (result.error) return { data: null, error: result.error };
  return { data: { id: result.data.id! }, error: null };
}

export async function upsertCertificate(
  client: SupabaseClient<Database>,
  certificate:
    | (Omit<z.infer<typeof certificateValidator>, "id"> & {
        companyId: string;
        createdBy: string;
      })
    | (Omit<z.infer<typeof certificateValidator>, "id"> & {
        id: string;
        companyId: string;
        updatedBy: string;
      })
) {
  if ("createdBy" in certificate) {
    return client
      .from("certificate")
      .insert([certificate])
      .select("id")
      .single();
  }

  const { id, companyId, ...update } = certificate;
  return client
    .from("certificate")
    .update(sanitize({ ...update, updatedAt: datetime.timestamp() }))
    .eq("id", id)
    .eq("companyId", companyId)
    .select("id")
    .single();
}

/**
 * Writes a compliance statement and REPLACES its customer / item assignments
 * with the given ones, in one transaction.
 */
export async function upsertComplianceStatement(
  db: Kysely<KyselyDatabase>,
  statement: Omit<z.infer<typeof complianceStatementValidator>, "id"> & {
    id?: string;
    companyId: string;
    userId: string;
  }
): Promise<
  | { data: { id: string }; error: null }
  | { data: null; error: { message: string; code?: string } }
> {
  const {
    id,
    companyId,
    userId,
    customerIds = [],
    itemIds = [],
    ...fields
  } = statement;

  try {
    const statementId = await db.transaction().execute(async (trx) => {
      let writtenId = id;
      if (writtenId) {
        const updated = await trx
          .updateTable("complianceStatement")
          .set({
            ...fields,
            updatedBy: userId,
            updatedAt: datetime.timestamp()
          })
          .where("id", "=", writtenId)
          .where("companyId", "=", companyId)
          .returning("id")
          .executeTakeFirst();
        if (!updated) throw new Error("Compliance statement not found");

        await trx
          .deleteFrom("complianceStatementAssignment")
          .where("complianceStatementId", "=", writtenId)
          .where("companyId", "=", companyId)
          .execute();
      } else {
        const inserted = await trx
          .insertInto("complianceStatement")
          .values({ ...fields, companyId, createdBy: userId })
          .returning("id")
          .executeTakeFirstOrThrow();
        writtenId = inserted.id;
      }

      // The ids come from the form and Kysely bypasses RLS (an FK does not
      // check the tenant): keep only this company's customers and items.
      const requestedCustomerIds = [...new Set(customerIds)];
      const requestedItemIds = [...new Set(itemIds)];
      const [ownCustomers, ownItems] = await Promise.all([
        requestedCustomerIds.length > 0
          ? trx
              .selectFrom("customer")
              .select(["id"])
              .where("id", "in", requestedCustomerIds)
              .where("companyId", "=", companyId)
              .execute()
          : Promise.resolve([]),
        requestedItemIds.length > 0
          ? trx
              .selectFrom("item")
              .select(["id"])
              .where("id", "in", requestedItemIds)
              .where("companyId", "=", companyId)
              .execute()
          : Promise.resolve([])
      ]);

      const assignments = [
        ...ownCustomers.map(({ id: customerId }) => ({
          complianceStatementId: writtenId!,
          companyId,
          customerId,
          createdBy: userId
        })),
        ...ownItems.map(({ id: itemId }) => ({
          complianceStatementId: writtenId!,
          companyId,
          itemId,
          createdBy: userId
        }))
      ];
      if (assignments.length > 0) {
        await trx
          .insertInto("complianceStatementAssignment")
          .values(assignments)
          .execute();
      }

      return writtenId;
    });

    return { data: { id: statementId }, error: null };
  } catch (err) {
    logger.error("Failed to save compliance statement", {
      companyId,
      complianceStatementId: id,
      error: err
    });
    return {
      data: null,
      error: {
        message:
          err instanceof Error ? err.message : "Failed to save statement",
        code: (err as { code?: string })?.code
      }
    };
  }
}

/** The value a partial update sent, else the stored one. A sent null clears it. */
export function sentOrStored<T>(sent: T | undefined, stored: T): T {
  return sent === undefined ? stored : sent;
}

/** The gauge columns a calibration save writes. */
type GaugeCalibrationSummary = {
  gaugeCalibrationStatus: (typeof gaugeCalibrationStatus)[number];
  lastCalibrationDate: string | null;
  nextCalibrationDate: string | null;
  lastCalibrationStatus?: (typeof gaugeCalibrationStatus)[number];
};

/**
 * The gauge columns a calibration sets. A Pass whose next calibration date has
 * already gone by is out of calibration, as the gauge form decides it from the
 * same dates; a Pass also resets `lastCalibrationStatus`, so the nightly check
 * notifies again when the gauge next goes out of calibration.
 */
function calibrationSummary(
  gauge: {
    calibrationIntervalInMonths: number;
    lastCalibrationStatus: (typeof gaugeCalibrationStatus)[number];
  },
  calibration: {
    dateCalibrated: string;
    inspectionStatus: (typeof inspectionStatus)[number];
  },
  today: CalendarDate
): GaugeCalibrationSummary {
  const nextCalibrationDate = parseDate(calibration.dateCalibrated)
    .add({ months: gauge.calibrationIntervalInMonths })
    .toString();
  const passed = calibration.inspectionStatus === "Pass";
  return {
    gaugeCalibrationStatus: passed
      ? gaugeCalibrationStatusFromDates(
          {
            lastCalibrationDate: calibration.dateCalibrated,
            nextCalibrationDate
          },
          today
        )
      : "Out-of-Calibration",
    lastCalibrationDate: calibration.dateCalibrated,
    nextCalibrationDate,
    lastCalibrationStatus: passed
      ? "In-Calibration"
      : gauge.lastCalibrationStatus
  };
}

/**
 * The gauge columns a calibration sets when it is the gauge's latest (no
 * later calibration is recorded), else null (`calibrationSummary`).
 */
export function gaugeCalibrationPatch(
  gauge: {
    lastCalibrationDate: string | null;
    calibrationIntervalInMonths: number;
    lastCalibrationStatus: (typeof gaugeCalibrationStatus)[number];
  },
  calibration: {
    dateCalibrated: string;
    inspectionStatus: (typeof inspectionStatus)[number];
  },
  today: CalendarDate
): GaugeCalibrationSummary | null {
  if (
    gauge.lastCalibrationDate &&
    parseDate(gauge.lastCalibrationDate).compare(
      parseDate(calibration.dateCalibrated)
    ) > 0
  ) {
    return null;
  }
  return calibrationSummary(gauge, calibration, today);
}

type LockedGauge = {
  id: string;
  lastCalibrationDate: string | null;
  calibrationIntervalInMonths: number;
  lastCalibrationStatus: (typeof gaugeCalibrationStatus)[number];
};

/** A gauge's update after a calibration save. */
type GaugeCalibrationUpdate = {
  gaugeId: string;
  values: GaugeCalibrationSummary;
};

/** Whether the gauge's summary shows a calibration of this date. */
function gaugeShowsCalibration(gauge: LockedGauge, dateCalibrated: string) {
  return (
    gauge.lastCalibrationDate !== null &&
    parseDate(gauge.lastCalibrationDate).compare(parseDate(dateCalibrated)) ===
      0
  );
}

/**
 * The gauge columns its latest calibration record sets, read under the
 * gauge's lock, or no dates when it has none left: what a gauge shows once a
 * correction takes its calibration away.
 */
async function latestCalibrationPatch(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  gauge: LockedGauge,
  today: CalendarDate
): Promise<GaugeCalibrationSummary> {
  const latest = await db
    .selectFrom("gaugeCalibrationRecord")
    .select(["dateCalibrated", "inspectionStatus"])
    .where("gaugeId", "=", gauge.id)
    .where("companyId", "=", companyId)
    .orderBy("dateCalibrated", "desc")
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!latest) {
    return {
      gaugeCalibrationStatus: gaugeCalibrationStatusFromDates({}, today),
      lastCalibrationDate: null,
      nextCalibrationDate: null
    };
  }
  return calibrationSummary(gauge, latest, today);
}

/**
 * Refused unless the supplier is the company's: the column references the
 * global `supplier` table, so the database takes another company's.
 */
async function supplierRefusal(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  id: string
): Promise<ServiceError | null> {
  const supplier = await db
    .selectFrom("supplier")
    .select("id")
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (supplier) return null;
  return new NotFoundRefusal({
    message:
      "The supplier could not be found. It may have been deleted, or it belongs to another company."
  });
}

/**
 * Refused unless the approver is an active employee of the company: the
 * column references the global `user` table.
 */
async function approverRefusal(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  id: string
): Promise<ServiceError | null> {
  const employee = await db
    .selectFrom("employee")
    .select("id")
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .where("active", "=", true)
    .executeTakeFirst();
  if (employee) return null;
  return new ValidationRefusal({
    message: "Approved By must be an active employee of this company"
  });
}

/** A calibration record's fields, as its operations take them. */
export type GaugeCalibrationRecordFields = {
  gaugeId: string;
  supplierId?: string;
  dateCalibrated: string;
  requiresAction?: boolean;
  requiresAdjustment?: boolean;
  requiresRepair?: boolean;
  temperature?: number;
  humidity?: number;
  approvedBy?: string;
  measurementStandard?: string;
  calibrationAttempts: { reference: number; actual: number }[];
  notes?: unknown;
  inspectionStatus?: (typeof inspectionStatus)[number];
  customFields?: unknown;
};

/**
 * The record an update changes, locked, so its flags are read as they are
 * when the save writes; undefined when it is not the company's.
 */
function lockStoredCalibration(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  id: string
) {
  return db
    .selectFrom("gaugeCalibrationRecord")
    .select([
      "gaugeId",
      "dateCalibrated",
      "supplierId",
      "approvedBy",
      "requiresAction",
      "requiresAdjustment",
      "requiresRepair"
    ])
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * The company's gauges among `gaugeIds`, locked in id order: two calibrations
 * of one gauge cannot leave it with the earlier one's dates, and two saves
 * moving records between the same two gauges take the locks in one order.
 */
function lockCalibrationGauges(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  gaugeIds: string[]
): Promise<LockedGauge[]> {
  return db
    .selectFrom("gauge")
    .select([
      "id",
      "lastCalibrationDate",
      "calibrationIntervalInMonths",
      "lastCalibrationStatus"
    ])
    .where("id", "in", [...new Set(gaugeIds)])
    .where("companyId", "=", companyId)
    .orderBy("id")
    .forUpdate()
    .execute();
}

/**
 * Writes the record and returns its id. The form sends an emptied supplier,
 * approver, reading or standard as nothing, so one left out is cleared; notes
 * and custom fields left out are not written. The JSON columns are sent as
 * text: node-postgres would send an array as a Postgres array.
 */
async function writeCalibrationRecord(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    /** The record to change; left out, a record is created. */
    id?: string;
    /** A created record's id; left out, one is made. */
    newId?: string;
    record: GaugeCalibrationRecordFields;
    decided: ReturnType<typeof calibrationFlags>;
  }
): Promise<string> {
  const { companyId, userId, record } = args;
  const columns = {
    gaugeId: record.gaugeId,
    dateCalibrated: record.dateCalibrated,
    supplierId: record.supplierId ?? null,
    temperature: record.temperature ?? null,
    humidity: record.humidity ?? null,
    approvedBy: record.approvedBy ?? null,
    measurementStandard: record.measurementStandard ?? null,
    ...args.decided,
    calibrationAttempts: JSON.stringify(record.calibrationAttempts),
    notes:
      record.notes === undefined ? undefined : JSON.stringify(record.notes),
    customFields:
      record.customFields === undefined
        ? undefined
        : JSON.stringify(record.customFields)
  };
  if (args.id) {
    const updated = await db
      .updateTable("gaugeCalibrationRecord")
      .set({ ...columns, updatedBy: userId, updatedAt: datetime.timestamp() })
      .where("id", "=", args.id)
      .where("companyId", "=", companyId)
      .returning("id")
      .executeTakeFirstOrThrow();
    return updated.id;
  }
  // As the form saves it: a reading of 0 is no reading.
  const inserted = await db
    .insertInto("gaugeCalibrationRecord")
    .values({
      ...columns,
      ...(args.newId ? { id: args.newId } : {}),
      temperature: columns.temperature || undefined,
      humidity: columns.humidity || undefined,
      companyId,
      createdBy: userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return inserted.id;
}

/**
 * The gauge updates a saved calibration makes, read after the record's write
 * under the gauges' locks. Its gauge takes it when it is the gauge's latest.
 * A correction that moves the calibration a gauge shows earlier on that
 * gauge, or onto another gauge, leaves that gauge showing its latest
 * remaining record, or none.
 */
async function gaugeUpdatesAfterSave(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  today: CalendarDate,
  args: {
    gauges: LockedGauge[];
    gauge: LockedGauge;
    saved: {
      dateCalibrated: string;
      inspectionStatus: (typeof inspectionStatus)[number];
    };
    stored?: { gaugeId: string; dateCalibrated: string };
  }
): Promise<GaugeCalibrationUpdate[]> {
  const { gauges, gauge, saved, stored } = args;
  const updates: GaugeCalibrationUpdate[] = [];
  const patch = gaugeCalibrationPatch(gauge, saved, today);
  if (patch) {
    updates.push({ gaugeId: gauge.id, values: patch });
  } else if (
    stored?.gaugeId === gauge.id &&
    gaugeShowsCalibration(gauge, stored.dateCalibrated)
  ) {
    updates.push({
      gaugeId: gauge.id,
      values: await latestCalibrationPatch(db, companyId, gauge, today)
    });
  }
  const left =
    stored && stored.gaugeId !== gauge.id
      ? gauges.find((row) => row.id === stored.gaugeId)
      : undefined;
  if (left && stored && gaugeShowsCalibration(left, stored.dateCalibrated)) {
    updates.push({
      gaugeId: left.id,
      values: await latestCalibrationPatch(db, companyId, left, today)
    });
  }
  return updates;
}

function setGaugeCalibration(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  { gaugeId, values }: GaugeCalibrationUpdate
) {
  return db
    .updateTable("gauge")
    .set({ ...values, updatedBy: userId, updatedAt: datetime.timestamp() })
    .where("id", "=", gaugeId)
    .where("companyId", "=", companyId)
    .returning("id")
    .executeTakeFirstOrThrow();
}

/**
 * Saves a calibration record and the gauges it moves, in one transaction. An
 * update keeps a flag left out at its stored value; a create saves it as
 * false. Refused, writing nothing: a record, gauge or supplier that is not
 * the company's, an approver who is not an active employee of the company,
 * and an `inspectionStatus` that contradicts the flags. The supplier and
 * approver are checked only when they change, so a record whose approver
 * has left still saves. Bypasses row-level security: Quality → Gauges owns
 * the gauge and Records the record, and the calling operation's permission
 * is the gate.
 */
export async function saveGaugeCalibrationRecord(
  ctx: ServiceContext,
  args: {
    /** The record to change; left out, a record is created. */
    id?: string;
    /** A created record's id (the form picks it first); left out, one is made. */
    newId?: string;
    record: GaugeCalibrationRecordFields;
  }
): Promise<ServiceError | { id: string }> {
  const { record } = args;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const today = datetime.today(
    await getCompanyTimeZone(ctx.asSystem.pg, companyId)
  );
  const saved = await ctx.transaction(async (tx) => {
    const db = tx.asSystem.pg;
    const stored = args.id
      ? await lockStoredCalibration(db, companyId, args.id)
      : undefined;
    if (args.id && !stored) {
      return new NotFoundRefusal({ message: "Calibration record not found" });
    }
    const decided = calibrationFlags({
      requiresAction: record.requiresAction ?? stored?.requiresAction,
      requiresAdjustment:
        record.requiresAdjustment ?? stored?.requiresAdjustment,
      requiresRepair: record.requiresRepair ?? stored?.requiresRepair
    });
    const contradiction = calibrationInspectionStatusRefusal({
      ...decided,
      inspectionStatus: record.inspectionStatus
    });
    if (contradiction) return new ValidationRefusal({ message: contradiction });
    if (record.supplierId && record.supplierId !== stored?.supplierId) {
      const refused = await supplierRefusal(db, companyId, record.supplierId);
      if (refused) return refused;
    }
    if (record.approvedBy && record.approvedBy !== stored?.approvedBy) {
      const refused = await approverRefusal(db, companyId, record.approvedBy);
      if (refused) return refused;
    }
    const gauges = await lockCalibrationGauges(db, companyId, [
      record.gaugeId,
      stored?.gaugeId ?? record.gaugeId
    ]);
    const gauge = gauges.find((row) => row.id === record.gaugeId);
    if (!gauge) return new NotFoundRefusal({ message: "Gauge not found" });

    const id = await writeCalibrationRecord(db, {
      companyId,
      userId,
      id: args.id,
      newId: args.newId,
      record,
      decided
    });
    const updates = await gaugeUpdatesAfterSave(db, companyId, today, {
      gauges,
      gauge,
      saved: {
        dateCalibrated: record.dateCalibrated,
        inspectionStatus: decided.inspectionStatus
      },
      stored
    });
    for (const update of updates) {
      await setGaugeCalibration(db, companyId, userId, update);
    }
    return { id };
  });
  if (saved.isErr()) return saved.error;
  return saved.value;
}

export async function upsertGaugeType(
  client: SupabaseClient<Database>,
  gaugeType:
    | (Omit<z.infer<typeof gaugeTypeValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof issueTypeValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in gaugeType) {
    return client.from("gaugeType").insert([gaugeType]).select("id");
  } else {
    return requireAffected(
      client
        .from("gaugeType")
        .update(sanitize(gaugeType))
        .eq("id", gaugeType.id)
        .select("id")
    );
  }
}

export async function insertIssue(
  client: SupabaseClient<Database>,
  input: {
    companyId: string;
    createdBy: string;
    nonConformanceId?: string;
    name: string;
    priority: "Low" | "Medium" | "High" | "Critical";
    source: "Internal" | "External";
    locationId: string;
    nonConformanceTypeId: string;
    openDate?: string;
    description?: string;
    nonConformanceWorkflowId?: string;
    dueDate?: string;
    closeDate?: string;
    quantity?: number;
    requiredActionIds?: string[];
    approvalRequirements?: (typeof nonConformanceApprovalRequirement)[number][];
    items?: string[];
    jobOperationId?: string;
    customerId?: string;
    supplierId?: string;
    salesOrderLineId?: string;
    operationSupplierProcessId?: string;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string; nonConformanceId: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  let nonConformanceId: string;
  if (input.nonConformanceId) {
    nonConformanceId = input.nonConformanceId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "nonConformance",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate nonConformance sequence"
          } as import("@supabase/supabase-js").PostgrestError)
      };
    }
    nonConformanceId = seq.data;
  }

  const {
    items,
    jobOperationId,
    customerId,
    supplierId,
    salesOrderLineId,
    operationSupplierProcessId,
    ...data
  } = input;

  const result = await client
    .from("nonConformance")
    .insert({
      nonConformanceId,
      name: data.name,
      priority: data.priority,
      source: data.source,
      locationId: data.locationId,
      nonConformanceTypeId: data.nonConformanceTypeId,
      // Matches insertPurchaseOrder / insertSalesOrder, which default their own NOT NULL date.
      openDate:
        data.openDate ??
        datetime
          .today(await getCompanyTimeZone(client, data.companyId))
          .toString(),
      description: data.description ?? null,
      nonConformanceWorkflowId: data.nonConformanceWorkflowId ?? null,
      dueDate: data.dueDate ?? null,
      closeDate: data.closeDate ?? null,
      quantity: data.quantity ?? 1,
      requiredActionIds: data.requiredActionIds ?? [],
      approvalRequirements: data.approvalRequirements ?? [],
      customFields: data.customFields,
      companyId: data.companyId,
      createdBy: data.createdBy
    })
    .select("id, nonConformanceId")
    .single();

  if (result.error || !result.data) {
    return { data: null, error: result.error };
  }

  const ncrId = result.data.id;

  if (items && items.length > 0) {
    const itemInsert = await client.from("nonConformanceItem").insert(
      items.map((item) => ({
        nonConformanceId: ncrId,
        itemId: item,
        companyId: input.companyId,
        createdBy: input.createdBy
      }))
    );
    if (itemInsert.error) {
      logger.error("Failed to insert non-conformance item", {
        error: itemInsert.error
      });
    }
  }

  if (jobOperationId) {
    // Callers pass the service role, so every lookup keyed on a caller id is
    // scoped: a foreign id matches nothing and no link is written.
    const jobOperation = await client
      .from("jobOperation")
      .select("*")
      .eq("id", jobOperationId)
      .eq("companyId", input.companyId)
      .single();
    if (jobOperation?.data) {
      const job = await client
        .from("job")
        .select("*")
        .eq("id", jobOperation.data.jobId)
        .eq("companyId", input.companyId)
        .single();
      if (job.data) {
        const jobOperationInsert = await client
          .from("nonConformanceJobOperation")
          .insert([
            {
              jobId: jobOperation.data.jobId,
              jobOperationId,
              nonConformanceId: ncrId,
              jobReadableId: job.data?.jobId,
              companyId: input.companyId,
              createdBy: input.createdBy
            }
          ]);
        if (jobOperationInsert.error) {
          logger.error("Failed to insert non-conformance job operation", {
            error: jobOperationInsert.error
          });
        }
      }
    }
  }

  if (customerId) {
    const customerInsert = await client.from("nonConformanceCustomer").insert([
      {
        companyId: input.companyId,
        createdBy: input.createdBy,
        customerId: customerId,
        nonConformanceId: ncrId
      }
    ]);
    if (customerInsert.error) {
      logger.error("Failed to insert non-conformance customer", {
        error: customerInsert.error
      });
    }
  }

  // The outside-processing operation's supplier (below) is skipped when it is
  // this one, so the issue never lists a supplier twice.
  if (supplierId) {
    const supplierInsert = await client.from("nonConformanceSupplier").insert([
      {
        companyId: input.companyId,
        createdBy: input.createdBy,
        supplierId,
        nonConformanceId: ncrId
      }
    ]);
    if (supplierInsert.error) {
      logger.error("Failed to insert non-conformance supplier", {
        error: supplierInsert.error
      });
    }
  }

  if (salesOrderLineId) {
    const salesOrderLine = await client
      .from("salesOrderLine")
      .select("*, salesOrder(salesOrderId)")
      .eq("id", salesOrderLineId)
      .eq("companyId", input.companyId)
      .single();
    if (salesOrderLine.data) {
      const salesOrderLineInsert = await client
        .from("nonConformanceSalesOrderLine")
        .insert([
          {
            companyId: input.companyId,
            createdBy: input.createdBy,
            salesOrderLineId: salesOrderLineId,
            salesOrderId: salesOrderLine.data.salesOrderId,
            salesOrderReadableId: salesOrderLine.data.salesOrder.salesOrderId,
            nonConformanceId: ncrId
          }
        ]);
      if (salesOrderLineInsert.error) {
        logger.error("Failed to insert non-conformance sales order line", {
          error: salesOrderLineInsert.error
        });
      }
    }
  }

  if (operationSupplierProcessId) {
    const operationSupplierProcess = await client
      .from("supplierProcess")
      .select("*")
      .eq("id", operationSupplierProcessId)
      .eq("companyId", input.companyId)
      .single();

    if (
      operationSupplierProcess.data &&
      operationSupplierProcess.data.supplierId !== supplierId
    ) {
      const nonConformanceSupplierInsert = await client
        .from("nonConformanceSupplier")
        .insert([
          {
            companyId: input.companyId,
            createdBy: input.createdBy,
            supplierId: operationSupplierProcess.data.supplierId,
            nonConformanceId: ncrId
          }
        ]);
      if (nonConformanceSupplierInsert.error) {
        logger.error("Failed to insert non-conformance supplier", {
          error: nonConformanceSupplierInsert.error
        });
      }
    }
  }

  return {
    data: { id: ncrId, nonConformanceId: result.data.nonConformanceId },
    error: null
  };
}

const issueEditableFields = [
  "nonConformanceId",
  "name",
  "priority",
  "source",
  "locationId",
  "nonConformanceTypeId",
  "nonConformanceWorkflowId",
  "openDate",
  "dueDate",
  "closeDate",
  "description",
  "quantity",
  "requiredActionIds",
  "approvalRequirements",
  "customFields"
] as const;

/**
 * Writes only the fields sent, from `issueEditableFields`: `status` moves
 * only through `setIssueStatus` and `completeIssue`.
 */
export async function updateIssue(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    companyId: string;
    updatedBy: string;
    nonConformanceId?: string;
    name?: string;
    priority?: "Low" | "Medium" | "High" | "Critical";
    source?: "Internal" | "External";
    locationId?: string;
    nonConformanceTypeId?: string;
    nonConformanceWorkflowId?: string | null;
    openDate?: string;
    dueDate?: string | null;
    closeDate?: string | null;
    description?: string | null;
    quantity?: number;
    requiredActionIds?: string[];
    approvalRequirements?: (typeof nonConformanceApprovalRequirement)[number][];
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  const result = await client
    .from("nonConformance")
    .update({
      ...sanitize(pick(input, [...issueEditableFields])),
      updatedBy: input.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .eq("id", input.id)
    .eq("companyId", input.companyId)
    .select("id")
    .single();

  if (result.error) return { data: null, error: result.error };
  return { data: { id: result.data.id }, error: null };
}

export async function insertIssueWorkflow(
  client: SupabaseClient<Database>,
  nonConformanceWorkflow: Omit<
    z.infer<typeof issueWorkflowValidator>,
    "id" | "requiredActionIds"
  > & {
    requiredActionIds?: string[];
    companyId: string;
    createdBy: string;
  }
) {
  return client
    .from("nonConformanceWorkflow")
    .insert([nonConformanceWorkflow])
    .select("id")
    .single();
}

export async function updateIssueWorkflow(
  client: SupabaseClient<Database>,
  nonConformanceWorkflow: Omit<
    z.infer<typeof issueWorkflowValidator>,
    "id" | "requiredActionIds"
  > & {
    requiredActionIds?: string[];
    id: string;
    companyId: string;
    updatedBy: string;
  }
) {
  return requireAffected(
    client
      .from("nonConformanceWorkflow")
      .update(sanitize(nonConformanceWorkflow))
      .eq("id", nonConformanceWorkflow.id)
      .eq("companyId", nonConformanceWorkflow.companyId)
      .select("id")
  );
}

/** A table whose rows have an `id` and a `companyId`. */
type CompanyScopedTable = Parameters<typeof refuseUnlessOwned>[1];

/**
 * Refused unless every id is a row of `table` in the company, read as the
 * system: most foreign keys are single-column, so a write keyed on another
 * company's id would be stored. Empty and repeated ids are ignored. `name`
 * names the record in the refusal.
 */
export async function refuseUnlessAllOwned(
  ctx: ServiceContext,
  table: CompanyScopedTable,
  ids: readonly (string | null | undefined)[],
  name: string = table
): Promise<ServiceError | null> {
  const wanted = pluckUnique(ids, (id) => id || null);
  if (wanted.length === 0) return null;
  // Every table in the union has `id` and `companyId`; the cast only narrows
  // the union so supabase-js can type the builder.
  const { data, error } = await ctx.asSystem.supabase
    .from(table as "location")
    .select("id")
    .eq("companyId", ctx.company.id)
    .in("id", wanted);
  if (error) {
    return new InternalFailure({
      message: `Failed to read the ${name}s`,
      cause: error
    });
  }
  const found = new Set(data.map((row) => row.id));
  const missing = wanted.filter((id) => !found.has(id));
  if (missing.length === 0) return null;
  return new NotFoundRefusal({
    message: `${name.charAt(0).toUpperCase()}${name.slice(1)} ${missing.join(", ")} could not be found. It may have been deleted, or it belongs to another company.`
  });
}

/** The table each risk source's `sourceId` names a row of; none for General. */
const riskSourceTable: Record<
  (typeof riskSource)[number],
  CompanyScopedTable | null
> = {
  Customer: "customer",
  General: null,
  Item: "item",
  Job: "job",
  "Quote Line": "quoteLine",
  Supplier: "supplier",
  "Work Center": "workCenter"
};

/**
 * Refused unless the item and the record a risk names are the company's: the
 * register's `itemId` foreign key is single-column, and `sourceId` has none.
 * Pass only the values the save writes anew.
 */
export async function riskReferenceRefusal(
  ctx: ServiceContext,
  risk: {
    itemId?: string | null;
    source: (typeof riskSource)[number];
    sourceId?: string | null;
  }
): Promise<ServiceError | null> {
  const table = riskSourceTable[risk.source];
  const [item, source] = await Promise.all([
    risk.itemId ? refuseUnlessOwned(ctx, "item", { id: risk.itemId }) : null,
    table && risk.sourceId
      ? refuseUnlessOwned(ctx, table, { id: risk.sourceId })
      : null
  ]);
  return item ?? source;
}

export async function upsertIssueType(
  client: SupabaseClient<Database>,
  nonConformanceType:
    | (Omit<z.infer<typeof issueTypeValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof issueTypeValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in nonConformanceType) {
    return client
      .from("nonConformanceType")
      .insert([nonConformanceType])
      .select("id");
  } else {
    return requireAffected(
      client
        .from("nonConformanceType")
        .update(sanitize(nonConformanceType))
        .eq("id", nonConformanceType.id)
        .select("id")
    );
  }
}

export async function upsertRequiredAction(
  client: SupabaseClient<Database>,
  requiredAction:
    | (Omit<z.infer<typeof issueTypeValidator>, "id"> & {
        companyId: string;
        active?: boolean;
        createdBy: string;
      })
    | (Omit<z.infer<typeof issueTypeValidator>, "id"> & {
        id: string;
        active?: boolean;
        updatedBy: string;
      })
) {
  if ("createdBy" in requiredAction) {
    return client
      .from("nonConformanceRequiredAction")
      .insert([requiredAction])
      .select("id");
  } else {
    return requireAffected(
      client
        .from("nonConformanceRequiredAction")
        .update(sanitize(requiredAction))
        .eq("id", requiredAction.id)
        .select("id")
    );
  }
}

export async function upsertQualityDocument(
  client: SupabaseClient<Database>,
  qualityDocument:
    | (Omit<z.infer<typeof qualityDocumentValidator>, "id"> & {
        companyId: string;
        createdBy: string;
      })
    | (Omit<z.infer<typeof qualityDocumentValidator>, "id"> & {
        id: string;
        companyId?: string;
        updatedBy: string;
      })
) {
  const { copyFromId, ...rest } = qualityDocument;
  if ("id" in rest) {
    // companyId narrows the match; it must never move the row.
    const { id, companyId, ...update } = rest;
    let query = client
      .from("qualityDocument")
      .update(sanitize(update))
      .eq("id", id);
    if (companyId) query = query.eq("companyId", companyId);
    return query.select("id").single();
  }

  const insert = await client
    .from("qualityDocument")
    .insert([rest])
    .select("id")
    .single();
  if (insert.error) {
    return insert;
  }
  if (copyFromId) {
    const qualityDocument = await client
      .from("qualityDocument")
      .select("*, qualityDocumentStep(*)")
      .eq("id", copyFromId)
      .single();

    if (qualityDocument.error) {
      return qualityDocument;
    }

    const steps = qualityDocument.data.qualityDocumentStep ?? [];
    const workInstruction = (qualityDocument.data.content ?? {}) as JSONContent;

    const [updateWorkInstructions, insertSteps] = await Promise.all([
      requireAffected(
        client
          .from("qualityDocument")
          .update({
            content: workInstruction,
            tags: qualityDocument.data.tags
          })
          .eq("id", insert.data.id)
          .select("id")
      ),
      steps.length > 0
        ? client.from("qualityDocumentStep").insert(
            steps.map((step) => {
              const { id, qualityDocumentId, ...rest } = step;
              return {
                ...rest,
                qualityDocumentId: insert.data.id,
                companyId: qualityDocument.data.companyId!
              };
            })
          )
        : Promise.resolve({ data: null, error: null })
    ]);

    if (updateWorkInstructions.error) {
      return updateWorkInstructions;
    }
    if (insertSteps.error) {
      return insertSteps;
    }
  }
  return insert;
}

/** The bare row write; the operations are `createRisk` / `updateRisk`, which notify the assignee. */
export async function upsertRisk(
  client: SupabaseClient<Database>,
  risk:
    | (Omit<
        z.infer<typeof riskRegisterValidator>,
        "id" | "severity" | "likelihood"
      > & {
        severity: number;
        likelihood: number;
        companyId: string;
        createdBy: string;
      })
    | (Omit<
        z.infer<typeof riskRegisterValidator>,
        "id" | "severity" | "likelihood" | "notes" | "assignee"
      > & {
        severity: number;
        likelihood: number;
        /** Left out, the stored notes are kept. */
        notes?: z.infer<typeof riskRegisterValidator>["notes"];
        /** Left out, the stored assignee is kept; null clears it. */
        assignee?: string | null;
        id: string;
        updatedBy: string; // This might be used for history/tracking if added
      })
) {
  if ("id" in risk) {
    const { updatedBy, ...data } = risk;
    return client
      .from("riskRegister")
      .update({
        ...sanitize(data),
        updatedBy,
        updatedAt: datetime.timestamp()
      })
      .eq("id", risk.id)
      .select("id")
      .single();
  } else {
    return client
      .from("riskRegister")
      .insert([
        {
          ...sanitize(risk)
        }
      ])
      .select("id")
      .single();
  }
}

// -------------------------------------------------------------
// Inbound Inspections (lot-based)
// -------------------------------------------------------------

export const INSPECTIONS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: false }]
};

export async function getInspections(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & {
    search?: string | null;
    status?: string | null;
    source?: string | null;
  }
) {
  // No receipt embed: the generic sourceDocumentId carries no FK, so the
  // source document is denormalized onto the row (sourceDocumentReadableId).
  let query = client
    .from("inspection")
    .select(
      // The measurement count lets the row menu offer Delete only on a lot
      // that recorded nothing, as the server requires.
      "*, item(readableId, name), supplier(name), workCenter(name), inspectionSample(status), inspectionMeasurement(count)",
      { count: listCount(args) }
    )
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(
      searchFilter(
        ["itemReadableId", "sourceDocumentReadableId", "notes"],
        args.search
      )
    );
  }

  if (args?.status) {
    // @ts-expect-error - status is a valid enum value
    query = query.eq("status", args.status);
  }

  if (args?.source) {
    // @ts-expect-error - source is a valid enum value
    query = query.eq("sourceDocument", args.source);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, INSPECTIONS_PAGING);
  }

  return query;
}

export async function getInspection(
  client: SupabaseClient<Database>,
  id: string
) {
  return (
    (client as any)
      .from("inspection")
      .select(
        "*, item(readableId, name, type, itemTrackingType), supplier(name), inspectionSample(*, trackedEntity(id, readableId, attributes, status, sourceDocumentReadableId))"
      )
      .eq("id", id)
      // Samples in the order they were made: an embed has no order of its own,
      // and an UPDATE moves a row, so the grids' positions would shift.
      .order("createdAt", { referencedTable: "inspectionSample" })
      .order("id", { referencedTable: "inspectionSample" })
      .single()
  );
}

/**
 * All inspection lots created for a receipt (one per inspected receipt line),
 * keyed by the source-generic columns. Powers the receipt header's link/dropdown
 * to its inspections.
 */
export async function getReceiptInspections(
  client: SupabaseClient<Database>,
  receiptId: string,
  companyId: string
) {
  return client
    .from("inspection")
    .select(
      "id, inspectionId, itemId, itemReadableId, sourceDocumentLineId, status"
    )
    .eq("sourceDocument", "Receipt")
    .eq("sourceDocumentId", receiptId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
}

/**
 * Receipt-sourced lots only: the received tracked entities are linked to the
 * receipt line through their attributes.
 */
export async function getInspectionTrackedEntities(
  client: SupabaseClient<Database>,
  receiptLineId: string,
  companyId: string
) {
  return client
    .from("trackedEntity")
    .select("*")
    .eq("attributes ->> Receipt Line", receiptLineId)
    .eq("companyId", companyId);
}

/**
 * The tracked entities of an item a manual inspection may take: Available or
 * On Hold (a manual inspection holds what it inspects, and releases or rejects
 * it at the verdict).
 * Every unit, not the first 1,000: the New Inspection drawer searches them in
 * the browser, so a cut list would hide units with no sign of it. Paged in
 * `readableId, id` order so the pages neither overlap nor skip a row.
 */
export async function getInspectableTrackedEntities(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return fetchAllFromTable<{
    id: string;
    readableId: string | null;
    quantity: number;
    status: Database["public"]["Enums"]["trackedEntityStatus"];
  }>(client, "trackedEntity", "id, readableId, quantity, status", (query) =>
    query
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .in("status", ["Available", "On Hold"])
      .order("readableId", { ascending: true })
      .order("id", { ascending: true })
  );
}

/**
 * The tracked entities a manual inspection covers (Receipt lots find theirs
 * through the receipt line: getInspectionTrackedEntities).
 */
export async function getManualInspectionTrackedEntities(
  client: SupabaseClient<Database>,
  inspectionId: string,
  companyId: string
) {
  return client
    .from("inspectionTrackedEntity")
    .select("trackedEntity(*)")
    .eq("inspectionId", inspectionId)
    .eq("companyId", companyId);
}

/** The issues an inspection is linked to (a rejected lot's NCR, or a manual link). */
export async function getInspectionIssues(
  client: SupabaseClient<Database>,
  inspectionId: string,
  companyId: string
) {
  return client
    .from("nonConformanceInspection")
    .select("id, nonConformance(id, nonConformanceId, name, status)")
    .eq("inspectionId", inspectionId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
}

export async function getInspectionSamplingPlans(
  client: SupabaseClient<Database>,
  inspectionId: string,
  companyId: string
) {
  // Embed by target table name, never alias:fkColumn — composite-FK embeds
  // break with the alias form.
  return client
    .from("inspectionSamplingPlan")
    .select(
      "*, inspectionFeature(id, label, description, pageNumber, type, nominalValue, tolerancePlus, toleranceMinus, unit, gaugeTypeId, pmiItemId, materialCondition, gaugeType(name))"
    )
    .eq("inspectionId", inspectionId)
    .eq("companyId", companyId);
}

/**
 * The gauges an inspection lot's view needs: every Active gauge (the
 * selectable options — Inactive gauges are retired and never offered, the
 * engine refuses them too) plus any gauge already recorded on this lot, even
 * if it has since been retired, so the record keeps showing its readable id.
 */
export async function getInspectionGauges(
  client: SupabaseClient<Database>,
  companyId: string,
  inspectionId: string
) {
  const recorded = await client
    .from("inspectionSamplingPlan")
    .select("gaugeId")
    .eq("inspectionId", inspectionId)
    .eq("companyId", companyId)
    .not("gaugeId", "is", null);
  const recordedIds = [
    ...new Set((recorded.data ?? []).map((row) => row.gaugeId as string))
  ];

  const query = client
    .from("gauges")
    .select(
      "id, gaugeId, description, gaugeTypeId, gaugeStatus, gaugeCalibrationStatusWithDueDate, nextCalibrationDate"
    )
    .eq("companyId", companyId);

  return (
    recordedIds.length > 0
      ? query.or(
          `gaugeStatus.eq.Active,id.in.(${recordedIds.map((id) => `"${id}"`).join(",")})`
        )
      : query.eq("gaugeStatus", "Active")
  ).order("gaugeId");
}

export async function getInspectionMeasurements(
  client: SupabaseClient<Database>,
  inspectionId: string,
  companyId: string
) {
  return client
    .from("inspectionMeasurement")
    .select("*")
    .eq("inspectionId", inspectionId)
    .eq("companyId", companyId);
}

export async function getItemInspectionDocumentAssignments(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("itemInspectionDocumentAssignment")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId);
}

export async function upsertItemInspectionDocumentAssignment(
  client: SupabaseClient<Database>,
  assignment: z.infer<typeof itemInspectionDocumentAssignmentValidator> & {
    companyId: string;
    userId: string;
  }
) {
  if (!assignment.inspectionDocumentId) {
    return client
      .from("itemInspectionDocumentAssignment")
      .delete()
      .eq("itemId", assignment.itemId)
      .eq("usage", assignment.usage)
      .eq("companyId", assignment.companyId);
  }

  const existing = await client
    .from("itemInspectionDocumentAssignment")
    .select("itemId")
    .eq("itemId", assignment.itemId)
    .eq("usage", assignment.usage)
    .eq("companyId", assignment.companyId)
    .maybeSingle();

  if (existing.data) {
    return client
      .from("itemInspectionDocumentAssignment")
      .update({
        inspectionDocumentId: assignment.inspectionDocumentId,
        updatedBy: assignment.userId,
        updatedAt: datetime.timestamp()
      })
      .eq("itemId", assignment.itemId)
      .eq("usage", assignment.usage)
      .eq("companyId", assignment.companyId);
  }

  return client.from("itemInspectionDocumentAssignment").insert({
    itemId: assignment.itemId,
    usage: assignment.usage,
    inspectionDocumentId: assignment.inspectionDocumentId,
    companyId: assignment.companyId,
    createdBy: assignment.userId
  });
}

// -------------------------------------------------------------
// First Article Inspections (AS9102)
// -------------------------------------------------------------
// The FAI is a 1:1 extension of a `First Article` inspection lot. Form 1 and
// Form 2 are editable only while the FAI is Draft; after approval the only
// edit is the customer approval. The lifecycle transitions (verify, reopen,
// approve, delete) are the Kysely transactions further down this file.

const FIRST_ARTICLE_LOCKED = "This first article is locked";

type FirstArticleResult<T> =
  | { data: T; error: null }
  | { data: null; error: { message: string } };

export async function getFirstArticleInspections(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & {
    search: string | null;
    status: string | null;
  }
) {
  let query = client
    .from("firstArticleInspection")
    .select(
      "*, inspection(inspectionId, status), item(readableId, readableIdWithRevision, name), job(jobId)",
      { count: "exact" }
    )
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(
      searchFilter(
        ["partNumber", "partName", "manufacturingProcessReference"],
        args.search
      )
    );
  }

  if (args?.status) {
    // @ts-ignore - status is a valid enum value
    query = query.eq("status", args.status);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, [
      { column: "createdAt", ascending: false }
    ]);
  }

  return query;
}

export async function getFirstArticleInspectionsByJob(
  client: SupabaseClient<Database>,
  jobId: string,
  companyId: string
) {
  return client
    .from("firstArticleInspection")
    .select(
      "id, status, scope, itemId, jobMakeMethodId, inspection(inspectionId, status), item(readableId, readableIdWithRevision, name)"
    )
    .eq("jobId", jobId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
}

/** The FAI a `First Article` inspection lot belongs to; null for other lots. */
export async function getFirstArticleInspectionByLot(
  db: Kysely<KyselyDatabase>,
  inspectionId: string,
  companyId: string
) {
  // Kysely: an inspection decision also runs as a posting, which has no
  // PostgREST client.
  return maybeSingle(
    db,
    "firstArticleInspection",
    { inspectionId, companyId },
    { columns: ["id", "status"] }
  );
}

/**
 * What the manual "New First Article" form offers for a job: its make methods
 * (root and made sub-assemblies) and, for the baseline select, the approved
 * FAIs of any revision of those parts.
 */
export async function getFirstArticleCreateOptions(
  client: SupabaseClient<Database>,
  jobId: string,
  companyId: string
): Promise<
  FirstArticleResult<{
    makeMethods: {
      id: string;
      itemId: string;
      readableId: string;
      label: string;
    }[];
    baselines: {
      id: string;
      readableId: string;
      label: string;
    }[];
  }>
> {
  const makeMethods = await client
    .from("jobMakeMethod")
    .select(
      "id, itemId, parentMaterialId, item(readableId, readableIdWithRevision, name)"
    )
    .eq("jobId", jobId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
  if (makeMethods.error) return { data: null, error: makeMethods.error };

  const readableIds = [
    ...new Set(
      (makeMethods.data ?? [])
        .map((method) => method.item?.readableId)
        .filter((id): id is string => !!id)
    )
  ];

  const approved =
    readableIds.length > 0
      ? await client
          .from("firstArticleInspection")
          .select(
            "id, approvedAt, partNumber, partRevision, item!inner(readableId, readableIdWithRevision), inspection(inspectionId)"
          )
          .eq("companyId", companyId)
          .eq("status", "Approved")
          .in("item.readableId", readableIds)
          .order("approvedAt", { ascending: false })
      : { data: [], error: null };
  if (approved.error) return { data: null, error: approved.error };

  return {
    data: {
      makeMethods: (makeMethods.data ?? []).map((method) => ({
        id: method.id,
        itemId: method.itemId,
        readableId: method.item?.readableId ?? "",
        label: [
          method.item?.readableIdWithRevision ?? method.item?.readableId,
          method.item?.name
        ]
          .filter(Boolean)
          .join(" — ")
      })),
      baselines: (approved.data ?? []).map((fai) => ({
        id: fai.id,
        readableId: fai.item?.readableId ?? "",
        label: [
          fai.inspection?.inspectionId,
          fai.item?.readableIdWithRevision ?? fai.partNumber
        ]
          .filter(Boolean)
          .join(" — ")
      }))
    },
    error: null
  };
}

/**
 * Everything the FAI detail page and the FAIR PDF show: the extension with its
 * lot, the plan's features with the first sample's readings (Form 3), the Form
 * 2 rows, and the Form 1 index derived live from the make method's materials.
 */
export async function getFirstArticleInspection(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  const fai = await client
    .from("firstArticleInspection")
    .select(
      "*, inspection(id, inspectionId, status, inspectionDocumentId, dispositionedAt), item(id, readableId, readableIdWithRevision, name, revision), job(id, jobId, status, customerId)"
    )
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
  if (fai.error) return { data: null, error: fai.error } as const;
  if (!fai.data || !fai.data.inspection) {
    return {
      data: null,
      error: { message: "First article not found" }
    } as const;
  }

  const firstArticle = fai.data;
  const lot = fai.data.inspection;

  const [
    features,
    samples,
    measurements,
    ncrLinks,
    products,
    materials,
    operations,
    baseline
  ] = await Promise.all([
    lot.inspectionDocumentId
      ? client
          .from("inspectionFeature")
          .select(
            "id, label, description, type, nominalValue, tolerancePlus, toleranceMinus, unit, designator, referenceLocation, materialCondition, sizeFeatureId"
          )
          .eq("inspectionDocumentId", lot.inspectionDocumentId)
          .eq("companyId", companyId)
      : Promise.resolve({ data: [], error: null }),
    client
      .from("inspectionSample")
      .select("id, status, trackedEntity(readableId)")
      .eq("inspectionId", lot.id)
      .eq("companyId", companyId)
      .order("createdAt", { ascending: true })
      .order("id", { ascending: true }),
    client
      .from("inspectionMeasurement")
      .select(
        "inspectionFeatureId, inspectionSampleId, value, status, bonus, allowable, notes"
      )
      .eq("inspectionId", lot.id)
      .eq("companyId", companyId),
    client
      .from("nonConformanceInspection")
      .select("nonConformanceId")
      .eq("inspectionId", lot.id)
      .eq("companyId", companyId),
    client
      .from("firstArticleInspectionProduct")
      .select("*")
      .eq("firstArticleInspectionId", id)
      .eq("companyId", companyId)
      .order("sortOrder", { ascending: true })
      .order("createdAt", { ascending: true }),
    // The make method is gone once its job is deleted or Get Method rebuilt
    // the sub-assembly (the FK sets null): no live Form 1 index, no operations.
    firstArticle.jobMakeMethodId
      ? client
          .from("jobMaterial")
          .select(
            "id, itemId, methodType, item(readableId, readableIdWithRevision, name, type)"
          )
          .eq("jobMakeMethodId", firstArticle.jobMakeMethodId)
          .eq("companyId", companyId)
          .order("order", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    firstArticle.jobMakeMethodId
      ? client
          .from("jobOperation")
          .select("id, description, process(name)")
          .eq("jobMakeMethodId", firstArticle.jobMakeMethodId)
          .eq("companyId", companyId)
          .order("order", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    firstArticle.baselineFirstArticleInspectionId
      ? client
          .from("firstArticleInspection")
          .select("id, partNumber, partRevision, inspection(inspectionId)")
          .eq("id", firstArticle.baselineFirstArticleInspectionId)
          .eq("companyId", companyId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null })
  ]);

  for (const result of [
    features,
    samples,
    measurements,
    ncrLinks,
    products,
    materials,
    operations,
    baseline
  ]) {
    if (result.error) return { data: null, error: result.error } as const;
  }

  const ncrIds = [
    ...new Set((ncrLinks.data ?? []).map((link) => link.nonConformanceId))
  ];
  const indexMaterials = (materials.data ?? [])
    .map((material) => ({
      material,
      partType: indexPartType({
        itemType: material.item?.type ?? null,
        methodType: material.methodType
      })
    }))
    .filter(
      (
        entry
      ): entry is {
        material: (typeof entry)["material"];
        partType: NonNullable<(typeof entry)["partType"]>;
      } => entry.partType !== null
    );
  const indexItemIds = [
    ...new Set(indexMaterials.map((entry) => entry.material.itemId))
  ];

  const [ncrs, approvedByItem] = await Promise.all([
    ncrIds.length > 0
      ? client
          .from("nonConformance")
          .select("id, nonConformanceId")
          .in("id", ncrIds)
          .eq("companyId", companyId)
      : Promise.resolve({ data: [], error: null }),
    indexItemIds.length > 0
      ? client
          .from("firstArticleInspection")
          .select("id, itemId, approvedAt, inspection(inspectionId)")
          .in("itemId", indexItemIds)
          .eq("status", "Approved")
          .eq("companyId", companyId)
          .order("approvedAt", { ascending: false })
      : Promise.resolve({ data: [], error: null })
  ]);
  if (ncrs.error) return { data: null, error: ncrs.error } as const;
  if (approvedByItem.error) {
    return { data: null, error: approvedByItem.error } as const;
  }

  // Newest first, so the first row per item is its latest approved FAI.
  const latestApproved = new Map<
    string,
    { id: string; fairIdentifier: string | null }
  >();
  for (const row of approvedByItem.data ?? []) {
    if (!latestApproved.has(row.itemId)) {
      latestApproved.set(row.itemId, {
        id: row.id,
        fairIdentifier: row.inspection?.inspectionId ?? null
      });
    }
  }

  // One unit, every characteristic: Form 3 reports the lot's first sample.
  const sample = samples.data?.[0] ?? null;
  const measurementByFeatureId = new Map<string, FirstArticleMeasurement>();
  for (const measurement of measurements.data ?? []) {
    if (!sample || measurement.inspectionSampleId !== sample.id) continue;
    measurementByFeatureId.set(measurement.inspectionFeatureId, measurement);
  }

  const ncrNumber =
    (ncrs.data ?? [])
      .map((ncr) => ncr.nonConformanceId)
      .filter(Boolean)
      .sort()
      .join(", ") || null;

  const characteristics = buildForm3Rows(
    (features.data ?? []) as FirstArticleFeature[],
    measurementByFeatureId,
    ncrNumber
  );

  return {
    data: {
      firstArticle,
      lot,
      serialNumber: sample?.trackedEntity?.readableId ?? null,
      hasMeasurements: (measurements.data ?? []).length > 0,
      characteristics,
      duplicateCharacteristicNumbers: duplicateNumbers(characteristics),
      ncrNumber,
      products: products.data ?? [],
      index: indexMaterials.map(({ material, partType }) => {
        const approved = latestApproved.get(material.itemId);
        return {
          jobMaterialId: material.id,
          itemId: material.itemId,
          partNumber:
            material.item?.readableIdWithRevision ??
            material.item?.readableId ??
            "",
          partName: material.item?.name ?? "",
          partType,
          firstArticleInspectionId: approved?.id ?? null,
          fairIdentifier: approved?.fairIdentifier ?? null
        };
      }),
      operations: (operations.data ?? []).map((operation) => ({
        id: operation.id,
        name: operation.process?.name ?? operation.description ?? ""
      })),
      baseline: baseline.data
        ? {
            id: baseline.data.id,
            fairIdentifier: baseline.data.inspection?.inspectionId ?? null,
            partNumber: baseline.data.partNumber,
            partRevision: baseline.data.partRevision
          }
        : null
    },
    error: null
  } as const;
}

export async function updateFirstArticleInspectionHeader(
  client: SupabaseClient<Database>,
  header: z.infer<typeof firstArticleInspectionHeaderValidator> & {
    companyId: string;
    updatedBy: string;
  }
): Promise<FirstArticleResult<{ id: string }>> {
  const { id, companyId, ...fields } = header;
  const result = await client
    .from("firstArticleInspection")
    .update({
      ...fields,
      partRevision: fields.partRevision ?? null,
      drawingNumber: fields.drawingNumber ?? null,
      drawingRevision: fields.drawingRevision ?? null,
      additionalChanges: fields.additionalChanges ?? null,
      supplierCode: fields.supplierCode ?? null,
      purchaseOrderNumber: fields.purchaseOrderNumber ?? null,
      baselineFirstArticleInspectionId:
        fields.baselineFirstArticleInspectionId ?? null,
      baselineReference: fields.baselineReference ?? null,
      comments: fields.comments ?? null,
      updatedAt: datetime.timestamp()
    })
    .eq("id", id)
    .eq("companyId", companyId)
    .eq("status", "Draft")
    .select("id");
  if (result.error) return { data: null, error: result.error };
  if (!result.data?.length) {
    return { data: null, error: { message: FIRST_ARTICLE_LOCKED } };
  }
  return { data: { id }, error: null };
}

/**
 * AS9102 fields 24/25 — the only edit an approved FAI accepts.
 */
export async function updateFirstArticleCustomerApproval(
  client: SupabaseClient<Database>,
  approval: z.infer<typeof firstArticleCustomerApprovalValidator> & {
    companyId: string;
    updatedBy: string;
  }
): Promise<FirstArticleResult<{ id: string }>> {
  const result = await client
    .from("firstArticleInspection")
    .update({
      customerApprovalName: approval.customerApprovalName ?? null,
      customerApprovalDate: approval.customerApprovalDate ?? null,
      updatedBy: approval.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .eq("id", approval.id)
    .eq("companyId", approval.companyId)
    .eq("status", "Approved")
    .select("id");
  if (result.error) return { data: null, error: result.error };
  if (!result.data?.length) {
    return {
      data: null,
      error: {
        message: "Only an approved first article takes a customer approval"
      }
    };
  }
  return { data: { id: approval.id }, error: null };
}

// ─── Inspection Documents ─────────────────────────────────────────────────────

function toStoragePath(pdfUrl?: string | null) {
  if (!pdfUrl) return null;
  const previewPrefix = "/file/preview/private/";
  if (pdfUrl.startsWith(previewPrefix)) {
    return pdfUrl.slice(previewPrefix.length);
  }
  return pdfUrl;
}

function toPreviewUrl(storagePath?: string | null) {
  if (!storagePath) return null;
  return storagePath.startsWith("/file/preview/private/")
    ? storagePath
    : `/file/preview/private/${storagePath}`;
}

function fileNameFromPath(storagePath?: string | null) {
  if (!storagePath) return "drawing.pdf";
  return storagePath.split("/").at(-1) ?? "drawing.pdf";
}

function mapInspectionDocument(row: Record<string, unknown>) {
  const planName = (row.name as string | null) ?? null;
  return {
    id: String(row.id),
    name: String(planName ?? row.fileName ?? "Untitled Diagram"),
    companyId: String(row.companyId),
    partId: (row.partId as string | null) ?? null,
    version: Number(row.version ?? 0),
    status: (row.status as InspectionDocumentStatus | null) ?? "Draft",
    rootInspectionDocumentId:
      (row.rootInspectionDocumentId as string | null) ?? null,
    createdBy: String(row.createdBy),
    updatedBy: (row.updatedBy as string | null) ?? null,
    createdAt: String(row.createdAt),
    updatedAt: (row.updatedAt as string | null) ?? null,
    content: {
      name: planName,
      drawingRevision: (row.drawingRevision as string | null) ?? null,
      pdfUrl: toPreviewUrl((row.storagePath as string | null) ?? null),
      annotations: [],
      features: []
    },
    // A plan made from a model's PMI holds the model instead of a PDF.
    // `modelPath` comes from the `modelUpload(modelPath)` embed when the read
    // asked for it.
    model: row.modelUploadId
      ? {
          modelUploadId: String(row.modelUploadId),
          modelPath:
            ((row.modelUpload as { modelPath?: string | null } | null)
              ?.modelPath as string | null) ?? null
        }
      : null,
    // The document's default sampling rule (feature rule -> document default
    // -> All). NUMERIC columns arrive as strings from PostgREST — coerce.
    sampling: {
      samplingPlanType: (row.samplingPlanType as string | null) ?? null,
      samplingSampleSize: (row.samplingSampleSize as number | null) ?? null,
      samplingPercentage:
        row.samplingPercentage == null ? null : Number(row.samplingPercentage),
      samplingAql: row.samplingAql == null ? null : Number(row.samplingAql),
      samplingInspectionLevel:
        (row.samplingInspectionLevel as string | null) ?? null,
      samplingSeverity: (row.samplingSeverity as string | null) ?? null
    },
    // Rich text (Tiptap JSON) the inspector reads on every lot of the plan.
    workInstruction: (row.workInstruction as Json | null) ?? null
  };
}

export const INSPECTION_DOCUMENTS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getInspectionDocuments(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: { search?: string | null } & GenericQueryFilters
) {
  let query = client
    .from("inspectionDocuments")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(
      searchFilter(["name", "fileName", "partReadableId"], args.search)
    );
  }

  if (args) {
    query = setGenericQueryFilters(query, args, INSPECTION_DOCUMENTS_PAGING);
  }

  const result = await query;

  return {
    // The cursor reads the default sort column from the row, so `name` is the
    // stored value here, not mapInspectionDocument's file-name fallback.
    data: (result.data ?? []).map((row: Record<string, unknown>) => ({
      ...mapInspectionDocument(row),
      name: (row.name as string | null) ?? null
    })),
    count: result.count ?? 0,
    error: result.error
  };
}

export const INSPECTION_PLAN_PARTS_PAGING: Paging = {
  defaultSorts: [{ column: "partReadableId", ascending: true }]
};

/** One plan in a part's `plans` rollup (the `inspectionPlanParts` view): its
 *  latest version, with every version of the plan. */
export type InspectionPlanSummary = {
  id: string;
  name: string | null;
  modelUploadId: string | null;
  version: number;
  status: InspectionDocumentStatus;
  versions: Array<{
    id: string;
    version: number;
    status: InspectionDocumentStatus;
  }>;
  createdBy: string;
  createdAt: string;
};

/** The Inspection Plans list: one row per part, with its plans. */
export async function getInspectionPlanParts(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: { search?: string | null } & GenericQueryFilters
) {
  let query = client
    .from("inspectionPlanParts")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(
      searchFilter(["partReadableId", "partName", "planNames"], args.search)
    );
  }

  if (args) {
    query = setGenericQueryFilters(query, args, INSPECTION_PLAN_PARTS_PAGING);
  }

  const result = await query;

  return {
    data: (result.data ?? []).map((row) => ({
      ...row,
      plans: (row.plans as InspectionPlanSummary[] | null) ?? []
    })),
    count: result.count ?? 0,
    error: result.error
  };
}

export async function getInspectionDocumentsForItem(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("inspectionDocument")
    .select("id, fileName, name, version, status")
    .eq("companyId", companyId)
    .eq("partId", itemId)
    .order("name", { ascending: true })
    .order("version", { ascending: false });
}

export async function getInspectionDocument(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  const result = await client
    .from("inspectionDocument")
    .select("*, modelUpload(modelPath)")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();

  return {
    data: result.data ? mapInspectionDocument(result.data) : null,
    error: result.error
  };
}

function lotStateKey(
  lots: Array<{
    inspectionId: string;
    status: string | null;
    storageUnitId: string | null;
    acceptedQuantity: number | string | null;
  }>
): string {
  return lots
    .map(
      (lot) =>
        `${lot.inspectionId}:${
          lot.status === "Pending" || lot.status === "In Progress"
            ? "open"
            : (lot.status ?? "")
        }:${lot.storageUnitId ?? ""}:${
          lot.acceptedQuantity === null
            ? ""
            : round(Number(lot.acceptedQuantity))
        }`
    )
    .sort()
    .join(",");
}

async function readRejectWriteOffs(
  handle: Kysely<KyselyDatabase>,
  companyId: string,
  lotIds: string[]
) {
  const rows = await handle
    .selectFrom("itemLedger")
    .select([
      "itemId",
      "locationId",
      "storageUnitId",
      "projectId",
      sql<number>`-SUM("quantity")`.as("quantity")
    ])
    .where("companyId", "=", companyId)
    .where("documentType", "=", "Inbound Inspection")
    .where("documentId", "in", lotIds)
    .where("trackedEntityId", "is", null)
    .groupBy(["itemId", "locationId", "storageUnitId", "projectId"])
    .execute();
  return rows
    .map((row) => ({ ...row, quantity: round(Number(row.quantity)) }))
    .filter((row) => row.quantity > EPSILON)
    .sort(
      (a, b) =>
        b.quantity - a.quantity ||
        `${a.locationId}:${a.storageUnitId}:${a.projectId}`.localeCompare(
          `${b.locationId}:${b.storageUnitId}:${b.projectId}`
        )
    );
}

async function readTrackedEntityBins(
  handle: Kysely<KyselyDatabase>,
  companyId: string,
  entityIds: string[]
) {
  const bins = new Map<
    string,
    {
      locationId: string | null;
      storageUnitId: string | null;
      quantity: number;
    }[]
  >();
  const stocked = new Set<string>();
  const jobOutputs = new Set<string>();
  if (entityIds.length === 0) return { bins, stocked, jobOutputs };
  // Job creation and release use Item as the source and identify their output
  // by its job and make method. Older units also use Job as their source.
  const outputs = await handle
    .selectFrom("trackedEntity as te")
    .select("te.id")
    .where("te.companyId", "=", companyId)
    .where("te.id", "in", entityIds)
    .where((eb) =>
      eb.or([
        eb("te.sourceDocument", "=", "Job"),
        eb.and([
          eb("te.sourceDocument", "=", "Item"),
          eb.exists(
            eb
              .selectFrom("jobMakeMethod as method")
              .select("method.id")
              .whereRef("method.companyId", "=", "te.companyId")
              .whereRef("method.itemId", "=", "te.itemId")
              .where(
                "method.id",
                "=",
                sql<string>`te.attributes->>'Job Make Method'`
              )
              .where("method.jobId", "=", sql<string>`te.attributes->>'Job'`)
          )
        ])
      ])
    )
    .execute();
  for (const output of outputs) jobOutputs.add(output.id);
  const balances = await handle
    .selectFrom("itemLedger")
    .select([
      "trackedEntityId",
      "locationId",
      "storageUnitId",
      sql<number>`SUM("quantity")`.as("quantity")
    ])
    .where("companyId", "=", companyId)
    .where("trackedEntityId", "in", entityIds)
    .groupBy(["trackedEntityId", "locationId", "storageUnitId"])
    .orderBy(sql`SUM("quantity")`, "desc")
    .orderBy("locationId")
    .orderBy("storageUnitId")
    .execute();
  for (const balance of balances) {
    if (!balance.trackedEntityId) continue;
    stocked.add(balance.trackedEntityId);
    const quantity = round(Number(balance.quantity));
    if (quantity <= EPSILON) continue;
    const list = bins.get(balance.trackedEntityId) ?? [];
    list.push({
      locationId: balance.locationId,
      storageUnitId: balance.storageUnitId,
      quantity
    });
    bins.set(balance.trackedEntityId, list);
  }
  return { bins, stocked, jobOutputs };
}

const trackedEntityBinsKey = (read: {
  bins: Map<string, unknown>;
  stocked: Set<string>;
  jobOutputs: Set<string>;
}) =>
  readKey(read.bins) +
  readKey([...read.stocked].sort()) +
  readKey([...read.jobOutputs].sort());

async function lockIssueUnits(
  trx: Kysely<KyselyDatabase>,
  companyId: string,
  ids: string[]
) {
  if (ids.length === 0) return;
  await trx
    .selectFrom("trackedEntity")
    .select("id")
    .where("id", "in", ids)
    .where("companyId", "=", companyId)
    .orderBy("id")
    .forUpdate()
    .execute();
}

/**
 * Sets Available the serial units in stock that an earlier close accepted
 * (Use As Is or Rework) but left held because another issue was open on them.
 * Closing a header-only issue or removing the final association releases the
 * unit here, once no issue (`unitQualityHold`) and
 * no open inspection lot holds it. The acceptance must be the unit's latest
 * disposition and no lot may have decided the unit since. This issue must
 * have linked the unit before the acceptance, or the unit has not moved
 * since: a unit released and then held again for another reason (a return)
 * stays held. The caller has locked the units. Returns the released ids.
 */
async function releaseAcceptedUnits(
  trx: Kysely<KyselyDatabase>,
  companyId: string,
  links: { trackedEntityId: string; linkedAt: string }[]
): Promise<string[]> {
  if (links.length === 0) return [];
  const candidates = await sql<{ id: string }>`
    SELECT te.id
    FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb)
      AS link("trackedEntityId" text, "linkedAt" timestamptz)
    INNER JOIN "trackedEntity" te ON te.id = link."trackedEntityId"
    INNER JOIN "item" i ON i.id = te."itemId" AND i."companyId" = te."companyId"
    CROSS JOIN LATERAL (
      SELECT a."createdAt", a.attributes->>'Disposition' AS disposition
      FROM "trackedActivityInput" ai
      INNER JOIN "trackedActivity" a
        ON a.id = ai."trackedActivityId" AND a."companyId" = ai."companyId"
      WHERE ai."trackedEntityId" = te.id
        AND ai."companyId" = te."companyId"
        AND a.type = 'Disposition'
        AND a."sourceDocument" = 'Non-Conformance'
      ORDER BY a."createdAt" DESC, a.id DESC
      LIMIT 1
    ) accepted
    WHERE te."companyId" = ${companyId}
      AND te.status IN ('On Hold', 'Rejected')
      AND i."itemTrackingType" = 'Serial'
      AND accepted.disposition IN ('Use As Is', 'Rework')
      AND NOT EXISTS (
        SELECT 1 FROM "unitQualityHold" held
        WHERE held."trackedEntityId" = te.id
          AND held."companyId" = te."companyId"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "inspection" lot
        WHERE lot."companyId" = te."companyId"
          AND (
            lot.status IN ('Pending', 'In Progress')
            OR lot."dispositionedAt" > accepted."createdAt"
          )
          AND (
            (
              lot."sourceDocument" = 'Receipt'
              AND lot."sourceDocumentLineId" = te.attributes->>'Receipt Line'
            )
            OR EXISTS (
              SELECT 1 FROM "inspectionTrackedEntity" member
              WHERE member."inspectionId" = lot.id
                AND member."companyId" = lot."companyId"
                AND member."trackedEntityId" = te.id
            )
          )
      )
      AND (
        link."linkedAt" < accepted."createdAt"
        OR NOT EXISTS (
          SELECT 1 FROM "itemLedger" ledger
          WHERE ledger."trackedEntityId" = te.id
            AND ledger."companyId" = te."companyId"
            AND ledger."createdAt" > accepted."createdAt"
        )
      )
    ORDER BY te.id
  `.execute(trx);
  const ids = candidates.rows.map((row) => row.id);
  if (ids.length === 0) return [];
  // As the accepting close: job work in progress took its disposition then,
  // and a unit with no stock left stays as it is.
  const stock = await readTrackedEntityBins(trx, companyId, ids);
  const releasable = ids.filter((id) =>
    stock.stocked.has(id) ? stock.bins.has(id) : !stock.jobOutputs.has(id)
  );
  if (releasable.length === 0) return [];
  const released = await trx
    .updateTable("trackedEntity")
    .set({ status: "Available" })
    .where("id", "in", releasable)
    .where("companyId", "=", companyId)
    .where(
      "status",
      "in",
      trackedEntityStatus.from("Available", ["On Hold", "Rejected"])
    )
    .returning("id")
    .execute();
  return released.map((row) => row.id);
}

async function readLinkedLotStates(
  handle: Kysely<KyselyDatabase>,
  companyId: string,
  nonConformanceId: string,
  options: { lock?: boolean } = {}
) {
  const query = handle
    .selectFrom("nonConformanceInspection as nci")
    .innerJoin("inspection as i", (join) =>
      join
        .onRef("i.id", "=", "nci.inspectionId")
        .onRef("i.companyId", "=", "nci.companyId")
    )
    .select([
      "nci.inspectionId",
      "i.status",
      "i.storageUnitId",
      "i.acceptedQuantity",
      "i.sourceDocument",
      "i.sourceDocumentId",
      "i.itemId",
      "i.lotSize"
    ])
    .where("nci.nonConformanceId", "=", nonConformanceId)
    .where("nci.companyId", "=", companyId)
    .orderBy("nci.createdAt")
    .orderBy("nci.id");
  return (options.lock ? query.forShare("i") : query).execute();
}

const readKey = (value: unknown) =>
  JSON.stringify(
    value instanceof Map
      ? [...value].sort(([a], [b]) => String(a).localeCompare(String(b)))
      : value
  );

/**
 * When an inspection plan is created without a name, fall back to the part's
 * readableIdWithRevision. If a plan with that name already exists for the
 * company, append " (1)", " (2)", etc. until it is unique.
 */
async function resolveInspectionDocumentName(
  client: SupabaseClient<Database>,
  companyId: string,
  partId: string
): Promise<string | null> {
  const partResult = await client
    .from("item")
    .select("readableIdWithRevision")
    .eq("id", partId)
    .eq("companyId", companyId)
    .single();

  const base = partResult.data?.readableIdWithRevision?.trim();
  if (!base) return null;

  const existingResult = await client
    .from("inspectionDocument")
    .select("name")
    .eq("companyId", companyId)
    .not("name", "is", null);

  const taken = new Set(
    (existingResult.data ?? [])
      .map((row) => row.name)
      .filter((value): value is string => Boolean(value))
  );

  if (!taken.has(base)) return base;

  let suffix = 1;
  while (taken.has(`${base} (${suffix})`)) {
    suffix += 1;
  }
  return `${base} (${suffix})`;
}

export async function upsertInspectionDocument(
  client: SupabaseClient<Database>,
  diagram:
    | (Omit<z.infer<typeof inspectionDocumentValidator>, "id"> & {
        id?: undefined;
        companyId: string;
        createdBy: string;
        updatedBy?: string;
        pageCount?: number;
        defaultPageWidth?: number;
        defaultPageHeight?: number;
      })
    | (Omit<z.infer<typeof inspectionDocumentValidator>, "id"> & {
        id: string;
        companyId: string;
        createdBy: string;
        updatedBy?: string;
        pageCount?: number;
        defaultPageWidth?: number;
        defaultPageHeight?: number;
      })
) {
  const {
    id,
    partId,
    name,
    drawingRevision,
    pdfUrl,
    pageCount,
    defaultPageWidth,
    defaultPageHeight,
    companyId,
    createdBy,
    updatedBy
  } = diagram;

  const storagePath = toStoragePath(pdfUrl);

  if (id) {
    if (!companyId) {
      return {
        data: null,
        error: {
          message: "companyId is required to update inspection plan"
        }
      };
    }

    const existing = await client
      .from("inspectionDocument")
      .select("id")
      .eq("id", id)
      .eq("companyId", companyId)
      .maybeSingle();

    if (!existing.data) {
      return {
        data: null,
        error: existing.error ?? { message: "Inspection plan not found" }
      };
    }

    const updatePayload: Database["public"]["Tables"]["inspectionDocument"]["Update"] =
      {
        updatedBy: updatedBy ?? createdBy,
        updatedAt: datetime.timestamp()
      };
    if (name !== undefined) {
      updatePayload.name = name ?? null;
    }
    if (drawingRevision !== undefined) {
      updatePayload.drawingRevision = drawingRevision?.trim() || null;
    }
    if (partId !== undefined) {
      updatePayload.partId = partId;
    }

    if (storagePath) {
      updatePayload.storagePath = storagePath;
      updatePayload.fileName = fileNameFromPath(storagePath);
    }
    if (pageCount && pageCount > 0) {
      updatePayload.pageCount = pageCount;
    }
    if (defaultPageWidth && defaultPageWidth > 0) {
      updatePayload.defaultPageWidth = defaultPageWidth;
    }
    if (defaultPageHeight && defaultPageHeight > 0) {
      updatePayload.defaultPageHeight = defaultPageHeight;
    }

    // Only a Draft version is editable; a locked one matches no row and
    // comes back as no data.
    return client
      .from("inspectionDocument")
      .update(updatePayload)
      .eq("id", id)
      .eq("companyId", companyId)
      .eq("status", "Draft")
      .select("id")
      .maybeSingle();
  }

  if (!companyId) {
    return {
      data: null,
      error: { message: "companyId is required to create inspection plan" }
    };
  }

  const resolvedName = name?.trim()
    ? name.trim()
    : await resolveInspectionDocumentName(client, companyId, partId);

  return client
    .from("inspectionDocument")
    .insert({
      companyId,
      partId,
      name: resolvedName ?? null,
      drawingRevision: drawingRevision?.trim() || null,
      version: 0,
      ...(storagePath
        ? {
            storagePath,
            fileName: fileNameFromPath(storagePath),
            uploadedBy: createdBy
          }
        : {}),
      ...(pageCount && pageCount > 0 ? { pageCount } : {}),
      ...(defaultPageWidth && defaultPageWidth > 0 ? { defaultPageWidth } : {}),
      ...(defaultPageHeight && defaultPageHeight > 0
        ? { defaultPageHeight }
        : {}),
      createdBy
    })
    .select("id")
    .single();
}

/**
 * Deletes one version of an inspection plan, in one transaction. Refused
 * (`refused`, nothing deleted) when a lot was inspected against the version:
 * the delete would cascade to the lot's characteristics and recorded
 * readings. When it is the first version, its lowest remaining version
 * becomes the plan's root so the others stay one plan. Returns the drawing's
 * storage path only when no other version holds the same file, so the caller
 * never removes a PDF that another version still shows.
 */
export async function deleteInspectionDocument(
  db: Kysely<KyselyDatabase>,
  id: string,
  companyId: string
): Promise<{ storagePath: string | null } | { refused: string } | null> {
  return withTransaction(db, async (trx) => {
    const plan = await trx
      .selectFrom("inspectionDocument")
      .select(["id", "storagePath", "rootInspectionDocumentId"])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!plan) return null;

    // The row lock above conflicts with the key-share lock a new lot's
    // foreign key takes, so no lot can name the version before the delete.
    const inspected = await trx
      .selectFrom("inspection")
      .select("id")
      .where("inspectionDocumentId", "=", id)
      .where("companyId", "=", companyId)
      .limit(1)
      .executeTakeFirst();
    if (inspected) {
      return {
        refused:
          "This plan version has inspections, so it cannot be deleted. Publish a new version to replace it."
      };
    }

    if (plan.rootInspectionDocumentId === null) {
      const next = await trx
        .selectFrom("inspectionDocument")
        .select("id")
        .where("rootInspectionDocumentId", "=", id)
        .where("companyId", "=", companyId)
        .orderBy("version", "asc")
        .orderBy("createdAt", "asc")
        .limit(1)
        .executeTakeFirst();
      if (next) {
        await trx
          .updateTable("inspectionDocument")
          .set({ rootInspectionDocumentId: next.id })
          .where("rootInspectionDocumentId", "=", id)
          .where("id", "!=", next.id)
          .where("companyId", "=", companyId)
          .execute();
        await trx
          .updateTable("inspectionDocument")
          .set({ rootInspectionDocumentId: null })
          .where("id", "=", next.id)
          .where("companyId", "=", companyId)
          .execute();
      }
    }

    await trx
      .deleteFrom("inspectionDocument")
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .execute();

    if (!plan.storagePath) return { storagePath: null };
    const shared = await trx
      .selectFrom("inspectionDocument")
      .select("id")
      .where("storagePath", "=", plan.storagePath)
      .where("companyId", "=", companyId)
      .limit(1)
      .executeTakeFirst();
    return { storagePath: shared ? null : plan.storagePath };
  });
}

/** Every version of the plan `id` belongs to, newest first. */
export async function getInspectionDocumentVersions(
  client: SupabaseClient<Database>,
  plan: { id: string; rootInspectionDocumentId: string | null },
  companyId: string
) {
  const root = plan.rootInspectionDocumentId ?? plan.id;
  return client
    .from("inspectionDocument")
    .select("id, name, fileName, version, status")
    .eq("companyId", companyId)
    .or(`id.eq.${root},rootInspectionDocumentId.eq.${root}`)
    .order("version", { ascending: false });
}

/**
 * The refusal for a write to an inspection plan version that is not a Draft,
 * else null. Active and Archived versions are what lots were inspected
 * against, so they never change: a change is a new version.
 */
export async function inspectionDocumentLockRefusal(
  ctx: ServiceContext,
  id: string
) {
  const plan = await ctx.asSystem.pg
    .selectFrom("inspectionDocument")
    .select("status")
    .where("id", "=", id)
    .where("companyId", "=", ctx.company.id)
    .executeTakeFirst();
  if (!plan) {
    return new NotFoundRefusal({
      message: "The inspection plan could not be found"
    });
  }
  if (plan.status !== "Draft") {
    return new RuleRefusal({
      message: `This inspection plan version is ${plan.status}. Make a new version to change it.`
    });
  }
  return null;
}

/**
 * Why a write of plan `id` guarded on `status = 'Draft'` changed no row: the
 * version's lock refusal, else that it changed under the caller.
 */
export async function inspectionDocumentWriteRefusal(
  ctx: ServiceContext,
  id: string
) {
  return (
    (await inspectionDocumentLockRefusal(ctx, id)) ??
    new ConflictRefusal({
      message: "The inspection plan changed. Reload it and try again."
    })
  );
}

/**
 * Records a staged model and makes it the model of plan `id`, in one
 * transaction: the plan is locked and checked (a Draft with no drawing and no
 * model) before the `modelUpload` row goes in, so a concurrent attach or a
 * version locked since rolls the row back. The row's insert queues
 * `model-optimize` (`queue_model_pipeline`), which goes out at commit only, so
 * a refused attach starts no job. The row is linked to no item: the model
 * belongs to the plan.
 */
export async function attachModelToInspectionDocument(
  db: Kysely<KyselyDatabase>,
  args: {
    id: string;
    companyId: string;
    userId: string;
    modelId: string;
    path: string;
    name: string;
    size: number;
  }
): Promise<
  | { ok: true }
  | { ok: false; reason: "notFound" | "hasDrawing" }
  | { ok: false; reason: "locked"; status: string }
> {
  const { id, companyId, userId, modelId, path, name, size } = args;
  return withTransaction(db, async (trx) => {
    const plan = await trx
      .selectFrom("inspectionDocument")
      .select(["status", "storagePath", "modelUploadId"])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!plan) return { ok: false, reason: "notFound" } as const;
    if (plan.status !== "Draft") {
      return { ok: false, reason: "locked", status: plan.status } as const;
    }
    if (plan.storagePath || plan.modelUploadId) {
      return { ok: false, reason: "hasDrawing" } as const;
    }

    await trx
      .insertInto("modelUpload")
      .values({
        id: modelId,
        modelPath: path,
        name,
        size,
        // As `insertModelUpload`: the as-uploaded size and path stay fixed
        // while the optimiser repoints `size` and `modelPath`.
        originalSize: size,
        originalPath: path,
        companyId,
        createdBy: userId
      })
      .execute();

    await trx
      .updateTable("inspectionDocument")
      .set({
        modelUploadId: modelId,
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .execute();

    return { ok: true } as const;
  });
}

/**
 * Makes a new Draft version of an inspection plan as a copy of `copyFromId`,
 * in one transaction: the plan row (numbered one past the plan's highest
 * version), its characteristics (in their order), balloons and parameters.
 * The copy shares the drawing file and the model. Returns the new version's id.
 */
export async function copyInspectionDocumentAsVersion(
  db: Kysely<KyselyDatabase>,
  args: { copyFromId: string; companyId: string; userId: string }
): Promise<{ id: string; version: number } | null> {
  const { copyFromId, companyId, userId } = args;
  return withTransaction(db, async (trx) => {
    const source = await trx
      .selectFrom("inspectionDocument")
      .selectAll()
      .where("id", "=", copyFromId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!source) return null;

    const root = source.rootInspectionDocumentId ?? source.id;
    // The root's lock numbers concurrent copies one after the other.
    await trx
      .selectFrom("inspectionDocument")
      .select("id")
      .where("id", "=", root)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    const highest = await trx
      .selectFrom("inspectionDocument")
      .select((eb) => eb.fn.max("version").as("version"))
      .where("companyId", "=", companyId)
      .where((eb) =>
        eb.or([eb("id", "=", root), eb("rootInspectionDocumentId", "=", root)])
      )
      .executeTakeFirst();
    const version = Number(highest?.version ?? source.version) + 1;

    const [planId] = await newIds(trx, "idc", 1);
    await trx
      .insertInto("inspectionDocument")
      .values({
        id: planId!,
        companyId,
        partId: source.partId,
        name: source.name,
        version,
        status: "Draft",
        rootInspectionDocumentId: root,
        fileName: source.fileName,
        storagePath: source.storagePath,
        pageCount: source.pageCount,
        defaultPageWidth: source.defaultPageWidth,
        defaultPageHeight: source.defaultPageHeight,
        modelUploadId: source.modelUploadId,
        uploadedBy: source.uploadedBy,
        samplingPlanType: source.samplingPlanType,
        samplingSampleSize: source.samplingSampleSize,
        samplingPercentage: source.samplingPercentage,
        samplingAql: source.samplingAql,
        samplingInspectionLevel: source.samplingInspectionLevel,
        samplingSeverity: source.samplingSeverity,
        workInstruction: source.workInstruction,
        createdBy: userId
      })
      .execute();

    const [features, balloons, parameters] = await Promise.all([
      trx
        .selectFrom("inspectionFeature")
        .selectAll()
        // As text, since a Date drops the microseconds that order a save's
        // characteristics.
        .select(
          sql<string>`to_char("createdAt" AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS')`.as(
            "createdAtText"
          )
        )
        .where("inspectionDocumentId", "=", copyFromId)
        .where("companyId", "=", companyId)
        .execute(),
      trx
        .selectFrom("balloon")
        .selectAll()
        .where("inspectionDocumentId", "=", copyFromId)
        .where("companyId", "=", companyId)
        .execute(),
      trx
        .selectFrom("inspectionDocumentParameter")
        .selectAll()
        .where("inspectionDocumentId", "=", copyFromId)
        .where("companyId", "=", companyId)
        .execute()
    ]);

    // One insert gives every copy the same createdAt, which loses the order:
    // each copy is a microsecond after the one before, in the source's order.
    const orderOf = (feature: (typeof features)[number]) => ({
      createdAt: feature.createdAtText,
      label: feature.label,
      id: feature.id
    });
    const ordered = [...features].sort((a, b) =>
      compareInspectionFeatures(orderOf(a), orderOf(b))
    );
    const featureIds = await newIds(trx, "ift", ordered.length);
    const featureIdMap = new Map(
      ordered.map((feature, index) => [feature.id, featureIds[index]!])
    );
    if (ordered.length > 0) {
      await trx
        .insertInto("inspectionFeature")
        .values(
          ordered.map(
            (
              {
                id,
                createdAt,
                createdAtText,
                updatedAt,
                updatedBy,
                createdBy,
                ...rest
              },
              index
            ) => ({
              ...rest,
              id: featureIdMap.get(id)!,
              // An MMC/LMC characteristic names its size feature on the same
              // plan: the copy must name the copy, or it keeps pointing at the
              // version it came from and earns no bonus on this one.
              sizeFeatureId: rest.sizeFeatureId
                ? (featureIdMap.get(rest.sizeFeatureId) ?? null)
                : null,
              inspectionDocumentId: planId!,
              companyId,
              createdBy: userId,
              createdAt: sql<string>`now() + ${index}::int * interval '1 microsecond'`
            })
          )
        )
        .execute();
    }

    const balloonIds = await newIds(trx, "bbn", balloons.length);
    if (balloons.length > 0) {
      await trx
        .insertInto("balloon")
        .values(
          balloons.map(
            (
              { id, createdAt, updatedAt, updatedBy, createdBy, ...rest },
              index
            ) => ({
              ...rest,
              id: balloonIds[index]!,
              inspectionDocumentId: planId!,
              // A balloon belongs to its characteristic, copied above.
              inspectionFeatureId: featureIdMap.get(rest.inspectionFeatureId)!,
              companyId,
              createdBy: userId
            })
          )
        )
        .execute();
    }

    const parameterIds = await newIds(trx, "idp", parameters.length);
    if (parameters.length > 0) {
      await trx
        .insertInto("inspectionDocumentParameter")
        .values(
          parameters.map(
            (
              { id, createdAt, updatedAt, updatedBy, createdBy, ...rest },
              index
            ) => ({
              ...rest,
              id: parameterIds[index]!,
              inspectionDocumentId: planId!,
              companyId,
              createdBy: userId
            })
          )
        )
        .execute();
    }

    return { id: planId!, version };
  });
}

/**
 * Makes a version the plan's Active one, in one transaction: archives the
 * version that was Active, activates this one, and moves the item Receipt
 * assignments and method operations that name another version of the plan
 * to it. Job operations, quote operations and lots keep their version.
 */
export async function activateInspectionDocumentVersion(
  db: Kysely<KyselyDatabase>,
  args: { id: string; companyId: string; userId: string }
): Promise<{
  id: string;
  archivedIds: string[];
  assignments: number;
  methodOperations: number;
} | null> {
  const { id, companyId, userId } = args;
  return withTransaction(db, async (trx) => {
    const target = await trx
      .selectFrom("inspectionDocument")
      .select(["id", "rootInspectionDocumentId"])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!target) return null;

    const root = target.rootInspectionDocumentId ?? target.id;
    const group = await trx
      .selectFrom("inspectionDocument")
      .select(["id", "status"])
      .where("companyId", "=", companyId)
      .where((eb) =>
        eb.or([eb("id", "=", root), eb("rootInspectionDocumentId", "=", root)])
      )
      .orderBy("id")
      .forUpdate()
      .execute();

    const now = datetime.timestamp();
    const otherIds = group.map((v) => v.id).filter((vId) => vId !== id);
    const archivedIds = group
      .filter((v) => v.id !== id && v.status === "Active")
      .map((v) => v.id);

    if (archivedIds.length > 0) {
      await trx
        .updateTable("inspectionDocument")
        .set({ status: "Archived", updatedBy: userId, updatedAt: now })
        .where("id", "in", archivedIds)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          inspectionDocumentStatus.from("Archived", ["Active"])
        )
        .execute();
    }
    await trx
      .updateTable("inspectionDocument")
      .set({ status: "Active", updatedBy: userId, updatedAt: now })
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .where("status", "in", inspectionDocumentStatus.from("Active"))
      .execute();

    let assignments = 0;
    let methodOperations = 0;
    if (otherIds.length > 0) {
      const movedAssignments = await trx
        .updateTable("itemInspectionDocumentAssignment")
        .set({ inspectionDocumentId: id, updatedBy: userId, updatedAt: now })
        .where("inspectionDocumentId", "in", otherIds)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      assignments = Number(movedAssignments.numUpdatedRows);
      const movedOperations = await trx
        .updateTable("methodOperation")
        .set({ inspectionDocumentId: id })
        .where("inspectionDocumentId", "in", otherIds)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      methodOperations = Number(movedOperations.numUpdatedRows);
    }

    return { id, archivedIds, assignments, methodOperations };
  });
}

function mapInspectionFeature(row: Record<string, unknown>) {
  const balloonIdRaw = row.balloonId ?? row.balloon_id;
  return {
    id: String(row.id),
    inspectionDocumentId: String(row.inspectionDocumentId),
    companyId: String(row.companyId),
    pageNumber: Number(row.pageNumber),
    label: String(row.label),
    description: (row.description as string | null) ?? null,
    nominalValue: (row.nominalValue as string | null) ?? null,
    tolerancePlus: (row.tolerancePlus as string | null) ?? null,
    toleranceMinus: (row.toleranceMinus as string | null) ?? null,
    unit: (row.unit as string | null) ?? null,
    type: (row.type as string) ?? "Measurement",
    // Per-feature sampling rule (NULL = inherit the document default). NUMERIC
    // columns arrive as strings from PostgREST — coerce, mirroring the document
    // default rule in mapInspectionDocument.
    samplingPlanType: (row.samplingPlanType as string | null) ?? null,
    samplingSampleSize: (row.samplingSampleSize as number | null) ?? null,
    samplingPercentage:
      row.samplingPercentage == null ? null : Number(row.samplingPercentage),
    samplingAql: row.samplingAql == null ? null : Number(row.samplingAql),
    samplingInspectionLevel:
      (row.samplingInspectionLevel as string | null) ?? null,
    samplingSeverity: (row.samplingSeverity as string | null) ?? null,
    gaugeTypeId: (row.gaugeTypeId as string | null) ?? null,
    // AS9102 Form 3 characteristic accountability + geometric (bonus) tolerance.
    designator: (row.designator as string | null) ?? null,
    referenceLocation: (row.referenceLocation as string | null) ?? null,
    materialCondition:
      (row.materialCondition as
        | Database["public"]["Enums"]["materialCondition"]
        | null) ?? null,
    featureOfSize:
      (row.featureOfSize as
        | Database["public"]["Enums"]["featureOfSizeType"]
        | null) ?? null,
    sizeFeatureId: (row.sizeFeatureId as string | null) ?? null,
    pmiItemId: (row.pmiItemId as string | null) ?? null,
    balloonId:
      typeof balloonIdRaw === "string"
        ? balloonIdRaw
        : balloonIdRaw != null
          ? String(balloonIdRaw)
          : null,
    createdBy: String(row.createdBy),
    updatedBy: (row.updatedBy as string | null) ?? null,
    createdAt: String(row.createdAt),
    updatedAt: (row.updatedAt as string | null) ?? null
  };
}

function mapBalloon(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    inspectionDocumentId: String(row.inspectionDocumentId),
    companyId: String(row.companyId),
    inspectionFeatureId: String(row.inspectionFeatureId),
    pageNumber: Number(row.pageNumber),
    regionX: Number(row.regionX),
    regionY: Number(row.regionY),
    regionWidth: Number(row.regionWidth),
    regionHeight: Number(row.regionHeight),
    xCoordinate: Number(row.xCoordinate),
    yCoordinate: Number(row.yCoordinate),
    createdBy: String(row.createdBy),
    updatedBy: (row.updatedBy as string | null) ?? null,
    createdAt: String(row.createdAt),
    updatedAt: (row.updatedAt as string | null) ?? null,
    balloonAnchorId: String(row.id)
  };
}

export async function getInspectionFeatures(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string
) {
  const [featuresResult, balloonsResult] = await Promise.all([
    getInspectionFeaturesRaw(client, inspectionDocumentId),
    getBalloons(client, inspectionDocumentId)
  ]);

  if (featuresResult.error) {
    return { data: null, error: featuresResult.error };
  }
  if (balloonsResult.error) {
    return { data: null, error: balloonsResult.error };
  }

  const balloonByFeatureId = new Map(
    (balloonsResult.data ?? []).map((b) => [b.inspectionFeatureId, b.id])
  );

  return {
    data: (featuresResult.data ?? []).map((row) =>
      mapInspectionFeature({
        ...row,
        balloonId: balloonByFeatureId.get(String(row.id)) ?? null
      })
    ),
    error: null
  };
}

async function getInspectionFeaturesRaw(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string
) {
  return client
    .from("inspectionFeature")
    .select("*")
    .eq("inspectionDocumentId", inspectionDocumentId)
    .order("createdAt", { ascending: true });
}

export async function getBalloons(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string
) {
  const result = await client
    .from("balloon")
    .select("*")
    .eq("inspectionDocumentId", inspectionDocumentId)
    .order("createdAt", { ascending: true });

  return {
    data: (result.data ?? []).map(mapBalloon),
    error: result.error
  };
}

export async function getInspectionPlan(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string
) {
  const [featuresResult, balloonsResult] = await Promise.all([
    getInspectionFeaturesRaw(client, inspectionDocumentId),
    getBalloons(client, inspectionDocumentId)
  ]);

  if (featuresResult.error) {
    return { data: null, error: featuresResult.error };
  }
  if (balloonsResult.error) {
    return { data: null, error: balloonsResult.error };
  }

  const balloonByFeatureId = new Map(
    (balloonsResult.data ?? []).map((b) => [b.inspectionFeatureId, b])
  );

  return {
    data: (featuresResult.data ?? []).map((row) => {
      const b = balloonByFeatureId.get(row.id);
      const featureId = row.id;
      return {
        /** Feature id (primary key for plan rows). */
        id: featureId,
        featureId,
        /** Balloon id when placed; null for table-only features. */
        balloonId: b?.id ?? null,
        inspectionDocumentId: row.inspectionDocumentId,
        pageNumber: b?.pageNumber ?? row.pageNumber,
        label: row.label,
        description: row.description,
        nominalValue: row.nominalValue,
        tolerancePlus: row.tolerancePlus,
        toleranceMinus: row.toleranceMinus,
        unit: row.unit,
        regionX: b ? b.regionX : null,
        regionY: b ? b.regionY : null,
        regionWidth: b ? b.regionWidth : null,
        regionHeight: b ? b.regionHeight : null,
        xCoordinate: b ? b.xCoordinate : null,
        yCoordinate: b ? b.yCoordinate : null
      };
    }),
    error: null
  };
}

export async function getInspectionDocumentParameters(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string,
  companyId: string
) {
  return client
    .from("inspectionDocumentParameter")
    .select("id, key, value, sortOrder")
    .eq("inspectionDocumentId", inspectionDocumentId)
    .eq("companyId", companyId)
    .order("sortOrder")
    .order("id");
}

/**
 * Make a plan's parameters exactly `parameters`, in that order: rows not sent
 * are deleted, the rest upserted by the ids the editor minted. An id that is
 * another plan's row is refused, so the whole save rolls back. Returns null,
 * writing nothing, when the plan is not a Draft.
 */
export async function replaceInspectionDocumentParameters(
  db: Kysely<KyselyDatabase>,
  args: {
    inspectionDocumentId: string;
    companyId: string;
    userId: string;
    parameters: { id: string; key: string; value: string }[];
  }
) {
  const { inspectionDocumentId, companyId, userId, parameters } = args;
  return withTransaction(db, async (trx) => {
    // Locks the plan, so two saves of its parameters run one after the other
    // and a publish cannot land between the status read and the writes.
    const document = await trx
      .selectFrom("inspectionDocument")
      .select(["id", "status"])
      .where("id", "=", inspectionDocumentId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!document) throw new Error("Inspection plan not found");
    if (document.status !== "Draft") return null;

    const ids = parameters.map((p) => p.id);
    let deletion = trx
      .deleteFrom("inspectionDocumentParameter")
      .where("inspectionDocumentId", "=", inspectionDocumentId)
      .where("companyId", "=", companyId);
    if (ids.length > 0) deletion = deletion.where("id", "not in", ids);
    await deletion.execute();

    if (parameters.length > 0) {
      const now = datetime.timestamp();
      const written = await trx
        .insertInto("inspectionDocumentParameter")
        .values(
          parameters.map((p, sortOrder) => ({
            id: p.id,
            inspectionDocumentId,
            companyId,
            key: p.key,
            value: p.value,
            sortOrder,
            createdBy: userId
          }))
        )
        .onConflict((oc) =>
          oc
            .columns(["id", "companyId"])
            .doUpdateSet((eb) => ({
              key: eb.ref("excluded.key"),
              value: eb.ref("excluded.value"),
              sortOrder: eb.ref("excluded.sortOrder"),
              updatedBy: userId,
              updatedAt: now
            }))
            .where(
              "inspectionDocumentParameter.inspectionDocumentId",
              "=",
              inspectionDocumentId
            )
        )
        .returning("id")
        .execute();
      if (written.length !== parameters.length) {
        throw new Error("A parameter id belongs to another inspection plan");
      }
    }

    return trx
      .selectFrom("inspectionDocumentParameter")
      .select(["id", "key", "value", "sortOrder"])
      .where("inspectionDocumentId", "=", inspectionDocumentId)
      .where("companyId", "=", companyId)
      .orderBy("sortOrder")
      .orderBy("id")
      .execute();
  });
}

export async function updateInspectionDocumentSampling(
  client: SupabaseClient<Database>,
  args: z.infer<typeof inspectionDocumentSamplingValidator> & {
    inspectionDocumentId: string;
    companyId: string;
    userId: string;
  }
) {
  const { inspectionDocumentId, companyId, userId, ...sampling } = args;
  return requireAffected(
    client
      .from("inspectionDocument")
      .update({
        ...samplingRuleForPlanType(sampling),
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", inspectionDocumentId)
      .eq("companyId", companyId)
      // Only a Draft version is editable: a locked one is not applied.
      .eq("status", "Draft")
      .select("id")
  );
}

export async function saveInspectionDocumentAtomic(
  client: SupabaseClient<Database>,
  args: {
    inspectionDocumentId: string;
    companyId: string;
    userId: string;
    pdfUrl?: string | null;
    pageCount?: number;
    defaultPageWidth?: number;
    defaultPageHeight?: number;
    features: unknown;
    balloons: unknown;
  }
) {
  return (
    client as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{
        data: unknown;
        error: unknown;
      }>;
    }
  ).rpc("save_inspection_document_atomic", {
    p_inspection_document_id: args.inspectionDocumentId,
    p_company_id: args.companyId,
    p_user_id: args.userId,
    p_pdf_url: args.pdfUrl ?? null,
    p_page_count: args.pageCount ?? null,
    p_default_page_width: args.defaultPageWidth ?? null,
    p_default_page_height: args.defaultPageHeight ?? null,
    p_features: args.features,
    p_balloons: args.balloons
  });
}
type TrackedEntityRow = Database["public"]["Tables"]["trackedEntity"]["Row"];

// -------------------------------------------------------------
// assignEntitiesToIssueItem
// -------------------------------------------------------------
// Writes:
//   - nonConformanceItemTrackedEntity (delete moved links, re-insert against target)
//   - nonConformanceItem (decrement source qty, increment target qty)

export async function assignEntitiesToIssueItem(
  db: Kysely<KyselyDatabase>,
  args: {
    nonConformanceItemId: string;
    targetItemId: string;
    assignments: { trackedEntityId: string; quantity: number }[];
    companyId: string;
    userId: string;
  }
): Promise<Result<{ moved: number }>> {
  const { nonConformanceItemId, targetItemId, assignments, companyId, userId } =
    args;

  if (assignments.length === 0) {
    return errResult("No assignments provided");
  }

  // Same source and target would decrement then re-inflate the same row off a
  // stale read, corrupting its quantity.
  if (nonConformanceItemId === targetItemId) {
    return errResult("Cannot move entities onto the same row");
  }

  const nowIso = datetime.timestamp();
  const entityIds = assignments.map((a) => a.trackedEntityId);

  try {
    const result = await db.transaction().execute(async (trx) => {
      // Lock the issue before reading any quantity, so a concurrent quantity
      // edit or link writer on the same issue waits for this move.
      const owner = await trx
        .selectFrom("nonConformanceItem")
        .select(["nonConformanceId"])
        .where("id", "=", nonConformanceItemId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!owner) throw new Error("Source item association not found");
      // Re-check the closed lock inside the transaction: the route check is a
      // separate read and could race with a concurrent close.
      const { status } = await lockIssueDispositions(trx, {
        nonConformanceId: owner.nonConformanceId,
        companyId
      });
      if (isIssueLocked(status)) {
        throw new Error("Cannot modify a closed issue. Reopen it first.");
      }

      const source = await trx
        .selectFrom("nonConformanceItem")
        .select(["id", "nonConformanceId", "quantity"])
        .where("id", "=", nonConformanceItemId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!source) throw new Error("Source item association not found");

      const target = await trx
        .selectFrom("nonConformanceItem")
        .select(["id", "nonConformanceId", "quantity"])
        .where("id", "=", targetItemId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!target) throw new Error("Target item association not found");

      if (source.nonConformanceId !== target.nonConformanceId) {
        throw new Error("Cannot move entities between different NCRs");
      }

      const existingLinks = await trx
        .selectFrom("nonConformanceItemTrackedEntity")
        .select(["quantity"])
        .where("nonConformanceItemId", "=", nonConformanceItemId)
        .where("trackedEntityId", "in", entityIds)
        .where("companyId", "=", companyId)
        .execute();

      // Round PER LINK, then round the sum: each link quantity is itself a
      // persisted value, so the row totals below must net exactly against the
      // link rows rather than against their raw float sum.
      const existingQty = round(
        existingLinks.reduce(
          (acc, l) => acc + round(Number(l.quantity ?? 0)),
          0
        )
      );
      const movingQty = round(
        assignments.reduce((acc, a) => acc + round(Number(a.quantity)), 0)
      );

      await trx
        .deleteFrom("nonConformanceItemTrackedEntity")
        .where("nonConformanceItemId", "=", nonConformanceItemId)
        .where("trackedEntityId", "in", entityIds)
        .where("companyId", "=", companyId)
        .execute();

      await trx
        .insertInto("nonConformanceItemTrackedEntity")
        .values(
          assignments.map((a) => ({
            nonConformanceItemId: targetItemId,
            nonConformanceId: target.nonConformanceId,
            trackedEntityId: a.trackedEntityId,
            quantity: round(Number(a.quantity)),
            companyId,
            createdBy: userId
          }))
        )
        .execute();

      await trx
        .updateTable("nonConformanceItem")
        .set({
          quantity: Math.max(
            0,
            round(round(Number(source.quantity ?? 0)) - existingQty)
          ),
          updatedBy: userId,
          updatedAt: nowIso
        })
        .where("id", "=", nonConformanceItemId)
        .where("companyId", "=", companyId)
        .execute();

      await trx
        .updateTable("nonConformanceItem")
        .set({
          quantity: round(round(Number(target.quantity ?? 0)) + movingQty),
          updatedBy: userId,
          updatedAt: nowIso
        })
        .where("id", "=", targetItemId)
        .where("companyId", "=", companyId)
        .execute();

      return { moved: assignments.length };
    });

    return { data: result, error: null };
  } catch (err) {
    return errResult(
      err instanceof Error ? err.message : "Failed to move entities"
    );
  }
}

// -------------------------------------------------------------
// updateIssueItemQuantity
// -------------------------------------------------------------
// Writes:
//   - nonConformanceItem.quantity (compare-and-set on expectedQuantity)
//
// Only link-less rows on issues without an inspection link are editable: a
// tracked row's quantity is the sum of its links, and an inspection-originated
// issue already wrote off the lot, which closeIssue restores as row.quantity
// on Use As Is / Rework. The checks and the update run under the issue lock,
// which every link and inspection writer also takes, so a link cannot land
// between the check and the write.

export async function updateIssueItemQuantity(
  db: Kysely<KyselyDatabase>,
  args: {
    id: string;
    companyId: string;
    userId: string;
    quantity: number;
    expectedQuantity: number;
  }
): Promise<Result<{ id: string }>> {
  const { id, companyId, userId, quantity, expectedQuantity } = args;

  try {
    return await db.transaction().execute(async (trx) => {
      const owner = await trx
        .selectFrom("nonConformanceItem")
        .select(["nonConformanceId"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!owner) return errResult("Issue item not found");

      const { status } = await lockIssueDispositions(trx, {
        nonConformanceId: owner.nonConformanceId,
        companyId
      });
      if (isIssueLocked(status)) {
        return errResult("Cannot modify a closed issue. Reopen it first.");
      }

      const link = await trx
        .selectFrom("nonConformanceItemTrackedEntity")
        .select(["id"])
        .where("nonConformanceItemId", "=", id)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (link) {
        return errResult(
          "This row's quantity comes from its linked tracked entities. Split or move entities instead."
        );
      }

      const inspection = await trx
        .selectFrom("nonConformanceInspection")
        .select(["id"])
        .where("nonConformanceId", "=", owner.nonConformanceId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (inspection) {
        return errResult(
          "Quantity is set by the rejected inspection lot and cannot be edited."
        );
      }

      // Compare-and-set: a stale save (an older request finishing after a
      // newer one) matches no row instead of overwriting it.
      const updated = await trx
        .updateTable("nonConformanceItem")
        .set({
          quantity: round(quantity),
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .where("quantity", "=", expectedQuantity)
        .returning(["id"])
        .executeTakeFirst();
      if (!updated) {
        return errResult(
          "This quantity changed since the page loaded. Refresh and try again."
        );
      }
      return { data: { id: updated.id }, error: null };
    });
  } catch (err) {
    return errResult(
      err instanceof Error ? err.message : "Failed to update quantity"
    );
  }
}

// -------------------------------------------------------------
// linkEntitiesToIssueItemRow
// -------------------------------------------------------------
// Writes:
//   - nonConformanceItem (find-or-create the item's row, grow its quantity)
//   - nonConformanceItemTrackedEntity (one link per entity not yet on a row)
//
// The caller must hold lockIssueDispositions for the issue. Entities already
// linked to any row of the issue are skipped (an entity sits on at most one
// disposition row per issue). The row quantity grows by the linked entities'
// quantities, so it stays equal to the link sum. With no entities at all, a
// row still at 0 takes `fallbackQuantity` (e.g. an untracked inspection lot
// size); entities that are all already linked change nothing.

export async function linkEntitiesToIssueItemRow(
  trx: KyselyTx,
  args: {
    nonConformanceId: string;
    companyId: string;
    userId: string;
    itemId: string;
    entities: { id: string; quantity: number }[];
    fallbackQuantity?: number;
  }
): Promise<void> {
  const { nonConformanceId, companyId, userId, itemId, entities } = args;
  const nowIso = datetime.timestamp();

  // splitIssueItem drops the old (nonConformanceId, itemId) unique constraint's
  // guarantee: a split item has several rows. Link onto the oldest — the row the
  // split shrank, which still holds the un-dispositioned remainder — rather than
  // whichever row Postgres happens to return first.
  let row = await trx
    .selectFrom("nonConformanceItem")
    .select(["id", "quantity"])
    .where("nonConformanceId", "=", nonConformanceId)
    .where("itemId", "=", itemId)
    .where("companyId", "=", companyId)
    .orderBy("createdAt")
    .orderBy("id")
    .executeTakeFirst();
  if (!row) {
    row = await trx
      .insertInto("nonConformanceItem")
      .values({
        nonConformanceId,
        itemId,
        quantity: 0,
        companyId,
        createdBy: userId
      })
      .returning(["id", "quantity"])
      .executeTakeFirstOrThrow();
  }
  const currentQty = Number(row.quantity ?? 0);

  if (entities.length === 0) {
    const fallback = args.fallbackQuantity ?? 0;
    if (currentQty === 0 && fallback > 0) {
      await trx
        .updateTable("nonConformanceItem")
        .set({ quantity: fallback, updatedBy: userId, updatedAt: nowIso })
        .where("id", "=", row.id)
        .where("companyId", "=", companyId)
        .execute();
    }
    return;
  }

  const alreadyLinked = await trx
    .selectFrom("nonConformanceItemTrackedEntity")
    .select(["trackedEntityId"])
    .where("nonConformanceId", "=", nonConformanceId)
    .where(
      "trackedEntityId",
      "in",
      entities.map((e) => e.id)
    )
    .where("companyId", "=", companyId)
    .execute();
  const alreadyLinkedIds = new Set(alreadyLinked.map((l) => l.trackedEntityId));
  const toLink = entities.filter((e) => !alreadyLinkedIds.has(e.id));
  if (toLink.length === 0) return;

  await trx
    .insertInto("nonConformanceItemTrackedEntity")
    .values(
      toLink.map((e) => ({
        nonConformanceItemId: row.id,
        nonConformanceId,
        trackedEntityId: e.id,
        quantity: round(e.quantity),
        companyId,
        createdBy: userId
      }))
    )
    .execute();

  const addedQty = round(toLink.reduce((acc, e) => acc + round(e.quantity), 0));
  await trx
    .updateTable("nonConformanceItem")
    .set({
      quantity: round(round(currentQty) + addedQty),
      updatedBy: userId,
      updatedAt: nowIso
    })
    .where("id", "=", row.id)
    .where("companyId", "=", companyId)
    .execute();
}

// -------------------------------------------------------------
// splitIssueItem
// -------------------------------------------------------------
// Splits a disposition row into a new row so portions can get different
// dispositions. Whole linked lots are re-pointed to the new row; a quantity
// split that lands mid-lot subdivides the batch entity via subdivideBatchEntity.

// Physically subdivides a batch tracked entity, mirroring the MES issue split:
// creates a new lot for `moveQty` linked to `newRowId`, decrements the original
// lot to the builder's remaining quantity (kept on its existing row), and
// writes split genealogy
// (trackedActivity "Split" + input/output + net-zero "Batch Split" itemLedger,
// which leaves on-hand unchanged).
//
// NOTE: the split record contract (pointer attribute, edge shape, 2-row ledger
// pair) is the shared builder `buildBatchSplitRecords` (@carbon/utils) — the
// same one the issue/post-picking/post-stock-transfer/post-shipment server
// functions use. Don't hand-roll a divergent shape.

async function subdivideBatchEntity(
  trx: KyselyTx,
  args: {
    source: Pick<
      TrackedEntityRow,
      | "id"
      | "readableId"
      | "sourceDocumentId"
      | "sourceDocumentReadableId"
      | "status"
      | "attributes"
      | "itemId"
      | "expirationDate"
    >;
    linkId: string;
    newRowId: string;
    nonConformanceId: string;
    itemId: string;
    readableNc: string;
    locationId: string | null;
    entityQty: number;
    moveQty: number;
    companyId: string;
    userId: string;
    nowIso: string;
  }
): Promise<void> {
  const {
    source,
    linkId,
    newRowId,
    nonConformanceId,
    itemId,
    readableNc,
    locationId,
    entityQty,
    moveQty,
    companyId,
    userId,
    nowIso
  } = args;

  // The bin the source lot actually holds stock in — split ledger entries book
  // against it so per-storage-unit on-hand stays consistent.
  const sourceLedgerRows = await trx
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "storageUnitId", "quantity", "projectId"])
    .where("trackedEntityId", "=", source.id)
    .where("companyId", "=", companyId)
    .execute();
  const storageUnitId = resolveTrackedEntityBin(sourceLedgerRows, source.id);
  // The split stays in the source lot's stock stripe (Projects Phase 2a).
  const projectId = trackedEntityStripe(sourceLedgerRows, source.id);

  const split = buildBatchSplitRecords({
    parent: {
      id: source.id,
      readableId: source.readableId,
      quantity: entityQty,
      // Matches what this function always stamped on subdivision lots.
      sourceDocument: "Item",
      sourceDocumentId: source.sourceDocumentId,
      sourceDocumentReadableId: source.sourceDocumentReadableId,
      itemId: source.itemId ?? source.sourceDocumentId,
      expirationDate: source.expirationDate ?? null,
      attributes: source.attributes as Record<string, unknown> | null
    },
    drawQuantity: moveQty,
    childId: nanoid(),
    splitActivityId: nanoid(),
    activitySourceDocument: "Non-Conformance",
    activitySourceDocumentId: nonConformanceId,
    bin: { storageUnitId, locationId },
    itemLedgerItemId: itemId,
    companyId,
    userId,
    postingDate: nowIso.slice(0, 10),
    childStatus: "Available"
  });

  const newEntityId = split.childEntityInsert.id;

  await trx
    .insertInto("trackedEntity")
    .values({
      ...split.childEntityInsert,
      // Non-null in the node Insert type; the builder types them nullable.
      sourceDocument: "Item",
      sourceDocumentId: source.sourceDocumentId,
      attributes: split.childEntityInsert.attributes as NonNullable<Json>,
      // NC-linked lots may be On Hold — the subdivided half inherits the
      // source's status, not a blanket Available.
      status: source.status ?? "Available"
    })
    .execute();

  // The retained lot is only decremented — no pointer is written on it; the
  // child carries "Split From Entity ID" instead. The remaining quantity comes
  // from the builder (rounded at the persist boundary), never from a separately
  // derived entityQty − moveQty that could round differently.
  await trx
    .updateTable("trackedEntity")
    .set(split.parentUpdate)
    .where("id", "=", source.id)
    .where("companyId", "=", companyId)
    .execute();

  await trx
    .updateTable("nonConformanceItemTrackedEntity")
    .set({
      quantity: split.parentUpdate.quantity,
      updatedBy: userId,
      updatedAt: nowIso
    })
    .where("id", "=", linkId)
    .where("companyId", "=", companyId)
    .execute();

  await trx
    .insertInto("nonConformanceItemTrackedEntity")
    .values({
      nonConformanceItemId: newRowId,
      nonConformanceId,
      trackedEntityId: newEntityId,
      quantity: split.childEntityInsert.quantity,
      companyId,
      createdBy: userId
    })
    .execute();

  await trx
    .insertInto("trackedActivity")
    .values({
      ...split.activityInsert,
      sourceDocumentReadableId: readableNc,
      attributes: {
        ...split.activityInsert.attributes,
        "Non-Conformance": nonConformanceId,
        Employee: userId
      }
    })
    .execute();

  await trx
    .insertInto("trackedActivityInput")
    .values(split.activityInputInsert)
    .execute();

  await trx
    .insertInto("trackedActivityOutput")
    .values(split.activityOutputInsert)
    .execute();

  await trx
    .insertInto("itemLedger")
    .values(
      split.ledgerInserts.map((ledger) => ({
        ...ledger,
        // Non-null in the node Insert type; the builder types it nullable.
        itemId,
        projectId,
        comment: `NC ${readableNc} batch split`
      }))
    )
    .execute();
}

export async function splitIssueItem(
  db: Kysely<KyselyDatabase>,
  args: {
    id: string;
    companyId: string;
    userId: string;
    splitQuantity?: number;
    entityAssignments?: { trackedEntityId: string; quantity: number }[];
  }
): Promise<Result<{ id: string }>> {
  const { id, companyId, userId, splitQuantity, entityAssignments } = args;
  const nowIso = datetime.timestamp();

  try {
    const result = await db.transaction().execute(async (trx) => {
      // Lock the issue before reading the row quantity, so a concurrent
      // quantity edit or link writer on the same issue waits for this split.
      const owner = await trx
        .selectFrom("nonConformanceItem")
        .select(["nonConformanceId"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!owner) throw new Error("Item association not found");
      // Re-check inside the transaction: the route lock check is a separate read
      // and could race with a concurrent close.
      const { status } = await lockIssueDispositions(trx, {
        nonConformanceId: owner.nonConformanceId,
        companyId
      });
      if (isIssueLocked(status)) {
        throw new Error("Cannot modify a closed issue. Reopen it first.");
      }

      const item = await trx
        .selectFrom("nonConformanceItem")
        .select(["id", "nonConformanceId", "itemId", "quantity"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!item) throw new Error("Item association not found");

      const issue = await trx
        .selectFrom("nonConformance")
        .select(["nonConformanceId", "locationId"])
        .where("id", "=", item.nonConformanceId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      const readableNc = issue?.nonConformanceId ?? item.nonConformanceId;
      const locationId = issue?.locationId ?? null;

      // Each NCR link owns a full lot, so a link's quantity always equals its
      // tracked entity's quantity — the greedy fill below relies on that.
      const links = await trx
        .selectFrom("nonConformanceItemTrackedEntity as link")
        .innerJoin("trackedEntity as te", "te.id", "link.trackedEntityId")
        .select([
          "link.id as linkId",
          "link.quantity as linkQuantity",
          "te.id as entityId",
          "te.quantity as entityQuantity",
          "te.status as entityStatus",
          "te.attributes as entityAttributes",
          "te.readableId as entityReadableId",
          "te.sourceDocumentId as entitySourceDocumentId",
          "te.sourceDocumentReadableId as entitySourceDocumentReadableId",
          "te.itemId as entityItemId",
          "te.expirationDate as entityExpirationDate"
        ])
        .where("link.nonConformanceItemId", "=", id)
        .where("link.companyId", "=", companyId)
        .where("te.companyId", "=", companyId)
        .orderBy("te.quantity", "asc")
        .execute();

      // Non-tracked row: no entities to move, so split is a pure quantity split
      // (e.g. scrap N, use-as-is the rest). Create a new Pending row for the
      // split-off quantity and shrink the original — no entity subdivision.
      if (links.length === 0) {
        // Compare at the SAME scale the writes below persist at. Raw operands
        // let a 0.999996 split of a 1 pass this gate and then round to a full
        // draw: the new row takes 1 and the original is set to 0.
        const current = round(Number(item.quantity ?? 0));
        const splitQty = round(
          typeof splitQuantity === "number" ? splitQuantity : NaN
        );
        if (!(splitQty > 0)) {
          throw new Error("Missing split parameters");
        }
        if (splitQty >= current) {
          throw new Error(
            `Split quantity (${splitQty}) must be less than the current quantity (${current})`
          );
        }

        const newRow = await trx
          .insertInto("nonConformanceItem")
          .values({
            nonConformanceId: item.nonConformanceId,
            itemId: item.itemId,
            quantity: round(splitQty),
            disposition: "Pending",
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        await trx
          .updateTable("nonConformanceItem")
          .set({
            quantity: round(round(current) - round(splitQty)),
            updatedBy: userId,
            updatedAt: nowIso
          })
          .where("id", "=", id)
          .where("companyId", "=", companyId)
          .execute();

        return { id: newRow.id };
      }

      // entityAssignments are whole-lot picks from the multi-entity checkbox UI;
      // splitQuantity fills greedily from the smallest lots, subdividing the
      // last one if it overshoots.
      type Move = { link: (typeof links)[number]; moveQty: number };
      const moves: Move[] = [];

      if (entityAssignments && entityAssignments.length > 0) {
        // Whole-lot picks: trust only the server-side link, not the client's
        // quantity, and reject unknown or duplicated entities.
        const seen = new Set<string>();
        for (const a of entityAssignments) {
          if (seen.has(a.trackedEntityId)) {
            throw new Error("Duplicate entity in split selection");
          }
          seen.add(a.trackedEntityId);
          const link = links.find((l) => l.entityId === a.trackedEntityId);
          if (!link) {
            throw new Error("Selected entity is not linked to this row");
          }
          moves.push({ link, moveQty: Number(link.linkQuantity ?? 0) });
        }
      } else if (typeof splitQuantity === "number" && splitQuantity > 0) {
        let remaining = splitQuantity;
        for (const link of links) {
          if (remaining <= EPSILON) break;
          const q = Number(link.linkQuantity ?? 0);
          if (q <= remaining + EPSILON) {
            moves.push({ link, moveQty: q });
            remaining -= q;
          } else {
            moves.push({ link, moveQty: remaining });
            remaining = 0;
            break;
          }
        }
        if (remaining > EPSILON) {
          throw new Error("Split quantity exceeds the linked entity quantity");
        }
      } else {
        throw new Error("Missing split parameters");
      }

      const effectiveSplitQty = round(
        moves.reduce((acc, m) => acc + round(m.moveQty), 0)
      );
      const current = round(Number(item.quantity ?? 0));
      if (effectiveSplitQty >= current) {
        throw new Error(
          `Split quantity (${effectiveSplitQty}) must be less than the current quantity (${current})`
        );
      }

      // New disposition row that receives the split-off portion.
      const newRow = await trx
        .insertInto("nonConformanceItem")
        .values({
          nonConformanceId: item.nonConformanceId,
          itemId: item.itemId,
          quantity: effectiveSplitQty,
          disposition: "Pending",
          companyId,
          createdBy: userId
        })
        .returning(["id"])
        .executeTakeFirstOrThrow();

      for (const { link, moveQty } of moves) {
        const entityQty = Number(link.entityQuantity ?? 0);

        if (moveQty >= entityQty - EPSILON) {
          // Whole lot moving — re-point the link, no physical change.
          await trx
            .updateTable("nonConformanceItemTrackedEntity")
            .set({
              nonConformanceItemId: newRow.id,
              updatedBy: userId,
              updatedAt: nowIso
            })
            .where("id", "=", link.linkId)
            .where("companyId", "=", companyId)
            .execute();
          continue;
        }

        await subdivideBatchEntity(trx, {
          source: {
            id: link.entityId,
            readableId: link.entityReadableId,
            sourceDocumentId: link.entitySourceDocumentId,
            sourceDocumentReadableId: link.entitySourceDocumentReadableId,
            status: link.entityStatus,
            attributes: link.entityAttributes,
            itemId: link.entityItemId,
            expirationDate: link.entityExpirationDate
          },
          linkId: link.linkId,
          newRowId: newRow.id,
          nonConformanceId: item.nonConformanceId,
          itemId: item.itemId,
          readableNc,
          locationId,
          entityQty,
          moveQty,
          companyId,
          userId,
          nowIso
        });
      }

      // Shrink the original row by whatever moved out.
      await trx
        .updateTable("nonConformanceItem")
        .set({
          quantity: round(round(current) - effectiveSplitQty),
          updatedBy: userId,
          updatedAt: nowIso
        })
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .execute();

      return { id: newRow.id };
    });

    return { data: result, error: null };
  } catch (err) {
    return errResult(
      err instanceof Error ? err.message : "Failed to split line"
    );
  }
}

// -------------------------------------------------------------
// closeIssue
// -------------------------------------------------------------
// Validates disposition plan (qty sums, no Pending rows, no Consumed entities),
// posts inventory value movements (Scrap/Return write-offs + non-tracked restores)
// through the post-nonconformance operation (itemLedger + cost relief + GL,
// idempotent per NCR), THEN in one transaction re-validates under a row lock,
// writes disposition genealogy (trackedActivity + input), flips trackedEntity
// status (Use As Is / Rework → Available; Scrap / Return to Supplier → Rejected),
// and sets nonConformance.status = Closed. The value posting runs first so a GL
// failure aborts the close; the txn owns only status/genealogy.

type DispositionLink = {
  id: string;
  trackedEntityId: string;
  quantity: number;
  trackedEntityStatus: string | null;
};

type DispositionRow = {
  id: string;
  itemId: string;
  disposition: string | null;
  quantity: number;
  links: DispositionLink[];
};

type IssueClosureBlocker = { nonConformanceItemId: string; reason: string };

type DispositionMovement = {
  itemId: string;
  locationId: string | null;
  storageUnitId?: string | null;
  trackedEntityId: string | null;
  projectId?: string | null;
  quantity: number;
  comment: string;
  documentLineId?: string;
  /** An untracked write-off whose bins `planHeldWriteOffBins` chooses. */
  fromHeldStock?: boolean;
};

/**
 * Where an NCR's untracked Scrap / Return to Supplier write-off comes from
 * when no inspection decided it: the held-stock rule (`planHeldStockDraw`,
 * as `planHeldUntrackedDraw`): quarantine, MRB and rejected units first,
 * then the other bins, fullest first; a shortfall on the first bin drawn,
 * else no storage unit. The rows of one item are planned as one draw, so two
 * rows never count the same on-hand, and stock an inspection lot holds in a
 * unit is left to the lot (the hold guard would refuse taking it). Runs in
 * the close's transaction and locks the draws before it reads the bins.
 */
async function planHeldWriteOffBins(
  trx: KyselyTx,
  args: {
    companyId: string;
    locationId: string | null;
    movements: DispositionMovement[];
  }
): Promise<DispositionMovement[]> {
  const { companyId, locationId } = args;
  const strip = ({ fromHeldStock: _, ...movement }: DispositionMovement) =>
    movement;
  const toPlan = args.movements.filter(
    (m) => m.fromHeldStock && m.locationId === locationId
  );
  if (!locationId || toPlan.length === 0) return args.movements.map(strip);

  const quantityByItem = new Map<string, number>();
  for (const m of toPlan) {
    quantityByItem.set(
      m.itemId,
      round((quantityByItem.get(m.itemId) ?? 0) - m.quantity)
    );
  }
  const itemIds = [...quantityByItem.keys()];
  await lockUntrackedDraws(trx, { companyId, locationId, itemIds });
  // Net of what open inspection lots hold in each unit: the hold guard would
  // refuse a write-off that takes a lot's stock, so the close would fail.
  const binsByItem = await getUntrackedBinStock(trx, {
    companyId,
    itemIds,
    locationId,
    stripes: [null],
    inspectionHolds: "all"
  });
  const drawsByItem = new Map(
    itemIds.map((itemId) => {
      const bins = binsByItem.get(itemId) ?? [];
      return [
        itemId,
        keepInspectionHeldStock(
          planHeldStockDraw({
            bins,
            preferredStorageUnitId: null,
            quantity: quantityByItem.get(itemId) ?? 0
          }).map((draw) => ({ ...draw, projectId: null })),
          bins
        )
      ];
    })
  );

  const planned: DispositionMovement[] = [];
  for (const m of args.movements) {
    if (!m.fromHeldStock || m.locationId !== locationId) {
      planned.push(strip(m));
      continue;
    }
    // Every row of the item is in its one draw, emitted at its first row.
    const draws = drawsByItem.get(m.itemId);
    if (!draws) continue;
    drawsByItem.delete(m.itemId);
    for (const draw of draws) {
      planned.push({
        ...strip(m),
        storageUnitId: draw.storageUnitId,
        quantity: -draw.quantity
      });
    }
  }
  return planned;
}

export async function closeIssue(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: { nonConformanceId: string; companyId: string; userId: string }
): Promise<Result<{ id: string; warning?: string }>> {
  const { nonConformanceId, companyId, userId } = args;

  // Preflight reads via Supabase (uses nested selects / RLS-aware service role)
  const planResult = await (client as any)
    .from("nonConformanceItem")
    .select(
      `
        id,
        itemId,
        disposition,
        quantity,
        links:nonConformanceItemTrackedEntity(
          id,
          quantity,
          trackedEntityId,
          trackedEntity(
            id,
            status
          )
        )
      `
    )
    .eq("nonConformanceId", nonConformanceId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });

  if (planResult.error || !planResult.data) {
    return errResult("Failed to load disposition plan");
  }

  const plan: DispositionRow[] = (planResult.data as any[]).map((row) => ({
    id: row.id,
    itemId: row.itemId,
    disposition: row.disposition,
    quantity: Number(row.quantity ?? 0),
    links: (row.links ?? []).map((link: any) => ({
      id: link.id,
      trackedEntityId: link.trackedEntityId,
      quantity: Number(link.quantity ?? 0),
      trackedEntityStatus: link.trackedEntity?.status ?? null
    }))
  }));

  // Supplier-return bridge state: linked purchaseReturnOrder lines cover
  // 'Return to Supplier' quantities. An OPEN linked return blocks the close
  // (ship, short-close, or cancel it first); shipped coverage reduces the
  // write-off (the return shipment already relieved inventory), and entities
  // that left via a return shipment are exempt from the Consumed guard and
  // the Rejected flip.
  const linkedReturnsResult = await (client as any)
    .from("nonConformancePurchaseReturnOrderLine")
    .select(
      `id, quantity, purchaseReturnOrderLineId,
       purchaseReturnOrderLine(
         id, itemId, quantityShipped,
         purchaseReturnOrder(id, purchaseReturnOrderId, status)
       )`
    )
    .eq("nonConformanceId", nonConformanceId)
    .eq("companyId", companyId);

  if (linkedReturnsResult.error) {
    return errResult("Failed to load linked supplier returns");
  }
  const linkedReturns = ((linkedReturnsResult.data as any[]) ?? []).filter(
    (row) =>
      row.purchaseReturnOrderLine?.purchaseReturnOrder?.status !== "Cancelled"
  );
  const openLinkedReturns = linkedReturns.filter((row) =>
    ["Draft", "To Ship"].includes(
      row.purchaseReturnOrderLine?.purchaseReturnOrder?.status ?? ""
    )
  );
  // Shipped coverage per item: min(covered quantity, the line's shipped
  // quantity) per association row — one association per line by construction.
  const shippedCoverageByItem = new Map<string, number>();
  for (const row of linkedReturns) {
    const line = row.purchaseReturnOrderLine;
    if (!line?.itemId) continue;
    const covered = Math.min(
      Number(row.quantity ?? 0),
      Number(line.quantityShipped ?? 0)
    );
    if (covered <= 0) continue;
    shippedCoverageByItem.set(
      line.itemId,
      (shippedCoverageByItem.get(line.itemId) ?? 0) + covered
    );
  }
  const linkedReturnLineIds = linkedReturns
    .map((row) => row.purchaseReturnOrderLineId)
    .filter(Boolean) as string[];
  let returnedEntityIds = new Set<string>();
  if (linkedReturnLineIds.length > 0) {
    const picks = await (client as any)
      .from("purchaseReturnOrderLineTrackedEntity")
      .select("trackedEntityId")
      .in("purchaseReturnOrderLineId", linkedReturnLineIds)
      .eq("companyId", companyId);
    if (picks.error) {
      return errResult("Failed to load supplier-return tracked entities");
    }
    returnedEntityIds = new Set(
      ((picks.data as any[]) ?? []).map((p) => p.trackedEntityId)
    );
  }

  const blockers: IssueClosureBlocker[] = [];
  for (const ret of openLinkedReturns) {
    blockers.push({
      nonConformanceItemId: ret.purchaseReturnOrderLineId,
      reason: `Supplier return ${
        ret.purchaseReturnOrderLine?.purchaseReturnOrder
          ?.purchaseReturnOrderId ?? ""
      } is open — ship, short-close, or cancel it first`
    });
  }
  for (const row of plan) {
    // Every row must be dispositioned before closing, tracked or not.
    if (!row.disposition || row.disposition === "Pending") {
      blockers.push({
        nonConformanceItemId: row.id,
        reason: "Disposition is still Pending"
      });
      continue;
    }
    // Non-tracked rows carry no entity links — there is no per-entity quantity
    // sum or status to reconcile, so the disposition alone is enough.
    if (row.links.length === 0) continue;
    const sum = row.links.reduce((acc, l) => acc + l.quantity, 0);
    if (Math.abs(sum - row.quantity) > EPSILON) {
      blockers.push({
        nonConformanceItemId: row.id,
        reason: `Linked entity quantity (${sum}) does not match row quantity (${row.quantity})`
      });
    }
    for (const link of row.links) {
      if (!link.trackedEntityStatus) {
        blockers.push({
          nonConformanceItemId: row.id,
          reason: "Linked tracked entity is missing"
        });
      } else if (
        link.trackedEntityStatus === "Consumed" &&
        !returnedEntityIds.has(link.trackedEntityId)
      ) {
        blockers.push({
          nonConformanceItemId: row.id,
          reason: `Tracked entity ${link.trackedEntityId} is already Consumed`
        });
      }
    }
  }

  if (blockers.length > 0) {
    return errResult(
      `Cannot close: ${blockers.map((b) => b.reason).join("; ")}`,
      blockers
    );
  }

  // Load the issue + disposition origin up front — needed to build the inventory
  // write-off movements and to short-circuit an already-closed NCR.
  const issueResult = await client
    .from("nonConformance")
    .select("id, nonConformanceId, status, locationId")
    .eq("id", nonConformanceId)
    .eq("companyId", companyId)
    .single();
  if (issueResult.error || !issueResult.data) {
    return errResult("Issue not found");
  }
  if (issueResult.data.status === "Closed") {
    return { data: { id: issueResult.data.id }, error: null };
  }
  const readableNc = issueResult.data.nonConformanceId ?? nonConformanceId;
  const locationId = issueResult.data.locationId;

  // Non-tracked origin, read off the NCR's inspection links:
  // - a RECEIPT inspection's reject already wrote the lot off, so Use As Is /
  //   Rework restores value and Scrap posts nothing more;
  // - a Job Operation or First Article inspection works on WIP, which never
  //   reached on-hand stock: neither a restore nor a write-off applies (the MES
  //   disposition already posted the production outcome);
  // - no inspection link (MES/manual): Scrap is written off now.
  const linkedLots = await readLinkedLotStates(
    db,
    companyId,
    nonConformanceId
  ).catch((error) => {
    logger.error("closeIssue: failed to read the linked lots", {
      companyId,
      nonConformanceId,
      error
    });
    return null;
  });
  if (linkedLots === null) {
    return errResult("Failed to load the disposition origin");
  }
  const origin = nonTrackedOrigin(linkedLots.map((lot) => lot.sourceDocument));
  const partialLot = linkedLots.find(
    (row) => row.sourceDocument === "Receipt" && row.status === "Partial"
  );
  if (partialLot && linkedLots.length > 1) {
    return errResult(
      "A Partial inspection lot must be the only lot on its NCR. Remove the other lots from this NCR, then close it."
    );
  }
  if (partialLot && !plan.some((row) => row.itemId === partialLot.itemId)) {
    const read = await QueryResult.tryPromise({
      try: () =>
        db
          .selectFrom("item")
          .select("itemTrackingType")
          .where("id", "=", partialLot.itemId)
          .where("companyId", "=", companyId)
          .executeTakeFirst(),
      catch: (error) => error
    });
    if (read.isErr()) {
      logger.error("closeIssue: failed to read the lot's item", {
        companyId,
        nonConformanceId,
        error: read.error
      });
      return errResult("Failed to load the disposition origin");
    }
    if (read.value?.itemTrackingType === "Inventory") {
      return errResult(
        "Add a disposition for the rejected part of the lot, then close this NCR."
      );
    }
  }

  const linklessRows = plan.filter((r) => r.links.length === 0);
  const inventoryItemIds = new Set<string>();
  let inspectionOriginated = false;
  // A Partial receipt lot's rejected remainder is still on hand, held at the
  // lot's storage unit until this NCR closes: Scrap writes it off from there,
  // Use As Is / Rework just release it. Other items post at the NCR's location.
  let heldPartial: {
    itemId: string;
    locationId: string | null;
    storageUnitId: string | null;
    documentIds: string[];
    remainder: number;
    requested: number;
  } | null = null;
  let fromPartialReceiptLot = false;
  const plannedLots = lotStateKey(linkedLots);
  let writtenOffLotIds: string[] | null = null;
  let writtenOffKey = "";
  let writtenOffAtReject: {
    itemId: string;
    locationId: string | null;
    storageUnitId: string | null;
    projectId: string | null;
    quantity: number;
  }[] = [];
  let restoreCappedAtWriteOff = false;
  if (linklessRows.length > 0) {
    const linklessItemIds = [...new Set(linklessRows.map((r) => r.itemId))];
    const trackingRes = await client
      .from("item")
      .select("id, itemTrackingType")
      .in("id", linklessItemIds)
      .eq("companyId", companyId);
    if (trackingRes.error) {
      return errResult("Failed to load the disposition origin");
    }
    for (const it of trackingRes.data ?? []) {
      if (it.itemTrackingType === "Inventory") inventoryItemIds.add(it.id);
    }
    const linkedLot = partialLot ?? null;
    fromPartialReceiptLot = !!linkedLot;
    if (linkedLot) {
      const receiptLine = await inspectionReceiptLine(
        db,
        companyId,
        linkedLot.inspectionId
      );
      const storageUnitId =
        linkedLot.storageUnitId ?? receiptLine.storageUnitId;
      const lotLocationId =
        receiptLine.locationId ??
        receiptLine.unitLocationId ??
        (storageUnitId
          ? await engine.storageUnitLocationId(db, companyId, storageUnitId)
          : null);
      const remainder = round(
        Math.max(
          Number(linkedLot.lotSize ?? 0) -
            Number(linkedLot.acceptedQuantity ?? 0),
          0
        )
      );
      heldPartial = {
        itemId: linkedLot.itemId,
        locationId: lotLocationId,
        storageUnitId,
        documentIds: [linkedLot.inspectionId, linkedLot.sourceDocumentId ?? ""],
        remainder,
        requested: 0
      };
    }
    inspectionOriginated = linkedLots.length > 0 && !fromPartialReceiptLot;
    if (inspectionOriginated) {
      restoreCappedAtWriteOff = linkedLots.every(
        (row) => row.sourceDocument === "Receipt"
      );
      writtenOffLotIds = linkedLots.map((row) => row.inspectionId);
      writtenOffAtReject = await readRejectWriteOffs(
        db,
        companyId,
        writtenOffLotIds
      );
      writtenOffKey = readKey(writtenOffAtReject);
    }
  }

  const linkedEntityIds = [
    ...new Set(
      plan.flatMap((row) => row.links.map((link) => link.trackedEntityId))
    )
  ];
  const entityStock = await readTrackedEntityBins(
    db,
    companyId,
    linkedEntityIds
  );
  const entityBinsKey = trackedEntityBinsKey(entityStock);
  const hasNoStockLeft = (trackedEntityId: string) =>
    entityStock.stocked.has(trackedEntityId) &&
    !entityStock.bins.has(trackedEntityId);
  const drawable = new Map(
    [...entityStock.bins].map(([id, list]) => [
      id,
      list.map((bin) => ({ ...bin }))
    ])
  );
  const writtenOffShort = new Set<string>();
  const keptWithoutStock = new Set<string>();

  // Build the inventory value movements: tracked Scrap/Return → one −qty per
  // linked entity; non-tracked Inventory → −qty write-off (MES/manual scrap) or
  // +qty restore (inspection-kept). Use As Is / Rework on tracked, and any
  // Non-Inventory row, move no value.
  const movements: DispositionMovement[] = [];
  // Mutable copy: shipped-via-return coverage consumed as it offsets rows.
  const remainingCoverageByItem = new Map(shippedCoverageByItem);
  for (const row of plan) {
    const isScrap =
      row.disposition === "Scrap" || row.disposition === "Return to Supplier";
    const isKeep =
      row.disposition === "Use As Is" || row.disposition === "Rework";
    if (row.links.length > 0) {
      if (isScrap) {
        const suffix =
          row.disposition === "Scrap" ? "scrap" : "return to supplier";
        for (const link of row.links) {
          // Shipped via a linked supplier return: post-shipment already
          // relieved this entity's value — no write-off here.
          if (
            row.disposition === "Return to Supplier" &&
            returnedEntityIds.has(link.trackedEntityId) &&
            link.trackedEntityStatus === "Consumed"
          ) {
            continue;
          }
          if (!entityStock.stocked.has(link.trackedEntityId)) {
            // Job output has no finished-stock balance until its first receipt.
            // Rejecting WIP still records the disposition and genealogy below.
            if (entityStock.jobOutputs.has(link.trackedEntityId)) continue;
            movements.push({
              itemId: row.itemId,
              locationId,
              storageUnitId: null,
              trackedEntityId: link.trackedEntityId,
              quantity: -link.quantity,
              comment: `NC ${readableNc} ${suffix}`
            });
            continue;
          }
          let left = round(link.quantity);
          for (const bin of drawable.get(link.trackedEntityId) ?? []) {
            if (left <= EPSILON) break;
            const take = round(Math.min(left, bin.quantity));
            bin.quantity = round(bin.quantity - take);
            left = round(left - take);
            movements.push({
              itemId: row.itemId,
              locationId: bin.locationId ?? locationId,
              storageUnitId: bin.storageUnitId,
              trackedEntityId: link.trackedEntityId,
              quantity: -take,
              comment: `NC ${readableNc} ${suffix}`
            });
          }
          if (left > EPSILON) writtenOffShort.add(link.trackedEntityId);
        }
      }
      continue;
    }
    if (!inventoryItemIds.has(row.itemId)) continue; // Non-Inventory: no ledger
    if (origin === "production") continue; // WIP: no on-hand to move
    if (isScrap && !inspectionOriginated) {
      let writeOff = row.quantity;
      if (row.disposition === "Return to Supplier") {
        const coverage = remainingCoverageByItem.get(row.itemId) ?? 0;
        const offset = Math.min(writeOff, coverage);
        if (offset > 0) {
          remainingCoverageByItem.set(row.itemId, coverage - offset);
          writeOff -= offset;
        }
      }
      if (writeOff <= EPSILON) continue;
      const held = heldPartial?.itemId === row.itemId ? heldPartial : null;
      if (held) {
        held.requested = round(held.requested + writeOff);
        continue;
      }
      // The bins are chosen inside the transaction (`planHeldWriteOffBins`).
      movements.push({
        itemId: row.itemId,
        locationId,
        storageUnitId: null,
        trackedEntityId: null,
        quantity: -writeOff,
        comment: `NC ${readableNc} scrap`,
        fromHeldStock: true
      });
      continue;
    }
    if (isKeep && inspectionOriginated) {
      const comment = `NC ${readableNc} ${
        row.disposition === "Rework" ? "rework" : "use as is"
      } — restore on-hand`;
      let remaining = round(row.quantity);
      for (const source of writtenOffAtReject) {
        if (remaining <= EPSILON) break;
        if (source.itemId !== row.itemId || source.quantity <= EPSILON) {
          continue;
        }
        const take = round(Math.min(remaining, source.quantity));
        source.quantity = round(source.quantity - take);
        remaining = round(remaining - take);
        movements.push({
          itemId: row.itemId,
          locationId: source.locationId ?? locationId,
          storageUnitId: source.storageUnitId,
          trackedEntityId: null,
          projectId: source.projectId,
          quantity: take,
          comment,
          documentLineId: row.id
        });
      }
      if (remaining > EPSILON && !restoreCappedAtWriteOff) {
        movements.push({
          itemId: row.itemId,
          locationId,
          trackedEntityId: null,
          quantity: remaining,
          comment,
          documentLineId: row.id
        });
      }
    }
  }

  try {
    let warning: string | undefined;
    const result = await db.transaction().execute(async (trx) => {
      const { status } = await lockIssueDispositions(trx, {
        nonConformanceId,
        companyId
      });
      if (status === "Closed")
        return { id: nonConformanceId, closedNow: false };
      // Closing refreshes the receipts of its lots (their Put Away counts the
      // Use As Is part). Lock them now, before the lots: a lot decision takes
      // its receipt, then the lot, and the other order deadlocks with it.
      const linkedReceipts = await trx
        .selectFrom("receipt")
        .select("id")
        .where("companyId", "=", companyId)
        .where("id", "in", (eb) =>
          eb
            .selectFrom("nonConformanceInspection as nci")
            .innerJoin("inspection as i", (join) =>
              join
                .onRef("i.id", "=", "nci.inspectionId")
                .onRef("i.companyId", "=", "nci.companyId")
            )
            .select("i.sourceDocumentId")
            .where("nci.nonConformanceId", "=", nonConformanceId)
            .where("nci.companyId", "=", companyId)
            .where("i.sourceDocument", "=", "Receipt")
            .where("i.sourceDocumentId", "is not", null)
        )
        .orderBy("id")
        .forNoKeyUpdate()
        .execute();

      const nowIso = datetime.timestamp();
      const today = nowIso.slice(0, 10);

      // The preflight plan above was read outside this transaction and can be
      // stale (a concurrent split/move changes rows and link quantities). Re-read
      // the plan under a row lock and re-validate the correctness-critical
      // invariants before posting, so a race rolls back instead of posting a
      // ledger off stale quantities. `forUpdate` on the item rows serializes
      // against split/move, which update the same rows.
      const itemRows = await trx
        .selectFrom("nonConformanceItem")
        .select(["id", "itemId", "disposition", "quantity"])
        .where("nonConformanceId", "=", nonConformanceId)
        .where("companyId", "=", companyId)
        .orderBy("createdAt", "asc")
        .forUpdate()
        .execute();

      const linkRows = await trx
        .selectFrom("nonConformanceItemTrackedEntity as link")
        .innerJoin("trackedEntity as te", (join) =>
          join
            .onRef("te.id", "=", "link.trackedEntityId")
            .onRef("te.companyId", "=", "link.companyId")
        )
        .select([
          "link.nonConformanceItemId as nonConformanceItemId",
          "link.id as id",
          "link.trackedEntityId as trackedEntityId",
          "link.quantity as quantity",
          "te.status as trackedEntityStatus"
        ])
        .where("link.nonConformanceId", "=", nonConformanceId)
        .where("link.companyId", "=", companyId)
        .execute();

      const linksByItem = new Map<string, DispositionLink[]>();
      for (const link of linkRows) {
        const arr = linksByItem.get(link.nonConformanceItemId) ?? [];
        arr.push({
          id: link.id,
          trackedEntityId: link.trackedEntityId,
          quantity: Number(link.quantity ?? 0),
          trackedEntityStatus: link.trackedEntityStatus ?? null
        });
        linksByItem.set(link.nonConformanceItemId, arr);
      }

      // The supplier-return bridge was read in the preflight too, and it moves
      // independently of this issue: a linked return can ship (or be voided, or
      // confirmed) between that read and here. The write-off was computed from
      // the stale coverage, so posting it now would relieve the same goods the
      // return shipment already relieved — the double relief AC 15 forbids.
      // Re-read the linked return state and refuse if it moved.
      if (linkedReturnLineIds.length > 0) {
        const freshReturnLines = await trx
          .selectFrom("purchaseReturnOrderLine as prol")
          .innerJoin("purchaseReturnOrder as pro", (join) =>
            join
              .onRef("pro.id", "=", "prol.purchaseReturnOrderId")
              .onRef("pro.companyId", "=", "prol.companyId")
          )
          .select([
            "prol.id as id",
            "prol.quantityShipped as quantityShipped",
            "pro.status as status"
          ])
          .where("prol.id", "in", linkedReturnLineIds)
          .where("prol.companyId", "=", companyId)
          .forUpdate()
          .execute();

        const shippedAtPreflight = new Map(
          linkedReturns.map((row: any) => [
            row.purchaseReturnOrderLineId as string,
            Number(row.purchaseReturnOrderLine?.quantityShipped ?? 0)
          ])
        );
        for (const fresh of freshReturnLines) {
          if (["Draft", "To Ship"].includes(fresh.status ?? "")) {
            throw new Error(
              "A linked supplier return was reopened while closing; please retry."
            );
          }
          const before = shippedAtPreflight.get(fresh.id) ?? 0;
          if (Math.abs(Number(fresh.quantityShipped ?? 0) - before) > EPSILON) {
            throw new Error(
              "A linked supplier return shipped while closing; please retry."
            );
          }
        }
      }

      const freshPlan: DispositionRow[] = itemRows.map((row) => ({
        id: row.id,
        itemId: row.itemId,
        disposition: row.disposition,
        quantity: Number(row.quantity ?? 0),
        links: linksByItem.get(row.id) ?? []
      }));

      const plannedRows = new Map(plan.map((row) => [row.id, row]));
      if (freshPlan.length !== plan.length) {
        throw new Error("Disposition changed while closing; please retry.");
      }
      const linkKey = (links: DispositionLink[]) =>
        links
          .map((l) => `${l.trackedEntityId}:${round(l.quantity)}`)
          .sort()
          .join(",");
      const lots = await readLinkedLotStates(trx, companyId, nonConformanceId, {
        lock: true
      });
      if (lotStateKey(lots) !== plannedLots) {
        throw new Error("Disposition changed while closing; please retry.");
      }
      if (
        writtenOffLotIds &&
        readKey(await readRejectWriteOffs(trx, companyId, writtenOffLotIds)) !==
          writtenOffKey
      ) {
        throw new Error("Disposition changed while closing; please retry.");
      }
      // A unit the issue names only at its header takes no disposition, but
      // its close can release one an earlier close accepted. Locking it with
      // the dispositioned units, in one order, runs two closes on one unit one
      // after the other, so the second reads the first's outcome.
      const dispositionedIds = new Set(
        linkRows.map((link) => link.trackedEntityId)
      );
      const headerLinks = await trx
        .selectFrom("nonConformanceTrackedEntity")
        .select([
          "trackedEntityId",
          sql<string>`"createdAt"::text`.as("linkedAt")
        ])
        .where("nonConformanceId", "=", nonConformanceId)
        .where("companyId", "=", companyId)
        .execute();
      const headerOnlyLinks = headerLinks.filter(
        (link) => !dispositionedIds.has(link.trackedEntityId)
      );
      await lockIssueUnits(trx, companyId, [
        ...linkedEntityIds,
        ...headerOnlyLinks.map((link) => link.trackedEntityId)
      ]);
      if (linkedEntityIds.length > 0) {
        const fresh = await readTrackedEntityBins(
          trx,
          companyId,
          linkedEntityIds
        );
        if (trackedEntityBinsKey(fresh) !== entityBinsKey) {
          throw new Error("Disposition changed while closing; please retry.");
        }
      }
      for (const row of freshPlan) {
        if (!row.disposition || row.disposition === "Pending") {
          throw new Error("Disposition changed while closing; please retry.");
        }
        const planned = plannedRows.get(row.id);
        if (
          !planned ||
          planned.disposition !== row.disposition ||
          Math.abs(planned.quantity - row.quantity) > EPSILON ||
          linkKey(planned.links) !== linkKey(row.links)
        ) {
          throw new Error("Disposition changed while closing; please retry.");
        }
        if (row.links.length === 0) continue;
        const sum = row.links.reduce((acc, l) => acc + l.quantity, 0);
        if (Math.abs(sum - row.quantity) > EPSILON) {
          throw new Error("Quantities changed while closing; please retry.");
        }
        for (const link of row.links) {
          if (
            !link.trackedEntityStatus ||
            (link.trackedEntityStatus === "Consumed" &&
              !returnedEntityIds.has(link.trackedEntityId))
          ) {
            throw new Error(
              "A tracked entity changed while closing; please retry."
            );
          }
        }
      }

      const updated = await withInspectionRelease(trx, () =>
        trx
          .updateTable("nonConformance")
          .set({
            status: "Closed",
            closeDate: today,
            updatedBy: userId,
            updatedAt: nowIso
          })
          .where("id", "=", nonConformanceId)
          .where("companyId", "=", companyId)
          .where("status", "in", nonConformanceStatus.from("Closed"))
          .returning(["id"])
          .executeTakeFirstOrThrow()
      );

      // Before the Partial lot's stock-row locks below: a draw takes its
      // advisory lock first, as every other untracked draw does.
      movements.splice(
        0,
        movements.length,
        ...(await planHeldWriteOffBins(trx, {
          companyId,
          locationId,
          movements
        }))
      );

      if (heldPartial && heldPartial.requested > EPSILON) {
        const remainderLocationId =
          heldPartial.locationId ??
          (heldPartial.storageUnitId ? null : locationId);
        if (!remainderLocationId) {
          throw new Error(
            "Where the rejected part of the lot is cannot be found. Set the issue's location, then close it again."
          );
        }
        const pairs = new Map<string, { itemId: string; locationId: string }>();
        for (const m of movements) {
          if (m.locationId) {
            pairs.set(`${m.itemId}\u0000${m.locationId}`, {
              itemId: m.itemId,
              locationId: m.locationId
            });
          }
        }
        pairs.set(`${heldPartial.itemId}\u0000${remainderLocationId}`, {
          itemId: heldPartial.itemId,
          locationId: remainderLocationId
        });
        await engine.lockItemStockRows(trx, companyId, [...pairs.values()]);
        const unit = {
          companyId,
          itemId: heldPartial.itemId,
          storageUnitId: heldPartial.storageUnitId
        };
        const claimable = unit.storageUnitId
          ? await engine.lotClaimableAtUnit(trx, {
              ...unit,
              storageUnitId: unit.storageUnitId,
              ownHeld: 0,
              locationId: remainderLocationId,
              stockRowsLocked: true
            })
          : Number.POSITIVE_INFINITY;
        const stripes = await engine.heldStockStripes(trx, {
          ...unit,
          locationId: remainderLocationId,
          documentIds: heldPartial.documentIds
        });
        const scrap = round(
          Math.min(heldPartial.requested, heldPartial.remainder)
        );
        const draws = engine.drawHeldStripes(
          Math.min(scrap, claimable),
          stripes,
          { overflow: false }
        );
        const writtenOff = round(
          draws.reduce((sum, draw) => sum + draw.quantity, 0)
        );
        const missing = round(scrap - writtenOff);
        const overRemainder = round(heldPartial.requested - scrap);
        if (missing > EPSILON || overRemainder > EPSILON) {
          const unitName = heldPartial.storageUnitId
            ? (
                await trx
                  .selectFrom("storageUnit")
                  .select("name")
                  .where("id", "=", heldPartial.storageUnitId)
                  .where("companyId", "=", companyId)
                  .executeTakeFirst()
              )?.name
            : undefined;
          const why = [
            overRemainder > EPSILON
              ? `the lot holds only ${scrap} rejected`
              : null,
            missing > EPSILON
              ? `${missing} ${missing === 1 ? "is" : "are"} not in ${
                  unitName ?? "the location's stock"
                }, or another lot holds ${missing === 1 ? "it" : "them"}`
              : null
          ].filter(Boolean);
          warning = `${writtenOff} of ${heldPartial.requested} set to Scrap written off: ${why.join("; ")}.`;
        }
        for (const draw of draws) {
          movements.push({
            itemId: heldPartial.itemId,
            locationId: remainderLocationId,
            storageUnitId: heldPartial.storageUnitId,
            trackedEntityId: null,
            projectId: draw.projectId,
            quantity: -draw.quantity,
            comment: `NC ${readableNc} scrap`
          });
        }
      }

      if (movements.length > 0) {
        const post = await invokePosting(
          { db: trx, companyId, userId },
          "post-nonconformance",
          {
            documentType: "Non-Conformance",
            documentId: nonConformanceId,
            description: `NC ${readableNc} disposition`,
            movements
          },
          postNonconformance
        );
        if (post.error) {
          const cause = (post.error as { cause?: unknown }).cause;
          // A database failure, whatever status it answered with (contention
          // is a 409), keeps its cause so the caller can read its kind.
          if (classify(cause)) throw cause;
          throw new Error(
            post.error.message || "Failed to post disposition to the ledger"
          );
        }
        // The status flip refreshed the receipts before these restores were
        // written; a rejected lot's Use As Is part is read from them.
        if (linkedReceipts.length > 0) {
          await sql`
            SELECT public.refresh_receipt_inspection_status(r.id)
            FROM unnest(${linkedReceipts.map((receipt) => receipt.id)}::text[]) AS r(id)
            ORDER BY r.id
          `.execute(trx);
        }
      }

      for (const row of freshPlan) {
        if (row.links.length === 0) continue;

        const activity = await trx
          .insertInto("trackedActivity")
          .values({
            type: "Disposition",
            sourceDocument: "Non-Conformance",
            sourceDocumentId: nonConformanceId,
            sourceDocumentReadableId: readableNc,
            attributes: {
              "Non-Conformance": nonConformanceId,
              Disposition: row.disposition ?? "",
              Employee: userId
            },
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        await trx
          .insertInto("trackedActivityInput")
          .values(
            row.links.map((link) => ({
              trackedActivityId: activity.id,
              trackedEntityId: link.trackedEntityId,
              quantity: link.quantity,
              companyId,
              createdBy: userId
            }))
          )
          .execute();

        if (row.disposition === "Use As Is" || row.disposition === "Rework") {
          const idsToFlip = row.links
            .filter((l) => {
              if (l.trackedEntityStatus === "Available") return false;
              if (hasNoStockLeft(l.trackedEntityId)) {
                keptWithoutStock.add(l.trackedEntityId);
                return false;
              }
              return true;
            })
            .map((l) => l.trackedEntityId);
          if (idsToFlip.length > 0) {
            // A WIP unit takes its accepted disposition even while another
            // issue is open on it: the open issue still gates production. A
            // unit in stock keeps its status while another issue holds it;
            // the last of those issues to close releases it, whatever its
            // link (`releaseAcceptedUnits` for a header-only one).
            const wipIds = idsToFlip.filter(
              (id) =>
                entityStock.jobOutputs.has(id) && !entityStock.stocked.has(id)
            );
            await trx
              .updateTable("trackedEntity")
              .set({ status: "Available" })
              .where("id", "in", idsToFlip)
              .where("companyId", "=", companyId)
              .where("status", "in", trackedEntityStatus.from("Available"))
              .where((eb) =>
                eb.not(
                  eb.exists(
                    eb
                      .selectFrom("unitQualityHold as hold")
                      .innerJoin("item", "item.companyId", "hold.companyId")
                      .select("hold.trackedEntityId")
                      .whereRef("item.id", "=", "trackedEntity.itemId")
                      .$if(wipIds.length > 0, (query) =>
                        query.where((eb) =>
                          eb.or([
                            eb("hold.status", "=", "Closed"),
                            eb("hold.trackedEntityId", "not in", wipIds)
                          ])
                        )
                      )
                      .where("item.itemTrackingType", "=", "Serial")
                      .whereRef("hold.trackedEntityId", "=", "trackedEntity.id")
                      .whereRef(
                        "hold.companyId",
                        "=",
                        "trackedEntity.companyId"
                      )
                  )
                )
              )
              .execute();
          }
          continue;
        }

        if (
          row.disposition === "Scrap" ||
          row.disposition === "Return to Supplier"
        ) {
          // Entities that left via a linked supplier-return shipment are
          // Consumed with a closed genealogy — they stay Consumed.
          const idsToFlip = row.links
            .filter(
              (l) =>
                l.trackedEntityStatus !== "Rejected" &&
                !(
                  returnedEntityIds.has(l.trackedEntityId) &&
                  l.trackedEntityStatus === "Consumed"
                )
            )
            .map((l) => l.trackedEntityId);
          if (idsToFlip.length > 0) {
            await trx
              .updateTable("trackedEntity")
              .set({ status: "Rejected" })
              .where("id", "in", idsToFlip)
              .where("companyId", "=", companyId)
              .where("status", "in", trackedEntityStatus.from("Rejected"))
              .execute();
          }
        }
      }

      // Reads the issue as Closed, so its own hold no longer counts.
      await releaseAcceptedUnits(trx, companyId, headerOnlyLinks);

      return { id: updated.id, closedNow: true };
    });

    const { closedNow, ...closed } = result;
    if (closedNow) {
      const notes = [warning];
      if (writtenOffShort.size > 0) {
        const n = writtenOffShort.size;
        notes.push(
          `${n} tracked ${n === 1 ? "unit" : "units"} set to Scrap or Return had less stock than linked: only what was there was written off.`
        );
      }
      if (keptWithoutStock.size > 0) {
        const n = keptWithoutStock.size;
        notes.push(
          `${n} tracked ${n === 1 ? "unit was" : "units were"} left as ${n === 1 ? "it was" : "they were"}: no stock left (written off, shipped or consumed).`
        );
      }
      warning = notes.filter(Boolean).join(" ") || undefined;
    } else {
      warning = undefined;
    }
    return { data: { ...closed, warning }, error: null };
  } catch (err) {
    logger.error("Failed to close the issue", {
      companyId,
      nonConformanceId,
      error: err
    });
    return engine.engineErrResult(err, "Failed to close NCR");
  }
}
export type { Result } from "@carbon/database/quality";

export async function dispositionInspection(
  db: Kysely<KyselyDatabase>,
  args: z.infer<typeof inspectionDispositionValidator> & {
    companyId: string;
    dispositionedBy: string;
  } & Pick<
      engine.InspectionDispositionInput,
      "requireOpen" | "requireSource" | "acceptedQuantity"
    >
) {
  return engine.dispositionInspection(db, args);
}

export async function reconcileInspectionSamplingPlans(
  db: Kysely<KyselyDatabase>,
  inspectionId: string,
  companyId: string
) {
  return engine.reconcileInspectionSamplingPlans(db, inspectionId, companyId);
}

export async function getRecentInspectionGauges(
  db: Kysely<KyselyDatabase>,
  args: Parameters<typeof engine.getRecentInspectionGauges>[1]
) {
  return engine.getRecentInspectionGauges(db, args);
}

// ─── Inspection plan save ────────────────────────────────────────────────────

/** Maps persisted balloon ids to inspectionFeature ids for legacy save payloads. */
async function mapBalloonIdsToFeatureIdsForDocument(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string,
  companyId: string,
  ids: string[]
) {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  const mapped = new Map<string, string>();
  for (const id of unique) {
    mapped.set(id, id);
  }

  const [balloons, features] = await Promise.all([
    client
      .from("balloon")
      .select("id, inspectionFeatureId")
      .eq("inspectionDocumentId", inspectionDocumentId)
      .eq("companyId", companyId),
    client
      .from("inspectionFeature")
      .select("id")
      .eq("inspectionDocumentId", inspectionDocumentId)
      .eq("companyId", companyId)
  ]);

  for (const balloon of balloons.data ?? []) {
    if (mapped.has(balloon.id)) {
      mapped.set(balloon.id, balloon.inspectionFeatureId);
    }
  }
  for (const row of features.data ?? []) {
    if (mapped.has(row.id)) {
      mapped.set(row.id, row.id);
    }
  }

  return mapped;
}

export type InspectionSaveFeaturesPayload = ReturnType<
  typeof inspectionSaveFeaturesPayloadValidator.parse
>;

export type InspectionSaveBalloonsGeometryPayload = ReturnType<
  typeof inspectionSaveBalloonsGeometryPayloadValidator.parse
>;

type LegacyAnchors = ReturnType<
  typeof inspectionSaveAnchorsPayloadValidator.parse
>;

type LegacyBalloons = ReturnType<
  typeof inspectionSaveBalloonsPayloadValidator.parse
>;

export function isTempInspectionId(id: string) {
  return id.startsWith("temp-");
}

/** Maps legacy anchors + metadata balloons save shape to features + geometry balloons. */
export function translateLegacyInspectionSavePayload(
  anchors: LegacyAnchors,
  balloons: LegacyBalloons
): {
  features: InspectionSaveFeaturesPayload;
  balloons: InspectionSaveBalloonsGeometryPayload;
} {
  const anchorByTempId = new Map(anchors.create.map((a) => [a.tempId, a]));

  const featuresCreate = balloons.create.map((b) => {
    const anchor = anchorByTempId.get(b.tempBalloonAnchorId);
    return {
      tempId: b.tempBalloonAnchorId,
      pageNumber: anchor?.pageNumber ?? 1,
      label: b.label,
      description: b.description ?? null,
      nominalValue: b.nominalValue ?? null,
      tolerancePlus: b.tolerancePlus ?? null,
      toleranceMinus: b.toleranceMinus ?? null,
      unit: b.unit ?? null
    };
  });

  for (const anchor of anchors.create) {
    if (featuresCreate.some((f) => f.tempId === anchor.tempId)) continue;
    featuresCreate.push({
      tempId: anchor.tempId,
      pageNumber: anchor.pageNumber,
      label: "0",
      description: null,
      nominalValue: null,
      tolerancePlus: null,
      toleranceMinus: null,
      unit: null
    });
  }

  const balloonsCreate = balloons.create.map((b) => {
    const anchor = anchorByTempId.get(b.tempBalloonAnchorId);
    return {
      tempInspectionFeatureId: b.tempBalloonAnchorId,
      tempBalloonAnchorId: b.tempBalloonAnchorId,
      pageNumber: anchor?.pageNumber ?? 1,
      regionX: anchor?.xCoordinate ?? 0,
      regionY: anchor?.yCoordinate ?? 0,
      regionWidth: anchor?.width ?? 0.1,
      regionHeight: anchor?.height ?? 0.1,
      xCoordinate: b.xCoordinate,
      yCoordinate: b.yCoordinate
    };
  });

  for (const anchor of anchors.create) {
    if (balloons.create.some((b) => b.tempBalloonAnchorId === anchor.tempId)) {
      continue;
    }
    balloonsCreate.push({
      tempInspectionFeatureId: anchor.tempId,
      tempBalloonAnchorId: anchor.tempId,
      pageNumber: anchor.pageNumber,
      regionX: anchor.xCoordinate,
      regionY: anchor.yCoordinate,
      regionWidth: anchor.width,
      regionHeight: anchor.height,
      xCoordinate: Math.min(
        1 - 0.04,
        Math.max(0, anchor.xCoordinate + anchor.width + 0.02)
      ),
      yCoordinate: Math.min(1 - 0.04, Math.max(0, anchor.yCoordinate))
    });
  }

  const featuresUpdate = balloons.update.map((b) => ({
    id: b.id,
    label: b.label,
    description: b.description ?? null,
    nominalValue: b.nominalValue ?? null,
    tolerancePlus: b.tolerancePlus ?? null,
    toleranceMinus: b.toleranceMinus ?? null,
    unit: b.unit ?? null
  }));

  const balloonsUpdate = [
    ...anchors.update.map((a) => ({
      id: a.id,
      pageNumber: a.pageNumber,
      regionX: a.xCoordinate,
      regionY: a.yCoordinate,
      regionWidth: a.width,
      regionHeight: a.height
    })),
    ...balloons.update.map((b) => ({
      id: b.id,
      xCoordinate: b.xCoordinate,
      yCoordinate: b.yCoordinate
    }))
  ];

  const mergedBalloonUpdates = new Map<
    string,
    (typeof balloonsUpdate)[number]
  >();
  for (const item of balloonsUpdate) {
    const existing = mergedBalloonUpdates.get(item.id);
    mergedBalloonUpdates.set(item.id, { ...existing, ...item });
  }

  return {
    features: {
      create: featuresCreate,
      update: featuresUpdate,
      delete: [...new Set([...balloons.delete, ...anchors.delete])]
    },
    balloons: {
      create: balloonsCreate,
      update: [...mergedBalloonUpdates.values()],
      delete: []
    }
  };
}

export function mergeInspectionFeaturesPayload(
  base: InspectionSaveFeaturesPayload,
  extra: InspectionSaveFeaturesPayload
): InspectionSaveFeaturesPayload {
  return {
    create: [...base.create, ...extra.create],
    update: [...base.update, ...extra.update],
    delete: [...new Set([...base.delete, ...extra.delete])]
  };
}

export function mergeInspectionBalloonsPayload(
  base: InspectionSaveBalloonsGeometryPayload,
  extra: InspectionSaveBalloonsGeometryPayload
): InspectionSaveBalloonsGeometryPayload {
  return {
    create: [...base.create, ...extra.create],
    update: [...base.update, ...extra.update],
    delete: [...new Set([...base.delete, ...extra.delete])]
  };
}

export async function resolveInspectionFeaturePayloadIds(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string,
  companyId: string,
  features: InspectionSaveFeaturesPayload
): Promise<InspectionSaveFeaturesPayload> {
  const ids = [
    ...features.update.map((row) => row.id),
    ...features.delete
  ].filter((rowId) => !isTempInspectionId(rowId));

  if (ids.length === 0) {
    return features;
  }

  const idMap = await mapBalloonIdsToFeatureIdsForDocument(
    client,
    inspectionDocumentId,
    companyId,
    ids
  );

  return {
    create: features.create,
    update: features.update.map((row) => ({
      ...row,
      id: idMap.get(row.id) ?? row.id
    })),
    delete: [
      ...new Set(features.delete.map((rowId) => idMap.get(rowId) ?? rowId))
    ]
  };
}

// ─── Balloon region vision analysis ──────────────────────────────────────────

/** Decoded image size limit for vision analyze (bytes). */
export const INSPECTION_BALLOON_ANALYZE_MAX_IMAGE_BYTES = 12 * 1024 * 1024;

const BALLOON_REGION_ANALYSIS_SYSTEM = `You assist with mechanical inspection ballooning on technical CAD drawings.

You receive one raster image: a crop of a single callout region from a sheet.

Return ONLY the JSON object matching the schema (field names and allowed enum values exactly).

type (required, exactly one of):
- linear — linear length/width/height dimension without ⌀ or R prefix.
- diameter — nominal is the value for a diameter callout (⌀ or equivalent).
- radius — nominal is the value for a radius callout (R or equivalent).
- angle — nominal is the numeric angle; set unit to degree or rad only when °, deg, or rad is visible in the crop; otherwise unit null.
- unknown — not clearly one of the above, or unreadable / ambiguous.

unit (nullable, exactly one of the allowed enum strings or null):
- Default is null. Set unit ONLY when this crop visibly shows a unit indicator (e.g. mm, cm, m, um, µm, in, ", IN, ft, °, DEG, RAD, or equivalent text/symbols next to the dimension).
- Do NOT infer unit from decimal places, title block, drawing "standard," locale, or anything outside visible pixels in this crop. A bare number with tolerances but no unit text/symbol → unit null.
- For type angle: use degree or rad only when that angle notation is visible; otherwise unit null.

nominal / tolerances:
- Prefer numbers from the print; use null (not zero) when not shown or unreadable.
- Bilateral ±T: tol_plus = +T, tol_minus = -T (e.g. ±0.02 → tol_plus 0.02, tol_minus -0.02).
- Unilateral stacked +0.005 / -0.000 (plus above, minus below nominal): tol_plus = 0.005, tol_minus = 0 (minus side is zero additional tolerance below nominal).
- Other asymmetric +a / −b (both non-zero): tol_plus = +a, tol_minus = -b using the signed values as printed relative to nominal.

Do not invent title-block or revision data outside the crop.
`;

const BALLOON_REGION_ANALYSIS_USER_MESSAGE =
  "Extract nominal, tol_plus, tol_minus, unit, and type per the system rules. For unit: use null unless a unit symbol or unit letters are literally visible in this crop; do not guess. Use only allowed enum literals for type and for unit when non-null.";

const BALLOON_REGION_ANALYSIS_SCHEMA_DESCRIPTION =
  "Drawing crop: nominal, tolerances, type enum; unit enum only when a unit symbol/text is visible in the crop, otherwise null";

/**
 * Runs vision extraction on a prepared PNG/JPEG/WebP buffer (caller validates size and auth).
 */
export async function runInspectionBalloonRegionVisionAnalysis(args: {
  imageBytes: Buffer;
  mediaType: string;
}): Promise<BalloonRegionAnalysis> {
  const { imageBytes, mediaType } = args;
  const { output: object } = await generateText({
    model: openai("gpt-4o"),
    output: Output.object({
      schema: balloonRegionAnalysisResultSchema,
      name: "balloon_region_analysis",
      description: BALLOON_REGION_ANALYSIS_SCHEMA_DESCRIPTION
    }),
    instructions: BALLOON_REGION_ANALYSIS_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: BALLOON_REGION_ANALYSIS_USER_MESSAGE },
          {
            type: "image",
            image: imageBytes,
            mediaType
          }
        ]
      }
    ],
    temperature: 0.1
  });
  return object;
}

export const issueLocked = "Cannot modify a closed issue. Reopen it first.";

/** The issue's integrations told, never failing the write that came first. */
export async function notifyIssue(
  ctx: ServiceContext,
  send: (
    integrations: Awaited<ReturnType<typeof getCachedCompanyIntegrations>>
  ) => Promise<unknown>,
  failure: string
) {
  try {
    await send(
      await getCachedCompanyIntegrations(ctx.asCaller.supabase, ctx.company.id)
    );
  } catch (error) {
    logger.error(failure, { error });
  }
}

/** The issue's action tasks, from its required actions and approvals. */
export function createIssueTasks(ctx: ServiceContext, issueId: string) {
  return invokeCreate(
    {
      db: ctx.asSystem.pg,
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId
    },
    { type: "nonConformanceTasks", id: issueId }
  );
}

export async function linkIssueTrackedEntities(
  ctx: ServiceContext,
  args: { nonConformanceId: string; trackedEntityIds: string[] }
): Promise<void> {
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const { nonConformanceId, trackedEntityIds } = args;
  if (trackedEntityIds.length === 0) return;
  const nowIso = datetime.timestamp();
  await withTransaction(ctx.asSystem.pg, async (trx) => {
    await lockIssueDispositions(trx, { nonConformanceId, companyId });
    await trx
      .insertInto("nonConformanceTrackedEntity")
      .values(
        trackedEntityIds.map((trackedEntityId) => ({
          nonConformanceId,
          trackedEntityId,
          companyId,
          createdBy: userId
        }))
      )
      .execute();

    const units = await trx
      .selectFrom("trackedEntity as te")
      .innerJoin(
        (eb) =>
          eb
            .selectFrom("itemLedger")
            .select([
              "trackedEntityId",
              sql<number>`SUM("quantity")`.as("onHand")
            ])
            .where("trackedEntityId", "in", trackedEntityIds)
            .where("companyId", "=", companyId)
            .groupBy("trackedEntityId")
            .as("b"),
        (join) => join.onRef("b.trackedEntityId", "=", "te.id")
      )
      .select([
        "te.id",
        "te.itemId",
        sql<number>`LEAST(b."onHand", te."quantity")`.as("quantity")
      ])
      .where("te.id", "in", trackedEntityIds)
      .where("te.companyId", "=", companyId)
      .where("te.itemId", "is not", null)
      .where(sql<boolean>`LEAST(b."onHand", te."quantity") > 0`)
      .orderBy("te.id")
      .execute()
      .then((rows) =>
        rows.filter((row) => round(Number(row.quantity)) > EPSILON)
      );
    if (units.length === 0) return;

    const itemIds = [...new Set(units.map((u) => u.itemId as string))];
    const existing = await trx
      .selectFrom("nonConformanceItem")
      .select(["id", "itemId"])
      .where("nonConformanceId", "=", nonConformanceId)
      .where("companyId", "=", companyId)
      .where("itemId", "in", itemIds)
      .orderBy("createdAt")
      .orderBy("id")
      .execute();
    const rowByItem = new Map<string, string>();
    for (const row of existing) {
      if (!rowByItem.has(row.itemId)) rowByItem.set(row.itemId, row.id);
    }
    const missing = itemIds.filter((itemId) => !rowByItem.has(itemId));
    if (missing.length > 0) {
      const inserted = await trx
        .insertInto("nonConformanceItem")
        .values(
          missing.map((itemId) => ({
            nonConformanceId,
            itemId,
            quantity: 0,
            companyId,
            createdBy: userId
          }))
        )
        .returning(["id", "itemId"])
        .execute();
      for (const row of inserted) rowByItem.set(row.itemId, row.id);
    }

    await trx
      .insertInto("nonConformanceItemTrackedEntity")
      .values(
        units.map((u) => ({
          nonConformanceItemId: rowByItem.get(u.itemId as string) as string,
          nonConformanceId,
          trackedEntityId: u.id,
          quantity: round(Number(u.quantity)),
          companyId,
          createdBy: userId
        }))
      )
      .execute();
    await sql`
      UPDATE "nonConformanceItem" r
      SET "quantity" = s.total, "updatedBy" = ${userId}, "updatedAt" = ${nowIso}
      FROM (
        SELECT "nonConformanceItemId" AS id, SUM("quantity") AS total
        FROM "nonConformanceItemTrackedEntity"
        WHERE "nonConformanceId" = ${nonConformanceId} AND "companyId" = ${companyId}
        GROUP BY "nonConformanceItemId"
      ) s
      WHERE r."id" = s.id AND r."companyId" = ${companyId}
        AND r."id" = ANY(${[...new Set(rowByItem.values())]}::text[])
    `.execute(trx);
  });
}

/**
 * Links the lot a job operation's make method produced to a new issue: the
 * issue-level tracked-entity links, then the item's disposition row (found
 * or created) under the issue lock every link writer shares. Failures are
 * logged, never returned: the issue already exists.
 */
export async function linkJobOperationLot(
  ctx: ServiceContext,
  {
    nonConformanceId,
    jobOperationId,
    trackedEntityIds
  }: {
    nonConformanceId: string;
    jobOperationId: string;
    trackedEntityIds?: string[];
  }
) {
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  try {
    await withTransaction(ctx.asSystem.pg, async (trx) => {
      const { status } = await lockIssueDispositions(trx, {
        nonConformanceId,
        companyId
      });
      if (isIssueLocked(status)) return;
      const method = await trx
        .selectFrom("jobOperation as op")
        .innerJoin("jobMakeMethod as method", (join) =>
          join
            .onRef("method.id", "=", "op.jobMakeMethodId")
            .onRef("method.companyId", "=", "op.companyId")
        )
        .select(["method.id", "method.itemId"])
        .where("op.id", "=", jobOperationId)
        .where("op.companyId", "=", companyId)
        .executeTakeFirst();
      if (!method?.itemId) return;

      const outputs = trx
        .selectFrom("trackedEntity")
        .select(["id", "quantity"])
        .where("companyId", "=", companyId)
        .where(sql<string>`attributes->>'Job Make Method'`, "=", method.id);
      const named = trackedEntityIds?.length
        ? await outputs.where("id", "in", trackedEntityIds).execute()
        : [];
      // A component or purchased lot can be named too. Only a named output
      // narrows the operation's disposition to specific units.
      const lotEntities = named.length > 0 ? named : await outputs.execute();
      if (lotEntities.length === 0) return;
      await linkMissingTrackedEntities(trx, {
        nonConformanceId,
        companyId,
        userId,
        trackedEntityIds: lotEntities.map((unit) => unit.id)
      });
      await linkEntitiesToIssueItemRow(trx, {
        nonConformanceId,
        companyId,
        userId,
        itemId: method.itemId,
        entities: lotEntities.map((e) => ({
          id: e.id,
          quantity: Number(e.quantity ?? 1)
        }))
      });
    });
  } catch (err) {
    logger.error("Issue creation step failed", { error: err });
  }
}

/** The header a line association names: its id and readable id. */
export const associationHeaders = {
  purchaseOrderLines: {
    table: "purchaseOrder",
    readable: "purchaseOrderId",
    noun: "purchase order line"
  },
  salesOrderLines: {
    table: "salesOrder",
    readable: "salesOrderId",
    noun: "sales order line"
  },
  shipmentLines: {
    table: "shipment",
    readable: "shipmentId",
    noun: "shipment line"
  },
  receiptLines: {
    table: "receipt",
    readable: "receiptId",
    noun: "receipt line"
  },
  salesReturnOrderLines: {
    table: "salesReturnOrder",
    readable: "salesReturnOrderId",
    noun: "sales return order line"
  },
  purchaseReturnOrderLines: {
    table: "purchaseReturnOrder",
    readable: "purchaseReturnOrderId",
    noun: "purchase return order line"
  }
} as const;

/** One insert per line association type: each table names its columns. */
export function insertLineAssociation(
  ctx: ServiceContext,
  type: keyof typeof associationHeaders,
  row: {
    nonConformanceId: string;
    companyId: string;
    createdBy: string;
    lineId: string;
    headerId: string;
    readableId: string | null;
  }
) {
  const client = ctx.asCaller.supabase;
  const { lineId, headerId, readableId, ...audit } = row;
  switch (type) {
    case "purchaseOrderLines":
      return client.from("nonConformancePurchaseOrderLine").insert({
        ...audit,
        purchaseOrderLineId: lineId,
        purchaseOrderId: headerId,
        purchaseOrderReadableId: readableId
      });
    case "salesOrderLines":
      return client.from("nonConformanceSalesOrderLine").insert({
        ...audit,
        salesOrderLineId: lineId,
        salesOrderId: headerId,
        salesOrderReadableId: readableId
      });
    case "shipmentLines":
      return client.from("nonConformanceShipmentLine").insert({
        ...audit,
        shipmentLineId: lineId,
        shipmentId: headerId,
        shipmentReadableId: readableId
      });
    case "receiptLines":
      return client.from("nonConformanceReceiptLine").insert({
        ...audit,
        receiptLineId: lineId,
        receiptId: headerId,
        receiptReadableId: readableId
      });
    case "salesReturnOrderLines":
      return client.from("nonConformanceSalesReturnOrderLine").insert({
        ...audit,
        salesReturnOrderLineId: lineId,
        salesReturnOrderId: headerId,
        salesReturnOrderReadableId: readableId ?? ""
      });
    case "purchaseReturnOrderLines":
      return client.from("nonConformancePurchaseReturnOrderLine").insert({
        ...audit,
        purchaseReturnOrderLineId: lineId,
        purchaseReturnOrderId: headerId,
        purchaseReturnOrderReadableId: readableId ?? "",
        quantity: 0
      });
  }
}

/** Attaches an operation, its job item and all of its output to the issue. */
export async function attachJobOperationToIssue(
  ctx: ServiceContext,
  {
    nonConformanceId,
    jobId,
    jobOperationId
  }: {
    nonConformanceId: string;
    jobId: string;
    jobOperationId: string;
  }
): Promise<ServiceError | null> {
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  // The Issues Edit gate includes the Create level for inserting the link.
  // The job, operation and tracked outputs share employee/company read access.
  const visible = await ctx.asCaller.supabase
    .from("jobOperation")
    .select("id, job!inner(id)")
    .eq("id", jobOperationId)
    .eq("companyId", companyId)
    .eq("job.id", jobId)
    .eq("job.companyId", companyId)
    .maybeSingle();
  if (visible.error) {
    return new InternalFailure({
      message: "Failed to load the job operation",
      cause: visible.error
    });
  }
  if (!visible.data)
    return new NotFoundRefusal({ message: "Job operation not found" });

  return withTransaction(ctx.asSystem.pg, async (trx) => {
    const { status } = await lockIssueDispositions(trx, {
      companyId,
      nonConformanceId
    });
    if (isIssueLocked(status)) return new RuleRefusal({ message: issueLocked });
    const operation = await trx
      .selectFrom("jobOperation as op")
      .innerJoin("job", (join) =>
        join
          .onRef("job.id", "=", "op.jobId")
          .onRef("job.companyId", "=", "op.companyId")
      )
      .select(["op.jobMakeMethodId", "job.jobId as readableId", "job.itemId"])
      .where("op.id", "=", jobOperationId)
      .where("op.jobId", "=", jobId)
      .where("op.companyId", "=", companyId)
      .forShare()
      .executeTakeFirst();
    if (!operation)
      return new NotFoundRefusal({ message: "Job operation not found" });

    const existing = await trx
      .selectFrom("nonConformanceJobOperation")
      .select("id")
      .where("nonConformanceId", "=", nonConformanceId)
      .where("jobOperationId", "=", jobOperationId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!existing) {
      await trx
        .insertInto("nonConformanceJobOperation")
        .values({
          nonConformanceId,
          jobOperationId,
          jobId,
          jobReadableId: operation.readableId,
          companyId,
          createdBy: userId
        })
        .execute();
    }
    if (operation.itemId) {
      await linkEntitiesToIssueItemRow(trx, {
        nonConformanceId,
        companyId,
        userId,
        itemId: operation.itemId,
        entities: []
      });
    }
    if (operation.jobMakeMethodId) {
      await linkMissingTrackedEntities(trx, {
        nonConformanceId,
        companyId,
        userId,
        jobMakeMethodId: operation.jobMakeMethodId
      });
    }
    return null;
  });
}

async function linkMissingTrackedEntities(
  db: Kysely<KyselyDatabase>,
  args: {
    nonConformanceId: string;
    companyId: string;
    userId: string;
  } & ({ trackedEntityIds: string[] } | { jobMakeMethodId: string })
) {
  const { nonConformanceId, companyId, userId } = args;
  if ("trackedEntityIds" in args && args.trackedEntityIds.length === 0) return;
  const candidates =
    "trackedEntityIds" in args
      ? sql`SELECT DISTINCT unnest(${args.trackedEntityIds}::text[]) AS id`
      : sql`SELECT id FROM "trackedEntity"
          WHERE "companyId" = ${companyId}
            AND attributes->>'Job Make Method' = ${args.jobMakeMethodId}`;
  await sql`
    INSERT INTO "nonConformanceTrackedEntity"
      ("nonConformanceId", "trackedEntityId", "companyId", "createdBy")
    SELECT ${nonConformanceId}, unit.id, ${companyId}, ${userId}
    FROM (${candidates}) unit
    WHERE NOT EXISTS (
      SELECT 1 FROM "nonConformanceTrackedEntity" link
      WHERE link."companyId" = ${companyId}
        AND link."nonConformanceId" = ${nonConformanceId}
        AND link."trackedEntityId" = unit.id
    )
    ORDER BY unit.id
  `.execute(db);
}

/**
 * Links an inspection to the issue with its whole lot, and seeds the item's
 * disposition row with it. The inspection link and the row writes share one
 * transaction under the issue lock, so a concurrent quantity edit either
 * lands before (and the row write overwrites it) or sees the inspection link
 * and is refused. `refusal` carries the words of a link the database refused.
 */
export async function linkInspectionToIssue(
  ctx: ServiceContext,
  {
    nonConformanceId,
    inspectionId
  }: { nonConformanceId: string; inspectionId: string }
): Promise<{ ok: true } | { ok: false; refusal?: string }> {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  const inspection = await client
    .from("inspection")
    .select(
      "id, itemId, lotSize, sourceDocument, sourceDocumentLineId, inspectionSample(trackedEntityId)"
    )
    .eq("id", inspectionId)
    // The link below is written through Kysely (no RLS), so scope here.
    .eq("companyId", companyId)
    .single();
  if (inspection.error) {
    logger.error("Failed to create association", { error: inspection.error });
    return { ok: false };
  }

  const sampledIds = (
    (inspection.data.inspectionSample ?? []) as {
      trackedEntityId: string | null;
    }[]
  )
    .map((s) => s.trackedEntityId)
    .filter((id): id is string => Boolean(id));
  // The rest of the lot too: un-sampled entities are still part of the lot
  // the MRB needs to disposition.
  let lotEntityIds: string[] = sampledIds;
  if (
    inspection.data.sourceDocument === "Receipt" &&
    inspection.data.sourceDocumentLineId
  ) {
    const receiptLineEntities = await client
      .from("trackedEntity")
      .select("id")
      .eq("attributes ->> Receipt Line", inspection.data.sourceDocumentLineId)
      .eq("companyId", companyId);
    // A failed read would link only the sampled part of the lot.
    if (receiptLineEntities.error) {
      logger.error("Failed to create association", {
        error: receiptLineEntities.error
      });
      return { ok: false };
    }
    lotEntityIds = [
      ...new Set([
        ...sampledIds,
        ...(receiptLineEntities.data ?? []).map((r) => r.id)
      ])
    ];
  }

  // Read before writing anything: a failed read would seed the row with
  // wrong quantities and still report success.
  const entityQuantities =
    lotEntityIds.length > 0
      ? await client
          .from("trackedEntity")
          .select("id, quantity")
          .in("id", lotEntityIds)
          .eq("companyId", companyId)
      : { data: [], error: null };
  if (entityQuantities.error) {
    logger.error("Failed to create association", {
      error: entityQuantities.error
    });
    return { ok: false };
  }

  const quantityById = new Map(
    (entityQuantities.data ?? []).map((e) => [e.id, Number(e.quantity ?? 1)])
  );
  const itemId = inspection.data.itemId ?? null;

  try {
    await ctx.asSystem.pg.transaction().execute(async (trx) => {
      const { status } = await lockIssueDispositions(trx, {
        nonConformanceId,
        companyId
      });
      if (isIssueLocked(status)) throw new Error(issueLocked);

      await trx
        .insertInto("nonConformanceInspection")
        .values({
          nonConformanceId,
          inspectionId: inspection.data.id,
          companyId,
          createdBy: userId
        })
        .execute();

      await linkMissingTrackedEntities(trx, {
        nonConformanceId,
        companyId,
        userId,
        trackedEntityIds: lotEntityIds
      });

      if (itemId) {
        await linkEntitiesToIssueItemRow(trx, {
          nonConformanceId,
          companyId,
          userId,
          itemId,
          entities: lotEntityIds.map((id) => ({
            id,
            quantity: quantityById.get(id) ?? 1
          })),
          fallbackQuantity: Number(inspection.data.lotSize ?? 0)
        });
      }
    });
  } catch (err) {
    // A RAISE in our SQL: its message is the trigger's own words.
    if (DatabaseError.is(err) && err.kind === "raised") {
      return { ok: false, refusal: err.message };
    }
    logger.error("Failed to create association", { error: err });
    return { ok: false };
  }
  return { ok: true };
}

/** A document-driven lot's failed features, measured values against spec. */
export async function failedFeatureLines(
  ctx: ServiceContext,
  inspectionId: string
) {
  const [lotFeatures, lotMeasurements] = await Promise.all([
    getInspectionSamplingPlans(
      ctx.asSystem.supabase,
      inspectionId,
      ctx.company.id
    ),
    getInspectionMeasurements(
      ctx.asSystem.supabase,
      inspectionId,
      ctx.company.id
    )
  ]);
  const lines: string[] = [];
  for (const lotFeature of lotFeatures.data ?? []) {
    const feature = lotFeature.inspectionFeature;
    if (!feature) continue;
    const measurements = (lotMeasurements.data ?? []).filter(
      (m) => m.inspectionFeatureId === feature.id
    );
    const recorded = measurements.filter((m) => m.status !== "Pending").length;
    const failed = measurements.filter((m) => m.status === "Failed");
    if (failed.length === 0) continue;
    const failedValues = failed
      .map((m) => (m.value == null ? "F" : String(m.value)))
      .join(", ");
    const spec = [
      feature.nominalValue,
      feature.tolerancePlus != null || feature.toleranceMinus != null
        ? `+${feature.tolerancePlus ?? "0"}/−${feature.toleranceMinus ?? "0"}`
        : null,
      feature.unit
    ]
      .filter(Boolean)
      .join(" ");
    lines.push(
      spec
        ? `- ${feature.label}: nominal ${spec} — failed values: ${failedValues} (${failed.length}/${recorded} failed, n=${lotFeature.sampleSize}, Ac=${lotFeature.acceptanceNumber})`
        : `- ${feature.label}: ${failed.length}/${recorded} failed (n=${lotFeature.sampleSize}, Ac=${lotFeature.acceptanceNumber})`
    );
  }
  return lines;
}

/** The message of an RPC error, which may not be an `Error`. */
export function rpcErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return fallback;
}

/**
 * Draft or Archived → Active. With an approval rule, each document opens a
 * request and waits in Draft (an Archived one moves to Draft) until it is
 * approved; without one it goes Active at once.
 */
export async function activateQualityDocuments(
  ctx: ServiceContext,
  ids: string[],
  documents: { id: string; status: string | null }[]
) {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const audit = { updatedBy: userId, updatedAt: datetime.timestamp() };

  const transitioning = documents.filter(
    (doc) => doc.status === "Draft" || doc.status === "Archived"
  );
  const opened =
    transitioning.length > 0
      ? await openApprovalRequests(ctx.asSystem.supabase, {
          documentType: "qualityDocument",
          documentIds: transitioning.map((doc) => doc.id),
          companyId,
          userId
        })
      : ({ status: "not-required" } as const);
  if (opened.status === "failed") {
    return new InternalFailure({ message: "Failed to submit for approval" });
  }

  const awaitingApproval = new Set(
    opened.status === "opened" ? transitioning.map((doc) => doc.id) : []
  );
  if (opened.status === "opened" && opened.requested.length > 0) {
    if (opened.approverIds.length > 0) {
      for (const documentId of opened.requested) {
        await trigger("notify", {
          event: NotificationEvent.ApprovalRequested,
          companyId,
          documentId,
          documentType: "qualityDocument",
          recipient: { type: "users", userIds: opened.approverIds },
          from: userId
        }).catch((e) =>
          logger.error("Failed to trigger approval notification", {
            companyId,
            documentId,
            error: e
          })
        );
      }
    }

    const archivedToDraft = transitioning
      .filter(
        (doc) => doc.status === "Archived" && opened.requested.includes(doc.id)
      )
      .map((doc) => doc.id);
    if (archivedToDraft.length > 0) {
      await client
        .from("qualityDocument")
        .update({ status: "Draft", ...audit })
        .in("id", archivedToDraft)
        .eq("companyId", companyId)
        .in("status", qualityDocumentStatus.from("Draft", ["Archived"]));
    }
  }

  const activate = ids.filter((id) => !awaitingApproval.has(id));
  if (activate.length > 0) {
    const update = await client
      .from("qualityDocument")
      .update({ status: "Active", ...audit })
      .in("id", activate)
      .eq("companyId", companyId)
      .in("status", qualityDocumentStatus.from("Active"));
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update the document",
        cause: update.error
      });
    }
  }
  return { ids, awaitingApproval: [...awaitingApproval] };
}

/** Fills `<%= company.name %>` in every text of a template document. */
export function interpolateTemplate(
  content: unknown,
  data: { company: { name: string } }
): unknown {
  if (typeof content === "string") return template(content)(data);
  if (Array.isArray(content)) {
    return content.map((item) => interpolateTemplate(item, data));
  }
  if (content && typeof content === "object") {
    return Object.fromEntries(
      Object.entries(content).map(([key, value]) => [
        key,
        key === "text" && typeof value === "string"
          ? template(value)(data)
          : interpolateTemplate(value, data)
      ])
    );
  }
  return content;
}

/** Tell a risk's assignee it is theirs. A failure never fails the save. */
export async function notifyRiskAssignee(
  ctx: ServiceContext,
  riskId: string,
  assignee: string
) {
  try {
    await trigger("notify", {
      companyId: ctx.company.id,
      documentId: riskId,
      event: NotificationEvent.RiskAssignment,
      recipient: { type: "user", userId: assignee },
      from: ctx.auditUserId
    });
  } catch (err) {
    logger.error("Failed to notify assignee", { error: err });
  }
}

// --- Supplier corrective action (SCAR) share link -----------------------------------

/**
 * The context for a SCAR share link: a system actor in the link's company,
 * acting for whoever linked the supplier to the issue. Null when the link is
 * not a SCAR link, or names an issue of another company.
 */
export async function scarLinkContext(
  externalLinkId: string
): Promise<ServiceContext | null> {
  const serviceRole = getCarbonServiceRole();
  const link = await getExternalLink(serviceRole, externalLinkId);
  if (
    !link.data?.documentId ||
    link.data.documentType !== "Non-Conformance Supplier"
  ) {
    return null;
  }
  const [issueSupplier, company] = await Promise.all([
    getIssueFromExternalLink(serviceRole, link.data.documentId),
    serviceRole
      .from("company")
      .select("companyGroupId")
      .eq("id", link.data.companyId)
      .single()
  ]);
  if (
    !issueSupplier.data ||
    issueSupplier.data.companyId !== link.data.companyId ||
    !company.data?.companyGroupId
  ) {
    return null;
  }
  return systemContext({
    companyId: link.data.companyId,
    companyGroupId: company.data.companyGroupId,
    onBehalfOf: issueSupplier.data.createdBy
  });
}

/**
 * The supplier's action task a SCAR link may change: the link's issue must
 * still be open, and the task one of the supplier's on it.
 */
export async function scarTask(
  ctx: ServiceContext,
  { externalLinkId, taskId }: { externalLinkId: string; taskId: string }
) {
  const serviceRole = ctx.asSystem.supabase;
  const link = await getExternalLink(serviceRole, externalLinkId);
  if (
    !link.data?.documentId ||
    link.data.companyId !== ctx.company.id ||
    link.data.documentType !== "Non-Conformance Supplier"
  ) {
    return new NotFoundRefusal({ message: "Could not find id" });
  }
  const issue = await getIssueFromExternalLink(
    serviceRole,
    link.data.documentId
  );
  if (!issue.data || issue.data.companyId !== ctx.company.id) {
    return new NotFoundRefusal({ message: "Could not find the issue" });
  }
  if (issue.data.nonConformance?.status === "Closed") {
    return new RuleRefusal({
      message: "Issue has been closed already. Unable to make changes"
    });
  }
  const tasks = await getIssueActionTasks(
    serviceRole,
    issue.data.nonConformanceId,
    ctx.company.id,
    issue.data.supplierId
  );
  if (!tasks.data?.some((task) => task.id === taskId)) {
    return new NotFoundRefusal({ message: "Invalid task id" });
  }
  return taskId;
}
/**
 * The GL/cost posting path for inspection-reject and NCR-disposition inventory
 * write-offs. The caller (inspection reject route / closeIssue) owns the
 * physical/status side — tracked-entity flips, nonConformance.status — and hands
 * this function a batch of explicit SIGNED movements. In ONE transaction each
 * movement books through the shared core: item ledger + cost layers + a
 * balanced journal (Provisional before the accounting cutover, Posted after it)
 * against the company's scrapAccount (offset), one shared journal per call. Scrap / Return post a
 * Negative Adjmt. (Dr Scrap / Cr Inventory + relieve layers); a kept lot's
 * restore posts a Positive Adjmt. (Dr Inventory / Cr Scrap + create a layer).
 */
export const postNonConformanceInput = z.object({
  // Drives both the itemLedger/costLedger documentType and the journal
  // sourceType — 'Non-Conformance' for a disposition close, 'Inbound Inspection'
  // for an inspection reject.
  documentType: z.enum(["Non-Conformance", "Inbound Inspection"]),
  documentId: z.string(),
  description: z.string().optional().nullable(),
  postingDate: z.string().optional().nullable(),
  movements: z
    .array(
      z.object({
        itemId: z.string(),
        locationId: z.string().optional().nullable(),
        storageUnitId: z.string().optional().nullable(),
        projectId: z.string().optional().nullable(),
        trackedEntityId: z.string().optional().nullable(),
        // SIGNED: < 0 removes value (scrap/return), > 0 restores value (kept).
        quantity: z.number(),
        comment: z.string().optional().nullable(),
        // The NCR disposition row a restore is for (Use As Is / Rework).
        documentLineId: z.string().optional().nullable()
      })
    )
    .min(1)
});

export const postNonconformancePermission = {
  "quality.issues": "Edit"
} satisfies PermissionRule<z.output<typeof postNonConformanceInput>>;

export async function postNonconformance(
  ctx: ServiceContext,
  raw: z.input<typeof postNonConformanceInput>
) {
  const {
    documentType,
    documentId,
    description,
    postingDate: providedPostingDate,
    movements
  } = postNonConformanceInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const postingDate =
    providedPostingDate ||
    datetime.today(await getCompanyTimeZone(db, companyId)).toString();

  // Only movements that actually move stock post anything.
  const effectiveMovements = movements.filter((m) => m.quantity !== 0);
  if (effectiveMovements.length === 0) {
    return { journalId: null };
  }

  // The permission check proves the caller may act in companyId, not that
  // the document or the movements' location / tracked entity belong to it —
  // all three land on this company's ledger rows.
  await assertCompanyRecords(
    db,
    documentType === "Inbound Inspection" ? "inspection" : "nonConformance",
    [documentId],
    companyId,
    documentType === "Inbound Inspection" ? "Inspection" : "Non-conformance"
  );
  await assertCompanyRecords(
    db,
    "location",
    effectiveMovements.map((m) => m.locationId),
    companyId,
    "Location"
  );
  await assertCompanyRecords(
    db,
    "trackedEntity",
    effectiveMovements.map((m) => m.trackedEntityId),
    companyId,
    "Tracked entity"
  );

  const itemIds = [...new Set(effectiveMovements.map((m) => m.itemId))];

  // A movement of a tracked entity books in the entity's stock stripe
  // (Projects Phase 2a); an untracked movement names no stripe and books
  // common stock.
  const entityStripes = await loadTrackedEntityStripes(
    db,
    companyId,
    effectiveMovements
      .map((m) => m.trackedEntityId)
      .filter((id): id is string => Boolean(id))
  );

  const [itemsResult, itemCostsResult] = await inOrder([
    () =>
      many(
        db,
        "item",
        { id: itemIds, companyId },
        { columns: ["id", "itemTrackingType", "replenishmentSystem"] }
      ),
    () =>
      many(
        db,
        "itemCost",
        { itemId: itemIds, companyId },
        {
          columns: [
            "itemId",
            "costingMethod",
            "unitCost",
            "standardCost",
            "itemPostingGroupId"
          ]
        }
      )
  ]);

  if (itemsResult.error) throw new Error("Failed to fetch items");
  if (itemCostsResult.error) throw new Error("Failed to fetch item costs");

  // The generated types are deep enough that a multi-row .select() infers as
  // {} here; type the projected rows explicitly (the reference sidesteps this
  // via .single()).
  type NcItemRow = {
    id: string;
    itemTrackingType: string | null;
    replenishmentSystem:
      | Database["public"]["Enums"]["itemReplenishmentSystem"]
      | null;
  };
  type NcItemCostRow = {
    itemId: string;
    costingMethod: Database["public"]["Enums"]["itemCostingMethod"];
    unitCost: number | null;
    standardCost: number | null;
    itemPostingGroupId: string | null;
  };
  const itemById = new Map<string, NcItemRow>(
    ((itemsResult.data ?? []) as NcItemRow[]).map((row) => [row.id, row])
  );
  const costByItem = new Map<string, NcItemCostRow>(
    ((itemCostsResult.data ?? []) as NcItemCostRow[]).map((row) => [
      row.itemId,
      row
    ])
  );

  // Every movement that carries value posts a journal: Provisional before the
  // company's accounting cutover, Posted after it. Read here to decide
  // whether to resolve a period, and again inside the transaction. Journal
  // lines get the group's Item / ItemPostingGroup / Location tags
  // (post-adjustment precedent).
  const { postingStatus, accountDefaults, dimensions } =
    await readPostingContext(db, companyId, [
      "Item",
      "ItemPostingGroup",
      "Location"
    ]);
  const dimensionMap: Record<string, string> = {};
  for (const dim of dimensions) dimensionMap[dim.entityType] = dim.id;

  const accountingPeriodId =
    postingStatus === "Posted"
      ? await getCurrentAccountingPeriod(companyId, db, postingDate)
      : null;

  const journalDescription =
    description?.trim() ||
    (documentType === "Inbound Inspection"
      ? "Inbound Inspection write-off"
      : "Non-Conformance disposition");

  let journalId: string | null = null;

  await withTransaction(db, async (trx) => {
    // Idempotent per (documentType, documentId): a reject posts one write-off
    // per inspection, a disposition close posts once per NCR (reopen is blocked
    // after posting). A retry after a partial route failure — e.g. the caller's
    // status/NCR step failed after this already committed — must not double-post.
    const alreadyPosted = await trx
      .selectFrom("itemLedger")
      .select("id")
      .where("companyId", "=", companyId)
      .where("documentType", "=", documentType)
      .where("documentId", "=", documentId)
      .limit(1)
      .executeTakeFirst();
    if (alreadyPosted) return;

    await assertPostingStatusUnchanged(trx, companyId, postingStatus);

    // One shared journal per call (per reject / per disposition close), a line
    // pair per movement — created lazily so an all-zero-value run posts none.
    // Cost of quality: offset to scrapAccount, or to the variance account
    // when it is empty.
    const scrapAccountId = resolveDefaultAccount(
      accountDefaults,
      "scrapAccount",
      postingStatus
    ).accountId;
    const accounting = {
      postingStatus,
      accountingPeriodId,
      accountDefaults: {
        rawMaterialsAccount: accountDefaults.rawMaterialsAccount,
        finishedGoodsAccount: accountDefaults.finishedGoodsAccount,
        inventoryAdjustmentVarianceAccount:
          accountDefaults.inventoryAdjustmentVarianceAccount
      },
      offsetAccount: scrapAccountId,
      offsetDescription: "Scrap / Cost of Quality",
      sourceType: documentType,
      description: journalDescription,
      userId,
      dimensions: dimensionMap,
      getJournalId: async () => {
        if (!journalId) {
          journalId = await createAdjustmentJournal(trx, {
            companyId,
            accountingPeriodId,
            status: postingStatus,
            description: journalDescription,
            postingDate,
            userId,
            sourceType: documentType
          });
        }
        return journalId;
      }
    };

    for (const movement of effectiveMovements) {
      const itemRow = itemById.get(movement.itemId);
      if (!itemRow)
        throw new NotFoundRefusal({
          message: `Item ${movement.itemId} not found`
        });
      const costRow = costByItem.get(movement.itemId);
      // Missing itemCost (rare) — post the ledger movement at zero value so a
      // disposition is never blocked; no journal results from a zero cost.
      const itemCost: AdjustmentItemCost = costRow
        ? {
            costingMethod: costRow.costingMethod,
            unitCost: costRow.unitCost,
            standardCost: costRow.standardCost
          }
        : { costingMethod: "Average", unitCost: 0, standardCost: 0 };

      await bookAdjustment(trx, {
        ledger: {
          postingDate,
          itemId: movement.itemId,
          quantity: movement.quantity,
          locationId: movement.locationId ?? null,
          storageUnitId: movement.storageUnitId ?? null,
          trackedEntityId: movement.trackedEntityId ?? null,
          projectId: movement.trackedEntityId
            ? (entityStripes.get(movement.trackedEntityId) ?? null)
            : (movement.projectId ?? null),
          entryType:
            movement.quantity < 0 ? "Negative Adjmt." : "Positive Adjmt.",
          documentType,
          documentId,
          documentLineId: movement.documentLineId ?? null,
          comment: movement.comment ?? null,
          companyId,
          createdBy: userId
        },
        item: {
          itemTrackingType: itemRow.itemTrackingType,
          replenishmentSystem: itemRow.replenishmentSystem,
          itemPostingGroupId: costRow?.itemPostingGroupId ?? null
        },
        itemCost,
        accounting
      });
    }
  });

  return { journalId: journalId as string | null };
}

export async function inspectionReceiptLine(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  inspectionId: string
): Promise<{
  locationId: string | null;
  storageUnitId: string | null;
  unitLocationId: string | null;
}> {
  const row = await db
    .selectFrom("inspection as i")
    .innerJoin("receiptLine as rl", (join) =>
      join
        .onRef("rl.id", "=", "i.sourceDocumentLineId")
        .onRef("rl.companyId", "=", "i.companyId")
    )
    .leftJoin("storageUnit as su", (join) =>
      join
        .on(
          sql`su."id"`,
          "=",
          sql`COALESCE(i."storageUnitId", rl."storageUnitId")`
        )
        .onRef("su.companyId", "=", "i.companyId")
    )
    .select([
      "rl.locationId",
      "rl.storageUnitId",
      "su.locationId as unitLocationId"
    ])
    .where("i.id", "=", inspectionId)
    .where("i.companyId", "=", companyId)
    .where("i.sourceDocument", "=", "Receipt")
    .executeTakeFirst();
  return {
    locationId: row?.locationId ?? null,
    storageUnitId: row?.storageUnitId ?? null,
    unitLocationId: row?.unitLocationId ?? null
  };
}

/**
 * Why an inspection lot's NCR cannot open now (no issue type or no location),
 * or null. Mirrors `openInspectionNcr`'s refusals, to check before a lot closes.
 */
export async function inspectionNcrPrerequisite(
  ctx: ServiceContext,
  args: { id: string; nonConformanceTypeId: string | null | undefined }
): Promise<string | null> {
  const client = ctx.asCaller.supabase;
  const [lotLocationId, userDefaults, issueTypes] = await Promise.all([
    inspectionReceiptLine(ctx.asSystem.pg, ctx.company.id, args.id).then(
      (line) => line.locationId
    ),
    getUserDefaults(client, ctx.auditUserId, ctx.company.id),
    getIssueTypesList(client, ctx.company.id)
  ]);
  // The same choice openInspectionNcr makes.
  const issueType =
    issueTypes.data?.find((type) => type.id === args.nonConformanceTypeId) ??
    receiptLotIssueType(issueTypes.data);
  if (!issueType) {
    return "Configure an issue type first. The rejected part of the lot needs an NCR.";
  }
  if (!lotLocationId && !userDefaults.data?.locationId) {
    return "Set your default location. The rejected part of the lot needs an NCR.";
  }
  return null;
}

class LotHasNcrError extends Error {
  constructor() {
    super("This lot already has its NCR.");
  }
}

export async function getInspectionNcrLink(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  inspectionId: string
) {
  return db
    .selectFrom("nonConformanceInspection")
    .select("nonConformanceId")
    .where("inspectionId", "=", inspectionId)
    .where("companyId", "=", companyId)
    .orderBy("createdAt")
    .orderBy("id")
    .executeTakeFirst();
}
/**
 * Opens the NCR of a rejected or partly rejected receipt (or first article) inspection lot, with a
 * Scrap row for `quantity` and `trackedEntityIds` (null: the whole lot). A
 * failure after the issue was inserted deletes it again.
 */
export async function openInspectionNcr(
  ctx: ServiceContext,
  args: {
    id: string;
    nonConformanceTypeId?: string | null;
    reason?: string | null;
    /** The issue title's first words, e.g. "Rejected lot". */
    title: string;
    /** What happened to the lot, for error messages, e.g. "Lot rejected". */
    outcome: string;
    quantity: number | null;
    trackedEntityIds: string[] | null;
  }
): Promise<{ issueId: string } | ServiceError> {
  const { id, nonConformanceTypeId, reason } = args;
  const client = ctx.asCaller.supabase;
  const serviceRole = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  const [inspection, lotLocationId, userDefaults, issueTypes] =
    await Promise.all([
      getInspection(client, id),
      inspectionReceiptLine(ctx.asSystem.pg, companyId, id).then(
        (line) => line.locationId
      ),
      getUserDefaults(client, userId, companyId),
      getIssueTypesList(client, companyId)
    ]);
  if (inspection.error || !inspection.data) {
    return new InternalFailure({
      message: `${args.outcome}, but failed to load it for NCR`,
      cause: inspection.error
    });
  }
  // The inspection view embeds joins its generated type does not carry.
  const insp = inspection.data as any;
  const quantity = args.quantity ?? Number(insp.lotSize ?? 0);

  const issueType =
    issueTypes.data?.find((t) => t.id === nonConformanceTypeId) ??
    receiptLotIssueType(issueTypes.data);
  const locationId = lotLocationId ?? userDefaults.data?.locationId ?? null;
  if (!issueType || !locationId) {
    return new RuleRefusal({
      message: `${args.outcome}. Configure at least one Issue Type and a default user location to auto-create an NCR.`
    });
  }

  // A manual lot has no supplier or receipt line: it inspects stock on hand.
  const isManual = insp.sourceDocument === "Manual";
  const supplierName = insp.supplier?.name ?? "supplier";
  const sourceReadableId = insp.sourceDocumentReadableId ?? "";
  const itemReadableId =
    insp.item?.readableId ?? insp.itemReadableId ?? insp.itemId;
  const inspectionReadableId = insp.inspectionId ?? "";
  const issueTitle = [
    args.title,
    inspectionReadableId,
    itemReadableId && `— ${itemReadableId}`,
    sourceReadableId && `on ${sourceReadableId}`
  ]
    .filter(Boolean)
    .join(" ");

  const [failedFeatures, timeZone] = await Promise.all([
    failedFeatureLines(ctx, id),
    getLocationTimeZone(client, locationId, companyId)
  ]);
  const failedFeaturesBlock =
    failedFeatures.length > 0
      ? `\n\nFailed features:\n${failedFeatures.join("\n")}`
      : "";

  const created = await insertIssue(serviceRole, {
    name: issueTitle,
    description:
      insp.sourceDocument === "First Article"
        ? `Auto-created from first article inspection ${inspectionReadableId} on ${sourceReadableId}.${reason ? `\n\nReason: ${reason}` : ""}${failedFeaturesBlock}`
        : `Auto-created from ${isManual ? "inspection" : "inbound inspection"} ${inspectionReadableId}. Lot size ${insp.lotSize}, sample ${insp.sampleSize}, Ac ${insp.acceptanceNumber} / Re ${insp.rejectionNumber}.${isManual ? "" : ` Supplier: ${supplierName}.`}${reason ? `\n\nReason: ${reason}` : ""}${failedFeaturesBlock}`,
    priority: "Medium",
    source: "Internal",
    locationId,
    nonConformanceTypeId: issueType.id,
    openDate: datetime.today(timeZone).toString(),
    quantity,
    items: insp.itemId ? [insp.itemId] : [],
    // The lot's supplier, stamped from the PO at receipt: it drives the
    // SCAR report, the action-task supplier picker and the explorer.
    supplierId: insp.supplierId ?? undefined,
    companyId,
    createdBy: userId
  });
  if (created.error || !created.data) {
    return new InternalFailure({
      message: `${args.outcome}, but failed to create NCR`,
      cause: created.error
    });
  }
  const { id: issueId, nonConformanceId } = created.data;
  const removeOpenedIssue = async () => {
    try {
      await ctx.asSystem.pg.transaction().execute(async (trx) => {
        await setInspectionRelease(trx);
        await trx
          .deleteFrom("nonConformance")
          .where("id", "=", issueId)
          .where("companyId", "=", companyId)
          .execute();
      });
    } catch (error) {
      logger.error("Failed to delete an inspection NCR that did not open", {
        companyId,
        issueId,
        error
      });
    }
  };
  const abandon = async (message: string, cause: unknown) => {
    await removeOpenedIssue();
    return new InternalFailure({ message: message, cause: cause });
  };

  // Every tracked entity in the lot: the sampled ones plus the un-sampled
  // ones, which the cascade also Rejected. A failed read would link only
  // part of the lot, so the issue is rolled back and the reject can retry.
  const sampledIds = (
    (insp.inspectionSample ?? []) as {
      trackedEntityId: string | null;
    }[]
  )
    .map((s) => s.trackedEntityId)
    .filter((id): id is string => Boolean(id));
  let lotEntityIds = args.trackedEntityIds;
  if (!lotEntityIds) {
    // A receipt lot's entities hang off its receipt line; a manual lot lists
    // its own. A First Article lot's line id is a make method: it has none.
    const receiptLineEntities = isManual
      ? await serviceRole
          .from("inspectionTrackedEntity")
          .select("id:trackedEntityId")
          .eq("inspectionId", id)
          .eq("companyId", companyId)
      : insp.sourceDocument === "Receipt"
        ? await serviceRole
            .from("trackedEntity")
            .select("id")
            .eq("attributes ->> Receipt Line", insp.sourceDocumentLineId ?? "")
            .eq("companyId", companyId)
        : { data: [] as { id: string }[], error: null };
    if (receiptLineEntities.error) {
      return abandon(
        `${args.outcome}, but failed to read the lot for the NCR`,
        receiptLineEntities.error
      );
    }
    lotEntityIds = [
      ...new Set([
        ...sampledIds,
        ...(receiptLineEntities.data ?? []).map((r) => r.id)
      ])
    ];
  }
  const entityQuantities =
    lotEntityIds.length > 0
      ? await serviceRole
          .from("trackedEntity")
          .select("id, quantity")
          .in("id", lotEntityIds)
          .eq("companyId", companyId)
      : { data: [], error: null };
  if (entityQuantities.error) {
    return abandon(
      `${args.outcome}, but failed to read the lot for the NCR`,
      entityQuantities.error
    );
  }

  // insertIssue inserted the item's disposition row at quantity 0 and
  // Pending. Now it takes the lot quantity and Scrap (the most conservative
  // start; the MRB can downgrade or split later), the inspection link, and
  // a link per entity — under the issue lock every disposition writer
  // shares, so a quantity edit cannot land between them.
  try {
    await ctx.asSystem.pg.transaction().execute(async (trx) => {
      await trx
        .selectFrom("inspection")
        .select("id")
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      const existing = await getInspectionNcrLink(trx, companyId, id);
      if (existing) throw new LotHasNcrError();
      await lockIssueDispositions(trx, {
        nonConformanceId: issueId,
        companyId
      });

      let scrapRowId: string | null = null;
      if (insp.itemId) {
        const scrapRow = await trx
          .updateTable("nonConformanceItem")
          .set({
            quantity,
            disposition: "Scrap",
            updatedBy: userId,
            updatedAt: datetime.timestamp()
          })
          .where("nonConformanceId", "=", issueId)
          .where("itemId", "=", insp.itemId)
          .where("companyId", "=", companyId)
          .returning(["id"])
          .executeTakeFirst();
        // insertIssue only logs a failed item insert. With no row the NCR
        // would have no disposition to decide and close with nothing to post.
        if (!scrapRow) {
          throw new Error("The NCR's item row was not created");
        }
        scrapRowId = scrapRow.id;
      }

      await trx
        .insertInto("nonConformanceInspection")
        .values({
          nonConformanceId: issueId,
          inspectionId: insp.id,
          companyId,
          createdBy: userId
        })
        .execute();

      const entityRows = entityQuantities.data ?? [];
      if (scrapRowId && entityRows.length > 0) {
        await trx
          .insertInto("nonConformanceItemTrackedEntity")
          .values(
            entityRows.map((e) => ({
              nonConformanceItemId: scrapRowId!,
              nonConformanceId: issueId,
              trackedEntityId: e.id,
              quantity: Number(e.quantity ?? 1),
              companyId,
              createdBy: userId
            }))
          )
          .execute();
      }

      // In the NCR's transaction, so a failed link deletes it and a retry opens it whole.
      if (
        insp.sourceDocument === "Receipt" &&
        insp.sourceDocumentLineId &&
        insp.sourceDocumentId
      ) {
        await trx
          .insertInto("nonConformanceReceiptLine")
          .values({
            nonConformanceId: issueId,
            receiptLineId: insp.sourceDocumentLineId,
            receiptId: insp.sourceDocumentId,
            receiptReadableId: insp.sourceDocumentReadableId ?? null,
            companyId,
            createdBy: userId
          })
          .execute();
      }
      if (lotEntityIds && lotEntityIds.length > 0) {
        await trx
          .insertInto("nonConformanceTrackedEntity")
          .values(
            lotEntityIds.map((trackedEntityId) => ({
              nonConformanceId: issueId,
              trackedEntityId,
              companyId,
              createdBy: userId
            }))
          )
          .execute();
      }
    });
  } catch (err) {
    if (err instanceof LotHasNcrError) {
      await removeOpenedIssue();
      return new ConflictRefusal({ message: err.message });
    }
    return abandon(
      `${args.outcome}, but failed to link the NCR to the lot`,
      err
    );
  }

  const tasks = await createIssueTasks(ctx, issueId);
  if (tasks.error) {
    return abandon(
      `${args.outcome}, but failed to create NCR tasks`,
      tasks.error
    );
  }

  await notifyIssue(
    ctx,
    (integrations) =>
      notifyIssueCreated({ client, serviceRole }, integrations, {
        companyId,
        userId,
        carbonUrl: `${ERP_URL}${path.to.issue(issueId)}`,
        issue: {
          id: issueId,
          nonConformanceId,
          title: issueTitle,
          description: `Auto-created from ${isManual ? "inspection" : "inbound inspection"} ${inspectionReadableId || id}`,
          severity: "Medium"
        }
      }),
    "Failed to send NCR notifications"
  );

  return { issueId };
}

export const issueArrayFields = [
  "requiredActionIds",
  "approvalRequirements"
] as const;

export type IssueUpdate =
  Database["public"]["Tables"]["nonConformance"]["Update"];

/**
 * The columns one issue field write sets: a list field from a list or
 * comma-separated text, any other from text (a list joined), an empty value
 * clearing it. A field the issue cannot be without is refused empty.
 */
export function issuePatch(
  field: (typeof issueArrayFields)[number] | IssueValueField,
  value: string | string[] | null | undefined
): IssueUpdate | ValidationRefusal {
  const list = Array.isArray(value) ? value : value ? value.split(",") : [];
  const text = (Array.isArray(value) ? value.join(",") : value) || null;
  const invalid = (message: string) => new ValidationRefusal({ message });
  switch (field) {
    case "requiredActionIds":
      return { requiredActionIds: list };
    case "approvalRequirements": {
      const parsed = z
        .array(z.enum(nonConformanceApprovalRequirement))
        .safeParse(list);
      if (!parsed.success) return invalid("Invalid approval requirement");
      return { approvalRequirements: parsed.data };
    }
    case "source": {
      const parsed = z.enum(nonConformanceSource).safeParse(text);
      if (!parsed.success) return invalid("Invalid source");
      return { source: parsed.data };
    }
    case "priority": {
      const parsed = z.enum(nonConformancePriority).nullable().safeParse(text);
      if (!parsed.success) return invalid("Invalid priority");
      return { priority: parsed.data };
    }
    case "quantity": {
      const quantity = text === null ? Number.NaN : Number(text);
      if (!Number.isFinite(quantity)) return invalid("Invalid quantity");
      return { quantity };
    }
    case "name":
    case "locationId":
    case "nonConformanceTypeId":
    case "openDate": {
      if (!text) return invalid(`The issue's ${field} is required`);
      const patch: IssueUpdate = patchOf(field, text);
      return patch;
    }
    default: {
      const patch: IssueUpdate = patchOf(field, text);
      return patch;
    }
  }
}

export const issueValueFields = [
  "source",
  "priority",
  "name",
  "description",
  "locationId",
  "nonConformanceTypeId",
  "openDate",
  "dueDate",
  "closeDate",
  "quantity"
] as const;
export type IssueValueField = (typeof issueValueFields)[number];

// -------------------------------------------------------------
// First article inspections: release, Form 2, lifecycle (AS9102)
// -------------------------------------------------------------

function failure(err: unknown, fallback: string): FirstArticleResult<never> {
  return {
    data: null,
    error: { message: err instanceof Error ? err.message : fallback }
  };
}

const NO_CERTIFICATE = "No certificate on file";

// The FAI's job and make method are ON DELETE SET NULL: a deleted job, or Get
// Method rebuilding the sub-assembly, leaves the report without the operations
// and materials Form 2 and the verification read.
const MAKE_METHOD_GONE =
  "The job or make method of this first article no longer exists";

/**
 * AS9102 generation at release: every path that flips a job to Ready calls
 * this AFTER the Ready write succeeds — `releaseJobs` (job Release dialog,
 * batch and bulk release), the plain `status=Ready` post in
 * `$jobId.status.tsx`, and the kanban auto-release. Not inside
 * `updateJobStatus`: that is a `*.service.ts` function, which may not hold a
 * Kysely client.
 *
 * Best-effort: a generation failure is logged and never undoes or blocks a
 * release. The blocker (a required first article with no plan) is enforced
 * BEFORE release by `getJobReleaseReadiness`; what can still fail here is
 * infrastructure, and a missed lot can be created by hand from the job.
 */
export async function afterJobsReleased(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  {
    jobIds,
    companyId,
    userId
  }: { jobIds: string[]; companyId: string; userId: string }
): Promise<void> {
  if (jobIds.length === 0) return;

  let today: string;
  try {
    today = datetime
      .today(await getCompanyTimeZone(client, companyId))
      .toString();
  } catch (err) {
    firstArticleLogger.error(
      "Failed to resolve the company timezone for first articles",
      {
        error: err,
        companyId
      }
    );
    return;
  }

  for (const jobId of jobIds) {
    try {
      const created = await createFirstArticleInspections(db, {
        jobId,
        companyId,
        userId,
        today
      });
      if (created.error) {
        firstArticleLogger.error("Failed to create first article inspections", {
          error: created.error,
          jobId,
          companyId
        });
        continue;
      }

      for (const id of created.data.firstArticleInspectionIds) {
        const seeded = await seedFirstArticleProducts(db, client, {
          id,
          companyId,
          userId
        });
        if (seeded.error) {
          firstArticleLogger.error("Failed to seed first article Form 2", {
            error: seeded.error,
            firstArticleInspectionId: id,
            jobId,
            companyId
          });
        }
      }
    } catch (err) {
      firstArticleLogger.error("Failed to create first article inspections", {
        error: err,
        jobId,
        companyId
      });
    }
  }
}

/**
 * The job header's first article state, from the same shared
 * `resolveFirstArticleNeeds` the release blocker and the generator use:
 * - `due` — required (a switch applies) and due, with no lot on this job and
 *   none open on another job: the "FAI due" badge;
 * - `coveredElsewhere` — required and due, but an open FAI for the part on
 *   another job covers it, so this job gets none: the header names that FAI.
 * Informational: a failure is logged and reads as nothing due.
 */
export async function getFirstArticlesDueForJob(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: { jobId: string; companyId: string }
): Promise<{
  due: {
    jobMakeMethodId: string;
    description: string;
    reason: FirstArticleReason;
  }[];
  coveredElsewhere: {
    jobMakeMethodId: string;
    description: string;
    firstArticleInspectionId: string;
    status: Database["public"]["Enums"]["firstArticleInspectionStatus"];
    inspectionReadableId: string;
    jobReadableId: string;
  }[];
}> {
  try {
    const today = datetime
      .today(await getCompanyTimeZone(client, args.companyId))
      .toString();
    const input = await loadFirstArticleNeedInput(db, { ...args, today });
    const needs = resolveFirstArticleNeeds(input);

    const due = needs
      .filter((need) => need.pending && need.reason !== null)
      .map((need) => ({
        jobMakeMethodId: need.jobMakeMethodId,
        description: need.description,
        reason: need.reason as FirstArticleReason
      }));

    const covered = needs.filter((need) => need.coveredElsewhere);
    if (covered.length === 0) return { due, coveredElsewhere: [] };

    // The same rows the loader's `hasOpenFirstArticleElsewhere` counts.
    const openElsewhere = await db
      .selectFrom("firstArticleInspection")
      .innerJoin("inspection", (join) =>
        join
          .onRef("inspection.id", "=", "firstArticleInspection.inspectionId")
          .onRef(
            "inspection.companyId",
            "=",
            "firstArticleInspection.companyId"
          )
      )
      .innerJoin("job", (join) =>
        join
          .onRef("job.id", "=", "firstArticleInspection.jobId")
          .onRef("job.companyId", "=", "firstArticleInspection.companyId")
      )
      .select([
        "firstArticleInspection.id",
        "firstArticleInspection.itemId",
        "firstArticleInspection.status",
        "inspection.inspectionId as inspectionReadableId",
        "job.jobId as jobReadableId"
      ])
      .where("firstArticleInspection.status", "in", [
        ...OPEN_FIRST_ARTICLE_STATUSES
      ])
      .where("inspection.status", "<>", "Failed")
      .where("firstArticleInspection.jobId", "<>", args.jobId)
      .where(
        "firstArticleInspection.itemId",
        "in",
        covered.map((need) => need.itemId)
      )
      .where("firstArticleInspection.companyId", "=", args.companyId)
      .orderBy("inspection.inspectionId")
      .execute();

    const coveredElsewhere = covered.flatMap((need) =>
      openElsewhere
        .filter((open) => open.itemId === need.itemId)
        .map((open) => ({
          jobMakeMethodId: need.jobMakeMethodId,
          description: need.description,
          firstArticleInspectionId: open.id,
          status: open.status,
          inspectionReadableId: open.inspectionReadableId,
          jobReadableId: open.jobReadableId
        }))
    );

    return { due, coveredElsewhere };
  } catch (err) {
    firstArticleLogger.error("Failed to evaluate first articles due", {
      error: err,
      ...args
    });
    return { due: [], coveredElsewhere: [] };
  }
}

// -------------------------------------------------------------
// Form 2 — seeded from the certification lineage
// -------------------------------------------------------------

/**
 * The key a lineage row is matched on against existing Form 2 rows: its
 * certificate, or — for a row with no certificate on file — its kind and name.
 */
function productKey(row: {
  certificateId: string | null;
  kind: string;
  name: string;
}): string {
  return row.certificateId ?? `missing:${row.kind}:${row.name}`;
}

/**
 * Seeds Form 2 from the job's certification lineage — at generation, and
 * lazily for an FAI the MES generated (see `seedFirstArticleProductsOnView`).
 * A no-op once the FAI has any Form 2 row: the emptiness is re-checked under
 * the FAI's row lock, so two concurrent seeds cannot both insert.
 */
export async function seedFirstArticleProducts(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string }
): Promise<FirstArticleResult<{ inserted: number }>> {
  return insertLineageProducts(db, client, args, { onlyIfEmpty: true });
}

/**
 * The MES auto-start generates First Article lots without Form 2 — the lineage
 * resolver lives here, in the ERP. The detail page calls this when it loads a
 * Draft FAI that still has its job and make method but no Form 2 rows, so the
 * seed happens once, the first time anyone opens it. Best-effort: a failure is
 * logged and the page loads without the rows (Refresh from traceability still
 * works). Returns how many rows were inserted.
 */
export async function seedFirstArticleProductsOnView(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string }
): Promise<number> {
  try {
    const seeded = await seedFirstArticleProducts(db, client, args);
    if (seeded.error) {
      firstArticleLogger.error("Failed to seed first article Form 2 on view", {
        error: seeded.error,
        firstArticleInspectionId: args.id,
        companyId: args.companyId
      });
      return 0;
    }
    return seeded.data.inserted;
  } catch (err) {
    firstArticleLogger.error("Failed to seed first article Form 2 on view", {
      error: err,
      firstArticleInspectionId: args.id,
      companyId: args.companyId
    });
    return 0;
  }
}

/**
 * "Refresh from traceability": inserts the lineage rows not already on Form 2
 * (by certificate, or by kind + name for a missing certificate). Never deletes
 * or rewrites a row — they may carry the user's edits. Draft only.
 */
export async function refreshFirstArticleProducts(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string }
): Promise<FirstArticleResult<{ inserted: number }>> {
  return insertLineageProducts(db, client, args, { onlyIfEmpty: false });
}

async function insertLineageProducts(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string },
  { onlyIfEmpty }: { onlyIfEmpty: boolean }
): Promise<FirstArticleResult<{ inserted: number }>> {
  const { id, companyId, userId } = args;

  try {
    const fai = await db
      .selectFrom("firstArticleInspection")
      .select(["jobId", "jobMakeMethodId"])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!fai) throw new Error("First article not found");
    if (!fai.jobId || !fai.jobMakeMethodId) {
      throw new Error(MAKE_METHOD_GONE);
    }

    // The lineage resolver reads over supabase-js, so it runs before the
    // transaction; the transaction re-checks the status it writes under.
    const lineage = await getCertificationLineage(client, companyId, {
      jobId: fai.jobId,
      jobMakeMethodId: fai.jobMakeMethodId
    });
    if (lineage.error) throw new Error(lineage.error.message);

    const inserted = await db.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom("firstArticleInspection")
        .select(["status"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!locked) throw new Error("First article not found");
      if (locked.status !== "Draft") {
        throw new Error("This first article is locked");
      }

      const existing = await trx
        .selectFrom("firstArticleInspectionProduct")
        .select(["certificateId", "kind", "name", "sortOrder"])
        .where("firstArticleInspectionId", "=", id)
        .where("companyId", "=", companyId)
        .execute();
      // A seed only fills an empty Form 2: rows that appeared since the
      // caller looked (a concurrent seed, a manual row) mean it is done.
      if (onlyIfEmpty && existing.length > 0) return 0;

      const present = new Set(existing.map(productKey));
      let sortOrder = existing.reduce(
        (max, row) => (row.sortOrder > max ? row.sortOrder : max),
        -1
      );

      const rows = lineage.data
        .map((row: CertificationLineageRow) => ({
          ...row,
          name: row.name.trim() || row.specification?.trim() || row.kind
        }))
        .filter((row) => {
          const key = productKey(row);
          if (present.has(key)) return false;
          present.add(key);
          return true;
        })
        .map((row) => {
          sortOrder += 1;
          return {
            companyId,
            firstArticleInspectionId: id,
            sortOrder,
            kind: row.kind,
            name: row.name,
            specification: row.specification,
            supplier: row.supplierName,
            certificateNumber: row.certificateNumber,
            certificateId: row.certificateId,
            comments: row.missing ? NO_CERTIFICATE : null,
            createdBy: userId
          };
        });

      if (rows.length > 0) {
        await trx
          .insertInto("firstArticleInspectionProduct")
          .values(rows)
          .execute();
      }
      return rows.length;
    });

    return { data: { inserted }, error: null };
  } catch (err) {
    return failure(err, "Failed to refresh from traceability");
  }
}

/**
 * Adds or edits one Form 2 row. The FAI row is locked and its Draft status
 * re-checked in the same transaction as the write, so a row cannot land on an
 * FAI that is being verified or approved concurrently.
 */
export async function upsertFirstArticleInspectionProduct(
  db: Kysely<KyselyDatabase>,
  product: z.infer<typeof firstArticleInspectionProductValidator> & {
    companyId: string;
    userId: string;
  }
): Promise<FirstArticleResult<{ id: string }>> {
  const { id, companyId, userId, firstArticleInspectionId, ...fields } =
    product;

  const values = {
    kind: fields.kind,
    name: fields.name,
    specification: fields.specification ?? null,
    code: fields.code ?? null,
    supplier: fields.supplier ?? null,
    certificateNumber: fields.certificateNumber ?? null,
    certificateId: fields.certificateId ?? null,
    functionalTestProcedureNumber: fields.functionalTestProcedureNumber ?? null,
    acceptanceReportNumber: fields.acceptanceReportNumber ?? null,
    comments: fields.comments ?? null,
    customerApprovalVerification: fields.customerApprovalVerification
  };

  try {
    const savedId = await db.transaction().execute(async (trx) => {
      await lockDraftFirstArticle(trx, firstArticleInspectionId, companyId);

      // The certificate id comes from the form; Kysely bypasses RLS, and an
      // FK does not check the tenant.
      if (values.certificateId) {
        const certificate = await trx
          .selectFrom("certificate")
          .select(["id"])
          .where("id", "=", values.certificateId)
          .where("companyId", "=", companyId)
          .executeTakeFirst();
        if (!certificate) throw new Error("Certificate not found");
      }

      if (id) {
        const updated = await trx
          .updateTable("firstArticleInspectionProduct")
          .set({
            ...values,
            updatedBy: userId,
            updatedAt: datetime.timestamp()
          })
          .where("id", "=", id)
          .where("firstArticleInspectionId", "=", firstArticleInspectionId)
          .where("companyId", "=", companyId)
          .returning(["id"])
          .executeTakeFirst();
        if (!updated) throw new Error("Row not found");
        return updated.id;
      }

      const last = await trx
        .selectFrom("firstArticleInspectionProduct")
        .select(["sortOrder"])
        .where("firstArticleInspectionId", "=", firstArticleInspectionId)
        .where("companyId", "=", companyId)
        .orderBy("sortOrder", "desc")
        .limit(1)
        .executeTakeFirst();

      const inserted = await trx
        .insertInto("firstArticleInspectionProduct")
        .values({
          ...values,
          firstArticleInspectionId,
          sortOrder: (last?.sortOrder ?? -1) + 1,
          companyId,
          createdBy: userId
        })
        .returning(["id"])
        .executeTakeFirstOrThrow();
      return inserted.id;
    });
    return { data: { id: savedId }, error: null };
  } catch (err) {
    return failure(err, "Failed to save the row");
  }
}

/** Deletes one Form 2 row of a Draft FAI, under the same FAI lock. */
export async function deleteFirstArticleInspectionProduct(
  db: Kysely<KyselyDatabase>,
  args: { id: string; firstArticleInspectionId: string; companyId: string }
): Promise<FirstArticleResult<{ id: string }>> {
  try {
    await db.transaction().execute(async (trx) => {
      await lockDraftFirstArticle(
        trx,
        args.firstArticleInspectionId,
        args.companyId
      );
      const deleted = await trx
        .deleteFrom("firstArticleInspectionProduct")
        .where("id", "=", args.id)
        .where("firstArticleInspectionId", "=", args.firstArticleInspectionId)
        .where("companyId", "=", args.companyId)
        .returning(["id"])
        .executeTakeFirst();
      if (!deleted) throw new Error("Row not found");
    });
    return { data: { id: args.id }, error: null };
  } catch (err) {
    return failure(err, "Failed to delete the row");
  }
}

async function lockDraftFirstArticle(
  trx: Kysely<KyselyDatabase>,
  id: string,
  companyId: string
): Promise<void> {
  const fai = await trx
    .selectFrom("firstArticleInspection")
    .select(["status"])
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
  if (!fai) throw new Error("First article not found");
  if (fai.status !== "Draft") throw new Error("This first article is locked");
}

// -------------------------------------------------------------
// Lifecycle — Draft → Verified → Approved
// -------------------------------------------------------------

const DISPOSITIONED = ["Passed", "Failed", "Partial"];

async function signatory(
  trx: Kysely<KyselyDatabase>,
  userId: string,
  companyId: string
): Promise<{ name: string; title: string | null }> {
  const [user, job] = await Promise.all([
    trx
      .selectFrom("user")
      .select(["fullName", "firstName", "lastName"])
      .where("id", "=", userId)
      .executeTakeFirst(),
    trx
      .selectFrom("employeeJob")
      .select(["title"])
      .where("id", "=", userId)
      .where("companyId", "=", companyId)
      .executeTakeFirst()
  ]);
  const name =
    user?.fullName?.trim() ||
    [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() ||
    userId;
  return { name, title: job?.title?.trim() || null };
}

/**
 * AS9102 fields 19–21. The lot must be dispositioned first: the verification
 * snapshots whether the FAIR documents a nonconformance — the lot failed or
 * was partial, or an NCR is linked to the lot or to an operation of the make
 * method.
 */
export async function verifyFirstArticleInspection(
  db: Kysely<KyselyDatabase>,
  args: { id: string; companyId: string; userId: string }
): Promise<FirstArticleResult<{ id: string }>> {
  const { id, companyId, userId } = args;
  try {
    await db.transaction().execute(async (trx) => {
      const fai = await trx
        .selectFrom("firstArticleInspection")
        .select(["status", "inspectionId", "jobMakeMethodId"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!fai) throw new Error("First article not found");
      if (fai.status !== "Draft") {
        throw new Error("Only a draft first article can be verified");
      }
      const jobMakeMethodId = fai.jobMakeMethodId;
      if (!jobMakeMethodId) throw new Error(MAKE_METHOD_GONE);

      const lot = await trx
        .selectFrom("inspection")
        .select(["status"])
        .where("id", "=", fai.inspectionId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!lot || !DISPOSITIONED.includes(lot.status)) {
        throw new Error("Disposition the inspection before verifying");
      }

      const [lotNcr, operationNcr] = await Promise.all([
        trx
          .selectFrom("nonConformanceInspection")
          .select(["id"])
          .where("inspectionId", "=", fai.inspectionId)
          .where("companyId", "=", companyId)
          .limit(1)
          .executeTakeFirst(),
        trx
          .selectFrom("nonConformanceJobOperation")
          .innerJoin(
            "jobOperation",
            "jobOperation.id",
            "nonConformanceJobOperation.jobOperationId"
          )
          .select(["nonConformanceJobOperation.id"])
          .where("jobOperation.jobMakeMethodId", "=", jobMakeMethodId)
          .where("nonConformanceJobOperation.companyId", "=", companyId)
          .limit(1)
          .executeTakeFirst()
      ]);

      const hasNonconformance =
        lot.status === "Failed" ||
        lot.status === "Partial" ||
        !!lotNcr ||
        !!operationNcr;

      const verifier = await signatory(trx, userId, companyId);
      const now = datetime.timestamp();

      await trx
        .updateTable("firstArticleInspection")
        .set({
          status: "Verified",
          hasNonconformance,
          verifiedBy: userId,
          verifiedByName: verifier.name,
          verifiedByTitle: verifier.title,
          verifiedAt: now,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", id)
        .where("status", "in", firstArticleInspectionStatus.from("Verified"))
        .where("companyId", "=", companyId)
        .execute();
    });
    return { data: { id }, error: null };
  } catch (err) {
    return failure(err, "Failed to verify first article");
  }
}

/** Verified → Draft. The lot stays closed; its measurements stay locked. */
export async function reopenFirstArticleInspection(
  db: Kysely<KyselyDatabase>,
  args: { id: string; companyId: string; userId: string }
): Promise<FirstArticleResult<{ id: string }>> {
  const { id, companyId, userId } = args;
  try {
    await db.transaction().execute(async (trx) => {
      const fai = await trx
        .selectFrom("firstArticleInspection")
        .select(["status"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!fai) throw new Error("First article not found");
      if (fai.status !== "Verified") {
        throw new Error("Only a verified first article can be reopened");
      }

      await trx
        .updateTable("firstArticleInspection")
        .set({
          status: "Draft",
          hasNonconformance: null,
          verifiedBy: null,
          verifiedByName: null,
          verifiedByTitle: null,
          verifiedAt: null,
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", id)
        .where("status", "in", firstArticleInspectionStatus.from("Draft"))
        .where("companyId", "=", companyId)
        .execute();
    });
    return { data: { id }, error: null };
  } catch (err) {
    return failure(err, "Failed to reopen first article");
  }
}

/**
 * AS9102 fields 22/23. Renders the FAIR with the approver's signature, stores
 * it as a document on the job and locks the FAI — the stored PDF is the
 * record, so later plan or data edits cannot change what was approved. The
 * file is uploaded before the transaction and removed again if it fails.
 */
export const REJECTED_FIRST_ARTICLE_APPROVAL =
  "This first article's lot was rejected, so it cannot be approved. Correct the cause; the part's next job gets a new first article.";

/** The status of a first article's inspection lot. */
async function firstArticleLotStatus(
  db: Kysely<KyselyDatabase>,
  id: string,
  companyId: string
) {
  const row = await db
    .selectFrom("firstArticleInspection")
    .innerJoin("inspection", (join) =>
      join
        .onRef("inspection.id", "=", "firstArticleInspection.inspectionId")
        .onRef("inspection.companyId", "=", "firstArticleInspection.companyId")
    )
    .select("inspection.status")
    .where("firstArticleInspection.id", "=", id)
    .where("firstArticleInspection.companyId", "=", companyId)
    .executeTakeFirst();
  return row?.status ?? null;
}

export async function approveFirstArticleInspection(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string; locale?: string }
): Promise<FirstArticleResult<{ id: string; documentId: string }>> {
  const { id, companyId, userId, locale } = args;

  const serviceRole = getCarbonServiceRole();
  let uploadedPath: string | null = null;
  try {
    // Refused before the render: a rejected lot is never an approval.
    if ((await firstArticleLotStatus(db, id, companyId)) === "Failed") {
      throw new Error(REJECTED_FIRST_ARTICLE_APPROVAL);
    }
    const approver = await signatory(db, userId, companyId);
    const approvedAt = datetime.timestamp();

    const rendered = await renderFirstArticleInspectionPdf(client, {
      id,
      companyId,
      locale,
      approval: { name: approver.name, title: approver.title, approvedAt }
    });
    if (rendered.error) throw new Error(rendered.error.message);
    const { pdf, firstArticle, fairIdentifier } = rendered.data;
    if (firstArticle.status !== "Verified") {
      throw new Error("Only a verified first article can be approved");
    }

    // A unique name per approval: a retry never overwrites (or, on failure,
    // removes) a file another attempt stored. Filed on the job when it still
    // exists (the job's files list it), else under the FAI.
    const fileName = `${
      stripSpecialCharacters(
        `${fairIdentifier} FAIR ${approvedAt.slice(0, 19)}`
      ) || "fair"
    }.pdf`;
    const jobId = firstArticle.jobId;
    const filePath = jobId
      ? `${companyId}/job/${jobId}/${fileName}`
      : `${companyId}/first-article/${id}/${fileName}`;

    // The caller proved access by reading the FAI under their own client and
    // companyId (the render above). The record is written with the service
    // role: a quality approver need not hold the job's storage permissions,
    // and the file route serves it the same way.
    const upload = await storage(serviceRole)
      .company(companyId)
      .upload(filePath, new Uint8Array(pdf), {
        cacheControl: `${12 * 60 * 60}`,
        contentType: "application/pdf",
        upsert: false
      });
    if (upload.error) throw new Error(upload.error.message);
    uploadedPath = filePath;

    const documentId = await db.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom("firstArticleInspection")
        .select(["status"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!locked) throw new Error("First article not found");
      if (locked.status !== "Verified") {
        throw new Error("Only a verified first article can be approved");
      }
      // Again under the lock: the lot can be rejected while the PDF renders.
      if ((await firstArticleLotStatus(trx, id, companyId)) === "Failed") {
        throw new Error(REJECTED_FIRST_ARTICLE_APPROVAL);
      }

      const document = await trx
        .insertInto("document")
        .values({
          path: filePath,
          name: fileName,
          // KB, as every other document row stores it.
          size: Math.round(pdf.byteLength / 1024),
          type: "PDF",
          sourceDocument: jobId ? "Job" : null,
          sourceDocumentId: jobId,
          readGroups: [userId],
          writeGroups: [userId],
          companyId,
          createdBy: userId
        })
        .returning(["id"])
        .executeTakeFirstOrThrow();

      await trx
        .updateTable("firstArticleInspection")
        .set({
          status: "Approved",
          approvedBy: userId,
          approvedByName: approver.name,
          approvedByTitle: approver.title,
          approvedAt,
          documentId: document.id,
          updatedBy: userId,
          updatedAt: approvedAt
        })
        .where("id", "=", id)
        .where("status", "in", firstArticleInspectionStatus.from("Approved"))
        .where("companyId", "=", companyId)
        .execute();

      return document.id;
    });

    return { data: { id, documentId }, error: null };
  } catch (err) {
    if (uploadedPath) {
      const removed = await storage(serviceRole)
        .company(companyId)
        .remove([uploadedPath]);
      if (removed.error) {
        firstArticleLogger.error("Failed to remove an orphaned FAIR upload", {
          error: removed.error,
          path: uploadedPath,
          firstArticleInspectionId: id
        });
      }
    }
    return failure(err, "Failed to approve first article");
  }
}

/**
 * Deletes a Draft FAI whose lot has no readings, by deleting the lot — the
 * extension, its Form 2 rows, sampling plans and samples cascade.
 */
export async function deleteFirstArticleInspection(
  db: Kysely<KyselyDatabase>,
  args: { id: string; companyId: string }
): Promise<FirstArticleResult<{ id: string }>> {
  const { id, companyId } = args;
  try {
    await db.transaction().execute(async (trx) => {
      const fai = await trx
        .selectFrom("firstArticleInspection")
        .select(["status", "inspectionId"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!fai) throw new Error("First article not found");
      if (fai.status !== "Draft") {
        throw new Error("Only a draft first article can be deleted");
      }

      const measurement = await trx
        .selectFrom("inspectionMeasurement")
        .select(["id"])
        .where("inspectionId", "=", fai.inspectionId)
        .where("companyId", "=", companyId)
        .limit(1)
        .executeTakeFirst();
      if (measurement) {
        throw new Error(
          "This first article has recorded results and cannot be deleted"
        );
      }

      await trx
        .deleteFrom("inspection")
        .where("id", "=", fai.inspectionId)
        .where("companyId", "=", companyId)
        .execute();
    });
    return { data: { id }, error: null };
  } catch (err) {
    return failure(err, "Failed to delete first article");
  }
}

// -------------------------------------------------------------
// Supplier certificates on receipt lines
// -------------------------------------------------------------

const certificateLogger = getLogger("erp", "certificates");

type CertificateType = Database["public"]["Enums"]["certificateType"];

/**
 * A supplier certificate on a received line, with its uploaded file, in one
 * transaction: the `document` row and the `certificate` row land together or
 * not at all. The file was uploaded by the browser before the post; when the
 * write fails it is removed again, unless another document already points at
 * the same path (the form gives every upload a unique path, so this only
 * guards a path a caller reused).
 *
 * `supplierId` comes from the form and Kysely bypasses RLS, so a supplier that
 * is not this company's is dropped rather than written.
 */
export async function addReceiptLineCertificate(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    userId: string;
    receiptLineId: string;
    receiptId: string;
    certificate: {
      type: CertificateType;
      certificateNumber: string;
      specification?: string;
      notes?: string;
      supplierId?: string;
    };
    upload?: { path: string; name: string; size: number };
  }
): Promise<FirstArticleResult<{ id: string }>> {
  const { companyId, userId, receiptLineId, receiptId, certificate, upload } =
    args;

  try {
    const id = await db.transaction().execute(async (trx) => {
      const supplier = certificate.supplierId
        ? await trx
            .selectFrom("supplier")
            .select(["id"])
            .where("id", "=", certificate.supplierId)
            .where("companyId", "=", companyId)
            .executeTakeFirst()
        : undefined;

      let documentId: string | null = null;
      if (upload) {
        const document = await trx
          .insertInto("document")
          .values({
            path: upload.path,
            name: upload.name,
            // KB, as every other document row stores it.
            size: upload.size,
            type: getDocumentType(upload.name),
            sourceDocument: "Receipt",
            sourceDocumentId: receiptId,
            readGroups: [userId],
            writeGroups: [userId],
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();
        documentId = document.id;
      }

      const inserted = await trx
        .insertInto("certificate")
        .values({
          type: certificate.type,
          certificateNumber: certificate.certificateNumber,
          specification: certificate.specification ?? null,
          notes: certificate.notes ?? null,
          supplierId: supplier?.id ?? null,
          receiptLineId,
          documentId,
          companyId,
          createdBy: userId
        })
        .returning(["id"])
        .executeTakeFirstOrThrow();
      return inserted.id;
    });

    return { data: { id }, error: null };
  } catch (err) {
    certificateLogger.error("Failed to add a receipt line certificate", {
      error: err,
      companyId,
      receiptLineId
    });
    if (upload) await removeOrphanedUpload(db, client, companyId, upload.path);
    return {
      data: null,
      error: {
        message:
          err instanceof Error ? err.message : "Failed to add certificate"
      }
    };
  }
}

async function removeOrphanedUpload(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  companyId: string,
  path: string
) {
  try {
    const referenced = await db
      .selectFrom("document")
      .select(["id"])
      .where("path", "=", path)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (referenced) return;

    const removed = await storage(client).company(companyId).remove([path]);
    if (removed.error) {
      certificateLogger.error(
        "Failed to remove an orphaned certificate upload",
        {
          error: removed.error,
          companyId,
          path
        }
      );
    }
  } catch (err) {
    certificateLogger.error("Failed to remove an orphaned certificate upload", {
      error: err,
      companyId,
      path
    });
  }
}

/**
 * Deletes a certificate of one receipt line. The id comes from the client, so
 * the delete is scoped to the line and fails when it matched nothing.
 */
export async function deleteReceiptLineCertificate(
  db: Kysely<KyselyDatabase>,
  args: { id: string; receiptLineId: string; companyId: string }
): Promise<FirstArticleResult<{ id: string }>> {
  try {
    const deleted = await db
      .deleteFrom("certificate")
      .where("id", "=", args.id)
      .where("receiptLineId", "=", args.receiptLineId)
      .where("companyId", "=", args.companyId)
      .returning(["id"])
      .executeTakeFirst();
    if (!deleted) {
      return { data: null, error: { message: "Certificate not found" } };
    }
    return { data: { id: deleted.id }, error: null };
  } catch (err) {
    certificateLogger.error("Failed to delete a receipt line certificate", {
      error: err,
      ...args
    });
    return {
      data: null,
      error: {
        message:
          err instanceof Error ? err.message : "Failed to delete certificate"
      }
    };
  }
}
