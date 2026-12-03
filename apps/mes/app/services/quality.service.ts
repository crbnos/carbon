// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { fetchAllByIds, fetchAllRecords } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";

// Reads for the MES inspection execution view. Copied from the ERP quality
// module's service reads (apps/erp/app/modules/quality/quality.service.ts) —
// MES cannot import ERP app code, and reads stay supabase-js by convention.

export async function getInspection(
  client: SupabaseClient<Database>,
  id: string
) {
  return (
    (client as any)
      .from("inspection")
      .select(
        "*, item(readableId, name, type, itemTrackingType), inspectionSample(*, trackedEntity(id, readableId, attributes, status, sourceDocumentReadableId))"
      )
      .eq("id", id)
      // Samples in the order they were made: an embed has no order of its own,
      // and an UPDATE moves a row, so the grids' positions would shift.
      .order("createdAt", { referencedTable: "inspectionSample" })
      .order("id", { referencedTable: "inspectionSample" })
      .single()
  );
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
      "*, inspectionFeature(id, label, description, pageNumber, type, nominalValue, tolerancePlus, toleranceMinus, unit, gaugeTypeId, pmiItemId, gaugeType(name))"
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
      "id, gaugeId, description, gaugeTypeId, gaugeStatus, gaugeCalibrationStatusWithDueDate"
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

/**
 * The drawing pane needs the document's display name, its PDF preview URL (or
 * the model of a plan made from PMI), and the balloon coordinates. This is a simplified read of what the ERP
 * quality module assembles via mapInspectionDocument/mapBalloon.
 */
export async function getInspectionDocumentWithBalloons(
  client: SupabaseClient<Database>,
  inspectionDocumentId: string
) {
  const [document, balloons, parameters] = await Promise.all([
    client
      .from("inspectionDocument")
      .select(
        "id, name, fileName, storagePath, modelUploadId, workInstruction, modelUpload(modelPath)"
      )
      .eq("id", inspectionDocumentId)
      .single(),
    client
      .from("balloon")
      .select(
        "id, inspectionFeatureId, pageNumber, xCoordinate, yCoordinate, regionX, regionY, regionWidth, regionHeight"
      )
      .eq("inspectionDocumentId", inspectionDocumentId),
    client
      .from("inspectionDocumentParameter")
      .select("id, key, value")
      .eq("inspectionDocumentId", inspectionDocumentId)
      .order("sortOrder")
      .order("id")
  ]);

  if (document.error) {
    return { data: null, error: document.error };
  }

  const storagePath = document.data?.storagePath ?? null;
  return {
    data: {
      name:
        document.data?.name ?? document.data?.fileName ?? "Untitled Diagram",
      pdfUrl: storagePath
        ? storagePath.startsWith("/file/preview/private/")
          ? storagePath
          : `/file/preview/private/${storagePath}`
        : null,
      balloons: balloons.data ?? [],
      // Fixed key/value pairs the inspector reads before measuring.
      parameters: parameters.data ?? [],
      // Rich text (Tiptap JSON) the inspector reads on every lot of the plan.
      workInstruction: document.data?.workInstruction ?? null,
      // A plan made from a model's PMI holds the model instead of a PDF.
      model: document.data?.modelUploadId
        ? {
            modelUploadId: document.data.modelUploadId,
            modelPath: document.data.modelUpload?.modelPath ?? null
          }
        : null
    },
    error: null
  };
}

/**
 * Every open inspection of the company (all sources), newest first, for the
 * Inspections queue. Closed lots (Passed / Failed / Partial / Cancelled) are
 * left out.
 */
export async function getOpenInspections(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return fetchAllRecords(() =>
    client
      .from("inspection")
      .select(
        "id, inspectionId, sourceDocument, sourceDocumentId, sourceDocumentLineId, sourceDocumentReadableId, itemReadableId, status, lotSize, sampleSize, workCenterId, assignee, createdAt, item(name), inspectionDocument(name, fileName)"
      )
      .eq("companyId", companyId)
      .in("status", ["Pending", "In Progress"])
      .order("createdAt", { ascending: false })
      .order("id")
  );
}

/**
 * The job operations Job Operation lots inspect: their work center and
 * assignee decide where and for whom the lot is listed.
 */
export async function getInspectionJobOperations(
  client: SupabaseClient<Database>,
  companyId: string,
  jobOperationIds: string[]
) {
  return fetchAllByIds([...new Set(jobOperationIds)], (batch) =>
    client
      .from("jobOperation")
      .select("id, workCenterId, assignee, description")
      .in("id", batch)
      .eq("companyId", companyId)
      .order("id")
  );
}

/**
 * The receipt lines Receipt lots inspect, with their receipt: a voided
 * receipt's lot leaves the queue, and the line's location (else the
 * receipt's) decides which operators see it.
 */
export async function getInspectionReceiptLines(
  client: SupabaseClient<Database>,
  companyId: string,
  receiptLineIds: string[]
) {
  return fetchAllByIds([...new Set(receiptLineIds)], (batch) =>
    client
      .from("receiptLine")
      .select("id, locationId, receipt(status, locationId)")
      .in("id", batch)
      .eq("companyId", companyId)
      .order("id")
  );
}

/**
 * The tracked entities a manual inspection covers — the only units its
 * samples may be taken from.
 */
export async function getManualInspectionTrackedEntities(
  client: SupabaseClient<Database>,
  inspectionId: string,
  companyId: string
) {
  return client
    .from("inspectionTrackedEntity")
    .select(
      "...trackedEntity!inner(id, readableId, attributes, status, sourceDocumentReadableId)"
    )
    .eq("inspectionId", inspectionId)
    .eq("companyId", companyId);
}

/** The units a receipt lot inspects: the tracked entities of its receipt line. */
export async function getReceiptInspectionTrackedEntities(
  client: SupabaseClient<Database>,
  receiptLineId: string,
  companyId: string
) {
  return client
    .from("trackedEntity")
    .select("id, readableId, attributes, status, sourceDocumentReadableId")
    .eq("attributes ->> Receipt Line", receiptLineId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
}
