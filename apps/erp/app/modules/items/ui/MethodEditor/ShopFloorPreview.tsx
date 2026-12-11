// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import {
  Badge,
  Button,
  cn,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  NumberField,
  NumberInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  TabsContent,
  ToggleGroup,
  ToggleGroupItem,
  toast
} from "@carbon/react";
import {
  type InstructionParameter,
  type InstructionStep,
  materialForItem,
  measurementInRange,
  type StepType
} from "@carbon/shop-floor";
import {
  Dock,
  DockActions,
  DockBody,
  DockFacts,
  DockStart,
  type InstructionsConfig,
  InstructionsProvider,
  MentionCard,
  MentionCardFigures,
  MentionCardNote,
  type MentionTarget,
  OPERATOR_SCREEN_CONTAINER,
  OperationContext,
  OperationFact,
  OperationInstructions,
  OperatorScreen,
  OperatorScreenHeader,
  OperatorScreenTabs,
  PauseButton,
  PlayButton,
  StepRow,
  useMeasurementLimits,
  WorkTypeToggle
} from "@carbon/shop-floor/ui";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuCalendarClock,
  LuChevronLeft,
  LuCircleCheck,
  LuClipboardCheck,
  LuRotateCcw,
  LuSmartphone,
  LuSquareUser,
  LuTablet,
  LuTruck
} from "react-icons/lu";
import { MethodItemTypeIcon } from "~/components/Icons";
import { useResizeObserver } from "~/hooks/useResizeObserver";
import { useItems } from "~/stores";
import { getPrivateUrl } from "~/utils/path";
import {
  type AssemblyRecordProps,
  SampleAssemblyRun
} from "./ShopFloorPreview.assembly";
import { SampleInspectionRun } from "./ShopFloorPreview.inspection";
import {
  DEVICES,
  type Device,
  IDLE_LABOR,
  SAMPLE_JOB,
  type SampleLabor,
  type SampleRecord,
  toggleLabor,
  type WorkType
} from "./ShopFloorPreview.sample";
import { useElapsed } from "./ShopFloorPreview.timer";
import {
  useChildren,
  useLabels,
  useMethodEditor,
  useOperationNumber,
  useRow
} from "./state/hooks";
import {
  EMPTY_KEYS,
  groupKey,
  type MethodModel,
  type RowKey,
  rowValues
} from "./state/model";
import { type Typing, useTyping } from "./state/typing";

/**
 * The operator's screen for one operation, drawn by `@carbon/shop-floor` as
 * the MES draws it, on a sample job. In the method editor it takes the list's
 * pane (`ShopFloorPane`) and the editor beside it edits what it shows; a
 * change request under review opens it read only (`ShopFloorPreview`). What
 * the user records on it is kept until it closes, never saved.
 */
export function ShopFloorPreview({
  open,
  onOpenChange,
  changed
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Operations a change request changes: marked in the switcher, the first shown first. */
  changed?: ReadonlySet<RowKey>;
}) {
  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent
        size="xxxlarge"
        className="h-[calc(100dvh-2rem)] max-h-none max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
      >
        <ReviewPreview changed={changed} />
      </ModalContent>
    </Modal>
  );
}

function ReviewPreview({
  changed
}: {
  changed: ReadonlySet<RowKey> | undefined;
}) {
  const [picked, setPicked] = useState<RowKey | null>(null);
  return (
    <PreviewStage
      operation={picked}
      onOperation={setPicked}
      changed={changed}
      title={
        <ModalTitle>
          <Trans>Shop floor preview</Trans>
        </ModalTitle>
      }
      // Room for the modal's close button.
      className="py-3 pr-16 pl-6"
    />
  );
}

/**
 * The preview in the method editor's list pane. It shows the selected row's
 * operation; picking another selects it, so the editor beside it follows.
 */
export function ShopFloorPane({
  operation,
  onOperation,
  toolbar
}: {
  operation: RowKey | null;
  onOperation: (operation: RowKey) => void;
  /** The pane's own buttons, first in its toolbar. */
  toolbar?: ReactNode;
}) {
  return (
    <PreviewStage
      operation={operation}
      onOperation={onOperation}
      toolbar={toolbar}
      title={
        <h2 className="text-sm font-semibold whitespace-nowrap">
          <Trans>Shop floor preview</Trans>
        </h2>
      }
      className="px-3 py-2"
    />
  );
}

type OperatorOperation = {
  description: string;
  workCenter: string | null;
  /** Planned times: a timer type shows when its time is above 0. */
  setupTime: number;
  laborTime: number;
  machineTime: number;
  workInstruction: Json | null;
  steps: InstructionStep[];
  parameters: InstructionParameter[];
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const numberOrNull = (value: unknown) =>
  typeof value === "number" ? value : null;
const json = (value: unknown) =>
  value && typeof value === "object" ? (value as Json) : null;

/** The operation as the operator sees it, from the store's rows with their edits and the text being typed. */
function readOperation(
  model: MethodModel,
  workCenters: Readonly<Record<string, string>>,
  opKey: RowKey,
  typing: Typing | null
): OperatorOperation {
  const values = (key: RowKey) => {
    const row = model.rows.get(key);
    const shown = row ? rowValues(row, model.edits.get(key)) : {};
    return typing?.key === key
      ? { ...shown, [typing.field]: typing.value }
      : shown;
  };
  const children = (parent: RowKey, entity: "step" | "parameter" | "slide") =>
    model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;

  const op = values(opKey);
  return {
    description: text(op.description),
    workCenter: workCenters[text(op.workCenterId)] ?? null,
    setupTime: Number(op.setupTime ?? 0) || 0,
    laborTime: Number(op.laborTime ?? 0) || 0,
    machineTime: Number(op.machineTime ?? 0) || 0,
    workInstruction: json(op.workInstruction),
    // The row key is the id: a step added here has no database id yet.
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
        slides: children(key, "slide").map((slideKey, slideIndex) => {
          const slide = values(slideKey);
          return {
            id: slideKey,
            imagePath: text(slide.imagePath) || null,
            caption: text(slide.caption) || null,
            sortOrder: slideIndex,
            annotations: slide.annotations
          };
        })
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

/** The toolbar (operation, device, start again) over the device frame. */
function PreviewStage({
  operation,
  onOperation,
  changed,
  title,
  toolbar,
  className
}: {
  operation: RowKey | null;
  onOperation: (operation: RowKey) => void;
  changed?: ReadonlySet<RowKey>;
  title: ReactNode;
  toolbar?: ReactNode;
  className?: string;
}) {
  const { t } = useLingui();
  const operations = useChildren(null, "operation");
  const [device, setDevice] = useState<Device>("tablet");
  // Each run is a fresh sample job: its key drops what was recorded.
  const [run, setRun] = useState(0);
  const typing = useTyping();

  const opKey =
    (operation && operations.includes(operation) ? operation : null) ??
    operations.find((key) => changed?.has(key)) ??
    operations[0] ??
    null;
  // With unsaved edits: the screen follows a type changed in the editor.
  const operationType = useMethodEditor((s) => {
    const row = opKey ? s.model.rows.get(opKey) : undefined;
    return row
      ? text(rowValues(row, s.model.edits.get(opKey!)).operationType)
      : "";
  });

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <div
        className={cn(
          "flex flex-wrap items-center gap-2 border-b border-border",
          className
        )}
      >
        {toolbar}
        {title}
        <Badge variant="yellow" className="hidden @min-[44rem]:inline-flex">
          <Trans>Sample job · nothing is recorded</Trans>
        </Badge>
        <div className="ml-auto flex items-center gap-2">
          {operations.length > 0 && (
            <OperationSwitcher
              operations={operations}
              value={opKey}
              onChange={onOperation}
              changed={changed}
            />
          )}
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={device}
            aria-label={t`Device`}
            onValueChange={(value) => value && setDevice(value as Device)}
          >
            <ToggleGroupItem value="tablet" aria-label={t`Tablet`}>
              <LuTablet aria-hidden />
            </ToggleGroupItem>
            <ToggleGroupItem value="phone" aria-label={t`Phone`}>
              <LuSmartphone aria-hidden />
            </ToggleGroupItem>
          </ToggleGroup>
          <Button
            variant="secondary"
            leftIcon={<LuRotateCcw />}
            aria-label={t`Start the sample job again`}
            onClick={() => setRun((n) => n + 1)}
          >
            <span className="hidden @min-[52rem]:inline">
              <Trans>Start again</Trans>
            </span>
          </Button>
        </div>
      </div>
      {opKey ? (
        <div className="grid min-h-0 flex-1">
          <DeviceStage device={device}>
            {operationType === "Outside Processing" ? (
              <AtTheSupplier />
            ) : operationType === "Inspection" ? (
              <SampleInspectionRun key={run} opKey={opKey} typing={typing} />
            ) : operationType === "Assembly" ? (
              <SampleAssemblyRun
                key={run}
                opKey={opKey}
                typing={typing}
                renderRecord={renderRecord}
              />
            ) : (
              <SampleRun key={run} opKey={opKey} typing={typing} />
            )}
          </DeviceStage>
        </div>
      ) : (
        <p className="p-6 text-sm text-muted-foreground">
          <Trans>Add an operation to see it on the shop floor.</Trans>
        </p>
      )}
    </div>
  );
}

function OperationSwitcher({
  operations,
  value,
  onChange,
  changed
}: {
  operations: readonly RowKey[];
  value: RowKey | null;
  onChange: (key: RowKey) => void;
  changed: ReadonlySet<RowKey> | undefined;
}) {
  const { t } = useLingui();
  return (
    <Select
      value={value ?? undefined}
      onValueChange={(key) => onChange(key as RowKey)}
    >
      <SelectTrigger size="sm" className="w-56" aria-label={t`Operation`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {operations.map((key) => (
          <OperationOption
            key={key}
            opKey={key}
            isChanged={changed?.has(key) ?? false}
          />
        ))}
      </SelectContent>
    </Select>
  );
}

function OperationOption({
  opKey,
  isChanged
}: {
  opKey: RowKey;
  isChanged: boolean;
}) {
  const number = useOperationNumber(opKey);
  const { t } = useLingui();
  const description = text(useRow(opKey)?.values.description);
  const label = description
    ? t`Op ${number} · ${description}`
    : t`Op ${number}`;
  return (
    <SelectItem value={opKey}>
      {isChanged ? t`${label} · changed` : label}
    </SelectItem>
  );
}

/* ----------------------------------------------------------------------------
 * The device: a frame at the device's own size, scaled to fit the stage.
 * -------------------------------------------------------------------------- */

const BEZEL = 12;

function DeviceStage({
  device,
  children
}: {
  device: Device;
  children: ReactNode;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const box = useResizeObserver(stageRef)?.contentRect;
  const { width, height } = DEVICES[device];
  const outer = { width: width + 2 * BEZEL, height: height + 2 * BEZEL };
  const scale = box
    ? Math.min(1, box.width / outer.width, box.height / outer.height)
    : 0;

  return (
    <div className="min-h-0 min-w-0 bg-muted/40 p-6">
      <div
        ref={stageRef}
        className="flex h-full w-full items-center justify-center"
      >
        {/* The box takes the scaled size, so the stage centers what shows.
            `overflow-clip`, not hidden: the unscaled frame overflows it, and a
            step row's scrollIntoView must not scroll the box. */}
        <div
          className={cn(
            "shrink-0 overflow-clip rounded-[1.5rem] shadow-xl",
            !box && "invisible"
          )}
          style={{
            width: outer.width * scale,
            height: outer.height * scale
          }}
        >
          <div
            className="origin-top-left rounded-[2rem] bg-neutral-900 dark:bg-neutral-700"
            style={{
              width: outer.width,
              height: outer.height,
              padding: BEZEL,
              transform: `scale(${scale})`
            }}
          >
            {/* The operator layout measures this, not the viewport. The
                dock's width is the MES's own. */}
            <div
              className={cn(
                OPERATOR_SCREEN_CONTAINER,
                "h-full w-full overflow-hidden rounded-[1.25rem] bg-card text-foreground [--controls-width:220px]"
              )}
            >
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** What the MES does with subcontracted work: it never reaches the floor. */
function AtTheSupplier() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <LuTruck aria-hidden className="size-8 text-muted-foreground" />
      <p className="text-base font-medium">
        <Trans>Outside processing runs at the supplier</Trans>
      </p>
      <p className="max-w-sm text-sm text-muted-foreground text-pretty">
        <Trans>
          Operators never see this operation on the shop floor: it is not on
          their schedule, and it cannot be started.
        </Trans>
      </p>
    </div>
  );
}

/* ----------------------------------------------------------------------------
 * The sample job: what the operator did, kept for this run only.
 * -------------------------------------------------------------------------- */

const NO_RECORDS: ReadonlyMap<string, SampleRecord> = new Map();

function SampleRun({
  opKey,
  typing
}: {
  opKey: RowKey;
  typing: Typing | null;
}) {
  const { t } = useLingui();
  const model = useMethodEditor((s) => s.model);
  const version = useMethodEditor((s) => s.version);
  const labels = useLabels();
  const itemId = useMethodEditor((s) => s.head.root.itemId);
  const shownTyping = useDeferredValue(typing);
  const operation = useMemo(
    () => readOperation(model, labels.workCenters, opKey, shownTyping),
    // `model` changes in place; `version` moves with each change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [model, version, labels, opKey, shownTyping]
  );

  const [tab, setTab] = useState("procedure");
  const [records, setRecords] = useState(NO_RECORDS);
  const [labor, setLabor] = useState<SampleLabor>(IDLE_LABOR);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [recording, setRecording] = useState<InstructionStep | null>(null);
  const [recordOpen, setRecordOpen] = useState(false);
  const running = useElapsed(labor.since);

  const setRecord = useCallback(
    (stepId: string, record: SampleRecord | null) =>
      setRecords((prev) => {
        const next = new Map(prev);
        if (record) next.set(stepId, record);
        else next.delete(stepId);
        return next;
      }),
    []
  );

  const renderMention = useCallback(
    (target: MentionTarget) => <PreviewMention target={target} opKey={opKey} />,
    [opKey]
  );

  const config = useMemo<InstructionsConfig>(
    () => ({
      records,
      recordIndex: 0,
      userId: SAMPLE_JOB.operator.id,
      onRecord: (step) => {
        setRecording(step);
        setRecordOpen(true);
      },
      onComplete: (step) =>
        setRecord(step.id, { createdBy: SAMPLE_JOB.operator.id }),
      onDelete: (step) => setRecord(step.id, null),
      resolveImageUrl: getPrivateUrl,
      renderMention
    }),
    [records, setRecord, renderMention]
  );

  const workTypeLabels: Record<WorkType, string> = {
    Setup: t`Setup`,
    Labor: t`Labor`,
    Machine: t`Machine`
  };
  // The operation's own times decide which timers it has, as on the MES.
  const durations = {
    setupDuration: operation.setupTime,
    laborDuration: operation.laborTime,
    machineDuration: operation.machineTime
  };
  const durationOf: Record<WorkType, number> = {
    Setup: operation.setupTime,
    Labor: operation.laborTime,
    Machine: operation.machineTime
  };
  const available = (["Labor", "Setup", "Machine"] as const).filter(
    (type) => durationOf[type] > 0
  );
  const workType = available.includes(labor.workType)
    ? labor.workType
    : (available[0] ?? labor.workType);
  const isRunning = labor.since !== null;
  const elapsed = labor.banked[workType] + (isRunning ? running : 0);
  const toggle = () =>
    setLabor((prev) => toggleLabor({ ...prev, workType }, performance.now()));
  const notInPreview = () =>
    toast.info(t`The operator's other actions are not in the preview.`);

  const item = labels.items[itemId];
  const done = operation.steps.filter((step) => records.has(step.id)).length;
  const stepCount = operation.steps.length;
  const { quantity } = SAMPLE_JOB;

  return (
    <OperatorScreen value={tab} onValueChange={setTab} className="h-full">
      <div className="[grid-area:header] flex min-w-0 flex-col">
        <OperatorScreenHeader
          leading={
            // The MES chrome, inert: the preview has nowhere to go back to.
            <Button
              variant="ghost"
              leftIcon={<LuChevronLeft />}
              className="pl-2"
              isDisabled
            >
              <Trans>Schedule</Trans>
            </Button>
          }
        >
          <OperatorScreenTabs modelDisabled />
        </OperatorScreenHeader>
      </div>

      <OperationContext
        className="[grid-area:context]"
        leading={
          <span className="shrink-0 font-semibold op-max-md:hidden">
            {SAMPLE_JOB.readableId}
          </span>
        }
      >
        <OperationFact
          icon={<LuSquareUser className="text-muted-foreground" />}
          label={t`Customer:`}
          className="op-max-md:order-3"
        >
          {SAMPLE_JOB.customer}
        </OperationFact>
        {operation.description && (
          <OperationFact
            icon={<LuClipboardCheck className="text-muted-foreground" />}
            className="op-max-md:order-4"
          >
            {operation.description}
          </OperationFact>
        )}
        <OperationFact
          icon={
            <span
              className={cn(
                "size-2 rounded-full",
                isRunning ? "bg-emerald-500" : "bg-blue-500"
              )}
            />
          }
          className="shrink-0 op-max-md:order-1"
        >
          {isRunning ? t`In Progress` : t`Ready`}
        </OperationFact>
        <OperationFact
          icon={<LuCalendarClock className="text-muted-foreground" />}
          className="shrink-0 op-max-md:order-2"
        >
          {t`Due in 3 days`}
        </OperationFact>
      </OperationContext>
      <Separator className="[grid-area:sep]" />

      <TabsContent
        value="details"
        className="[grid-area:main] mt-0 h-full min-h-0 overflow-y-auto"
      >
        <div className="flex flex-col gap-4 p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold">
                {item?.name ?? SAMPLE_JOB.item}
              </p>
              {operation.workCenter && (
                <p className="text-sm text-muted-foreground">
                  {operation.workCenter}
                </p>
              )}
            </div>
            <p className="shrink-0 text-lg font-semibold tabular-nums">
              <Trans>0 of {quantity}</Trans>
            </p>
          </div>
          {operation.steps.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-foreground">
                <Trans>
                  {done} of {stepCount} steps complete
                </Trans>
              </p>
              <InstructionsProvider {...config}>
                <div className="rounded-lg border">
                  {operation.steps.map((step, index) => (
                    <StepRow
                      key={step.id}
                      step={step}
                      stepNumber={index + 1}
                      className={
                        index === operation.steps.length - 1
                          ? "border-none"
                          : ""
                      }
                    >
                      <RecordedValue
                        step={step}
                        record={records.get(step.id)}
                      />
                    </StepRow>
                  ))}
                </div>
              </InstructionsProvider>
            </div>
          )}
        </div>
      </TabsContent>
      <TabsContent
        value="model"
        className="[grid-area:main] mt-0 h-full min-h-0"
      />
      <TabsContent
        value="procedure"
        className="[grid-area:main] mt-0 flex h-full min-h-0"
      >
        <OperationInstructions
          {...config}
          steps={operation.steps}
          parameters={operation.parameters}
          workInstruction={operation.workInstruction}
        />
      </TabsContent>
      <TabsContent
        value="chat"
        className="[grid-area:main] mt-0 flex h-full min-h-0 items-center justify-center p-6 text-sm text-muted-foreground"
      >
        <Trans>No notes on this operation yet.</Trans>
      </TabsContent>

      <Dock
        className="[grid-area:dock]"
        collapsed={dockCollapsed}
        onCollapsedChange={setDockCollapsed}
      >
        <DockBody>
          <DockFacts
            workCenter={operation.workCenter}
            item={item?.readableIdWithRevision ?? SAMPLE_JOB.item}
          />
          <WorkTypeToggle
            active={{
              setup: isRunning && workType === "Setup",
              labor: isRunning && workType === "Labor",
              machine: isRunning && workType === "Machine"
            }}
            operation={durations}
            value={workType}
            onChange={(next) =>
              // A running timer keeps its type until it is paused.
              !isRunning &&
              setLabor((prev) => ({ ...prev, workType: next as WorkType }))
            }
            className="min-w-0 flex-1 op-lg:flex-none op-max-md:basis-full"
          />
          <DockStart
            running={
              isRunning
                ? {
                    workType: workTypeLabels[workType],
                    elapsed: formatDurationMilliseconds(elapsed, {
                      style: "short"
                    })
                  }
                : null
            }
            idleLabel={t`Start ${workTypeLabels[workType].toLowerCase()}`}
          >
            {isRunning ? (
              <PauseButton
                type="button"
                workType={workTypeLabels[workType]}
                onClick={toggle}
              />
            ) : (
              <PlayButton
                type="button"
                workType={workTypeLabels[workType]}
                onClick={toggle}
              />
            )}
          </DockStart>
          <DockActions
            complete="log"
            // The sample job makes nothing: there is no quantity to log.
            completeDisabled
            onComplete={notInPreview}
            onMore={notInPreview}
          />
        </DockBody>
      </Dock>

      {recording && (
        <RecordModal
          open={recordOpen}
          step={recording}
          record={records.get(recording.id)}
          onClose={() => setRecordOpen(false)}
          onRecord={(record) => {
            setRecord(recording.id, record);
            setRecordOpen(false);
          }}
        />
      )}
    </OperatorScreen>
  );
}

type MentionableRow = {
  itemId: string | null;
  jobOperationId: RowKey | null;
  quantity: number;
  unit: string | null;
};

/** The method's parts (its own, then each operation's) and tools, with their edits. */
function mentionableRows(model: MethodModel): MentionableRow[] {
  const rows: MentionableRow[] = [];
  const children = (parent: RowKey | null, entity: "material" | "tool") =>
    model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
  const add = (key: RowKey, field: "itemId" | "toolId") => {
    const row = model.rows.get(key);
    if (!row) return;
    const v = rowValues(row, model.edits.get(key));
    rows.push({
      itemId: text(v[field]) || null,
      jobOperationId: model.parent.get(key) ?? null,
      quantity: typeof v.quantity === "number" ? v.quantity : 1,
      unit: text(v.unitOfMeasureCode) || null
    });
  };
  for (const key of children(null, "material")) add(key, "itemId");
  for (const op of model.children.get(groupKey(null, "operation")) ??
    EMPTY_KEYS) {
    for (const key of children(op, "material")) add(key, "itemId");
    for (const key of children(op, "tool")) add(key, "toolId");
  }
  return rows;
}

/**
 * A part or tool a step or the work instruction mentions, as the MES card
 * shows it: the method's own row for it, with no stock, issue or scrap.
 */
function PreviewMention({
  target,
  opKey
}: {
  target: MentionTarget;
  opKey: RowKey;
}) {
  const { t } = useLingui();
  const labels = useLabels();
  const [items] = useItems();
  const model = useMethodEditor((s) => s.model);
  const version = useMethodEditor((s) => s.version);
  const rows = useMemo(
    () => mentionableRows(model),
    // `model` changes in place; `version` moves with each change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [model, version]
  );
  const label = labels.items[target.itemId];
  const item = items.find((i) => i.id === target.itemId);
  const row = materialForItem(rows, target.itemId, opKey);

  return (
    <MentionCard
      name={label?.name ?? item?.name ?? target.label ?? ""}
      number={label?.readableIdWithRevision ?? item?.readableIdWithRevision}
      type={item?.type}
      tracking={
        item?.itemTrackingType === "Serial"
          ? "Serial"
          : item?.itemTrackingType === "Batch"
            ? "Batch"
            : null
      }
      fallbackIcon={
        <MethodItemTypeIcon
          type={item?.type ?? "Part"}
          className="size-16 text-muted-foreground/40"
        />
      }
    >
      {row ? (
        <MentionCardFigures
          required={row.quantity}
          issued={null}
          unit={row.unit ?? label?.unitOfMeasureCode}
        />
      ) : (
        <MentionCardNote>{t`Not a part or tool of this method.`}</MentionCardNote>
      )}
    </MentionCard>
  );
}

/** Beside a step on the Details tab: what was recorded, by whom. */
function RecordedValue({
  step,
  record
}: {
  step: InstructionStep;
  record: SampleRecord | undefined;
}) {
  if (!record) return null;
  const operatorName = SAMPLE_JOB.operator.name;
  const outOfRange =
    record.numericValue != null &&
    !measurementInRange(record.numericValue, step);
  return (
    <div className="ml-auto flex min-w-0 flex-col items-end text-right">
      <span
        className={cn(
          "text-sm font-medium",
          outOfRange ? "text-red-500" : "text-emerald-500"
        )}
      >
        {step.type === "Task" ? (
          <Trans>Completed</Trans>
        ) : record.numericValue != null ? (
          `${record.numericValue} ${step.unitOfMeasureCode ?? ""}`
        ) : (
          record.value
        )}
        {outOfRange && (
          <>
            {" · "}
            <Trans>out of range</Trans>
          </>
        )}
      </span>
      <span className="text-xs text-muted-foreground">
        <Trans>{operatorName} · just now</Trans>
      </span>
    </div>
  );
}

/** The record window of a step that takes a value, as the MES asks it. */
/** The assembly screen records a step's value in the same dialog. */
const renderRecord = (props: AssemblyRecordProps) => <RecordModal {...props} />;

function RecordModal({
  open,
  step,
  record,
  onClose,
  onRecord
}: {
  open: boolean;
  step: InstructionStep;
  record: SampleRecord | undefined;
  onClose: () => void;
  onRecord: (record: SampleRecord) => void;
}) {
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        <RecordForm
          key={step.id}
          step={step}
          record={record}
          onClose={onClose}
          onRecord={onRecord}
        />
      </ModalContent>
    </Modal>
  );
}

function RecordForm({
  step,
  record,
  onClose,
  onRecord
}: {
  step: InstructionStep;
  record: SampleRecord | undefined;
  onClose: () => void;
  onRecord: (record: SampleRecord) => void;
}) {
  const { t } = useLingui();
  const limits = useMeasurementLimits(step);
  const isMeasurement = step.type === "Measurement";
  // Empty until recorded: a prefilled 0 could be recorded as a real value.
  const [numeric, setNumeric] = useState(record?.numericValue ?? Number.NaN);
  const [value, setValue] = useState(record?.value ?? "");
  const outOfRange =
    isMeasurement &&
    !Number.isNaN(numeric) &&
    !measurementInRange(numeric, step);
  const canRecord = isMeasurement ? !Number.isNaN(numeric) : true;

  // The sample records in memory: nothing is posted, so Enter and the button share one handler.
  const save = () => {
    if (!canRecord) return;
    onRecord({
      createdBy: SAMPLE_JOB.operator.id,
      ...(isMeasurement ? { numericValue: numeric } : { value })
    });
  };

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        save();
      }}
      className="flex flex-col"
    >
      <ModalHeader>
        <ModalTitle>{step.name}</ModalTitle>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-2">
        {isMeasurement ? (
          <NumberField
            aria-label={
              step.unitOfMeasureCode
                ? `${step.name} (${step.unitOfMeasureCode})`
                : step.name
            }
            value={numeric}
            onChange={setNumeric}
          >
            <NumberInput size="lg" className="tabular-nums" />
          </NumberField>
        ) : (
          <Input
            size="lg"
            aria-label={step.name}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        {isMeasurement && limits && (
          <p
            className={cn(
              "text-sm",
              outOfRange ? "text-red-500" : "text-muted-foreground"
            )}
          >
            {outOfRange ? t`Out of range. ${limits}` : limits}
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          size="lg"
          isDisabled={!canRecord}
          onClick={save}
          rightIcon={<LuCircleCheck />}
        >
          <Trans>Record</Trans>
        </Button>
      </ModalFooter>
    </form>
  );
}
