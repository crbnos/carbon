// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { toast } from "@carbon/react";
import {
  assemblyBarItems,
  type InstructionStep,
  measurementInRange,
  type StepType,
  type TimedEvent
} from "@carbon/shop-floor";
import {
  AssemblyRun,
  type AssemblySlide,
  AssemblyStepDone,
  AssemblyStepPrimary,
  joinDetails,
  ScreenAppBarBack,
  ScreenHeaderBack,
  ScreenHeaderTimer,
  type SlideAnnotation,
  useEventTotals
} from "@carbon/shop-floor/ui";
import { distinctItemText } from "@carbon/utils/items";
import { getLocalTimeZone, now } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type CSSProperties,
  type ReactNode,
  useDeferredValue,
  useMemo,
  useRef,
  useState
} from "react";
import { useResizeObserver } from "~/hooks/useResizeObserver";
import { useItems } from "~/stores";
import { makeDurations } from "~/utils/duration";
import { getPrivateUrl } from "~/utils/path";
import {
  kitPartsOfStep,
  NO_UNIT_RECORDS,
  pressTimer,
  type SampleKitPart,
  type UnitRecords,
  withRecord
} from "./ShopFloorPreview.assembly.sample";
import {
  SAMPLE_JOB,
  type SampleRecord,
  type WorkType
} from "./ShopFloorPreview.sample";
import { useLabels, useMethodEditor } from "./state/hooks";
import {
  EMPTY_KEYS,
  EMPTY_LINKS,
  groupKey,
  type MethodModel,
  type RowKey,
  rowValues
} from "./state/model";
import type { Typing } from "./state/typing";

const NO_SCANS: ReadonlySet<string> = new Set();

/** What the record window of a step that takes a value gets: the preview's own `RecordModal` takes these props. */
export type AssemblyRecordProps = {
  open: boolean;
  step: RecordableStep;
  record: SampleRecord | undefined;
  onClose: () => void;
  onRecord: (record: SampleRecord) => void;
};

/** A step the record window takes: it never reads the slides. */
export type RecordableStep = Omit<InstructionStep, "slides">;

type AssemblyStep = RecordableStep & {
  slides: AssemblySlide[];
  /** The operation's part and tool rows this step links to, with a part link's quantity. */
  links: readonly { target: RowKey; quantity: number | null }[];
  /** The kit parts placed at this step, issued earlier with their kit. */
  kitParts: readonly SampleKitPart[];
};

type AssemblyMaterial = {
  key: RowKey;
  itemId: string | null;
  quantity: number;
  methodType: string;
};

type AssemblyOperation = {
  description: string;
  workCenter: string | null;
  planned: Record<WorkType, number>;
  steps: AssemblyStep[];
  materials: AssemblyMaterial[];
  tools: { key: RowKey; toolId: string | null; quantity: number }[];
  parameters: { id: string; key: string; value: string }[];
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const numberOrNull = (value: unknown) =>
  typeof value === "number" ? value : null;
const json = (value: unknown) =>
  value && typeof value === "object" ? (value as Json) : null;

/** The assembly operation as the operator sees it, from the store's rows with their edits and the text being typed. */
function readAssemblyOperation(
  model: MethodModel,
  workCenters: Readonly<Record<string, string>>,
  opKey: RowKey,
  typing: Typing | null
): AssemblyOperation {
  const values = (key: RowKey) => {
    const row = model.rows.get(key);
    const shown = row ? rowValues(row, model.edits.get(key)) : {};
    return typing?.key === key
      ? { ...shown, [typing.field]: typing.value }
      : shown;
  };
  const children = (
    parent: RowKey,
    entity: "step" | "parameter" | "slide" | "tool" | "material"
  ) => model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;

  const op = values(opKey);
  const durations = makeDurations({
    setupTime: Number(op.setupTime ?? 0) || 0,
    setupUnit: text(op.setupUnit) || undefined,
    laborTime: Number(op.laborTime ?? 0) || 0,
    laborUnit: text(op.laborUnit) || undefined,
    machineTime: Number(op.machineTime ?? 0) || 0,
    machineUnit: text(op.machineUnit) || undefined,
    operationQuantity: SAMPLE_JOB.quantity
  });
  return {
    description: text(op.description),
    workCenter: workCenters[text(op.workCenterId)] ?? null,
    // In milliseconds for the sample job's quantity, by each time's unit.
    planned: {
      Setup: durations.setupDuration,
      Labor: durations.laborDuration,
      Machine: durations.machineDuration
    },
    // The row key is the id: a row added here has no database id yet.
    // A step that is off is left off the job, so the operator never sees it.
    steps: children(opKey, "step")
      .filter((key) => values(key).active !== false)
      .map((key, index) => {
        const step = values(key);
        return {
          id: key,
          name: text(step.name),
          type: (step.type as StepType | null) ?? "Task",
          description: json(step.description),
          minValue: numberOrNull(step.minValue),
          maxValue: numberOrNull(step.maxValue),
          unitOfMeasureCode: text(step.unitOfMeasureCode) || null,
          sortOrder: index,
          slides: children(key, "slide").map((slideKey) => {
            const slide = values(slideKey);
            const imagePath = text(slide.imagePath) || null;
            const url = imagePath ? getPrivateUrl(imagePath) : null;
            // The store holds no model files: a model slide has nothing to load.
            return text(slide.modelUploadId)
              ? {
                  id: slideKey,
                  kind: "model" as const,
                  url: null,
                  thumbnail: null,
                  caption: text(slide.caption) || null
                }
              : {
                  id: slideKey,
                  kind: "image" as const,
                  url,
                  thumbnail: url,
                  caption: text(slide.caption) || null,
                  annotations: Array.isArray(slide.annotations)
                    ? (slide.annotations as SlideAnnotation[])
                    : null
                };
          }),
          links: (model.links.get(key) ?? EMPTY_LINKS).map((link) => ({
            target: link.target,
            quantity: link.quantity
          })),
          kitParts: kitPartsOfStep(model, key)
        };
      }),
    materials: children(opKey, "material").map((key) => {
      const material = values(key);
      return {
        key,
        itemId: text(material.itemId) || null,
        quantity: typeof material.quantity === "number" ? material.quantity : 1,
        methodType: text(material.methodType)
      };
    }),
    tools: children(opKey, "tool").map((key) => {
      const tool = values(key);
      return {
        key,
        toolId: text(tool.toolId) || null,
        quantity: typeof tool.quantity === "number" ? tool.quantity : 1
      };
    }),
    parameters: children(opKey, "parameter").map((key) => {
      const parameter = values(key);
      return {
        id: key,
        key: text(parameter.key),
        value: text(parameter.value)
      };
    })
  };
}

const WORK_TYPES: readonly WorkType[] = ["Setup", "Labor", "Machine"];

/** A header timer on the sample clock. It ticks on its own, so the screen does not re-render each second. */
function SampleTimer({
  events,
  type,
  label,
  onPress
}: {
  events: TimedEvent[];
  type: WorkType;
  label: string;
  onPress: () => void;
}) {
  const totals = useEventTotals(events);
  const key =
    type === "Setup" ? "setup" : type === "Labor" ? "labor" : "machine";
  return (
    <ScreenHeaderTimer
      label={label}
      active={events.some((e) => !e.endTime && e.type === type)}
      elapsedMs={totals[key]}
      onClick={onPress}
    />
  );
}

/**
 * The MES assembly screen for an operation of type Assembly: the package's
 * `AssemblyRun` on the sample job. The caller frames it (`DeviceStage`) and
 * keys it by run. Steps, slides, parts, tools and parameters follow the
 * editor, unsaved edits and typing included; what the operator records and
 * times is kept for the run only. A step that takes a value opens
 * `renderRecord`; without it, Record says the window is not in the preview.
 */
export function SampleAssemblyRun({
  opKey,
  typing,
  renderRecord
}: {
  opKey: RowKey;
  typing: Typing | null;
  renderRecord?: (props: AssemblyRecordProps) => ReactNode;
}) {
  const { t } = useLingui();
  const model = useMethodEditor((s) => s.model);
  const version = useMethodEditor((s) => s.version);
  const labels = useLabels();
  const [items] = useItems();
  const itemId = useMethodEditor((s) => s.head.root.itemId);
  const shownTyping = useDeferredValue(typing);
  const operation = useMemo(
    () => readAssemblyOperation(model, labels.workCenters, opKey, shownTyping),
    // `model` changes in place; `version` moves with each change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [model, version, labels, opKey, shownTyping]
  );

  const [stepIndex, setStepIndex] = useState(0);
  const [unit, setUnit] = useState(0);
  const [records, setRecords] = useState<UnitRecords>(NO_UNIT_RECORDS);
  const [events, setEvents] = useState<TimedEvent[]>([]);
  const [recordOpen, setRecordOpen] = useState(false);
  // The tracked parts the sample operator scanned, by unit and part line.
  const [scanned, setScanned] = useState<ReadonlySet<string>>(NO_SCANS);

  // The frame, not the browser, is the operator's viewport: the media's
  // heights read it through `--op-vh`.
  const screenRef = useRef<HTMLDivElement>(null);
  const screenHeight = useResizeObserver(screenRef)?.contentRect.height;
  const frameStyle = screenHeight
    ? ({ "--op-vh": `${screenHeight / 100}px` } as CSSProperties)
    : undefined;

  const { steps } = operation;
  // A step deleted in the editor moves the screen to the last one left.
  const currentStep = Math.min(stepIndex, Math.max(0, steps.length - 1));
  const step = steps[currentStep] ?? null;
  const unitRecords = records.get(unit);
  const recordOf = (s: RecordableStep, u = unit) =>
    (u === unit ? unitRecords : records.get(u))?.get(s.id);
  const isBad = (s: RecordableStep, record: SampleRecord | undefined) =>
    s.type === "Measurement" &&
    record?.numericValue != null &&
    !measurementInRange(record.numericValue, s);
  const record = step ? recordOf(step) : undefined;

  const notInPreview = () =>
    toast.info(t`The operator's other actions are not in the preview.`);
  const inert = { onSelect: notInPreview };
  const setRecord = (stepId: string, next: SampleRecord | null) =>
    setRecords((prev) => withRecord(prev, unit, stepId, next));

  // Parts: this step's, then (first step only) those no step links to.
  const linkedTargets = new Set(
    steps.flatMap((s) => s.links.map((link) => link.target))
  );
  const stepLinks = new Map<RowKey, number | null>(
    step?.links.map((link) => [link.target, link.quantity] as const)
  );
  const visibleMaterials = operation.materials
    .filter(
      (m) =>
        stepLinks.has(m.key) || (currentStep === 0 && !linkedTargets.has(m.key))
    )
    .sort(
      (a, b) => (stepLinks.has(a.key) ? 0 : 1) - (stepLinks.has(b.key) ? 0 : 1)
    );
  const stepTools = operation.tools.filter(
    (tool) => !linkedTargets.has(tool.key) || stepLinks.has(tool.key)
  );
  const itemOf = (id: string | null) =>
    id ? items.find((item) => item.id === id) : undefined;
  const parts = visibleMaterials.map((m) => {
    const item = itemOf(m.itemId);
    const label = m.itemId ? labels.items[m.itemId] : undefined;
    const quantity = stepLinks.get(m.key) ?? m.quantity;
    const tracked =
      item?.itemTrackingType === "Serial" || item?.itemTrackingType === "Batch";
    const scanKey = `${unit}:${m.key}`;
    return {
      key: m.key,
      usedHere: stepLinks.has(m.key),
      part: {
        description: label?.name ?? item?.name ?? "",
        itemReadableId:
          label?.readableIdWithRevision ?? item?.readableIdWithRevision,
        quantity,
        quantityIssued: scanned.has(scanKey) ? quantity : 0,
        requiresSerialTracking: item?.itemTrackingType === "Serial",
        requiresBatchTracking: item?.itemTrackingType === "Batch"
      },
      // A tracked part's scan is mocked: the sample unit takes it, so the
      // step can be finished as it is on the floor. Other issues are not.
      onIssue: tracked
        ? () => {
            setScanned((prev) => new Set(prev).add(scanKey));
            toast.info(t`Sample scan: the part is issued to this unit.`);
          }
        : notInPreview,
      onScrap: m.methodType === "Pull from Inventory" ? notInPreview : undefined
    };
  });
  // The kit parts placed at this step: read only, as the kit line issued them.
  const kitParts = (step?.kitParts ?? []).map((k) => {
    const label = labels.items[k.itemId];
    const kit = k.kitItemId ? labels.items[k.kitItemId] : undefined;
    return {
      key: k.key,
      name: label?.name ?? itemOf(k.itemId)?.name,
      readableId:
        label?.readableIdWithRevision ??
        itemOf(k.itemId)?.readableIdWithRevision,
      quantity: k.quantity,
      kitReadableId:
        kit?.readableIdWithRevision ??
        itemOf(k.kitItemId)?.readableIdWithRevision ??
        "",
      kitOperationOrder: k.kitOperationOrder
    };
  });
  // A tracked part of the step waits for its scan, until the sample scan issues it.
  const pendingScans =
    step && !record
      ? parts.filter(
          ({ usedHere, part }) =>
            usedHere &&
            (part.requiresSerialTracking || part.requiresBatchTracking) &&
            part.quantity > part.quantityIssued
        ).length
      : 0;

  const workTypeLabels: Record<WorkType, string> = {
    Setup: t`Setup`,
    Labor: t`Labor`,
    Machine: t`Machine`
  };
  const timedTypes = WORK_TYPES.filter((type) => operation.planned[type] > 0);
  // With no planned time the MES still offers a Labor timer.
  const headerWorkTypes: WorkType[] =
    timedTypes.length > 0 ? timedTypes : ["Labor"];

  const units = Array.from({ length: SAMPLE_JOB.quantity }, (_, index) => ({
    index,
    entity: null
  }));
  const goToStep = (index: number) =>
    setStepIndex(Math.max(0, Math.min(index, steps.length - 1)));
  const goToUnit = (index: number) =>
    setUnit(Math.max(0, Math.min(index, units.length - 1)));

  const label = labels.items[itemId];
  const itemLabel = label?.readableIdWithRevision ?? SAMPLE_JOB.item;
  const currentValue =
    !step || !record || step.type === "Task"
      ? null
      : record.numericValue != null
        ? `${record.numericValue} ${step.unitOfMeasureCode ?? ""}`.trim()
        : (record.value ?? null);

  const stepAction = !step ? null : record ? (
    <AssemblyStepDone
      recordedValue={currentValue !== null}
      canUndo={record.createdBy === SAMPLE_JOB.operator.id}
      onUndo={() => setRecord(step.id, null)}
    />
  ) : (
    <AssemblyStepPrimary
      task={step.type === "Task"}
      disabled={pendingScans > 0}
      onClick={() => {
        if (step.type === "Task")
          setRecord(step.id, { createdBy: SAMPLE_JOB.operator.id });
        else if (renderRecord) setRecordOpen(true);
        else notInPreview();
      }}
    />
  );

  return (
    <div ref={screenRef} className="h-full" style={frameStyle}>
      <AssemblyRun
        className="h-full"
        title={SAMPLE_JOB.readableId}
        subtitle={joinDetails(
          itemLabel,
          distinctItemText(itemLabel, label?.name) ? label?.name : null,
          operation.description
        )}
        appBarSubtitle={t`Schedule`}
        // The MES chrome, inert: the preview has nowhere to go back to.
        back={<ScreenHeaderBack label={t`Schedule`} onClick={notInPreview} />}
        appBarBack={<ScreenAppBarBack onClick={notInPreview} />}
        workTypes={headerWorkTypes}
        renderTimer={(type) => (
          <SampleTimer
            events={events}
            type={type}
            label={workTypeLabels[type]}
            onPress={() =>
              setEvents((prev) =>
                pressTimer(prev, type, now(getLocalTimeZone()))
              )
            }
          />
        )}
        onComplete={notInPreview}
        actions={{
          scrap: inert,
          rework: inert,
          scrapParts: inert,
          qualityIssue: inert,
          needMaterial: inert,
          maintenance: operation.workCenter ? inert : undefined,
          markDone: inert
        }}
        steps={steps.map((s) => {
          const r = recordOf(s);
          return { id: s.id, name: s.name, done: !!r, bad: isBad(s, r) };
        })}
        barItems={assemblyBarItems(steps, () => null)}
        currentStep={currentStep}
        onGoToStep={goToStep}
        timeBudget={{
          events,
          setupDuration: operation.planned.Setup,
          laborDuration: operation.planned.Labor,
          machineDuration: operation.planned.Machine
        }}
        units={{
          list: units,
          current: unit,
          maxIndex: units.length - 1,
          title: <Trans>Units</Trans>,
          labelByEntity: false,
          completed: 0,
          rework: 0,
          scrap: 0,
          total: SAMPLE_JOB.quantity,
          hasBadResult: (u) => steps.some((s) => isBad(s, recordOf(s, u))),
          isRecorded: (u) =>
            steps.length > 0 && steps.every((s) => recordOf(s, u)),
          onGoTo: goToUnit
        }}
        phoneItemId={itemLabel}
        notes={
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            <Trans>No notes on this operation yet.</Trans>
          </div>
        }
        reference={{ slides: step?.slides ?? [], finishedImage: null }}
        step={step}
        stepDone={!!record}
        stepBad={step ? isBad(step, record) : false}
        stepValue={currentValue}
        stepAction={stepAction}
        pendingScans={pendingScans}
        kitParts={kitParts}
        parts={parts}
        unitIndex={unit}
        issueOther={inert}
        tools={stepTools.map((tool) => {
          const item = tool.toolId ? labels.items[tool.toolId] : undefined;
          return {
            key: tool.key,
            itemId: tool.toolId,
            name: item?.name ?? itemOf(tool.toolId)?.name,
            readableId: item?.readableIdWithRevision,
            quantity: tool.quantity
          };
        })}
        parameters={operation.parameters.map((p) => ({
          key: p.id,
          name: p.key,
          value: p.value
        }))}
      >
        {step && renderRecord
          ? renderRecord({
              open: recordOpen,
              step,
              record,
              onClose: () => setRecordOpen(false),
              onRecord: (next) => {
                setRecord(step.id, next);
                setRecordOpen(false);
              }
            })
          : null}
      </AssemblyRun>
    </div>
  );
}
