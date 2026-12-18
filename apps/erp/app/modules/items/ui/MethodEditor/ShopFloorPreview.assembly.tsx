// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { Button, IconButton, ImageZoomViewer, toast } from "@carbon/react";
import {
  assemblyBarItems,
  type InstructionStep,
  measurementInRange,
  type StepType
} from "@carbon/shop-floor";
import {
  AssemblyBody,
  AssemblyBottomBar,
  AssemblyCount,
  AssemblyCurrentStep,
  AssemblyDetails,
  AssemblyHeader,
  AssemblyHeaderButton,
  AssemblyJobPanel,
  AssemblyMain,
  AssemblyParameterRow,
  AssemblyPartInfo,
  AssemblyPartRow,
  AssemblyPhoneContext,
  AssemblyProgress,
  AssemblyReference,
  AssemblyScreen,
  AssemblySection,
  AssemblySidebar,
  type AssemblySlide,
  AssemblyStatus,
  AssemblyStatusRow,
  type AssemblyStepFilter,
  AssemblyStepActions,
  AssemblyStepDone,
  AssemblyStepPrimary,
  AssemblyStepsBar,
  AssemblyStepsBarUnitPager,
  AssemblyTab,
  AssemblyTabs,
  AssemblyTimerButton,
  AssemblyTimerRows,
  AssemblyToolRow,
  AssemblyUnitNavigator,
  referenceImage,
  type SlideAnnotation,
  useAssemblyReference
} from "@carbon/shop-floor/ui";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type CSSProperties,
  type ReactNode,
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuCheck,
  LuCirclePlus,
  LuEllipsisVertical,
  LuFlag,
  LuPackageX
} from "react-icons/lu";
import { useResizeObserver } from "~/hooks/useResizeObserver";
import { useItems } from "~/stores";
import { getPrivateUrl } from "~/utils/path";
import {
  NO_UNIT_RECORDS,
  pressTimer,
  type UnitRecords,
  withRecord
} from "./ShopFloorPreview.assembly.sample";
import {
  IDLE_LABOR,
  SAMPLE_JOB,
  type SampleLabor,
  type SampleRecord,
  type WorkType
} from "./ShopFloorPreview.sample";
import { useElapsed } from "./ShopFloorPreview.timer";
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
  return {
    description: text(op.description),
    workCenter: workCenters[text(op.workCenterId)] ?? null,
    planned: {
      Setup: Number(op.setupTime ?? 0) || 0,
      Labor: Number(op.laborTime ?? 0) || 0,
      Machine: Number(op.machineTime ?? 0) || 0
    },
    // The row key is the id: a row added here has no database id yet.
    steps: children(opKey, "step").map((key, index) => {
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
        }))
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

/**
 * The MES assembly screen for an operation of type Assembly, drawn by
 * `@carbon/shop-floor` on the sample job. The caller frames it (`DeviceStage`)
 * and keys it by run. Steps, slides, parts, tools and parameters follow the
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

  const [tab, setTab] = useState<"details" | "chat">("details");
  const [stepIndex, setStepIndex] = useState(0);
  const [unit, setUnit] = useState(0);
  const [records, setRecords] = useState<UnitRecords>(NO_UNIT_RECORDS);
  const [labor, setLabor] = useState<SampleLabor>(IDLE_LABOR);
  const [stepFilter, setStepFilter] = useState<AssemblyStepFilter>("all");
  const [showPins, setShowPins] = useState(true);
  const [recordOpen, setRecordOpen] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  const running = useElapsed(labor.since);
  const elapsedId = useId();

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
  const doneCount = steps.filter((s) => recordOf(s)).length;
  const record = step ? recordOf(step) : undefined;

  const [selected, setSelected] = useAssemblyReference({
    step: currentStep,
    slideCount: step?.slides.length ?? 0,
    playbackAvailable: false
  });

  const notInPreview = () =>
    toast.info(t`The operator's other actions are not in the preview.`);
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
    return {
      key: m.key,
      usedHere: stepLinks.has(m.key),
      methodType: m.methodType,
      part: {
        description: label?.name ?? item?.name ?? "",
        itemReadableId:
          label?.readableIdWithRevision ?? item?.readableIdWithRevision,
        quantity: stepLinks.get(m.key) ?? m.quantity,
        quantityIssued: 0,
        requiresSerialTracking: item?.itemTrackingType === "Serial",
        requiresBatchTracking: item?.itemTrackingType === "Batch"
      }
    };
  });
  // Nothing is ever issued on the sample job: a tracked part of the step waits for its scan.
  const pendingScans =
    step && !record
      ? parts.filter(
          ({ usedHere, part }) =>
            usedHere &&
            (part.requiresSerialTracking || part.requiresBatchTracking) &&
            part.quantity > 0
        ).length
      : 0;

  const annotations =
    typeof selected === "number"
      ? (step?.slides[selected]?.annotations ?? [])
      : [];
  const toolNames = new Map<string, string>();
  for (const tool of stepTools) {
    if (tool.toolId) {
      const name = labels.items[tool.toolId]?.name ?? itemOf(tool.toolId)?.name;
      if (name) toolNames.set(tool.toolId, name);
    }
  }
  const pinsByTool = new Map<string, number[]>();
  annotations.forEach((pin, i) => {
    if (!pin.toolId) return;
    pinsByTool.set(pin.toolId, [...(pinsByTool.get(pin.toolId) ?? []), i + 1]);
  });

  const workTypeLabels: Record<WorkType, string> = {
    Setup: t`Setup`,
    Labor: t`Labor`,
    Machine: t`Machine`
  };
  const timedTypes = WORK_TYPES.filter((type) => operation.planned[type] > 0);
  const headerWorkTypes: WorkType[] =
    timedTypes.length > 0 ? timedTypes : ["Labor"];
  const isRunning = (type: WorkType) =>
    labor.since !== null && labor.workType === type;
  const elapsedOf = (type: WorkType) =>
    labor.banked[type] + (isRunning(type) ? running : 0);
  const elapsed = {
    Setup: elapsedOf("Setup"),
    Labor: elapsedOf("Labor"),
    Machine: elapsedOf("Machine")
  };

  const units = Array.from({ length: SAMPLE_JOB.quantity }, (_, index) => ({
    index,
    entity: null
  }));
  const unitIsRecorded = (u: number) =>
    steps.length > 0 && steps.every((s) => recordOf(s, u));
  const unitHasBadResult = (u: number) =>
    steps.some((s) => isBad(s, recordOf(s, u)));

  const label = labels.items[itemId];
  const itemLabel = label?.readableIdWithRevision ?? SAMPLE_JOB.item;
  const goToStep = (index: number) =>
    setStepIndex(Math.max(0, Math.min(index, steps.length - 1)));
  const goToUnit = (index: number) =>
    setUnit(Math.max(0, Math.min(index, units.length - 1)));

  const currentValue =
    !step || !record || step.type === "Task"
      ? null
      : record.numericValue != null
        ? `${record.numericValue} ${step.unitOfMeasureCode ?? ""}`.trim()
        : (record.value ?? null);

  const renderStepsBar = (className?: string) => (
    <AssemblyStepsBar
      className={className}
      steps={steps.map((s) => {
        const r = recordOf(s);
        return { id: s.id, name: s.name, done: !!r, bad: isBad(s, r) };
      })}
      items={assemblyBarItems(steps, () => null)}
      currentStep={currentStep}
      filter={stepFilter}
      onFilterChange={setStepFilter}
      onGoToStep={goToStep}
      trailing={
        <AssemblyStepsBarUnitPager
          index={unit}
          noneSelected={false}
          count={units.length}
          maxIndex={units.length - 1}
          onGoToUnit={goToUnit}
        />
      }
    />
  );

  const primary = !step ? null : record ? (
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
      <AssemblyScreen className="h-full">
        {/* The MES draws an app bar on phones instead; the preview keeps one header. */}
        <AssemblyHeader
          title={itemLabel}
          description={operation.description}
          actions={
            <>
              <AssemblyHeaderButton
                onClick={notInPreview}
                className="hidden op-lg:flex"
              >
                <LuFlag className="size-4" />
                <Trans>Flag issue</Trans>
              </AssemblyHeaderButton>
              <AssemblyHeaderButton
                onClick={notInPreview}
                className="hidden op-lg:flex"
              >
                <LuPackageX className="size-4" />
                <Trans>Scrap parts</Trans>
              </AssemblyHeaderButton>
              <AssemblyHeaderButton
                onClick={notInPreview}
                className="op-max-md:hidden"
              >
                <LuCheck className="size-4" />
                <Trans>Complete</Trans>
              </AssemblyHeaderButton>
              <AssemblyHeaderButton
                variant="icon"
                aria-label={t`More actions`}
                onClick={notInPreview}
              >
                <LuEllipsisVertical className="size-4" />
              </AssemblyHeaderButton>
              {headerWorkTypes.map((type) => (
                <AssemblyTimerButton
                  key={type}
                  type="button"
                  workTypeLabel={workTypeLabels[type]}
                  active={isRunning(type)}
                  elapsedMs={elapsed[type]}
                  elapsedId={`${elapsedId}-${type}`}
                  disabled={false}
                  onClick={() =>
                    setLabor((prev) =>
                      pressTimer(prev, type, performance.now())
                    )
                  }
                />
              ))}
            </>
          }
        />

        {renderStepsBar("op-max-md:hidden")}
        {tab === "chat" && (
          <AssemblyPhoneContext
            itemId={itemLabel}
            stepsBar={steps.length > 0 ? renderStepsBar("border-b-0") : null}
          />
        )}

        <AssemblyBody>
          <AssemblyJobPanel>
            <AssemblyPartInfo itemId={itemLabel} description={label?.name} />
            <AssemblyProgress>
              <AssemblyTimerRows
                planned={operation.planned}
                elapsed={elapsed}
                running={isRunning}
              />
              <AssemblyCount
                label={<Trans>Quantity</Trans>}
                done={0}
                total={SAMPLE_JOB.quantity}
                segments={[{ value: 0, className: "bg-emerald-500" }]}
              />
              {steps.length > 0 && (
                <AssemblyCount
                  label={<Trans>Steps</Trans>}
                  done={doneCount}
                  total={steps.length}
                />
              )}
            </AssemblyProgress>
            <AssemblyUnitNavigator
              units={units}
              currentUnitIndex={unit}
              maxNavigableIndex={units.length - 1}
              title={<Trans>Units</Trans>}
              labelByEntity={false}
              unitHasBadResult={unitHasBadResult}
              unitIsRecorded={unitIsRecorded}
              onSelectUnit={goToUnit}
            />
            <AssemblyStatus>
              <AssemblyStatusRow
                label={<Trans>Job</Trans>}
                value={SAMPLE_JOB.readableId}
                mono
              />
              {operation.description && (
                <AssemblyStatusRow
                  label={<Trans>Operation</Trans>}
                  value={operation.description}
                />
              )}
              <AssemblyStatusRow
                label={<Trans>Status</Trans>}
                value={labor.since !== null ? t`In Progress` : t`Ready`}
              />
            </AssemblyStatus>
          </AssemblyJobPanel>

          <AssemblyMain>
            <AssemblyTabs label={t`Assembly view`}>
              <AssemblyTab
                active={tab === "details"}
                onClick={() => setTab("details")}
              >
                <Trans>Instructions</Trans>
              </AssemblyTab>
              <AssemblyTab
                active={tab === "chat"}
                onClick={() => setTab("chat")}
              >
                <Trans>Notes</Trans>
              </AssemblyTab>
            </AssemblyTabs>

            {tab === "chat" ? (
              <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
                <Trans>No notes on this operation yet.</Trans>
              </div>
            ) : (
              <AssemblyDetails>
                <AssemblyPhoneContext
                  itemId={itemLabel}
                  stepsBar={
                    steps.length > 0 ? renderStepsBar("border-b-0") : null
                  }
                />
                <AssemblyReference
                  selected={selected}
                  onSelect={setSelected}
                  slides={step?.slides ?? []}
                  finishedImage={null}
                  toolNameById={toolNames}
                  showPins={showPins}
                  onShowPinsChange={setShowPins}
                  onOpenImage={() => setImageOpen(true)}
                />
                <AssemblyCurrentStep
                  step={step}
                  number={currentStep + 1}
                  done={!!record}
                  bad={step ? isBad(step, record) : false}
                  value={currentValue}
                />
              </AssemblyDetails>
            )}
          </AssemblyMain>

          <AssemblySidebar
            footer={
              <AssemblyStepActions
                pendingScans={pendingScans}
                isLastStep={
                  steps.length === 0 || currentStep >= steps.length - 1
                }
                onSkip={() => goToStep(currentStep + 1)}
              >
                {primary}
              </AssemblyStepActions>
            }
          >
            <AssemblySection
              title={<Trans>Parts</Trans>}
              scrollable={parts.length > 0}
              action={
                <IconButton
                  aria-label={t`Issue another material`}
                  variant="ghost"
                  size="lg"
                  icon={<LuCirclePlus />}
                  onClick={notInPreview}
                />
              }
            >
              {parts.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {parts.map(({ key, usedHere, methodType, part }) => (
                    <AssemblyPartRow
                      key={key}
                      part={part}
                      usedHere={usedHere}
                      unitIndex={unit}
                      onIssue={notInPreview}
                      onScrap={
                        methodType === "Pull from Inventory"
                          ? notInPreview
                          : undefined
                      }
                    />
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-xs text-muted-foreground">
                    <Trans>No materials assigned</Trans>
                  </p>
                  <Button
                    variant="secondary"
                    leftIcon={<LuPackageX />}
                    onClick={notInPreview}
                  >
                    <Trans>Scrap parts</Trans>
                  </Button>
                </div>
              )}
            </AssemblySection>

            {stepTools.length > 0 && (
              <AssemblySection title={<Trans>Tools</Trans>} scrollable>
                <div className="flex flex-col gap-1.5">
                  {stepTools.map((tool) => {
                    const item = tool.toolId
                      ? labels.items[tool.toolId]
                      : undefined;
                    return (
                      <AssemblyToolRow
                        key={tool.key}
                        name={item?.name ?? itemOf(tool.toolId)?.name}
                        readableId={item?.readableIdWithRevision}
                        quantity={tool.quantity}
                        pins={
                          tool.toolId ? pinsByTool.get(tool.toolId) : undefined
                        }
                      />
                    );
                  })}
                </div>
              </AssemblySection>
            )}

            {operation.parameters.length > 0 ? (
              <AssemblySection title={<Trans>Parameters</Trans>}>
                {operation.parameters.map((p) => (
                  <AssemblyParameterRow
                    key={p.id}
                    name={p.key}
                    value={p.value}
                  />
                ))}
              </AssemblySection>
            ) : null}
          </AssemblySidebar>
        </AssemblyBody>

        {/* Phones: the completing action in thumb reach. */}
        <AssemblyBottomBar>
          <Button
            size="lg"
            leftIcon={<LuCheck />}
            onClick={notInPreview}
            className="h-12 flex-1"
          >
            <Trans>Complete</Trans>
          </Button>
        </AssemblyBottomBar>

        <ImageZoomViewer
          open={imageOpen}
          src={referenceImage(selected, step?.slides ?? [], null)}
          caption={
            typeof selected === "number"
              ? step?.slides[selected]?.caption
              : null
          }
          annotations={[...annotations]}
          toolNameById={toolNames}
          onClose={() => setImageOpen(false)}
        />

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
      </AssemblyScreen>
    </div>
  );
}
