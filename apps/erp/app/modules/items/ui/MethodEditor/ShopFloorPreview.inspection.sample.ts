// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  deriveSampleStatus,
  type InspectionVerdict,
  parseSpecNumber,
  valuateMeasurement
} from "@carbon/database/inspection-verdict";
import type {
  InspectionLot,
  InspectionMeasurement,
  InspectionSample,
  InspectionSamplingPlan
} from "@carbon/shop-floor/ui";

/**
 * One characteristic of an inspection plan, as `/api/quality/inspection-plan`
 * returns it (`measurements`): the feature, with its balloon when placed.
 */
export type PlanFeature = {
  id: string;
  label: string;
  description: string | null;
  pageNumber: number;
  nominalValue: string | null;
  tolerancePlus: string | null;
  toleranceMinus: string | null;
  unit: string | null;
};

/**
 * The sample job's lot. The sampling is a sample's: a real lot takes its size
 * and acceptance numbers from the plan's sampling rule and the job's quantity.
 */
export const SAMPLE_LOT = {
  id: "sample-inspection",
  inspectionId: "INS-1042",
  lotSize: 25,
  sampleSize: 5,
  acceptanceNumber: 0,
  rejectionNumber: 1
} as const;

// Nothing is stored, so no row has a company or an author.
const ROW_AUDIT = {
  companyId: "",
  createdAt: "",
  createdBy: "",
  updatedAt: null,
  updatedBy: null
} as const;

/** The lot row the inspection screen reads, in `status`. */
export function sampleLot({
  status,
  itemReadableId,
  inspectionDocumentId
}: {
  status: InspectionLot["status"];
  itemReadableId: string | null;
  inspectionDocumentId: string | null;
}): InspectionLot {
  const closed =
    status === "Passed" || status === "Failed" || status === "Partial";
  return {
    id: SAMPLE_LOT.id,
    inspectionId: SAMPLE_LOT.inspectionId,
    status,
    lotSize: SAMPLE_LOT.lotSize,
    sampleSize: SAMPLE_LOT.sampleSize,
    acceptanceNumber: SAMPLE_LOT.acceptanceNumber,
    rejectionNumber: SAMPLE_LOT.rejectionNumber,
    samplingPlanType: "First",
    samplingStandard: "ANSI_Z1_4",
    aql: null,
    codeLetter: null,
    inspectionLevel: null,
    severity: null,
    inspectionDocumentId,
    itemId: "sample-item",
    itemReadableId,
    sourceDocument: "Job Operation",
    sourceDocumentId: "sample-job-operation",
    sourceDocumentLineId: null,
    sourceDocumentReadableId: null,
    acceptedQuantity: null,
    acceptedUnitIds: null,
    dispositionedAt: closed ? "sample" : null,
    dispositionedBy: null,
    assignee: null,
    notes: null,
    storageUnitId: null,
    supplierId: null,
    workCenterId: null,
    ...ROW_AUDIT
  };
}

/**
 * The plan's features as the lot's characteristics. The plan read gives no
 * feature type: a feature whose nominal is a number is measured, any other is
 * passed or failed, which is how the matrix and the engine judge them anyway.
 */
export function samplingPlans(
  features: readonly PlanFeature[]
): InspectionSamplingPlan[] {
  return features.map((feature) => ({
    id: `sampling-${feature.id}`,
    inspectionId: SAMPLE_LOT.id,
    inspectionFeatureId: feature.id,
    sampleSize: SAMPLE_LOT.sampleSize,
    acceptanceNumber: SAMPLE_LOT.acceptanceNumber,
    rejectionNumber: SAMPLE_LOT.rejectionNumber,
    codeLetter: null,
    gaugeId: null,
    gaugeRecordedAt: null,
    ...ROW_AUDIT,
    inspectionFeature: {
      id: feature.id,
      label: feature.label,
      description: feature.description,
      pageNumber: feature.pageNumber,
      type:
        parseSpecNumber(feature.nominalValue) !== null
          ? "Measurement"
          : "Checkbox",
      nominalValue: feature.nominalValue,
      tolerancePlus: feature.tolerancePlus,
      toleranceMinus: feature.toleranceMinus,
      unit: feature.unit,
      gaugeTypeId: null,
      pmiItemId: null,
      gaugeType: null
    }
  }));
}

/** The lot's samples and readings: what the MES routes would have written. */
export type SampleLotRows = {
  samples: InspectionSample[];
  measurements: InspectionMeasurement[];
};

export const NO_ROWS: SampleLotRows = { samples: [], measurements: [] };

/** The sample a save names, or a new one at the matrix position it sent. */
function sampleFor(rows: SampleLotRows, form: FormData) {
  const sampleId = form.get("sampleId");
  const existing =
    typeof sampleId === "string"
      ? rows.samples.find((sample) => sample.id === sampleId)
      : undefined;
  if (existing) return { sample: existing, samples: rows.samples };
  const position = Number(form.get("position") ?? rows.samples.length);
  const sample: InspectionSample = {
    ...ROW_AUDIT,
    id: `sample-${position}`,
    inspectionId: SAMPLE_LOT.id,
    position,
    status: "Pending",
    trackedEntityId: null,
    trackedEntity: null,
    inspectedAt: null,
    inspectedBy: null,
    notes: null
  };
  return { sample, samples: [...rows.samples, sample] };
}

const withStatus = (
  samples: InspectionSample[],
  sampleId: string,
  status: InspectionVerdict
) =>
  samples.map((sample) =>
    sample.id === sampleId ? { ...sample, status } : sample
  );

/**
 * A reading of one feature on one sample, judged as the engine judges it.
 * Returns the rows after it and the body the MES measurement route sends.
 */
export function recordReading(
  rows: SampleLotRows,
  plans: readonly InspectionSamplingPlan[],
  form: FormData
) {
  const { sample, samples } = sampleFor(rows, form);
  const featureId = String(form.get("inspectionFeatureId") ?? "");
  const feature = plans.find(
    (plan) => plan.inspectionFeatureId === featureId
  )?.inspectionFeature;
  const raw = form.get("value");
  const passed = form.get("passed");
  const value = typeof raw === "string" && raw !== "" ? Number(raw) : null;
  const measurementStatus = feature
    ? valuateMeasurement(
        feature,
        value,
        typeof passed === "string" ? passed === "true" : null
      )
    : "Pending";
  const measurementId = `${sample.id}:${featureId}`;
  const measurements = [
    ...rows.measurements.filter((m) => m.id !== measurementId),
    {
      ...ROW_AUDIT,
      id: measurementId,
      inspectionId: SAMPLE_LOT.id,
      inspectionSampleId: sample.id,
      inspectionFeatureId: featureId,
      status: measurementStatus,
      value,
      inspectedAt: null,
      inspectedBy: null,
      notes: null
    }
  ];
  const sampleStatus = deriveSampleStatus(
    plans.map((plan) => plan.inspectionFeatureId),
    measurements.filter((m) => m.inspectionSampleId === sample.id)
  );
  return {
    rows: {
      samples: withStatus(samples, sample.id, sampleStatus),
      measurements
    },
    body: {
      data: {
        sampleId: sample.id,
        measurementId,
        measurementStatus,
        sampleStatus
      },
      error: null
    }
  };
}

/** A lot with no plan: the operator passes or fails each sample as a whole. */
export function recordSampleVerdict(rows: SampleLotRows, form: FormData) {
  const { sample, samples } = sampleFor(rows, form);
  const status: InspectionVerdict =
    form.get("status") === "Passed" ? "Passed" : "Failed";
  return {
    rows: {
      samples: withStatus(samples, sample.id, status),
      measurements: rows.measurements
    },
    body: { sampleId: sample.id, error: null }
  };
}
