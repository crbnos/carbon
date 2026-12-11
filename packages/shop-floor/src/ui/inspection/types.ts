// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";

type Tables = Database["public"]["Tables"];

/** A lot as the inspection screen receives it: the row and its item. */
export type InspectionLot = Tables["inspection"]["Row"] & {
  item?: {
    readableId: string | null;
    name: string | null;
    type: string | null;
    itemTrackingType: string | null;
  } | null;
};

export type InspectionTrackedEntity = Pick<
  Tables["trackedEntity"]["Row"],
  "id" | "readableId" | "attributes" | "status" | "sourceDocumentReadableId"
>;

export type InspectionSample = Tables["inspectionSample"]["Row"] & {
  trackedEntity: InspectionTrackedEntity | null;
};

/** One characteristic the lot inspects: its sampling, and the plan's feature. */
export type InspectionSamplingPlan = Tables["inspectionSamplingPlan"]["Row"] & {
  inspectionFeature:
    | (Pick<
        Tables["inspectionFeature"]["Row"],
        | "id"
        | "label"
        | "description"
        | "pageNumber"
        | "type"
        | "nominalValue"
        | "tolerancePlus"
        | "toleranceMinus"
        | "unit"
        | "gaugeTypeId"
        | "pmiItemId"
      > & { gaugeType: { name: string } | null })
    | null;
};

export type InspectionMeasurement = Tables["inspectionMeasurement"]["Row"];

export type InspectionGauge = Pick<
  Database["public"]["Views"]["gauges"]["Row"],
  | "id"
  | "gaugeId"
  | "description"
  | "gaugeTypeId"
  | "gaugeStatus"
  | "gaugeCalibrationStatusWithDueDate"
>;

export type DrawingBalloonRow = {
  id: string;
  inspectionFeatureId: string;
  pageNumber: number;
  xCoordinate: number;
  yCoordinate: number;
  regionX: number;
  regionY: number;
  regionWidth: number;
  regionHeight: number;
};

/** The model of a plan made from a model's PMI: the drawing pane shows it. */
export type InspectionModel = {
  modelUploadId: string;
  modelPath: string | null;
};

/**
 * A cell save's response payload (the measurement action returns it so the
 * matrix can update without a revalidation roundtrip). Same contract as the
 * ERP quality module's InspectionMeasurementGrid.
 */
export type MeasurementSaveResult = {
  sampleId: string;
  measurementId: string;
  measurementStatus: "Pending" | "Passed" | "Failed";
  sampleStatus: "Pending" | "Passed" | "Failed";
  inspectionFeatureId: string;
  columnIndex: number;
  value: number | null;
  passed: boolean | null;
};
