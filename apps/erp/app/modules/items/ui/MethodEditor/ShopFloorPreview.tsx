// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import {
  Badge,
  Button,
  cn,
  Input,
  type JSONContent,
  Label,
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToggleGroup,
  ToggleGroupItem,
  useInterval
} from "@carbon/react";
import { Editor } from "@carbon/react/Editor";
import {
  type InstructionParameter,
  type InstructionStep,
  measurementInRange,
  type StepType
} from "@carbon/shop-floor";
import {
  type InstructionsConfig,
  InstructionsProvider,
  OPERATOR_SCREEN_CONTAINER,
  OperationInstructions,
  StepRow,
  useMeasurementLimits
} from "@carbon/shop-floor/ui";
import { formatClock } from "@carbon/utils/duration";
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
import { FaPause, FaPlay } from "react-icons/fa";
import {
  LuCalendarClock,
  LuChevronDown,
  LuChevronLeft,
  LuChevronRight,
  LuCircleCheck,
  LuClipboardCheck,
  LuPlus,
  LuRotateCcw,
  LuSmartphone,
  LuSquareUser,
  LuTablet
} from "react-icons/lu";
import { useImageUpload } from "~/hooks/useImageUpload";
import { useResizeObserver } from "~/hooks/useResizeObserver";
import { procedureStepType } from "~/modules/shared/shared.models";
import { valuesEqual } from "~/modules/shared/shared.utils";
import { getPrivateUrl } from "~/utils/path";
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

/**
 * The operator's screen for one operation, drawn by `@carbon/shop-floor` as
 * the MES draws it, on a sample job beside a compact editor of the operation.
 * What the user records on it is kept until the sheet closes, never saved.
 */
export function ShopFloorPreview({
  open,
  onOpenChange,
  operation,
  changed,
  readOnly = false
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The operation to show first; null shows the method's first. */
  operation: RowKey | null;
  /** Operations a change request changes: marked in the switcher. */
  changed?: ReadonlySet<RowKey>;
  /** No editor beside the screen: a request under review is not edited here. */
  readOnly?: boolean;
}) {
  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent
        size="xxxlarge"
        className="h-[calc(100dvh-2rem)] max-h-none max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
      >
        <PreviewBody
          operation={operation}
          changed={changed}
          readOnly={readOnly}
        />
      </ModalContent>
    </Modal>
  );
}

/** Text being typed on the left, shown on the screen before it commits on blur. */
type Typing = { key: RowKey; field: string; value: unknown };

type OperatorOperation = {
  description: string;
  workCenter: string | null;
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

function PreviewBody({
  operation,
  changed,
  readOnly
}: {
  operation: RowKey | null;
  changed: ReadonlySet<RowKey> | undefined;
  readOnly: boolean;
}) {
  const { t } = useLingui();
  const operations = useChildren(null, "operation");
  const [picked, setPicked] = useState<RowKey | null>(null);
  const [device, setDevice] = useState<Device>("tablet");
  // Each run is a fresh sample job: its key drops what was recorded.
  const [run, setRun] = useState(0);
  const [typing, setTyping] = useState<Typing | null>(null);

  const opKey =
    [picked, operation].find((key) => key && operations.includes(key)) ??
    operations.find((key) => changed?.has(key)) ??
    operations[0] ??
    null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b py-3 pl-6 pr-16">
        <ModalTitle>
          <Trans>Shop floor preview</Trans>
        </ModalTitle>
        <Badge variant="yellow">
          <Trans>Sample job · nothing is recorded</Trans>
        </Badge>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {operations.length > 0 && (
            <OperationSwitcher
              operations={operations}
              value={opKey}
              onChange={setPicked}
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
            onClick={() => setRun((n) => n + 1)}
          >
            <Trans>Start the sample job again</Trans>
          </Button>
        </div>
      </div>
      {opKey ? (
        <div
          className={cn(
            "grid min-h-0 flex-1",
            readOnly
              ? "grid-cols-1"
              : "grid-cols-[minmax(18rem,26rem)_minmax(0,1fr)]"
          )}
        >
          {!readOnly && <OperationEditor opKey={opKey} onType={setTyping} />}
          <DeviceStage device={device}>
            <SampleRun key={run} opKey={opKey} typing={typing} />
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
 * The editor: the same store as the inspector, so both show the same edits.
 * -------------------------------------------------------------------------- */

type OnType = (typing: Typing | null) => void;

/** Sets a field when it differs from what the row shows, so a blur with nothing changed adds no undo step. */
function useCommit(onType: OnType) {
  const setFields = useMethodEditor((s) => s.setFields);
  return useCallback(
    (key: RowKey, field: string, current: unknown, value: unknown) => {
      onType(null);
      if (!valuesEqual(current, value)) setFields(key, { [field]: value });
    },
    [onType, setFields]
  );
}

function OperationEditor({ opKey, onType }: { opKey: RowKey; onType: OnType }) {
  const { t } = useLingui();
  const steps = useChildren(opKey, "step");
  const create = useMethodEditor((s) => s.create);
  const row = useRow(opKey);
  const commit = useCommit(onType);
  if (!row) return null;

  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto border-r p-4 scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
      <InstructionEditor
        label={t`Work instruction`}
        value={row.values.workInstruction}
        onType={(value) =>
          onType({ key: opKey, field: "workInstruction", value })
        }
        onCommit={(value) =>
          commit(opKey, "workInstruction", row.values.workInstruction, value)
        }
      />
      <div className="flex flex-col gap-2">
        <Label>
          <Trans>Steps</Trans>
        </Label>
        <ol className="flex flex-col gap-2">
          {steps.map((key, index) => (
            <StepEditor
              key={key}
              stepKey={key}
              number={index + 1}
              onType={onType}
            />
          ))}
        </ol>
        <Button
          variant="secondary"
          leftIcon={<LuPlus />}
          className="self-start"
          onClick={() =>
            create({
              entity: "step",
              parent: opKey,
              fields: { name: t`Step ${steps.length + 1}`, type: "Task" }
            })
          }
        >
          <Trans>Add step</Trans>
        </Button>
      </div>
    </div>
  );
}

function StepEditor({
  stepKey,
  number,
  onType
}: {
  stepKey: RowKey;
  number: number;
  onType: OnType;
}) {
  const { t } = useLingui();
  const row = useRow(stepKey);
  const setFields = useMethodEditor((s) => s.setFields);
  // Undo and redo move it, so the uncontrolled inputs show the values they set.
  const resetKey = useMethodEditor((s) => s.resetKey);
  const commit = useCommit(onType);
  const [showInstruction, setShowInstruction] = useState(false);
  if (!row) return null;
  const { values } = row;
  const name = text(values.name);
  const type = (values.type as StepType | null) ?? "Task";
  const limit = (field: "minValue" | "maxValue", label: string) => (
    <NumberField
      aria-label={label}
      defaultValue={numberOrNull(values[field]) ?? undefined}
      onChange={(value) =>
        commit(
          stepKey,
          field,
          values[field],
          Number.isNaN(value) ? null : value
        )
      }
    >
      <NumberInput size="sm" placeholder={label} className="tabular-nums" />
    </NumberField>
  );

  return (
    <li key={resetKey} className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <span className="w-5 shrink-0 text-xs tabular-nums text-muted-foreground">
          {number}
        </span>
        <Input
          size="sm"
          aria-label={t`Name of step ${number}`}
          defaultValue={name}
          className="min-w-0 flex-1"
          onChange={(e) =>
            onType({ key: stepKey, field: "name", value: e.target.value })
          }
          onBlur={(e) => {
            const next = e.target.value.trim();
            // A step needs a name: an emptied field keeps the one it had.
            if (next) commit(stepKey, "name", name, next);
            else {
              onType(null);
              e.target.value = name;
            }
          }}
        />
        <Select
          value={type}
          onValueChange={(next) => setFields(stepKey, { type: next })}
        >
          <SelectTrigger
            size="sm"
            className="w-32 shrink-0"
            aria-label={t`Type of step ${number}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {procedureStepType.map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {type === "Measurement" && (
        <div className="grid grid-cols-[1fr_1fr_5rem] gap-2 pl-7">
          {limit("minValue", t`Minimum`)}
          {limit("maxValue", t`Maximum`)}
          <Input
            size="sm"
            aria-label={t`Unit of step ${number}`}
            placeholder={t`Unit`}
            defaultValue={text(values.unitOfMeasureCode)}
            className="min-w-0"
            onBlur={(e) =>
              commit(
                stepKey,
                "unitOfMeasureCode",
                values.unitOfMeasureCode,
                e.target.value.trim() || null
              )
            }
          />
        </div>
      )}
      <button
        type="button"
        aria-expanded={showInstruction}
        onClick={() => setShowInstruction((open) => !open)}
        className="ml-7 flex items-center gap-1 self-start rounded-md py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        {showInstruction ? (
          <LuChevronDown aria-hidden />
        ) : (
          <LuChevronRight aria-hidden />
        )}
        <Trans>Instruction</Trans>
      </button>
      {showInstruction && (
        <div className="pl-7">
          <InstructionEditor
            label={t`Instruction of step ${number}`}
            value={values.description}
            onType={(value) =>
              onType({ key: stepKey, field: "description", value })
            }
            onCommit={(value) =>
              commit(stepKey, "description", values.description, value)
            }
          />
        </div>
      )}
    </li>
  );
}

/** A rich-text instruction: the screen follows each keystroke, the store takes it when focus leaves. */
function InstructionEditor({
  label,
  value,
  onType,
  onCommit
}: {
  label: string;
  value: unknown;
  onType: (value: JSONContent) => void;
  onCommit: (value: JSONContent) => void;
}) {
  const onUpload = useImageUpload("parts");
  const resetKey = useMethodEditor((s) => s.resetKey);
  const typed = useRef<JSONContent | null>(null);
  return (
    <div
      className="flex flex-col gap-2"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null))
          return;
        if (typed.current) onCommit(typed.current);
        typed.current = null;
      }}
    >
      <Label>{label}</Label>
      <Editor
        key={resetKey}
        label={label}
        initialValue={(json(value) ?? {}) as JSONContent}
        onUpload={onUpload}
        onChange={(content) => {
          typed.current = content;
          onType(content);
        }}
        className="min-h-24 rounded-lg border border-border px-3 py-2"
      />
    </div>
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

/* ----------------------------------------------------------------------------
 * The sample job: what the operator did, kept for this run only.
 * -------------------------------------------------------------------------- */

/** Milliseconds since `since` (a `performance.now()` instant), ticking each second while it runs. */
function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => performance.now());
  useInterval(() => setNow(performance.now()), since === null ? null : 1000);
  return since === null ? 0 : Math.max(0, now - since);
}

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
  const opNumber = useOperationNumber(opKey);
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
      renderMentions: (ids) => (
        <div className="mt-2 flex flex-wrap gap-1">
          {ids.map((id) => (
            <Badge key={id} variant="outline">
              {labels.items[id]?.name ?? id}
            </Badge>
          ))}
        </div>
      )
    }),
    [records, setRecord, labels]
  );

  const item = labels.items[itemId];
  const done = operation.steps.filter((step) => records.has(step.id)).length;
  const stepCount = operation.steps.length;
  const { quantity } = SAMPLE_JOB;

  return (
    <Tabs
      value={tab}
      onValueChange={setTab}
      className="grid h-full min-h-0 w-full min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)_auto] [grid-template-areas:'header'_'context'_'main'_'dock'] @min-[64rem]/operator-screen:grid-cols-[minmax(0,1fr)_auto] @min-[64rem]/operator-screen:grid-rows-[auto_auto_minmax(0,1fr)] @min-[64rem]/operator-screen:[grid-template-areas:'header_header'_'context_context'_'main_dock']"
    >
      <header className="[grid-area:header] flex flex-wrap items-center gap-2 border-b px-2 py-1.5">
        {/* The MES chrome, inert: the preview has nowhere to go back to. */}
        <Button
          variant="ghost"
          leftIcon={<LuChevronLeft />}
          className="pl-2"
          isDisabled
        >
          <Trans>Schedule</Trans>
        </Button>
        <span className="text-base font-semibold">{SAMPLE_JOB.readableId}</span>
        <TabsList
          aria-label={t`Operation sections`}
          className="ml-auto @max-[48rem]/operator-screen:w-full @max-[48rem]/operator-screen:[&>*]:flex-1"
        >
          <TabsTrigger value="details">
            <Trans>Details</Trans>
          </TabsTrigger>
          <TabsTrigger value="model">
            <Trans>Model</Trans>
          </TabsTrigger>
          <TabsTrigger value="procedure">
            <Trans>Instructions</Trans>
          </TabsTrigger>
          <TabsTrigger value="chat">
            <Trans>Notes</Trans>
          </TabsTrigger>
        </TabsList>
      </header>

      <div className="[grid-area:context] flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2 text-sm">
        <span className="font-medium">
          {item?.readableIdWithRevision ?? SAMPLE_JOB.item}
        </span>
        <Fact icon={<LuSquareUser />}>{SAMPLE_JOB.customer}</Fact>
        <Fact icon={<LuClipboardCheck />}>
          {operation.description
            ? t`Op ${opNumber} · ${operation.description}`
            : t`Op ${opNumber}`}
        </Fact>
        <Fact
          icon={
            <span
              className={cn(
                "size-2 rounded-full",
                labor.since === null ? "bg-blue-500" : "bg-emerald-500"
              )}
            />
          }
        >
          {labor.since === null ? t`Ready` : t`In Progress`}
        </Fact>
        <Fact icon={<LuCalendarClock />}>{t`Due in 3 days`}</Fact>
      </div>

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
        className="[grid-area:main] mt-0 flex h-full min-h-0 items-center justify-center p-6 text-sm text-muted-foreground"
      >
        <Trans>The item's 3D model shows here when it has one.</Trans>
      </TabsContent>
      <TabsContent
        value="procedure"
        className="[grid-area:main] mt-0 flex h-full min-h-0"
      >
        <OperationInstructions
          {...config}
          steps={operation.steps}
          parameters={operation.parameters}
          workInstruction={operation.workInstruction}
          respondTo="container"
        />
      </TabsContent>
      <TabsContent
        value="chat"
        className="[grid-area:main] mt-0 flex h-full min-h-0 items-center justify-center p-6 text-sm text-muted-foreground"
      >
        <Trans>No notes on this operation yet.</Trans>
      </TabsContent>

      <Dock
        labor={labor}
        elapsed={
          labor.banked[labor.workType] + (labor.since === null ? 0 : running)
        }
        onWorkType={(workType) => setLabor((prev) => ({ ...prev, workType }))}
        onToggle={() =>
          setLabor((prev) => toggleLabor(prev, performance.now()))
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
    </Tabs>
  );
}

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden className="flex shrink-0 text-muted-foreground">
        {icon}
      </span>
      <span className="truncate">{children}</span>
    </span>
  );
}

/** The MES dock: the work type, the big start and pause, the timer and Complete. Beside the work from `lg`, below it under. */
function Dock({
  labor,
  elapsed,
  onWorkType,
  onToggle
}: {
  labor: SampleLabor;
  elapsed: number;
  onWorkType: (workType: WorkType) => void;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  const isRunning = labor.since !== null;
  const workTypeLabel = labor.workType === "Setup" ? t`setup` : t`labor`;
  return (
    <aside className="[grid-area:dock] flex items-center gap-3 border-t bg-background/95 px-3 py-2 @min-[64rem]/operator-screen:w-52 @min-[64rem]/operator-screen:flex-col @min-[64rem]/operator-screen:border-l @min-[64rem]/operator-screen:border-t-0 @min-[64rem]/operator-screen:py-4">
      <ToggleGroup
        type="single"
        value={labor.workType}
        aria-label={t`Work type`}
        disabled={isRunning}
        onValueChange={(value) => value && onWorkType(value as WorkType)}
        className="@min-[64rem]/operator-screen:w-full"
      >
        <ToggleGroupItem value="Setup" className="flex-1">
          <Trans>Setup</Trans>
        </ToggleGroupItem>
        <ToggleGroupItem value="Labor" className="flex-1">
          <Trans>Labor</Trans>
        </ToggleGroupItem>
      </ToggleGroup>
      <button
        type="button"
        onClick={onToggle}
        aria-label={
          isRunning ? t`Pause ${workTypeLabel}` : t`Start ${workTypeLabel}`
        }
        className={cn(
          "flex size-14 shrink-0 items-center justify-center rounded-full border-b-4 text-2xl text-white shadow-lg transition-[background-color,translate] active:translate-y-1 active:border-b-0 motion-reduce:active:translate-y-0 @min-[64rem]/operator-screen:size-24 @min-[64rem]/operator-screen:text-4xl",
          isRunning
            ? "border-red-700 bg-red-500 hover:bg-red-600"
            : "border-emerald-700 bg-emerald-500 hover:bg-emerald-600"
        )}
      >
        {isRunning ? <FaPause aria-hidden /> : <FaPlay aria-hidden />}
      </button>
      <div className="flex flex-col @min-[64rem]/operator-screen:items-center">
        <span className="text-xs text-muted-foreground">
          {labor.workType === "Setup" ? t`Setup time` : t`Labor time`}
        </span>
        <span className="text-lg font-semibold tabular-nums">
          {formatClock(elapsed)}
        </span>
      </div>
      <Button
        size="lg"
        variant="secondary"
        rightIcon={<LuCircleCheck />}
        isDisabled
        className="ml-auto @min-[64rem]/operator-screen:ml-0 @min-[64rem]/operator-screen:mt-auto @min-[64rem]/operator-screen:w-full"
      >
        <Trans>Complete</Trans>
      </Button>
    </aside>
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
