// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import type { JSONContent } from "@carbon/react";
import {
  Badge,
  Button,
  cn,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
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
  CorrectionSummary,
  type InstructionsConfig,
  JobOperationRun,
  joinDetails,
  MentionCard,
  MentionCardFigures,
  MentionCardNote,
  type MentionTarget,
  OPERATOR_SCREEN_CONTAINER,
  ScreenHeaderTimer,
  useMeasurementLimits
} from "@carbon/shop-floor/ui";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuCalendarClock,
  LuCircleCheck,
  LuRotateCcw,
  LuSmartphone,
  LuTablet,
  LuTruck
} from "react-icons/lu";
import { useShallow } from "zustand/react/shallow";
import { MethodItemTypeIcon } from "~/components/Icons";
import { useResizeObserver } from "~/hooks/useResizeObserver";
import { useItems } from "~/stores";
import { makeDurations } from "~/utils/duration";
import { getPrivateUrl } from "~/utils/path";
import { correctionStartedBy, stepNumber } from "./corrections";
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
  useMethodEditorStore,
  useOperationNumber,
  useRow
} from "./state/hooks";
import {
  EMPTY_KEYS,
  groupKey,
  isOff,
  type MethodModel,
  operationLabel,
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
  /** Planned time per work type for the sample quantity, in milliseconds: a timer shows for each above 0. */
  planned: { setup: number; labor: number; machine: number };
  /** The whole planned time, in milliseconds. */
  duration: number;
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
    planned: {
      setup: durations.setupDuration,
      labor: durations.laborDuration,
      machine: durations.machineDuration
    },
    duration: durations.duration,
    workInstruction: json(op.workInstruction),
    // The row key is the id: a step added here has no database id yet.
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
  const { operations, opKey, offSelected } = useShownOperation(
    operation,
    onOperation,
    changed
  );
  const [device, setDevice] = useState<Device>("tablet");
  // Each run is a fresh sample job: its key drops what was recorded.
  const [run, setRun] = useState(0);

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
            <SampleScreen opKey={opKey} run={run} />
          </DeviceStage>
        </div>
      ) : (
        <NoOperationNote offSelected={offSelected} />
      )}
    </div>
  );
}

/**
 * The operation on screen: the one selected, else the first a change request
 * changes, else the first. None while the one selected is off.
 */
function useShownOperation(
  operation: RowKey | null,
  onOperation: (operation: RowKey) => void,
  changed: ReadonlySet<RowKey> | undefined
) {
  const allOperations = useChildren(null, "operation");
  // An operation that is off is left off the job: the switcher skips it.
  const operations = useMethodEditor(
    useShallow((s) => allOperations.filter((key) => !isOff(s.model, key)))
  );
  const offSelected =
    operation !== null &&
    allOperations.includes(operation) &&
    !operations.includes(operation);
  const opKey = offSelected
    ? null
    : ((operation && operations.includes(operation) ? operation : null) ??
      operations.find((key) => changed?.has(key)) ??
      operations[0] ??
      null);
  // The editor pane shows the operation on screen: when the preview chose it
  // (nothing was selected, or the selection left it), select it. An operation
  // that is off stays selected, so it can be turned back on.
  useEffect(() => {
    if (opKey && opKey !== operation) onOperation(opKey);
  }, [opKey, operation, onOperation]);
  return { operations, opKey, offSelected };
}

/** The operator's screen for the operation's type, on run `run` of the sample job. */
function SampleScreen({ opKey, run }: { opKey: RowKey; run: number }) {
  const typing = useTyping();
  // With unsaved edits: the screen follows a type changed in the editor.
  const operationType = useMethodEditor((s) => {
    const row = s.model.rows.get(opKey);
    return row
      ? text(rowValues(row, s.model.edits.get(opKey)).operationType)
      : "";
  });
  switch (operationType) {
    case "Outside Processing":
      return <AtTheSupplier />;
    case "Inspection":
      return <SampleInspectionRun key={run} opKey={opKey} typing={typing} />;
    case "Assembly":
      return (
        <SampleAssemblyRun
          key={run}
          opKey={opKey}
          typing={typing}
          renderRecord={renderRecord}
        />
      );
    default:
      return <SampleRun key={run} opKey={opKey} typing={typing} />;
  }
}

function NoOperationNote({ offSelected }: { offSelected: boolean }) {
  return (
    <p className="p-6 text-sm text-muted-foreground">
      {offSelected ? (
        <Trans>
          This operation is invisible. Jobs made from this method leave it out,
          so the shop floor never shows it.
        </Trans>
      ) : (
        <Trans>Add an operation to see it on the shop floor.</Trans>
      )}
    </p>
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
            {/* The operator layout measures this, not the viewport. */}
            <div
              className={cn(
                OPERATOR_SCREEN_CONTAINER,
                "h-full w-full overflow-hidden rounded-[1.25rem] bg-card text-foreground"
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
  const isRunning = labor.since !== null;
  const elapsedOf = (type: WorkType) =>
    labor.banked[type] + (isRunning && labor.workType === type ? running : 0);
  // Each timer starts and pauses on its own; one runs at a time here.
  const press = (type: WorkType) =>
    setLabor((prev) => {
      const now = performance.now();
      const stopped = prev.since === null ? prev : toggleLabor(prev, now);
      if (prev.since !== null && prev.workType === type) return stopped;
      return toggleLabor({ ...stopped, workType: type }, now);
    });
  const notInPreview = () =>
    toast.info(t`The operator's other actions are not in the preview.`);

  const item = labels.items[itemId];
  const itemNumber = item?.readableIdWithRevision ?? SAMPLE_JOB.item;
  const { quantity } = SAMPLE_JOB;
  const elapsed = {
    setup: elapsedOf("Setup"),
    labor: elapsedOf("Labor"),
    machine: elapsedOf("Machine")
  };
  const due = {
    icon: <LuCalendarClock className="text-muted-foreground" />,
    label: t`Due in 3 days`,
    overdue: false
  };
  const materials = useOperationMaterials(opKey);

  return (
    <>
      <JobOperationRun
        tab={tab}
        onTabChange={setTab}
        className="h-full"
        title={SAMPLE_JOB.readableId}
        subtitle={joinDetails(itemNumber, operation.description)}
        // The MES chrome, inert: the preview has nowhere to go back to.
        back={{ label: t`Schedule` }}
        planned={operation.planned}
        elapsed={elapsed}
        active={{
          setup: isRunning && labor.workType === "Setup",
          labor: isRunning && labor.workType === "Labor",
          machine: isRunning && labor.workType === "Machine"
        }}
        renderTimer={(type) => {
          const key = type.toLowerCase() as Lowercase<WorkType>;
          return (
            <ScreenHeaderTimer
              key={type}
              active={isRunning && labor.workType === type}
              elapsedMs={elapsed[key]}
              label={workTypeLabels[type]}
              onClick={() => press(type)}
            />
          );
        }}
        quantity={{ complete: 0, target: quantity, reworked: 0, scrapped: 0 }}
        // The sample job makes nothing: there is no quantity to log.
        logCompletedDisabled
        onLogCompleted={notInPreview}
        actions={{
          onScrap: notInPreview,
          onRework: notInPreview,
          onScrapParts: notInPreview,
          onQualityIssue: notInPreview,
          onNeedMaterial: notInPreview,
          onMaintenance: operation.workCenter ? notInPreview : undefined,
          onFinish: notInPreview
        }}
        facts={{
          customer: SAMPLE_JOB.customer,
          description: operation.description,
          status: {
            icon: (
              <span
                className={cn(
                  "size-2 rounded-full",
                  isRunning ? "bg-emerald-500" : "bg-blue-500"
                )}
              />
            ),
            label: isRunning ? t`In Progress` : t`Ready`
          },
          plannedDurationMs: operation.duration,
          due
        }}
        workInstruction={operation.workInstruction as JSONContent | null}
        procedure={(render) =>
          render({
            steps: operation.steps,
            parameters: operation.parameters,
            instructions: config,
            recordSet: { index: 0 }
          })
        }
        renderMention={renderMention}
        renderRecordedValue={(step, className) => (
          <RecordedValue
            step={step}
            record={records.get(step.id)}
            className={className}
          />
        )}
        summary={{
          title: operation.description,
          itemId: itemNumber,
          timePerPieceMs: elapsed.setup + elapsed.labor + elapsed.machine,
          completed: 0,
          target: quantity,
          scrapped: 0,
          due
        }}
        materials={
          materials ? { content: materials, onIssue: notInPreview } : undefined
        }
      />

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
    </>
  );
}

/**
 * The Details tab's materials: the operation's parts and tools on the
 * method, with their quantity. None: the screen's empty state.
 */
function useOperationMaterials(opKey: RowKey) {
  const labels = useLabels();
  const model = useMethodEditor((s) => s.model);
  const version = useMethodEditor((s) => s.version);
  const rows = useMemo(
    () => {
      const keys = (entity: "material" | "tool") =>
        model.children.get(groupKey(opKey, entity)) ?? EMPTY_KEYS;
      return [
        ...keys("material").map((key) => ({ key, field: "itemId" as const })),
        ...keys("tool").map((key) => ({ key, field: "toolId" as const }))
      ].flatMap(({ key, field }) => {
        const row = model.rows.get(key);
        if (!row) return [];
        const v = rowValues(row, model.edits.get(key));
        const id = text(v[field]);
        return [
          {
            key,
            itemId: id,
            quantity: typeof v.quantity === "number" ? v.quantity : 1,
            unit: text(v.unitOfMeasureCode) || null
          }
        ];
      });
    },
    // `model` changes in place; `version` moves with each change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [model, version, opKey]
  );
  if (rows.length === 0) return null;
  return (
    <div className="w-full overflow-hidden rounded-lg border bg-card">
      {rows.map((row, index) => {
        const label = labels.items[row.itemId];
        return (
          <div
            key={row.key}
            className={cn(
              "flex items-center justify-between gap-4 px-4 py-3",
              index < rows.length - 1 && "border-b"
            )}
          >
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-medium">
                {label?.name ?? row.itemId}
              </span>
              {label?.readableIdWithRevision && (
                <span className="truncate text-sm text-muted-foreground">
                  {label.readableIdWithRevision}
                </span>
              )}
            </div>
            <span className="shrink-0 tabular-nums">
              {row.quantity} {row.unit ?? label?.unitOfMeasureCode ?? ""}
            </span>
          </div>
        );
      })}
    </div>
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

/** Under a step: what the sample operator recorded, as the MES shows it. */
function RecordedValue({
  step,
  record,
  className
}: {
  step: InstructionStep;
  record: SampleRecord | undefined;
  className?: string;
}) {
  if (!record) return null;
  const outOfRange =
    record.numericValue != null &&
    !measurementInRange(record.numericValue, step);
  return (
    <div className={cn("truncate font-medium", className)}>
      {step.type === "Task" ? (
        <span className="inline-flex items-center gap-1 text-sm text-emerald-500">
          <LuCircleCheck aria-hidden />
          <Trans>Completed</Trans>
        </span>
      ) : (
        <p className={cn("text-sm", outOfRange && "text-red-500")}>
          {record.numericValue != null
            ? `${record.numericValue} ${step.unitOfMeasureCode ?? ""}`
            : record.value}
        </p>
      )}
    </div>
  );
}

/** The record window of a step that takes a value, as the MES asks it. */
/** The assembly screen records a step's value in the same dialog. */
const renderRecord = (props: AssemblyRecordProps) => <RecordModal {...props} />;

const NO_OPTIONS: readonly string[] = [];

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
  const store = useMethodEditorStore();
  // The correction the last recorded result starts: the floor asks the
  // operator about it, so the sample job asks too.
  const [started, setStarted] = useState<StartedCorrection | null>(null);
  return (
    <>
      <Modal open={open} onOpenChange={(next) => !next && onClose()}>
        <ModalContent>
          <RecordForm
            key={step.id}
            step={step}
            record={record}
            onClose={onClose}
            onRecord={(next) => {
              onRecord(next);
              setStarted(
                correctionStartedBy(
                  store.getState().model,
                  step.id as RowKey,
                  next
                )
              );
            }}
          />
        </ModalContent>
      </Modal>
      <SampleCorrectionPrompt
        started={started}
        onClose={() => setStarted(null)}
      />
    </>
  );
}

type StartedCorrection = { correction: RowKey; reason: string };

/**
 * The floor's "Start a correction?" prompt, on the sample job: what the
 * operator is asked after a result the method sends to a correction. Nothing
 * starts; both answers close it.
 */
function SampleCorrectionPrompt({
  started,
  onClose
}: {
  started: StartedCorrection | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const correction = useMethodEditor(
    useShallow((s) => {
      const row = started ? s.model.rows.get(started.correction) : undefined;
      if (!row || !started) return null;
      const v = rowValues(row, s.model.edits.get(started.correction));
      const target =
        typeof v.targetOperation === "string"
          ? (v.targetOperation as RowKey)
          : null;
      return {
        name: text(v.name),
        returnTo: text(v.returnTo),
        // An operation that is gone has no label: the floor says so too.
        targetOperation:
          (target &&
            s.model.rows.has(target) &&
            operationLabel(s.model, target)) ||
          null,
        targetStep:
          typeof v.targetStep === "string"
            ? stepNumber(s.model, v.targetStep as RowKey)
            : null,
        maxAttempts: typeof v.maxAttempts === "number" ? v.maxAttempts : null
      };
    })
  );
  const reason = started?.reason ?? "";
  return (
    <Modal
      open={started !== null && correction !== null}
      onOpenChange={(next) => !next && onClose()}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Start a correction?</Trans>
          </ModalTitle>
          <ModalDescription>
            {t`"${reason}" calls for a correction on this unit.`}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          {correction && (
            // The sample unit has run no correction yet.
            <CorrectionSummary {...correction} uses={0} />
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" size="lg" onClick={onClose}>
            <Trans>No correction</Trans>
          </Button>
          <Button
            size="lg"
            onClick={() => {
              onClose();
              toast.info(t`On a job, the unit now runs this correction.`);
            }}
          >
            <Trans>Start correction</Trans>
          </Button>
        </ModalFooter>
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
  // A List step's options, as the editor holds them: the operator picks one,
  // and the pick is what can start a correction. The step's id is its row key.
  const options = useMethodEditor(
    useShallow((s) => {
      if (step.type !== "List") return NO_OPTIONS;
      const row = s.model.rows.get(step.id as RowKey);
      const listValues = row
        ? rowValues(row, s.model.edits.get(step.id as RowKey)).listValues
        : null;
      return Array.isArray(listValues)
        ? listValues.filter((v): v is string => typeof v === "string")
        : NO_OPTIONS;
    })
  );
  const isList = options.length > 0;
  // Empty until recorded: a prefilled 0 could be recorded as a real value.
  const [numeric, setNumeric] = useState(record?.numericValue ?? Number.NaN);
  const [value, setValue] = useState(record?.value ?? "");
  const outOfRange =
    isMeasurement &&
    !Number.isNaN(numeric) &&
    !measurementInRange(numeric, step);
  const canRecord = isMeasurement
    ? !Number.isNaN(numeric)
    : isList
      ? value !== ""
      : true;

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
        ) : isList ? (
          <Select value={value || undefined} onValueChange={setValue}>
            <SelectTrigger size="lg" aria-label={step.name}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
