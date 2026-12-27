// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MeasurementFeatureSpec } from "@carbon/database/inspection-verdict";
import {
  parseSpecNumber,
  toleranceLimits,
  valuateMeasurement
} from "@carbon/database/inspection-verdict";
import { toast } from "@carbon/react";
import type { InspectionGridLayout } from "@carbon/utils/inspection-entry";
import {
  compareSamplesByCreation,
  defaultInspectionGridLayout,
  formatReading,
  formatSpecLabel,
  formatToleranceLimits,
  INSPECTION_GRID_LAYOUT_STORAGE_KEY,
  isInspectionGridLayout,
  isMultiCellPaste,
  parseAttributeToken,
  parseClipboardGrid,
  parseMeasurementToken,
  passAllTargets,
  placeSamples,
  planPaste
} from "@carbon/utils/inspection-entry";
import { useLingui } from "@lingui/react/macro";
import type {
  ClipboardEvent as ReactClipboardEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MutableRefObject
} from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInspectionScreen } from "./context";
import type {
  InspectionMeasurement,
  InspectionSample,
  InspectionSamplingPlan,
  MeasurementSaveResult
} from "./types";

type Verdict = "Pending" | "Passed" | "Failed";

/**
 * Synthetic feature id for the single pass/fail row shown when the lot has no
 * inspection document. Its cells write the sample's status directly (via the
 * sample route) rather than a per-feature measurement.
 */
export const OVERALL_ROW_ID = "__overall__";

// Mirrors RECENT_INSPECTION_GAUGE_LIMIT in packages/database/src/quality.ts
// (the server's "recently used" cap) — that module is server-only (Kysely), so
// it cannot be imported into this client component.
const RECENT_INSPECTION_GAUGE_LIMIT = 10;

/**
 * One characteristic of the lot: a feature of the inspection document, or the
 * synthetic "Overall result" of a lot with no document.
 */
export type Characteristic = {
  featureId: string;
  label: string;
  description: string | null;
  isNumeric: boolean;
  spec: MeasurementFeatureSpec | null;
  // "9.90 – 10.10 mm" for a numeric characteristic, else null.
  limitsLabel: string | null;
  // The plan's own notation ("10 +0.1/−0.1 mm", or an attribute's text).
  specLabel: string;
  sampleSize: number;
  acceptanceNumber: number;
  rejectionNumber: number;
  gaugeTypeId: string | null;
  gaugeTypeName: string | null;
};

/** What one cell sends: a reading, or a pass / fail. */
export type CellPayload = { value?: string; passed?: "true" | "false" };

type BulkCell = {
  characteristic: Characteristic;
  sampleIndex: number;
  payload: CellPayload;
};

type CellStatus = (
  sampleIndex: number,
  featureId: string
) => string | undefined;

type PersistCell = (
  characteristic: Characteristic,
  sampleIndex: number,
  payload: CellPayload
) => Promise<MeasurementSaveResult | null>;

// The position of a sample the matrix shows but no save has made yet.
const newSampleKey = (sampleIndex: number) => `new-${sampleIndex}`;

// The newest value, for code that runs after the render that made it (a queued
// save, a bulk run).
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

// The matrix ignores plan rows whose live feature was deleted from the document.
function sortLiveFeatures(features: InspectionSamplingPlan[]) {
  return features
    .filter((f) => f.inspectionFeature != null)
    .sort((a, b) => {
      const fa = a.inspectionFeature!;
      const fb = b.inspectionFeature!;
      return (
        (fa.pageNumber ?? 1) - (fb.pageNumber ?? 1) ||
        fa.label.localeCompare(fb.label, undefined, { numeric: true })
      );
    });
}

function characteristicOf(lotFeature: InspectionSamplingPlan): Characteristic {
  const feature = lotFeature.inspectionFeature!;
  const spec: MeasurementFeatureSpec = {
    type: feature.type,
    nominalValue: feature.nominalValue,
    tolerancePlus: feature.tolerancePlus,
    toleranceMinus: feature.toleranceMinus
  };
  const isNumeric =
    feature.type === "Measurement" &&
    parseSpecNumber(feature.nominalValue) !== null;
  const limits = isNumeric ? toleranceLimits(spec) : null;
  return {
    featureId: feature.id,
    label: feature.label,
    description: feature.description,
    isNumeric,
    spec,
    limitsLabel: limits ? formatToleranceLimits(limits, feature.unit) : null,
    specLabel: formatSpecLabel(feature),
    sampleSize: lotFeature.sampleSize,
    acceptanceNumber: lotFeature.acceptanceNumber,
    rejectionNumber: lotFeature.rejectionNumber,
    gaugeTypeId: feature.gaugeTypeId ?? null,
    gaugeTypeName: feature.gaugeType?.name ?? null
  };
}

/**
 * The matrix's characteristics: the plan's live features in drawing order, or
 * the one "Overall result" of a lot with no inspection-document features.
 */
export function useCharacteristics({
  features,
  maxSampleSize,
  lotAcceptanceNumber,
  lotRejectionNumber
}: {
  features: InspectionSamplingPlan[];
  maxSampleSize: number;
  lotAcceptanceNumber: number;
  lotRejectionNumber: number;
}) {
  const { t } = useLingui();
  const liveFeatures = useMemo(() => sortLiveFeatures(features), [features]);
  const hasFeatures = liveFeatures.length > 0;

  const characteristics = useMemo<Characteristic[]>(() => {
    if (!hasFeatures) {
      return [
        {
          featureId: OVERALL_ROW_ID,
          label: t`Overall result`,
          description: null,
          isNumeric: false,
          spec: null,
          limitsLabel: null,
          specLabel: "",
          sampleSize: maxSampleSize,
          acceptanceNumber: lotAcceptanceNumber,
          rejectionNumber: lotRejectionNumber,
          gaugeTypeId: null,
          gaugeTypeName: null
        }
      ];
    }
    return liveFeatures.map(characteristicOf);
  }, [
    hasFeatures,
    liveFeatures,
    maxSampleSize,
    lotAcceptanceNumber,
    lotRejectionNumber,
    t
  ]);

  return { characteristics, hasFeatures };
}

// A realtime reload may already have placed this sample at another position:
// it keeps only the position it was saved at.
function keepOnePosition(
  prev: Record<number, string>,
  sampleIndex: number,
  sampleId: string
) {
  if (prev[sampleIndex] === sampleId) {
    const elsewhere = Object.entries(prev).some(
      ([position, id]) => id === sampleId && Number(position) !== sampleIndex
    );
    if (!elsewhere) return prev;
  }
  const next: Record<number, string> = {};
  for (const [position, id] of Object.entries(prev)) {
    if (id !== sampleId) next[Number(position)] = id;
  }
  next[sampleIndex] = sampleId;
  return next;
}

/**
 * Matrix position (column by characteristic, row by part) -> sample id. A
 * sample keeps its position across reloads (`placeSamples`); a position no
 * save has used yet has no sample. `sampleIdRef` is the same map, read by
 * queued saves that run after a render.
 */
export function useSamplePlacement({
  samples: unorderedSamples,
  isSerial,
  placementRef
}: {
  samples: InspectionSample[];
  isSerial: boolean;
  placementRef?: MutableRefObject<Record<number, string>>;
}) {
  // Samples in the order they were made: the loader's embed has none.
  const samples = useMemo(
    () => [...unorderedSamples].sort(compareSamplesByCreation),
    [unorderedSamples]
  );
  const sampleById = useMemo(
    () => new Map(samples.map((sample) => [sample.id, sample])),
    [samples]
  );
  // The position each anonymous sample was first saved at, so every page agrees.
  const storedPositions = useMemo(() => {
    const stored = new Map<string, number>();
    for (const sample of samples) {
      if (sample.position != null) stored.set(sample.id, sample.position);
    }
    return stored;
  }, [samples]);

  const ownPlacementRef = useRef<Record<number, string>>({});
  const sampleIdRef = placementRef ?? ownPlacementRef;
  const [sampleIdByColumn, setSampleIdByColumn] = useState<
    Record<number, string>
  >(() => {
    const placed = placeSamples(
      sampleIdRef.current,
      samples.map((sample) => sample.id),
      { dropMissing: isSerial, stored: storedPositions }
    );
    sampleIdRef.current = placed;
    return placed;
  });
  // A placement builds on the one before it (a sample keeps its position), so
  // it is kept, not derived. The ref leads the state: a queued save reads a
  // reload's placement before the render that shows it.
  useEffect(() => {
    const next = placeSamples(
      sampleIdRef.current,
      samples.map((sample) => sample.id),
      {
        dropMissing: isSerial,
        stored: storedPositions
      }
    );
    sampleIdRef.current = next;
    setSampleIdByColumn(next);
  }, [samples, storedPositions, sampleIdRef, isSerial]);

  const placeSaved = useCallback(
    (sampleIndex: number, sampleId: string) => {
      sampleIdRef.current = keepOnePosition(
        sampleIdRef.current,
        sampleIndex,
        sampleId
      );
      setSampleIdByColumn((prev) =>
        keepOnePosition(prev, sampleIndex, sampleId)
      );
    },
    [sampleIdRef]
  );

  const sampleAt = useCallback(
    (sampleIndex: number) => {
      const id = sampleIdByColumn[sampleIndex];
      return id ? sampleById.get(id) : undefined;
    },
    [sampleIdByColumn, sampleById]
  );
  // Cell state is keyed by sample, so it follows the sample, not the position.
  const positionKey = useCallback(
    (sampleIndex: number) =>
      sampleIdByColumn[sampleIndex] ?? newSampleKey(sampleIndex),
    [sampleIdByColumn]
  );

  const knownSampleCount = Math.max(
    samples.length,
    ...Object.keys(sampleIdByColumn).map((index) => Number(index) + 1)
  );

  return {
    sampleById,
    sampleIdByColumn,
    sampleIdRef,
    placeSaved,
    sampleAt,
    positionKey,
    knownSampleCount
  };
}

type SamplePlacement = ReturnType<typeof useSamplePlacement>;

/**
 * The grid's layout. The inspector's choice persists per browser; until they
 * choose, the default is decided once, on the first non-empty matrix, so
 * scanning samples never flips the layout mid-entry.
 */
export function useGridLayout(
  columnCount: number,
  characteristicCount: number
) {
  const [layoutChoice, setLayoutChoice] = useState<InspectionGridLayout | null>(
    null
  );
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(
        INSPECTION_GRID_LAYOUT_STORAGE_KEY
      );
      if (isInspectionGridLayout(stored)) setLayoutChoice(stored);
    } catch {
      // Storage unavailable (private window): keep the default.
    }
  }, []);
  const [autoLayout, setAutoLayout] = useState<InspectionGridLayout | null>(
    null
  );
  const computedLayout = defaultInspectionGridLayout({
    sampleCount: columnCount,
    characteristicCount
  });
  useEffect(() => {
    if (autoLayout !== null || columnCount === 0) return;
    setAutoLayout(computedLayout);
  }, [autoLayout, columnCount, computedLayout]);
  const layout: InspectionGridLayout =
    layoutChoice ?? autoLayout ?? computedLayout;
  const onLayoutChange = useCallback((value: string) => {
    if (!isInspectionGridLayout(value)) return;
    setLayoutChoice(value);
    try {
      window.localStorage.setItem(INSPECTION_GRID_LAYOUT_STORAGE_KEY, value);
    } catch {
      // Storage unavailable: the choice lasts for this page only.
    }
  }, []);

  return { layout, onLayoutChange };
}

/**
 * Tells the host whether any save or bulk run is in flight. The count is in a
 * ref, so the host hears from the save that changes it, not from a render.
 */
export function useBusyReport(onBusyChange?: (busy: boolean) => void) {
  const state = useRef({ saves: 0, bulk: false, mounted: false });

  const report = useCallback(() => {
    const { saves, bulk, mounted } = state.current;
    // A save that outlives the matrix must not speak for the one that replaced it.
    if (mounted) onBusyChange?.(saves > 0 || bulk);
  }, [onBusyChange]);

  useEffect(() => {
    const current = state.current;
    current.mounted = true;
    report();
    return () => {
      current.mounted = false;
      onBusyChange?.(false);
    };
  }, [report, onBusyChange]);

  return useMemo(
    () => ({
      saveStarted: () => {
        state.current.saves += 1;
        report();
      },
      saveEnded: () => {
        state.current.saves -= 1;
        report();
      },
      bulkStarted: () => {
        state.current.bulk = true;
        report();
      },
      bulkEnded: () => {
        state.current.bulk = false;
        report();
      }
    }),
    [report]
  );
}

type BusyReport = ReturnType<typeof useBusyReport>;

type SaveBody = {
  data?: {
    sampleId: string;
    measurementId: string;
    measurementStatus: string;
    sampleStatus: string;
  } | null;
  error?: { message: string } | null;
} | null;

// The two quiet POSTs a cell makes: a per-feature measurement, or (the
// "Overall result" row) the sample's own status.
function useCellRequests({
  inspectionId,
  placement
}: {
  inspectionId: string;
  placement: SamplePlacement;
}) {
  const { t } = useLingui();
  const { send } = useInspectionScreen();
  const { sampleIdRef, sampleById } = placement;

  // Document-driven cell: record a per-feature measurement.
  const persistMeasurement = useCallback(
    async (
      characteristic: Characteristic,
      sampleIndex: number,
      payload: CellPayload
    ): Promise<MeasurementSaveResult | null> => {
      const formData = new FormData();
      formData.set("inspectionId", inspectionId);
      const sampleId = sampleIdRef.current[sampleIndex];
      if (sampleId) formData.set("sampleId", sampleId);
      else formData.set("position", String(sampleIndex));
      formData.set("inspectionFeatureId", characteristic.featureId);
      if (payload.value !== undefined) formData.set("value", payload.value);
      if (payload.passed !== undefined) formData.set("passed", payload.passed);

      const response = await send("measurement", inspectionId, formData);
      const body = (response?.body ?? null) as SaveBody;

      if (!response?.ok || !body?.data || body.error) {
        toast.error(body?.error?.message ?? t`Failed to save measurement`);
        return null;
      }

      return {
        sampleId: body.data.sampleId,
        measurementId: body.data.measurementId,
        measurementStatus: body.data.measurementStatus as Verdict,
        sampleStatus: body.data.sampleStatus as Verdict,
        inspectionFeatureId: characteristic.featureId,
        columnIndex: sampleIndex,
        value: payloadNumber(payload),
        passed: payload.passed !== undefined ? payload.passed === "true" : null
      };
    },
    [inspectionId, sampleIdRef, send, t]
  );

  // No-document cell: set the sample's Pass/Fail status directly. Serial
  // samples already carry a scanned tracked entity (upsert by it); anonymous
  // samples update in place by sampleId once one exists.
  const persistOverall = useCallback(
    async (
      sampleIndex: number,
      payload: CellPayload
    ): Promise<MeasurementSaveResult | null> => {
      const status = payload.passed === "true" ? "Passed" : "Failed";
      const formData = new FormData();
      formData.set("inspectionId", inspectionId);
      formData.set("status", status);
      formData.set("quiet", "true");
      const sampleId = sampleIdRef.current[sampleIndex];
      if (sampleId) formData.set("sampleId", sampleId);
      else formData.set("position", String(sampleIndex));
      const trackedEntityId = sampleId
        ? sampleById.get(sampleId)?.trackedEntityId
        : undefined;
      if (trackedEntityId) formData.set("trackedEntityId", trackedEntityId);

      const response = await send("sample", inspectionId, formData);
      const body = (response?.body ?? null) as {
        sampleId?: string;
        error?: { message: string } | null;
      } | null;

      if (!response?.ok || !body?.sampleId || body.error) {
        toast.error(body?.error?.message ?? t`Failed to save result`);
        return null;
      }

      return {
        sampleId: body.sampleId,
        measurementId: "",
        measurementStatus: status,
        sampleStatus: status,
        inspectionFeatureId: OVERALL_ROW_ID,
        columnIndex: sampleIndex,
        value: null,
        passed: status === "Passed"
      };
    },
    [inspectionId, sampleById, sampleIdRef, send, t]
  );

  return useCallback<PersistCell>(
    (characteristic, sampleIndex, payload) =>
      characteristic.featureId === OVERALL_ROW_ID
        ? persistOverall(sampleIndex, payload)
        : persistMeasurement(characteristic, sampleIndex, payload),
    [persistMeasurement, persistOverall]
  );
}

function payloadNumber(payload: CellPayload): number | null {
  return payload.value !== undefined && payload.value !== ""
    ? Number(payload.value)
    : null;
}

// The client verdict of a cell whose save is in flight.
function optimisticVerdict(
  characteristic: Characteristic,
  payload: CellPayload,
  numericValue: number | null
): Verdict {
  if (payload.passed !== undefined) {
    return payload.passed === "true" ? "Passed" : "Failed";
  }
  return characteristic.spec
    ? valuateMeasurement(characteristic.spec, numericValue)
    : "Pending";
}

function withoutEntry<T>(prev: Record<string, T>, key: string) {
  const next = { ...prev };
  delete next[key];
  return next;
}

// The first save of a new sample moves every pending entry of that position
// (other characteristics saved meanwhile) to the sample id.
function adoptSample<T>(
  prev: Record<string, T>,
  anonymousPrefix: string,
  sampleId: string
) {
  let changed = false;
  const next = { ...prev };
  for (const entry of Object.keys(prev)) {
    if (!entry.startsWith(anonymousPrefix)) continue;
    next[`${sampleId}:${entry.slice(anonymousPrefix.length)}`] = prev[entry]!;
    delete next[entry];
    changed = true;
  }
  return changed ? next : prev;
}

function pruneEntries<T>(prev: Record<string, T>, settled: Set<string>) {
  const stale = Object.keys(prev).filter((entry) => settled.has(entry));
  if (stale.length === 0) return prev;
  const next = { ...prev };
  for (const entry of stale) delete next[entry];
  return next;
}

// First measurement per sample and feature.
function useMeasurementIndex(measurements: InspectionMeasurement[]) {
  const measurementIndex = useMemo(() => {
    const index = new Map<string, InspectionMeasurement>();
    for (const measurement of measurements) {
      const key = `${measurement.inspectionSampleId}:${measurement.inspectionFeatureId}`;
      if (!index.has(key)) index.set(key, measurement);
    }
    return index;
  }, [measurements]);
  const measurementFor = useCallback(
    (sampleId: string | undefined, featureId: string) =>
      sampleId ? measurementIndex.get(`${sampleId}:${featureId}`) : undefined,
    [measurementIndex]
  );
  return { measurementIndex, measurementFor };
}

/**
 * Each cell's status and value, and the save that changes them. Seeded from
 * the loader and patched by save responses (per-cell saves are quiet — no
 * revalidation).
 */
export function useCellSaves({
  inspectionId,
  isSerial,
  measurements,
  placement,
  busy,
  onMeasurementSaved
}: {
  inspectionId: string;
  isSerial: boolean;
  measurements: InspectionMeasurement[];
  placement: SamplePlacement;
  busy: BusyReport;
  onMeasurementSaved: (result: MeasurementSaveResult) => void;
}) {
  const { t } = useLingui();
  const { sampleIdByColumn, sampleIdRef, placeSaved, sampleAt, positionKey } =
    placement;
  const sendCell = useCellRequests({ inspectionId, placement });

  const [statusByCell, setStatusByCell] = useState<Record<string, string>>({});
  const [valueByCell, setValueByCell] = useState<Record<string, number | null>>(
    {}
  );
  // The client verdict of a cell whose save is in flight: shown at once,
  // replaced by the server's when it answers.
  const [optimisticByCell, setOptimisticByCell] = useState<
    Record<string, Verdict>
  >({});
  const [sampleStatusById, setSampleStatusById] = useState<
    Record<string, string>
  >({});

  const { measurementIndex, measurementFor } =
    useMeasurementIndex(measurements);

  const cellStatus = useCallback<CellStatus>(
    (sampleIndex, featureId) => {
      const key = `${positionKey(sampleIndex)}:${featureId}`;
      const optimistic = optimisticByCell[key];
      if (optimistic) return optimistic;
      const saved = statusByCell[key];
      if (saved) return saved;
      // The "Overall result" row has no measurement — its verdict is the
      // sample's own status (Pending shows as an untoggled cell).
      if (featureId === OVERALL_ROW_ID) {
        return sampleAt(sampleIndex)?.status;
      }
      return measurementFor(sampleIdByColumn[sampleIndex], featureId)?.status;
    },
    [
      optimisticByCell,
      statusByCell,
      sampleIdByColumn,
      measurementFor,
      positionKey,
      sampleAt
    ]
  );

  const cellValue = useCallback(
    (sampleIndex: number, featureId: string): number | null => {
      const key = `${positionKey(sampleIndex)}:${featureId}`;
      if (key in valueByCell) return valueByCell[key] ?? null;
      const measurement = measurementFor(
        sampleIdByColumn[sampleIndex],
        featureId
      );
      return measurement?.value == null ? null : Number(measurement.value);
    },
    [valueByCell, sampleIdByColumn, measurementFor, positionKey]
  );

  // Saves of one sample run one at a time: the first save of an anonymous
  // sample creates it, and the next must reuse its id, not make a second one.
  const sampleQueue = useRef<Record<number, Promise<unknown>>>({});
  // Per cell (position and feature): the latest request's token, and how many
  // of its saves are in flight. Only the latest request clears the cell's
  // optimistic state; a reload never overwrites a cell with a save in flight.
  const requestSeq = useRef(0);
  const latestRequestByCell = useRef<Record<string, number>>({});
  const inFlightByCell = useRef<Record<string, number>>({});
  // The last value the server accepted per cell, restored when a save fails.
  const acceptedValueByCell = useRef<Record<string, number | null>>({});

  // A refused save: the cell shows the last value the server accepted.
  const revertCell = useCallback((key: string) => {
    const accepted = acceptedValueByCell.current;
    const hasAccepted = key in accepted;
    const acceptedValue = accepted[key] ?? null;
    setOptimisticByCell((prev) => withoutEntry(prev, key));
    setValueByCell((prev) =>
      hasAccepted ? { ...prev, [key]: acceptedValue } : withoutEntry(prev, key)
    );
  }, []);

  // From here the cell is keyed by the sample the server saved it on.
  const acceptSave = useCallback(
    ({
      result,
      sampleIndex,
      isLatest,
      payload,
      numericValue
    }: {
      result: MeasurementSaveResult;
      sampleIndex: number;
      isLatest: boolean;
      payload: CellPayload;
      numericValue: number | null;
    }) => {
      const savedKey = `${result.sampleId}:${result.inspectionFeatureId}`;
      const anonymousPrefix = `${newSampleKey(sampleIndex)}:`;
      setOptimisticByCell((prev) => {
        const next = adoptSample(prev, anonymousPrefix, result.sampleId);
        return isLatest ? withoutEntry(next, savedKey) : next;
      });
      if (payload.value !== undefined) {
        acceptedValueByCell.current[savedKey] = numericValue;
      }
      setValueByCell((prev) => {
        const next = adoptSample(prev, anonymousPrefix, result.sampleId);
        // A newer edit of this cell keeps its own typed value.
        if (!isLatest || payload.value === undefined) return next;
        return { ...next, [savedKey]: numericValue };
      });
      placeSaved(sampleIndex, result.sampleId);
      setStatusByCell((prev) => ({
        ...prev,
        [savedKey]: result.measurementStatus
      }));
      setSampleStatusById((prev) => ({
        ...prev,
        [result.sampleId]: result.sampleStatus
      }));
    },
    [placeSaved]
  );

  const persistCell = useCallback<PersistCell>(
    (characteristic, sampleIndex, payload) => {
      // A serial position whose sample was deleted takes no reading: the
      // save would make an anonymous sample on a lot of scanned parts.
      if (isSerial && !sampleIdRef.current[sampleIndex]) {
        toast.error(t`This sample was removed`);
        return Promise.resolve(null);
      }
      const featureId = characteristic.featureId;
      const cellId = `${sampleIndex}:${featureId}`;
      // The cell's state key now: the anonymous key until the sample exists.
      const keyNow = () =>
        `${sampleIdRef.current[sampleIndex] ?? newSampleKey(sampleIndex)}:${featureId}`;
      const key = keyNow();
      const token = ++requestSeq.current;
      latestRequestByCell.current[cellId] = token;
      inFlightByCell.current[cellId] =
        (inFlightByCell.current[cellId] ?? 0) + 1;
      busy.saveStarted();

      const numericValue = payloadNumber(payload);
      const optimistic = optimisticVerdict(
        characteristic,
        payload,
        numericValue
      );
      setOptimisticByCell((prev) => ({ ...prev, [key]: optimistic }));
      if (payload.value !== undefined) {
        setValueByCell((prev) => ({ ...prev, [key]: numericValue }));
      }

      const run = async () => {
        try {
          const result = await sendCell(characteristic, sampleIndex, payload);
          const isLatest = latestRequestByCell.current[cellId] === token;

          if (!result) {
            if (isLatest) revertCell(keyNow());
            return null;
          }

          acceptSave({ result, sampleIndex, isLatest, payload, numericValue });
          onMeasurementSaved(result);
          return result;
        } finally {
          inFlightByCell.current[cellId] =
            (inFlightByCell.current[cellId] ?? 1) - 1;
          busy.saveEnded();
        }
      };

      const queued = (sampleQueue.current[sampleIndex] ?? Promise.resolve())
        .catch(() => undefined)
        .then(run);
      sampleQueue.current[sampleIndex] = queued;
      return queued;
    },
    [
      isSerial,
      sendCell,
      revertCell,
      acceptSave,
      onMeasurementSaved,
      sampleIdRef,
      busy,
      t
    ]
  );

  // A reload is the record: once the loader holds a cell's reading (another
  // inspector's edit included), drop the local copy, unless that cell still
  // has a save in flight.
  useEffect(() => {
    const positionBySample = new Map<string, string>();
    for (const [position, id] of Object.entries(sampleIdRef.current)) {
      if (!positionBySample.has(id)) positionBySample.set(id, position);
    }
    const settled = new Set<string>();
    for (const entry of measurementIndex.keys()) {
      const separator = entry.indexOf(":");
      const position = positionBySample.get(entry.slice(0, separator));
      const cellId = `${position}:${entry.slice(separator + 1)}`;
      if ((inFlightByCell.current[cellId] ?? 0) === 0) settled.add(entry);
    }
    if (settled.size === 0) return;
    for (const entry of settled) delete acceptedValueByCell.current[entry];
    setValueByCell((prev) => pruneEntries(prev, settled));
    setStatusByCell((prev) => pruneEntries(prev, settled));
  }, [measurementIndex, sampleIdRef]);

  return { cellStatus, cellValue, persistCell, sampleStatusById };
}

// The cells of a planned paste that can take their value, and how many cannot.
function pasteCells(
  planned: ReturnType<typeof planPaste>["cells"],
  characteristics: Characteristic[],
  takesEntry: (sampleIndex: number) => boolean
) {
  let skipped = 0;
  const cells: BulkCell[] = [];
  for (const cell of planned) {
    if (!takesEntry(cell.sampleIndex)) {
      skipped += 1;
      continue;
    }
    const characteristic = characteristics[cell.characteristicIndex]!;
    const payload = pastePayload(characteristic, cell.token);
    if (payload === null) skipped += 1;
    else cells.push({ characteristic, sampleIndex: cell.sampleIndex, payload });
  }
  return { cells, skipped };
}

function pastePayload(
  characteristic: Characteristic,
  token: string
): CellPayload | null {
  if (characteristic.isNumeric) {
    const value = parseMeasurementToken(token);
    return value === null ? null : { value: formatReading(value) };
  }
  const passed = parseAttributeToken(token);
  return passed === null ? null : { passed: passed ? "true" : "false" };
}

/** The saves of many cells at once: Pass all, and a multi-cell paste. */
export function useBulkEntry({
  characteristics,
  columnCount,
  knownSampleCount,
  isSerial,
  isReadOnly,
  lotSize,
  layout,
  sampleIdRef,
  cellStatus,
  persistCell,
  busy
}: {
  characteristics: Characteristic[];
  columnCount: number;
  knownSampleCount: number;
  isSerial: boolean;
  isReadOnly: boolean;
  lotSize: number;
  layout: InspectionGridLayout;
  sampleIdRef: MutableRefObject<Record<number, string>>;
  cellStatus: CellStatus;
  persistCell: PersistCell;
  busy: BusyReport;
}) {
  const { t } = useLingui();
  // The latest cellStatus, for a bulk run that checks each cell as it goes.
  const cellStatusRef = useLatest(cellStatus);

  const [bulkProgress, setBulkProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  // One save at a time, in sample order; stops at the first refused save.
  // `onlyIfPending` (Pass all) re-checks each cell just before its save and
  // leaves alone any cell that got a result after the run started.
  const runBulk = useCallback(
    async (
      cells: BulkCell[],
      skipped = 0,
      options: { onlyIfPending?: boolean } = {}
    ) => {
      if (cells.length === 0) {
        if (skipped > 0) toast.error(t`No cell could take the pasted values`);
        return;
      }
      setBulkProgress({ done: 0, total: cells.length });
      busy.bulkStarted();
      let progress = 0;
      let done = 0;
      let stopped = false;
      for (const cell of cells) {
        if (options.onlyIfPending) {
          const status = cellStatusRef.current(
            cell.sampleIndex,
            cell.characteristic.featureId
          );
          if (status != null && status !== "Pending") {
            progress += 1;
            setBulkProgress({ done: progress, total: cells.length });
            continue;
          }
        }
        const result = await persistCell(
          cell.characteristic,
          cell.sampleIndex,
          cell.payload
        );
        if (!result) {
          stopped = true;
          break;
        }
        progress += 1;
        done += 1;
        setBulkProgress({ done: progress, total: cells.length });
      }
      setBulkProgress(null);
      busy.bulkEnded();
      if (!stopped) {
        toast.success(
          skipped > 0
            ? t`Results recorded: ${done}. Values skipped: ${skipped}.`
            : t`Results recorded: ${done}`
        );
      }
    },
    [persistCell, cellStatusRef, busy, t]
  );

  const passAll = useCallback(
    (characteristic: Characteristic) => {
      if (characteristic.isNumeric) return;
      const statuses = Array.from({ length: columnCount }, (_, sampleIndex) =>
        cellStatus(sampleIndex, characteristic.featureId)
      );
      // A freed serial position takes no result.
      const targets = passAllTargets({
        statuses,
        sampleSize: characteristic.sampleSize,
        existingSamples: knownSampleCount,
        columnCount
      }).filter((sampleIndex) => !isSerial || sampleIdRef.current[sampleIndex]);
      runBulk(
        targets.map((sampleIndex) => ({
          characteristic,
          sampleIndex,
          payload: { passed: "true" as const }
        })),
        0,
        { onlyIfPending: true }
      );
    },
    [columnCount, cellStatus, knownSampleCount, runBulk, isSerial, sampleIdRef]
  );

  const onPasteCapture = useCallback(
    (event: ReactClipboardEvent) => {
      if (isReadOnly || bulkProgress) return;
      const grid = parseClipboardGrid(event.clipboardData.getData("text"));
      // A single value pastes into the cell's own input.
      if (!isMultiCellPaste(grid)) return;
      const cell = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-entry-cell]"
      );
      if (!cell) return;
      const characteristicIndex = characteristics.findIndex(
        (c) => c.featureId === cell.dataset.featureId
      );
      const sampleIndex = Number(cell.dataset.sampleIndex);
      if (characteristicIndex < 0 || Number.isNaN(sampleIndex)) return;
      event.preventDefault();

      const plan = planPaste({
        grid,
        layout,
        origin: { characteristicIndex, sampleIndex },
        characteristicCount: characteristics.length,
        // Serial positions keep their place when a sample is deleted, so the
        // shown range can be wider than the sample count.
        sampleLimit: isSerial ? columnCount : lotSize
      });
      const { cells, skipped } = pasteCells(
        plan.cells,
        characteristics,
        (position) => !isSerial || !!sampleIdRef.current[position]
      );
      // Commit a dirty draft first, so its blur cannot overwrite a pasted value.
      (document.activeElement as HTMLElement | null)?.blur();
      runBulk(cells, plan.outOfRange + skipped);
    },
    [
      isReadOnly,
      bulkProgress,
      characteristics,
      layout,
      isSerial,
      columnCount,
      lotSize,
      runBulk,
      sampleIdRef
    ]
  );

  return { bulkProgress, passAll, onPasteCapture };
}

/**
 * The gauge recorded per feature: the plan rows' value, overridden
 * optimistically on selection until the loader data agrees with it.
 */
export function useGaugePicks({
  inspectionId,
  features,
  recentGaugeIds
}: {
  inspectionId: string;
  features: InspectionSamplingPlan[];
  recentGaugeIds: string[];
}) {
  const { t } = useLingui();
  const { send } = useInspectionScreen();

  const [gaugeByFeature, setGaugeByFeature] = useState<
    Record<string, string | null>
  >({});
  // The gauges picked here since the loader's list `base` arrived, ahead of
  // it. A newer list from the loader replaces them.
  const [recentPicks, setRecentPicks] = useState<{
    base: string[];
    ids: string[];
  } | null>(null);
  const recentGauges =
    recentPicks?.base === recentGaugeIds ? recentPicks.ids : recentGaugeIds;
  const recentGaugeIdsRef = useLatest(recentGaugeIds);
  const serverGaugeFor = useCallback(
    (featureId: string): string | null =>
      features.find((f) => f.inspectionFeatureId === featureId)?.gaugeId ??
      null,
    [features]
  );
  const serverGaugeForRef = useLatest(serverGaugeFor);
  const gaugeFor = useCallback(
    (featureId: string): string | null =>
      featureId in gaugeByFeature
        ? (gaugeByFeature[featureId] ?? null)
        : serverGaugeFor(featureId),
    [gaugeByFeature, serverGaugeFor]
  );

  // Per-feature request bookkeeping, so a request that settles late can never
  // undo a newer pick: `latest` is the newest request id, `settled` whether
  // it has answered, `confirmed` the newest request the server accepted.
  const gaugeRequests = useRef<
    Record<
      string,
      {
        latest: number;
        settled: boolean;
        confirmed?: { id: number; gaugeId: string | null };
      }
    >
  >({});
  // One gauge request per characteristic at a time, so the server commits the
  // picks in the order they were made.
  const gaugeQueue = useRef<Record<string, Promise<void>>>({});

  // Once the loader data matches a settled pick, drop the override so later
  // revalidations show the server's value.
  useEffect(() => {
    const caughtUp = Object.keys(gaugeByFeature).filter((featureId) => {
      const request = gaugeRequests.current[featureId];
      return (
        (!request || request.settled) &&
        serverGaugeFor(featureId) === gaugeByFeature[featureId]
      );
    });
    if (caughtUp.length === 0) return;
    for (const featureId of caughtUp) {
      const request = gaugeRequests.current[featureId];
      if (request) {
        request.confirmed = {
          id: request.latest,
          gaugeId: serverGaugeFor(featureId)
        };
      }
    }
    setGaugeByFeature((prev) => {
      const next = { ...prev };
      for (const featureId of caughtUp) delete next[featureId];
      return next;
    });
  }, [gaugeByFeature, serverGaugeFor]);

  const persistGauge = useCallback(
    async (featureId: string, gaugeId: string | null) => {
      const request = gaugeRequests.current[featureId] ?? {
        latest: 0,
        settled: true
      };
      gaugeRequests.current[featureId] = request;
      const requestId = request.latest + 1;
      request.latest = requestId;
      request.settled = false;
      setGaugeByFeature((prev) => ({ ...prev, [featureId]: gaugeId }));

      // Wait for this characteristic's previous request; a pick superseded
      // while it waited is never sent.
      const sent = (gaugeQueue.current[featureId] ?? Promise.resolve()).then(
        async () => {
          if (requestId !== request.latest) return null;
          const formData = new FormData();
          formData.set("inspectionId", inspectionId);
          formData.set("inspectionFeatureId", featureId);
          formData.set("gaugeId", gaugeId ?? "");
          const response = await send("gauge", inspectionId, formData);
          const body = (response?.body ?? null) as {
            error?: { message: string } | null;
          } | null;
          return {
            ok: !!response?.ok && !!body && !body.error,
            message: body?.error?.message
          };
        }
      );
      gaugeQueue.current[featureId] = sent.then(() => undefined);
      const result = await sent;
      if (!result) return;
      const { ok } = result;

      if (ok && (!request.confirmed || requestId > request.confirmed.id)) {
        request.confirmed = { id: requestId, gaugeId };
      }
      if (requestId === request.latest) request.settled = true;

      if (!ok) {
        toast.error(result.message ?? t`Failed to record gauge`);
      } else if (gaugeId) {
        const base = recentGaugeIdsRef.current;
        setRecentPicks((prev) => ({
          base,
          ids: [
            gaugeId,
            ...(prev?.base === base ? prev.ids : base).filter(
              (id) => id !== gaugeId
            )
          ].slice(0, RECENT_INSPECTION_GAUGE_LIMIT)
        }));
      }

      // Once the newest pick has answered, show what the server last
      // accepted: that pick if it succeeded, else the newest earlier pick
      // that did, else the loader's value.
      if (request.settled) {
        const shown = request.confirmed
          ? request.confirmed.gaugeId
          : serverGaugeForRef.current(featureId);
        setGaugeByFeature((prev) => ({ ...prev, [featureId]: shown }));
      }
    },
    [inspectionId, send, recentGaugeIdsRef, serverGaugeForRef, t]
  );

  return { gaugeFor, recentGauges, persistGauge };
}

// A key that starts or continues a reading: a digit, a decimal mark, a sign.
function isReadingKey(event: ReactKeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  return /^[\d.,+-]$/.test(event.key);
}

function verdictForKey(event: ReactKeyboardEvent): "true" | "false" | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === "p") return "true";
  if (key === "f") return "false";
  return null;
}

function entryCellsOf(table: HTMLTableElement) {
  return [...table.querySelectorAll<HTMLElement>("[data-entry-cell]")];
}

function focusEntry(cell: HTMLElement | undefined) {
  cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
  cell?.querySelector<HTMLElement>("input, button:not([disabled])")?.focus();
}

// On a go / no-go cell, P records a pass and F a fail, then focus moves on.
function recordVerdictKey(
  event: ReactKeyboardEvent,
  table: HTMLTableElement | null,
  verdict: "true" | "false"
) {
  const cell = (event.target as HTMLElement).closest<HTMLElement>(
    "[data-entry-cell][data-attribute]"
  );
  if (!cell || !table?.contains(cell)) return false;
  event.preventDefault();
  cell
    .querySelector<HTMLButtonElement>(`button[data-verdict="${verdict}"]`)
    ?.click();
  const cells = entryCellsOf(table);
  focusEntry(cells[cells.indexOf(cell) + 1]);
  return true;
}

// Enter / Tab move to the next entry cell, Shift+Tab to the one before.
function moveEntryFocus(
  event: ReactKeyboardEvent,
  table: HTMLTableElement | null
) {
  const target = event.target as HTMLElement;
  // Enter on a Pass/Fail button records that result, then moves on like P /
  // F. Any other button (gauge, Pass all) keeps its native Enter.
  if (event.key === "Enter" && target.tagName === "BUTTON") {
    if (!target.closest("[data-entry-cell][data-attribute]")) return;
    event.preventDefault();
    (target as HTMLButtonElement).click();
  }
  const cell = target.closest<HTMLElement>("[data-entry-cell]");
  if (!cell || !table?.contains(cell)) return;
  const cells = entryCellsOf(table);
  const reverse = event.key === "Tab" && event.shiftKey;
  const next = cells[cells.indexOf(cell) + (reverse ? -1 : 1)];
  if (!next) {
    if (event.key === "Enter") {
      event.preventDefault();
      target.blur();
    }
    return;
  }
  event.preventDefault();
  focusEntry(next);
}

/**
 * Spreadsheet-style entry: Enter/Tab move to the next entry cell in the row,
 * wrapping to the next row; Shift+Tab moves back. Moving focus blurs the
 * input, which commits it.
 */
export function useEntryKeys() {
  const { t } = useLingui();
  const tableRef = useRef<HTMLTableElement>(null);
  // The go / no-go cell a reading was typed into: Enter there records nothing
  // and stays, so a misplaced reading never becomes a pass.
  const strayKeyCellRef = useRef<HTMLElement | null>(null);
  const onKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent) => {
      // An Enter that confirms IME composition (full-width digits) is not a
      // move: it would commit and leave the cell before the text is final.
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      const target = event.target as HTMLElement;
      const isButton = target.tagName === "BUTTON";
      const attributeCell = isButton
        ? target.closest<HTMLElement>("[data-entry-cell][data-attribute]")
        : null;
      if (strayKeyCellRef.current !== attributeCell) {
        strayKeyCellRef.current = null;
      }
      if (attributeCell && isReadingKey(event)) {
        event.preventDefault();
        strayKeyCellRef.current = attributeCell;
        toast.warning(t`This is a pass / fail check. Press P or F.`, {
          id: "inspection-attribute-key"
        });
        return;
      }
      const isEnter = event.key === "Enter";
      if (
        isEnter &&
        attributeCell &&
        strayKeyCellRef.current === attributeCell
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const verdict = verdictForKey(event);
      if (verdict && isButton) {
        if (recordVerdictKey(event, tableRef.current, verdict)) {
          strayKeyCellRef.current = null;
        }
        return;
      }
      if (isEnter || event.key === "Tab") {
        moveEntryFocus(event, tableRef.current);
      }
    },
    [t]
  );

  return { tableRef, onKeyDownCapture };
}

/** How many cells of a characteristic passed and failed. */
export function countVerdicts(
  cellStatus: CellStatus,
  columnCount: number,
  featureId: string
) {
  let passed = 0;
  let failed = 0;
  for (let i = 0; i < columnCount; i++) {
    const status = cellStatus(i, featureId);
    if (status === "Passed") passed += 1;
    if (status === "Failed") failed += 1;
  }
  return { passed, failed, recorded: passed + failed };
}
