// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { ValidatedForm } from "@carbon/form";
import {
  type LoaderData,
  useAction,
  useChangedRows,
  useLoaderQuery
} from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  useDebounce
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { formatDate } from "@carbon/utils/date";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { parseDate } from "@internationalized/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState
} from "react";
import {
  LuPaperclip,
  LuPlay,
  LuRefreshCcw,
  LuSend,
  LuShieldX,
  LuSquareChartGantt,
  LuTriangleAlert
} from "react-icons/lu";
import { Link } from "react-router";
import {
  Assignee,
  DateTime,
  EmployeeAvatar,
  Empty,
  TimeTypeIcon
} from "~/components";
import Activity from "~/components/Activity";
import Avatar from "~/components/Avatar";
import { Hidden, Input, Submit } from "~/components/Form";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import { StepFileThumbnails } from "~/components/StepFileThumbnails";
import { usePermissions, useUser } from "~/hooks";
import { text } from "~/modules/items/ui/MethodEditor/field-values";
import { Section } from "~/modules/items/ui/MethodEditor/InspectorForm";
import {
  useChangeCounts,
  useMethodEditor,
  useMethodEditorStore
} from "~/modules/items/ui/MethodEditor/state/hooks";
import { totalChanges } from "~/modules/items/ui/MethodEditor/state/model";
import type { SavedRow } from "~/modules/items/ui/MethodEditor/state/panels";
import { reloadHead } from "~/modules/items/ui/MethodEditor/state/reload";
import {
  jobOperationNoteValidator,
  procedureSyncValidator,
  syncAssemblyToBopValidator
} from "~/modules/production/production.models";
import { syncAssemblyToOperationPermission } from "~/modules/production/production.utils";
import type { Job, JobOperation } from "~/modules/production/types";
import type { loader as eventsLoader } from "~/routes/api+/production.job-operation.$operationId.events";
import type { loader as notesLoader } from "~/routes/api+/production.job-operation.$operationId.notes";
import type { loader as recordsLoader } from "~/routes/api+/production.job-step.$stepId.records";
import type { action as syncAssemblyAction } from "~/routes/x+/assembly+/$id.sync-bop";
import type { action as syncProcedureAction } from "~/routes/x+/job+/methods+/operation.procedure.sync";
import { usePeople } from "~/stores";
import { getPrivateUrl, path } from "~/utils/path";
import { JobOperationStatus } from "./JobOperationStatus";
import { OperationDueDatePicker } from "./OperationDueDatePicker";

type ProductionEvent = Database["public"]["Tables"]["productionEvent"]["Row"];
type StepRecord = NonNullable<LoaderData<typeof recordsLoader>["data"]>[number];

const EVENTS_PAGE = 25;

/** A job operation's execution state, as the job page's loader reads it. */
type LiveOperation = {
  id: string;
  jobId: string;
  status: JobOperation["status"];
  assignee: string | null;
  dueDate: string | null;
  manuallyScheduled: boolean;
  projectedCompletionAt: string | null;
  reworkId: string | null;
  operationSupplierProcessId?: string | null;
  jobOperationBatch?: { readableId: string; status: string } | null;
};

type JobLive = {
  operations: Map<string, LiveOperation>;
  /** For the method editor, where no job route's data holds it. */
  jobStatus: Job["status"] | null;
  /** What a new issue raised from an operation is filed against. */
  issueParams: Record<string, string>;
};

const JobLiveContext = createContext<JobLive | null>(null);

/**
 * The job's live operation state for the method editor's rows. It comes from
 * the page's loader, which realtime refreshes, not from the saved method.
 */
export function JobLiveProvider({
  operations,
  job,
  children
}: {
  operations: LiveOperation[];
  job: {
    itemId: string | null;
    salesOrderLineId: string | null;
    customerId: string | null;
    status?: Job["status"] | null;
  } | null;
  children: ReactNode;
}) {
  const itemId = job?.itemId ?? "";
  const salesOrderLineId = job?.salesOrderLineId ?? "";
  const customerId = job?.customerId ?? "";
  const jobStatus = job?.status ?? null;
  const value = useMemo(
    () => ({
      operations: new Map(operations.map((o) => [o.id, o])),
      jobStatus,
      issueParams: { itemId, salesOrderLineId, customerId }
    }),
    [operations, jobStatus, itemId, salesOrderLineId, customerId]
  );
  return (
    <JobLiveContext.Provider value={value}>{children}</JobLiveContext.Provider>
  );
}

/** A job operation's live status, assignee, dates and floor actions. Needs a `JobLiveProvider`. */
export function JobOperationSummary({ operationId }: { operationId: string }) {
  const live = useContext(JobLiveContext);
  const operation = live?.operations.get(operationId);
  if (!live || !operation) return null;
  const issueUrl = `${path.to.newIssue}?${new URLSearchParams({
    jobOperationId: operation.id,
    operationSupplierProcessId: operation.operationSupplierProcessId ?? "",
    ...live.issueParams
  }).toString()}`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <JobOperationStatus
          operation={operation}
          jobStatus={live.jobStatus ?? undefined}
        />
        {/* Assignee fills its parent's width; a content-sized box keeps it beside the status. */}
        <div className="shrink-0">
          <Assignee
            table="jobOperation"
            id={operation.id}
            size="sm"
            value={operation.assignee ?? undefined}
          />
        </div>
        <OperationFlags operation={operation} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ProjectedFinish
          projectedCompletionAt={operation.projectedCompletionAt}
          dueDate={operation.dueDate}
        />
        <OperationDueDatePicker
          operationId={operation.id}
          dueDate={operation.dueDate}
          manuallyScheduled={operation.manuallyScheduled}
        />
        <OperationLinks operationId={operation.id} issueUrl={issueUrl} />
      </div>
    </div>
  );
}

function OperationFlags({ operation }: { operation: LiveOperation }) {
  const batch = operation.jobOperationBatch;
  return (
    <>
      {operation.reworkId && (
        <Badge variant="red">
          <Trans>Rework</Trans>
        </Badge>
      )}
      {batch &&
        (batch.status === "Active" || batch.status === "Completing") && (
          <Badge
            variant={batch.status === "Completing" ? "yellow" : "secondary"}
          >
            {batch.readableId}
          </Badge>
        )}
    </>
  );
}

function ProjectedFinish({
  projectedCompletionAt,
  dueDate
}: {
  projectedCompletionAt: string | null;
  dueDate: string | null;
}) {
  const { locale } = useLocale();
  const projected = projectedCompletionAt?.slice(0, 10) ?? null;
  if (!projected) return null;
  // Calendar days, compared as dates: positive is a projected finish that is late.
  const behindDays = dueDate
    ? parseDate(projected).compare(parseDate(dueDate))
    : 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap text-xs",
        behindDays > 0 ? "text-destructive" : "text-muted-foreground"
      )}
    >
      <LuSquareChartGantt className="size-3 shrink-0" aria-hidden />
      <span className="sr-only">
        <Trans>Projected</Trans>{" "}
      </span>
      {formatDate(projected, undefined, locale)}
      {behindDays > 0 && (
        <span className="sr-only">
          ,{" "}
          <Plural
            value={behindDays}
            one="behind target by # day"
            other="behind target by # days"
          />
        </span>
      )}
    </span>
  );
}

function OperationLinks({
  operationId,
  issueUrl
}: {
  operationId: string;
  issueUrl: string;
}) {
  const { t } = useLingui();
  return (
    <>
      <Button asChild isIcon variant="secondary" size="sm">
        <a
          data-testid={getTestId("action", "operation.openInMes")}
          href={path.to.external.mesJobOperation(operationId)}
          aria-label={t`Open in MES`}
          title={t`Open in MES`}
        >
          <LuPlay aria-hidden />
        </a>
      </Button>
      <Button asChild isIcon variant="secondary" size="sm">
        <Link
          to={issueUrl}
          aria-label={t`Create Issue`}
          title={t`Create Issue`}
        >
          <LuShieldX aria-hidden />
        </Link>
      </Button>
    </>
  );
}

/** A job operation row's live summary, for the method editor's inspector. */
export function JobOperationRowSummary({ row }: { row: SavedRow }) {
  return <JobOperationSummary operationId={row.id} />;
}

/** A job operation's shop floor syncs, events and chat, for the method editor's inspector. */
export function JobOperationPanel({ row }: { row: SavedRow }) {
  if (row.values.operationType === "Outside Processing") return null;
  return (
    <Section title={<Trans>On the shop floor</Trans>} grid={false}>
      <OperationSyncs row={row} />
      <Tabs defaultValue="events" className="flex flex-col gap-3">
        <TabsList className="self-start">
          <TabsTrigger value="events">
            <Trans>Events</Trans>
          </TabsTrigger>
          <TabsTrigger value="chat">
            <Trans>Chat</Trans>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="events">
          <OperationEvents operationId={row.id} />
        </TabsContent>
        <TabsContent value="chat">
          <OperationChat operationId={row.id} />
        </TabsContent>
      </Tabs>
    </Section>
  );
}

/**
 * The syncs rewrite the operation on the server, so they wait for a saved
 * method: a draft would hide what they change.
 */
function OperationSyncs({ row }: { row: SavedRow }) {
  const counts = useChangeCounts();
  const isDirty = totalChanges(counts) > 0;
  const permissions = usePermissions();
  const [open, setOpen] = useState<"procedure" | "assembly" | null>(null);
  const { operationType } = row.values;
  const procedureId =
    (operationType === "Process" && text(row.values.procedureId)) || null;
  const assemblyInstructionId =
    (operationType === "Assembly" && text(row.values.assemblyInstructionId)) ||
    null;
  if (!procedureId && !assemblyInstructionId) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {procedureId && (
        <Button
          variant="secondary"
          leftIcon={<LuRefreshCcw />}
          isDisabled={isDirty}
          onClick={() => setOpen("procedure")}
        >
          <Trans>Sync Procedure</Trans>
        </Button>
      )}
      {assemblyInstructionId && (
        <Button
          variant="secondary"
          leftIcon={<LuRefreshCcw />}
          isDisabled={
            isDirty || !permissions.has(syncAssemblyToOperationPermission)
          }
          onClick={() => setOpen("assembly")}
        >
          <Trans>Sync Assembly Steps</Trans>
        </Button>
      )}
      {isDirty && (
        <span className="text-xs text-muted-foreground">
          <Trans>Save or discard your changes before you sync.</Trans>
        </span>
      )}
      <SyncModal
        open={open}
        operationId={row.id}
        procedureId={procedureId}
        assemblyInstructionId={assemblyInstructionId}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}

function SyncModal({
  open,
  operationId,
  procedureId,
  assemblyInstructionId,
  onClose
}: {
  open: "procedure" | "assembly" | null;
  operationId: string;
  procedureId: string | null;
  assemblyInstructionId: string | null;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ModalContent>
        {open === "procedure" && procedureId && (
          <ProcedureSyncForm
            operationId={operationId}
            procedureId={procedureId}
            onClose={onClose}
          />
        )}
        {open === "assembly" && assemblyInstructionId && (
          <AssemblySyncForm
            operationId={operationId}
            assemblyInstructionId={assemblyInstructionId}
            onClose={onClose}
          />
        )}
      </ModalContent>
    </Modal>
  );
}

/** Closes the dialog and shows the method the sync saved. */
function useSynced(onClose: () => void) {
  const store = useMethodEditorStore();
  return () => {
    onClose();
    void reloadHead(store);
  };
}

function ProcedureSyncForm({
  operationId,
  procedureId,
  onClose
}: {
  operationId: string;
  procedureId: string;
  onClose: () => void;
}) {
  const fetcher = useAction<typeof syncProcedureAction>({
    onSuccess: useSynced(onClose)
  });
  return (
    <ValidatedForm
      validator={procedureSyncValidator}
      action={path.to.jobOperationProcedureSync}
      method="post"
      fetcher={fetcher}
      defaultValues={{ operationId, procedureId }}
    >
      <Hidden name="operationId" />
      <Hidden name="procedureId" />
      <SyncFormBody
        title={<Trans>Sync Procedure</Trans>}
        isBusy={fetcher.state !== "idle"}
        onClose={onClose}
      >
        <Trans>
          The operation takes the procedure's work instructions, steps and
          parameters. Steps that are not in the procedure are removed.
        </Trans>
      </SyncFormBody>
    </ValidatedForm>
  );
}

function AssemblySyncForm({
  operationId,
  assemblyInstructionId,
  onClose
}: {
  operationId: string;
  assemblyInstructionId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const synced = useSynced(onClose);
  const fetcher = useAction<typeof syncAssemblyAction>({
    onSuccess: ({ data }) => {
      if (data) {
        const count = data.created + data.updated;
        toast.success(
          t`Synced ${count} steps (${data.created} new, ${data.updated} updated, ${data.deleted} removed)`
        );
      }
      synced();
    }
  });
  return (
    <ValidatedForm
      validator={syncAssemblyToBopValidator}
      action={path.to.assemblySyncBop(assemblyInstructionId)}
      method="post"
      fetcher={fetcher}
      defaultValues={{ operationId }}
    >
      <Hidden name="operationId" />
      <SyncFormBody
        title={<Trans>Sync Assembly Steps</Trans>}
        isBusy={fetcher.state !== "idle"}
        onClose={onClose}
      >
        <Trans>
          The operation's steps follow the assembly instruction. Steps synced
          from an instruction before are updated or removed; steps written by
          hand stay.
        </Trans>
      </SyncFormBody>
    </ValidatedForm>
  );
}

function SyncFormBody({
  title,
  isBusy,
  onClose,
  children
}: {
  title: ReactNode;
  isBusy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <ModalHeader>
        <ModalTitle>{title}</ModalTitle>
      </ModalHeader>
      <ModalBody className="py-4">
        <Alert variant="warning">
          <LuTriangleAlert className="h-4 w-4" />
          <AlertTitle>
            <Trans>Steps can be removed</Trans>
          </AlertTitle>
          <AlertDescription>{children}</AlertDescription>
        </Alert>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Submit isLoading={isBusy} isDisabled={isBusy}>
          <Trans>Sync</Trans>
        </Submit>
      </ModalFooter>
    </>
  );
}

function OperationEvents({ operationId }: { operationId: string }) {
  const [limit, setLimit] = useState(EVENTS_PAGE);
  const events = useLoaderQuery<typeof eventsLoader>(
    path.to.api.jobOperationEvents(operationId, limit),
    { keepPreviousData: true }
  );
  const rows = events.data?.data?.rows ?? [];
  if (events.error) {
    return (
      <p className="text-sm text-destructive">
        <Trans>The events could not be read.</Trans>
      </p>
    );
  }
  if (!events.isPending && rows.length === 0) {
    return (
      <p className="py-4 text-sm text-muted-foreground">
        <Trans>No production events yet.</Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {rows.map((event) => (
        <ProductionEventActivity key={event.id} event={event} />
      ))}
      {(events.data?.data?.count ?? 0) > rows.length && (
        <Button
          variant="secondary"
          className="self-start"
          isLoading={events.isFetching}
          onClick={() => setLimit((n) => n + EVENTS_PAGE)}
        >
          <Trans>Show more</Trans>
        </Button>
      )}
    </div>
  );
}

function ProductionEventActivity({ event }: { event: ProductionEvent }) {
  const message = useProductionEventMessage(event);
  return (
    <Activity
      employeeId={event.employeeId ?? event.createdBy}
      activityMessage={message}
      activityTime={event.startTime}
      activityIcon={
        event.type ? (
          <TimeTypeIcon
            type={event.type}
            className={cn(eventIconClass(event.type))}
          />
        ) : null
      }
    />
  );
}

function useProductionEventMessage(event: ProductionEvent) {
  const { t } = useLingui();
  const duration = event.duration
    ? formatDurationMilliseconds(event.duration * 1000)
    : null;
  if (event.type === "Setup") {
    return duration ? t`did ${duration} of setup` : t`started setup`;
  }
  if (event.type === "Labor") {
    return duration ? t`did ${duration} of labor` : t`started labor`;
  }
  if (event.type === "Machine") {
    return duration ? t`did ${duration} of machine` : t`started machine`;
  }
  return "";
}

function eventIconClass(type: NonNullable<ProductionEvent["type"]>) {
  if (type === "Labor") return "text-emerald-500";
  if (type === "Machine") return "text-blue-500";
  return "text-yellow-500";
}

function OperationChat({ operationId }: { operationId: string }) {
  const { t } = useLingui();
  const user = useUser();
  const [people] = usePeople();
  const notes = useLoaderQuery<typeof notesLoader>(
    path.to.api.jobOperationNotes(operationId)
  );
  const { refetch } = notes;
  // Messages from the shop floor arrive without a save on this page.
  useChangedRows<{ id: string }>({
    companyId: user.company.id,
    table: "jobOperationNote",
    filter: `jobOperationId=eq.${operationId}`,
    onChange: () => void refetch(),
    onResync: () => void refetch()
  });
  // One notification for a burst of messages.
  const notify = useDebounce(
    () =>
      fetch(path.to.api.messagingNotify, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "jobOperationNote", operationId })
      }),
    5000,
    true
  );
  const [formKey, setFormKey] = useState(0);
  const post = useAction({
    onSuccess: () => {
      setFormKey((k) => k + 1);
      void notify();
    }
  });
  const peopleById = new Map(people.map((person) => [person.id, person]));
  const messages = notes.data?.data ?? [];

  return (
    <div className="flex flex-col gap-3">
      {/* Reversed, so the newest message sits at the bottom without scrolling. */}
      <div className="flex max-h-[50dvh] flex-col-reverse overflow-y-auto">
        <div className="flex flex-col gap-3 p-1">
          {messages.length === 0 && !notes.isPending ? (
            <div className="flex justify-center py-8">
              <Empty />
            </div>
          ) : (
            messages.map((m) => {
              const author = peopleById.get(m.createdBy);
              const isUser = m.createdBy === user.id;
              return (
                <div
                  key={m.id}
                  className={cn(
                    "flex items-end gap-2",
                    isUser && "flex-row-reverse"
                  )}
                >
                  <Avatar
                    src={author?.avatarUrl ?? undefined}
                    name={author?.name}
                  />
                  <div className="flex max-w-[80%] flex-col gap-1">
                    {!isUser && (
                      <span className="text-xs text-muted-foreground">
                        {author?.name}
                      </span>
                    )}
                    <div
                      className={cn(
                        "flex flex-col gap-1 rounded-lg p-3",
                        isUser
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted"
                      )}
                    >
                      <p className="text-sm whitespace-pre-wrap">{m.note}</p>
                      <DateTime
                        value={m.createdAt}
                        variant="time"
                        className="text-xs opacity-70"
                      />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      <ValidatedForm
        key={formKey}
        validator={jobOperationNoteValidator}
        action={path.to.api.jobOperationNotes(operationId)}
        method="post"
        fetcher={post}
        className="flex items-end gap-2"
      >
        <div className="flex-1">
          <Input name="note" label="" placeholder={t`Type a message...`} />
        </div>
        <Submit
          leftIcon={<LuSend />}
          isLoading={post.state !== "idle"}
          isDisabled={post.state !== "idle"}
        >
          <Trans>Send</Trans>
        </Submit>
      </ValidatedForm>
    </div>
  );
}

/** What the shop floor recorded for a step. Read only for a step with records. */
export function JobStepRecords({ row }: { row: SavedRow }) {
  const hasRecords = useMethodEditor(
    (s) => s.head.recorded?.stepIdsWithRecords.has(row.id) ?? false
  );
  const records = useLoaderQuery<typeof recordsLoader>(
    hasRecords ? path.to.api.jobStepRecords(row.id) : null
  );
  const rows = records.data?.data ?? [];
  if (rows.length === 0) return null;
  return (
    <Section title={<Trans>Records</Trans>} grid={false}>
      <div className="overflow-hidden rounded-lg border">
        {rows.map((record, index) => (
          <div
            key={record.id}
            className={cn(
              "flex items-center justify-between gap-4 px-3 py-2",
              index !== rows.length - 1 && "border-b"
            )}
          >
            <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                <Trans>Record {record.index + 1}</Trans>
              </span>
              <StepRecordValue step={row} record={record} />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-muted-foreground">
                <DateTime value={record.createdAt} variant="relative" />
              </span>
              <EmployeeAvatar employeeId={record.createdBy} withName={false} />
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function StepRecordValue({
  step: { values: step },
  record
}: {
  step: SavedRow;
  record: StepRecord;
}) {
  const name = text(step.name);
  switch (step.type) {
    case "Task":
    case "Checkbox":
      return (
        <Checkbox checked={record.booleanValue ?? false} aria-label={name} />
      );
    case "Measurement":
      return <MeasurementRecordValue step={step} record={record} />;
    case "Timestamp":
      return (
        <p className="text-sm">
          <DateTime value={record.value ?? ""} variant="absolute" />
        </p>
      );
    case "Person":
      return <PersonRecordValue userId={record.userValue} />;
    case "File":
      return <FileRecordValue value={record.value} />;
    case "Inspection":
      return (
        <div className="flex items-center gap-2 text-sm">
          <StepFileThumbnails
            files={record.jobOperationStepRecordFile}
            compact
          />
          <Checkbox checked={record.booleanValue ?? false} aria-label={name} />
        </div>
      );
    default:
      return <p className="text-sm">{record.value}</p>;
  }
}

function MeasurementRecordValue({
  step,
  record
}: {
  step: SavedRow["values"];
  record: StepRecord;
}) {
  const units = useUnitOfMeasure();
  const numberFormatter = useNumberFormatter();
  if (typeof record.numericValue !== "number") return null;
  const min = step.minValue as number | null;
  const max = step.maxValue as number | null;
  const outside =
    (min !== null && record.numericValue < min) ||
    (max !== null && record.numericValue > max);
  return (
    <p className={cn("text-sm", outside && "text-destructive")}>
      {numberFormatter.format(record.numericValue)}{" "}
      {units.find((u) => u.value === step.unitOfMeasureCode)?.label}
    </p>
  );
}

function PersonRecordValue({ userId }: { userId: StepRecord["userValue"] }) {
  const [people] = usePeople();
  return <p className="text-sm">{people.find((p) => p.id === userId)?.name}</p>;
}

function FileRecordValue({ value }: { value: StepRecord["value"] }) {
  const { t } = useLingui();
  if (!value) return null;
  return (
    <a
      className="flex items-center gap-2 text-xs"
      href={getPrivateUrl(value)}
      target="_blank"
      rel="noopener noreferrer"
    >
      <LuPaperclip className="size-4 text-muted-foreground" />
      {t`View File`}
    </a>
  );
}
