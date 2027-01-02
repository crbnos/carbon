// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";
import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { getCompanyPrivateBucket, storage } from "@carbon/files";
import { convertHeicToJpeg, isHeic } from "@carbon/files/media";
import {
  Array as ArrayInput,
  Input,
  useAutofillQuery,
  usePick,
  ValidatedForm
} from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { useAction, useChangedRows, useRevalidator } from "@carbon/query";
import type { JSONContent } from "@carbon/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Avatar,
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  ContextMenuItem,
  Count,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  generateHTML,
  HStack,
  IconButton,
  Input as InputField,
  Label,
  Loading,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ScrollArea,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast,
  toastError,
  useDebounce,
  useDisclosure,
  useMount,
  useViewport,
  VStack
} from "@carbon/react";
import { Editor } from "@carbon/react/Editor";
import { getTestId } from "@carbon/testing";
import { formatDate } from "@carbon/utils/date";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { getLocalTimeZone, parseDate, today } from "@internationalized/date";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import type { DragControls } from "motion/react";
import { motion, Reorder, useDragControls } from "motion/react";
import { nanoid } from "nanoid";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import { flushSync } from "react-dom";
import {
  LuActivity,
  LuChevronRight,
  LuCirclePlus,
  LuDollarSign,
  LuEllipsisVertical,
  LuGripVertical,
  LuHammer,
  LuInfo,
  LuListChecks,
  LuMaximize2,
  LuMinimize2,
  LuPaperclip,
  LuPlay,
  LuRefreshCcw,
  LuSend,
  LuShieldX,
  LuSquareChartGantt,
  LuTrash,
  LuTriangleAlert,
  LuWorkflow
} from "react-icons/lu";
import { Link, useFetcher, useFetchers, useParams } from "react-router";
import type { z } from "zod";
import {
  Assignee,
  DateTime,
  DirectionAwareTabs,
  EmployeeAvatar,
  Empty,
  TimeTypeIcon
} from "~/components";
import Activity from "~/components/Activity";
import {
  Hidden,
  InputControlled,
  Number,
  NumberControlled,
  Process,
  Select,
  SelectControlled,
  StandardFactor,
  Submit,
  SupplierProcess,
  Tool,
  UnitHint,
  WorkCenter
} from "~/components/Form";
import AssemblyInstruction from "~/components/Form/AssemblyInstruction";
import InspectionDocument from "~/components/Form/InspectionDocument";
import { InspectionResultSpec } from "~/components/Form/InspectionResultSpec";
import { PhotoCaptures } from "~/components/Form/PhotoCaptures";
import Procedure from "~/components/Form/Procedure";
import { useIsDefaultOperationDescription } from "~/components/Form/Process";
import { getUnitHint } from "~/components/Form/UnitHint";
import UnitOfMeasure, {
  useUnitOfMeasure
} from "~/components/Form/UnitOfMeasure";
import { OperationTypeIcon, ProcedureStepTypeIcon } from "~/components/Icons";
import InfiniteScroll from "~/components/InfiniteScroll";
import { MeasurementLimits } from "~/components/MeasurementLimits";
import { ConfirmDelete } from "~/components/Modals";
import { SlidesEditor, uploadStepSlideModel } from "~/components/SlidesEditor";
import type { Item, SortableItemRenderProps } from "~/components/SortableList";
import {
  SortableList,
  SortableListItem,
  SortableListItemPanel,
  SortableListItemToggle
} from "~/components/SortableList";
import {
  type StepFile,
  StepFileThumbnails
} from "~/components/StepFileThumbnails";
import {
  EveryStepToolsNote,
  StepLinkEditor
} from "~/components/StepLinkEditor";
import { CompactEmpty } from "~/components/Table/components/Compact/CompactEmpty";
import {
  useCurrencyDecimals,
  useImageUpload,
  usePermissions,
  useRouteData,
  useUrlParams,
  useUser
} from "~/hooks";
import { useItemMentions } from "~/hooks/useItemMentions";
import { useProcessWorkCenter } from "~/hooks/useProcessWorkCenter";
import {
  AddStepActions,
  AddStepPanel
} from "~/modules/items/ui/Item/AddStepPanel";
import {
  OperationRowDetails,
  OperationRowTitle
} from "~/modules/items/ui/Item/MethodRow";
import {
  jobOperationValidator,
  jobOperationValidatorForReleasedJob,
  procedureSyncValidator,
  syncAssemblyToBopValidator
} from "~/modules/production/production.models";
import {
  getProductionEventsPage,
  syncAssemblyToOperationPermission
} from "~/modules/production/production.utils";
import type { Job, JobOperation } from "~/modules/production/types";
import type {
  SlideAnnotation,
  SlideSize
} from "~/modules/shared/shared.models";
import {
  methodOperationOrders,
  operationParameterValidator,
  operationStepValidator,
  operationToolValidator,
  operationTypes,
  procedureStepType
} from "~/modules/shared/shared.models";
import type {
  OperationParameter,
  OperationStep,
  OperationStepSlide,
  OperationTool
} from "~/modules/shared/types";
import type { action as syncAssemblyAction } from "~/routes/x+/assembly+/$id.sync-bop";
import type { action as updateOperationAction } from "~/routes/x+/job+/methods+/$jobId.operation.$id";
import type { action as createOperationAction } from "~/routes/x+/job+/methods+/$jobId.operation.new";
import type { action as editJobOperationParameterAction } from "~/routes/x+/job+/methods+/operation.parameter.$id";
import type { action as newJobOperationParameterAction } from "~/routes/x+/job+/methods+/operation.parameter.new";
import type { action as syncProcedureAction } from "~/routes/x+/job+/methods+/operation.procedure.sync";
import type { action as editJobOperationStepAction } from "~/routes/x+/job+/methods+/operation.step.$id";
import type { action as newJobOperationStepAction } from "~/routes/x+/job+/methods+/operation.step.new";
import type { action as editJobOperationToolAction } from "~/routes/x+/job+/methods+/operation.tool.$id";
import type { action as newJobOperationToolAction } from "~/routes/x+/job+/methods+/operation.tool.new";
import { useItems, usePeople, useTools } from "~/stores";
import { getPrivateUrl, path } from "~/utils/path";
import { JobOperationStatus, JobOperationTags } from "./JobOperationStatus";
import { OperationDueDatePicker } from "./OperationDueDatePicker";

const logger = getLogger("erp", "production", "job-bill-of-process");

export type Operation = z.infer<typeof jobOperationValidator> & {
  assignee: string | null;
  dueDate?: string | null;
  manuallyScheduled?: boolean;
  projectedCompletionAt?: string | null;
  status: JobOperation["status"];
  tags: string[] | null;
  workInstruction: JSONContent | null;
  reworkId: string | null;
  // Embedded by getJobOperationsByMethodId: which operation batch (if any)
  // this operation runs in. Only Active/Completing render a badge.
  jobOperationBatch?: {
    id: string;
    readableId: string | null;
    status: string | null;
  } | null;
};

type ItemWithData = Item & {
  data: Operation;
};

type JobOperationStep = OperationStep & {
  jobOperationStepRecord?:
    | (Database["public"]["Tables"]["jobOperationStepRecord"]["Row"] & {
        // An Inspection record's photos.
        jobOperationStepRecordFile?: StepFile[];
      })[]
    | null;
  jobOperationStepSlide?: OperationStepSlide[] | null;
};

type JobMaterial = {
  id: string;
  itemId: string;
  description?: string | null;
  quantity?: number | null;
  jobOperationId?: string | null;
  jobMaterialStep?:
    | { jobOperationStepId: string; quantity?: number | null }[]
    | null;
};

type JobBillOfProcessProps = {
  jobMakeMethodId: string;
  locationId: string;
  materials: JobMaterial[];
  operations: (Operation & {
    jobOperationTool: OperationTool[];
    jobOperationParameter: OperationParameter[];
    jobOperationStep: JobOperationStep[];
  })[];
  tags: { name: string }[];
  itemId: string;
  salesOrderLineId: string;
  customerId: string;
};

function newIssueUrl(
  operation: Operation,
  urlParams: { [key: string]: string }
) {
  return `${path.to.newIssue}?${new URLSearchParams({
    jobOperationId: operation.id!,
    operationSupplierProcessId: operation.operationSupplierProcessId ?? "",
    ...urlParams
  }).toString()}`;
}

function makeItems(
  operations: Operation[],
  tags: { name: string }[],
  temporaryItems: TemporaryItems,
  urlParams: { [key: string]: string },
  t: (descriptor: MessageDescriptor) => string,
  locale: string
): ItemWithData[] {
  return operations.map((operation) =>
    makeItem(operation, tags, temporaryItems, urlParams, t, locale)
  );
}

function makeItem(
  operation: Operation,
  tags: { name: string }[],
  temporaryItems: TemporaryItems,
  urlParams: { [key: string]: string },
  t: (descriptor: MessageDescriptor) => string,
  locale: string
): ItemWithData {
  // Forward forecast vs backward need-by target: calendar-day comparison via
  // parseDate (never JS Date arithmetic). Positive = projected finish is late.
  const projectedDate = operation.projectedCompletionAt
    ? operation.projectedCompletionAt.slice(0, 10)
    : null;
  const behindDays =
    projectedDate && operation.dueDate
      ? parseDate(projectedDate).compare(parseDate(operation.dueDate))
      : 0;

  return {
    id: operation.id!,
    title: (
      <OperationRowTitle
        description={operation.description}
        operationType={operation.operationType}
        processId={operation.processId}
        supplierProcessId={operation.operationSupplierProcessId}
        badges={
          <>
            {operation.reworkId && (
              <Badge variant="red">
                <Trans>Rework</Trans>
              </Badge>
            )}
            {operation.jobOperationBatch &&
              (operation.jobOperationBatch.status === "Active" ||
                operation.jobOperationBatch.status === "Completing") && (
                <Badge
                  variant={
                    operation.jobOperationBatch.status === "Completing"
                      ? "yellow"
                      : "secondary"
                  }
                >
                  {operation.jobOperationBatch.readableId}
                </Badge>
              )}
          </>
        }
      />
    ),
    checked: false,
    order: operation.operationOrder,
    details: <OperationRowDetails operation={operation} />,
    footer: temporaryItems[operation.id!] ? null : (
      <HStack className="w-full justify-between max-md:flex-col max-md:items-start max-md:gap-1 max-md:space-x-0">
        <HStack>
          <JobOperationStatus operation={operation} />
          <Assignee
            table="jobOperation"
            id={operation.id!}
            size="sm"
            value={operation.assignee ?? undefined}
          />
        </HStack>
        <HStack className="max-md:flex-wrap">
          {projectedDate &&
            (behindDays > 0 ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="red" className="gap-1">
                    <LuSquareChartGantt className="size-3 shrink-0" />
                    <span className="sr-only">
                      <Trans>Projected</Trans>{" "}
                    </span>
                    {formatDate(projectedDate, undefined, locale)}
                    {/* Red alone says nothing to a screen reader. */}
                    <span className="sr-only">
                      ,{" "}
                      <Plural
                        value={behindDays}
                        one="behind target by # day"
                        other="behind target by # days"
                      />
                    </span>
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>
                  <span>
                    <Plural
                      value={behindDays}
                      one="Behind target by # day"
                      other="Behind target by # days"
                    />
                  </span>
                </TooltipContent>
              </Tooltip>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground whitespace-nowrap">
                <LuSquareChartGantt className="size-3 shrink-0" />
                <span className="sr-only">
                  <Trans>Projected</Trans>{" "}
                </span>
                {formatDate(projectedDate, undefined, locale)}
              </span>
            ))}
          <OperationDueDatePicker
            operationId={operation.id!}
            dueDate={operation.dueDate ?? null}
            manuallyScheduled={operation.manuallyScheduled}
          />
          <JobOperationTags operation={operation} availableTags={tags} />
          <Tooltip>
            <TooltipTrigger asChild>
              {/* One control: the link styled as the icon button. A button
                  inside a link is two controls with one name. */}
              <Button
                asChild
                isIcon
                variant="secondary"
                size="sm"
                className="max-md:hidden"
              >
                <a
                  data-testid={getTestId("action", "operation.openInMes")}
                  href={path.to.external.mesJobOperation(operation.id!)}
                  aria-label={t(msg`Open in MES`)}
                >
                  <LuPlay aria-hidden />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <span>
                <Trans>Open in MES</Trans>
              </span>
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                asChild
                isIcon
                variant="secondary"
                size="sm"
                className="max-md:hidden"
              >
                <Link
                  to={newIssueUrl(operation, urlParams)}
                  aria-label={t(msg`Create Issue`)}
                >
                  <LuShieldX aria-hidden />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <span>
                <Trans>Create Issue</Trans>
              </span>
            </TooltipContent>
          </Tooltip>
        </HStack>
      </HStack>
    ),
    data: operation
  };
}

const initialOperation: Omit<
  Operation,
  "jobMakeMethodId" | "order" | "jobOperationTool" | "id"
> = {
  assignee: null,
  description: "",
  laborRate: 0,
  laborTime: 0,
  laborUnit: "Minutes/Piece",
  machineRate: 0,
  machineTime: 0,
  machineUnit: "Minutes/Piece",
  operationUnitCost: 0,
  operationLeadTime: 0,
  operationOrder: "After Previous",
  operationType: "Process",
  assemblyInstructionId: "",
  inspectionDocumentId: "",
  overheadRate: 0,
  processId: "",
  procedureId: "",
  reworkId: null,
  setupTime: 0,
  setupUnit: "Total Minutes",
  status: "Todo",
  tags: [],
  workCenterId: "",
  workInstruction: {}
};

type PendingWorkInstructions = {
  [key: string]: JSONContent;
};

type OrderState = {
  [key: string]: number;
};

type CheckedState = {
  [key: string]: boolean;
};

type TemporaryItems = {
  [key: string]: Operation;
};

const usePendingOperations = () => {
  type PendingItem = ReturnType<typeof useFetchers>[number] & {
    formData: FormData;
  };
  const { jobId } = useParams();
  if (!jobId) throw new Error("jobId not found");

  return useFetchers()
    .filter((fetcher): fetcher is PendingItem => {
      return (
        (fetcher.formAction === path.to.newJobOperation(jobId) ||
          fetcher.formAction?.includes(`/job/methods/${jobId}/operation`)) ??
        false
      );
    })
    .reduce<z.infer<typeof jobOperationValidator>[]>((acc, fetcher) => {
      const formData = fetcher.formData;
      const operation = jobOperationValidator.safeParse(
        Object.fromEntries(formData)
      );

      if (operation.success) {
        return [...acc, operation.data];
      }
      return acc;
    }, []);
};

const JobBillOfProcess = ({
  jobMakeMethodId,
  locationId,
  materials,
  operations: initialOperations,
  tags,
  itemId,
  salesOrderLineId,
  customerId
}: JobBillOfProcessProps) => {
  const { t } = useLingui();
  const { locale } = useLocale();
  // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
  const { carbon, accessToken } = useCarbon();
  const sortOrderFetcher = useAction();
  const deleteOperationFetcher = useAction();
  const permissions = usePermissions();
  const {
    id: userId,
    company: { id: companyId }
  } = useUser();

  const itemMentions = useItemMentions((materials ?? []).map((m) => m.itemId));

  const [params] = useUrlParams();
  const selected = params.get("selectedOperation");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(
    selected ? selected : null
  );

  const { jobId } = useParams();
  if (!jobId) throw new Error("jobId not found");
  const jobData = useRouteData<{ job: Job }>(path.to.job(jobId));
  const [temporaryItems, setTemporaryItems] = useState<TemporaryItems>({});
  const [workInstructions, setWorkInstructions] =
    useState<PendingWorkInstructions>(() => {
      return initialOperations.reduce((acc, operation) => {
        if (operation.workInstruction) {
          acc[operation.id!] = operation.workInstruction;
        }
        return acc;
      }, {} as PendingWorkInstructions);
    });

  const [checkedState, setCheckedState] = useState<CheckedState>({});
  // Only the rows this session has reordered. Every other row takes its order
  // from the loaded data: a copy of all of them taken at mount hid a reorder
  // made anywhere else until the page was reloaded.
  const [orderState, setOrderState] = useState<OrderState>({});

  const operationsById = new Map<
    string,
    Operation & { jobOperationTool: OperationTool[] }
  >();

  // Add initial operations to map
  initialOperations.forEach((operation) => {
    if (!operation.id) return;
    operationsById.set(operation.id, operation);
  });

  const pendingOperations = usePendingOperations();

  // Replace existing operations with pending ones
  pendingOperations.forEach((pendingOperation) => {
    if (!pendingOperation.id) {
      operationsById.set("temporary", {
        ...pendingOperation,
        assignee: null,
        reworkId: null,
        status: "Todo",
        workInstruction: {},
        jobOperationTool: [],
        tags: []
      });
    } else {
      operationsById.set(pendingOperation.id, {
        ...operationsById.get(pendingOperation.id)!,
        ...pendingOperation
      });
    }
  });

  // Add temporary items
  Object.entries(temporaryItems).forEach(([id, operation]) => {
    operationsById.set(id, {
      ...operation,
      jobOperationTool: []
    });
  });

  const operations = Array.from(operationsById.values()).sort(
    (a, b) => (orderState[a.id!] ?? a.order) - (orderState[b.id!] ?? b.order)
  );

  const issueUrlParams = { itemId, salesOrderLineId, customerId };
  const items = makeItems(
    operations,
    tags,
    temporaryItems,
    issueUrlParams,
    t,
    locale
  ).map((item) => ({
    ...item,
    checked: checkedState[item.id] ?? false
  }));

  const isDisabled = ["Completed", "Cancelled"].includes(
    jobData?.job?.status ?? ""
  );
  const isReadOnly =
    isDisabled || !permissions.has(Permissions.Production.Jobs.Edit);

  const onToggleItem = (id: string) => {
    if (isReadOnly) return;
    setCheckedState((prev) => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  const onAddItem = () => {
    const operationId = nanoid();

    let newOrder = 1;
    if (operations.length) {
      newOrder = Math.max(...operations.map((op) => op.order)) + 1;
    }

    const newOperation: Operation = {
      ...initialOperation,
      id: operationId,
      order: newOrder,
      jobMakeMethodId
    };

    setTemporaryItems((prev) => ({
      ...prev,
      [operationId]: newOperation
    }));
    setSelectedItemId(operationId);
  };

  // One request for every saved row, so "Delete Selected" removes the checked
  // rows together rather than racing one fetcher submit per row.
  const onRemoveItems = (ids: string[]) => {
    if (isReadOnly) return;

    const without = <T,>(state: Record<string, T>) =>
      Object.fromEntries(
        Object.entries(state).filter(([id]) => !ids.includes(id))
      );

    // Temporary rows were never saved: dropping them from state is enough.
    setTemporaryItems(without);
    const savedIds = ids.filter((id) => !temporaryItems[id]);
    if (savedIds.length > 0) {
      const formData = new FormData();
      for (const id of savedIds) formData.append("id", id);
      deleteOperationFetcher.submit(formData, {
        method: "post",
        action: path.to.jobOperationsDelete(jobId)
      });
    }

    setSelectedItemId(null);
    setOrderState(without);
    setCheckedState(without);
  };

  const onRemoveItem = (id: string) => onRemoveItems([id]);
  // Only an unsaved operation blocks another: a saved one stays open after its
  // first save, and adding the next one just closes it.
  const isAddingOperation =
    selectedItemId !== null && selectedItemId in temporaryItems;
  const checkedIds = items
    .filter((item) => item.checked)
    .map((item) => item.id);

  const onReorder = (items: ItemWithData[]) => {
    if (!permissions.has(Permissions.Production.Jobs.Edit) || isDisabled)
      return;
    const newItems = items.map((item, index) => ({
      ...item,
      data: {
        ...item.data,
        order: index + 1
      }
    }));
    const updates = newItems.reduce<Record<string, number>>((acc, item) => {
      if (!temporaryItems[item.id]) {
        acc[item.id] = item.data.order;
      }
      return acc;
    }, {});

    setOrderState((prev) => ({
      ...prev,
      ...updates
    }));
    updateSortOrder(updates);
  };

  const updateSortOrder = useDebounce(
    (updates: Record<string, number>) => {
      let formData = new FormData();
      formData.append("updates", JSON.stringify(updates));
      sortOrderFetcher.submit(formData, {
        method: "post",
        action: path.to.jobOperationsOrder(jobId)
      });
    },
    1000,
    true
  );

  const onCloseOnDrag = useCallback(() => {
    setCheckedState({});
  }, []);

  const onUpdateWorkInstruction = useDebounce(
    async (content: JSONContent) => {
      if (selectedItemId !== null && !temporaryItems[selectedItemId])
        await carbon
          ?.from("jobOperation")
          .update({
            workInstruction: content,
            updatedAt: today(getLocalTimeZone()).toString(),
            updatedBy: userId
          })
          .eq("id", selectedItemId!);
    },
    2500,
    true
  );

  const onUploadImage = useImageUpload(`parts/${selectedItemId}`);

  const [productionEvents, setProductionEvents] = useState<
    Database["public"]["Tables"]["productionEvent"]["Row"][]
  >([]);
  const [page, setPage] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const addOperationButtonRef = useRef<HTMLButtonElement>(null);
  const { isPhone } = useViewport();

  useChangedRows<Database["public"]["Tables"]["productionEvent"]["Row"]>({
    companyId,
    table: "productionEvent",
    enabled: !!selectedItemId && !temporaryItems[selectedItemId],
    onChange: ({ op, ids, rows }) => {
      if (op === "DELETE") {
        setProductionEvents((prevEvents) =>
          prevEvents.filter((event) => !ids.includes(event.id))
        );
        return;
      }
      const mine = rows.filter((row) => row.jobOperationId === selectedItemId);
      setProductionEvents((prevEvents) => {
        let next = prevEvents;
        for (const row of mine) {
          next = next.some((event) => event.id === row.id)
            ? next.map((event) => (event.id === row.id ? row : event))
            : [...next, row];
        }
        return next;
      });
    }
  });

  const loadMoreProductionEvents = useCallback(async () => {
    if (isLoading || !hasMore || !selectedItemId) return;

    setIsLoading(true);

    const newProductionEvents = await getProductionEventsPage(
      carbon!,
      selectedItemId,
      companyId,
      false,
      page + 1
    );

    if (newProductionEvents.data && newProductionEvents.data.length > 0) {
      setProductionEvents((prev) => [...prev, ...newProductionEvents.data]);
      setPage((prevPage) => prevPage + 1);
    } else {
      setHasMore(false);
    }

    setIsLoading(false);
  }, [isLoading, hasMore, carbon, selectedItemId, companyId, page]);

  const [tabChangeRerender, setTabChangeRerender] = useState<number>(1);

  useEffect(() => {
    if (initialOperations) {
      setWorkInstructions(
        initialOperations.reduce((acc, operation) => {
          if (operation.workInstruction && operation.id) {
            acc[operation.id] = operation.workInstruction;
          }
          return acc;
        }, {} as PendingWorkInstructions)
      );
    }
  }, [initialOperations]);

  const renderListItem = ({
    item,
    items,
    order,
    onToggleItem,
    onRemoveItem
  }: SortableItemRenderProps<ItemWithData>) => {
    const isOpen = item.id === selectedItemId;

    const tools =
      initialOperations.find((o) => o.id === item.id)?.jobOperationTool ?? [];
    const parameters =
      initialOperations.find((o) => o.id === item.id)?.jobOperationParameter ??
      [];
    const steps =
      initialOperations.find((o) => o.id === item.id)?.jobOperationStep ?? [];

    const tabs = [
      {
        id: 0,
        label: t`Details`,
        content: (
          <div className="flex w-full flex-col pr-2 py-2">
            <div>
              <OperationForm
                item={item}
                itemId={itemId}
                isDisabled={isDisabled}
                job={jobData?.job}
                locationId={locationId}
                workInstruction={workInstructions[item.id] ?? {}}
                setWorkInstructions={setWorkInstructions}
                setTemporaryItems={setTemporaryItems}
                setSelectedItemId={setSelectedItemId}
                temporaryItems={temporaryItems}
                onSubmit={() => {
                  setSelectedItemId(null);
                  addOperationButtonRef.current?.scrollIntoView({
                    behavior: "smooth",
                    block: "nearest",
                    inline: "center"
                  });
                }}
              />
            </div>
          </div>
        )
      },
      {
        id: 1,
        label: t`Instructions`,
        disabled:
          item.id in temporaryItems ||
          item.data.operationType === "Outside Processing",
        content: (
          <div className="flex flex-col">
            <div>
              {permissions.has(Permissions.Production.Jobs.Edit) ? (
                <Editor
                  label={t`Work Instructions`}
                  initialValue={
                    workInstructions[item.id] ?? ({} as JSONContent)
                  }
                  onUpload={onUploadImage}
                  onChange={(content) => {
                    if (!permissions.has(Permissions.Production.Jobs.Edit))
                      return;
                    setWorkInstructions((prev) => ({
                      ...prev,
                      [item.id]: content
                    }));
                    onUpdateWorkInstruction(content);
                  }}
                  mentions={[{ char: "@", items: itemMentions }]}
                  className="py-8"
                />
              ) : (
                <div
                  className="prose dark:prose-invert"
                  dangerouslySetInnerHTML={{
                    __html: generateHTML(
                      item.data.workInstruction ?? ({} as JSONContent)
                    )
                  }}
                />
              )}
            </div>
          </div>
        )
      },
      {
        id: 2,
        disabled:
          item.id in temporaryItems ||
          item.data.operationType === "Outside Processing",
        label: (
          <span className="flex items-center gap-2">
            <span>
              <Trans>Params</Trans>
            </span>
            {parameters.length > 0 && <Count count={parameters.length} />}
          </span>
        ),
        content: (
          <div className="flex w-full flex-col py-4">
            <ParametersForm
              parameters={parameters}
              operationId={item.id!}
              isDisabled={
                selectedItemId === null || !!temporaryItems[selectedItemId]
              }
              temporaryItems={temporaryItems}
            />
          </div>
        )
      },
      {
        id: 3,
        disabled:
          item.id in temporaryItems ||
          item.data.operationType === "Outside Processing",
        label: (
          <span className="flex items-center gap-2">
            <span>
              <Trans>Steps</Trans>
            </span>
            {steps.length > 0 && <Count count={steps.length} />}
          </span>
        ),
        content: (
          <div className="flex w-full flex-col py-4">
            <StepsForm
              steps={steps}
              operationId={item.id!}
              isDisabled={
                selectedItemId === null || !!temporaryItems[selectedItemId]
              }
              temporaryItems={temporaryItems}
              materials={materials}
              tools={tools}
            />
          </div>
        )
      },
      {
        id: 4,
        disabled:
          item.id in temporaryItems ||
          item.data.operationType === "Outside Processing",
        label: (
          <span className="flex items-center gap-2">
            <span>
              <Trans>Tools</Trans>
            </span>
            {tools.length > 0 && <Count count={tools.length} />}
          </span>
        ),
        content: (
          <div className="flex w-full flex-col py-4">
            <ToolsForm
              tools={tools}
              operationId={item.id!}
              isDisabled={
                selectedItemId === null || !!temporaryItems[selectedItemId]
              }
              temporaryItems={temporaryItems}
            />
          </div>
        )
      },
      {
        id: 5,
        disabled:
          item.id in temporaryItems ||
          item.data.operationType === "Outside Processing",
        label: t`Events`,
        content: (
          <div className="flex w-full flex-col pr-2 py-6 min-h-[300px]">
            <div>
              <InfiniteScroll
                component={ProductionEventActivity}
                items={productionEvents}
                loadMore={loadMoreProductionEvents}
                hasMore={hasMore}
              />
            </div>
          </div>
        )
      },
      {
        id: 6,
        disabled:
          item.id in temporaryItems ||
          item.data.operationType === "Outside Processing",
        label: t`Chat`,
        content: <OperationChat jobOperationId={item.id} />
      }
    ];

    return (
      <SortableListItem<Operation>
        isReadOnly={isReadOnly}
        item={item}
        items={items}
        order={order}
        key={item.id}
        isExpanded={isOpen}
        onSelectItem={setSelectedItemId}
        onToggleItem={onToggleItem}
        onRemoveItem={onRemoveItem}
        handleDrag={onCloseOnDrag}
        menuItems={
          item.id in temporaryItems ? null : (
            <>
              <ContextMenuItem asChild>
                <a href={path.to.external.mesJobOperation(item.id)}>
                  <LuPlay className="mr-2 h-4 w-4" />
                  <Trans>Open in MES</Trans>
                </a>
              </ContextMenuItem>
              <ContextMenuItem asChild>
                <Link to={newIssueUrl(item.data, issueUrlParams)}>
                  <LuShieldX className="mr-2 h-4 w-4" />
                  <Trans>Create Issue</Trans>
                </Link>
              </ContextMenuItem>
            </>
          )
        }
        renderExtra={(item) => (
          <div>
            <SortableListItemToggle
              isOpen={isOpen}
              onToggle={() => setSelectedItemId(isOpen ? null : item.id)}
            />
            <SortableListItemPanel isOpen={isOpen}>
              <DirectionAwareTabs
                className="mr-auto"
                tabs={tabs}
                onChange={() => setTabChangeRerender(tabChangeRerender + 1)}
              />
            </SortableListItemPanel>
          </div>
        )}
      />
    );
  };

  return (
    <Card>
      <HStack className="justify-between">
        <CardHeader>
          <CardTitle>
            <Trans>Bill of Process</Trans>
          </CardTitle>
        </CardHeader>

        <CardAction>
          <div className="flex items-center gap-2">
            {checkedIds.length > 1 && (
              <Button
                variant="destructive"
                leftIcon={<LuTrash />}
                isDisabled={isReadOnly}
                onClick={() => onRemoveItems(checkedIds)}
              >
                <Trans>Delete Selected</Trans>
              </Button>
            )}
            <Button
              data-testid={getTestId("action", "job.addOperation")}
              ref={addOperationButtonRef}
              variant="secondary"
              isDisabled={
                !permissions.has(Permissions.Production.Jobs.Edit) ||
                isAddingOperation ||
                isDisabled
              }
              onClick={onAddItem}
            >
              <Trans>Add Operation</Trans>
            </Button>
          </div>
        </CardAction>
      </HStack>
      <CardContent>
        <SortableList
          label={t`Bill of Process`}
          isReadOnly={isReadOnly}
          items={items}
          onReorder={onReorder}
          onToggleItem={onToggleItem}
          onRemoveItem={onRemoveItem}
          renderItem={renderListItem}
          emptyState={
            isPhone ? (
              <CompactEmpty
                className="py-10"
                icon={<LuWorkflow />}
                heading={<Trans>No operations yet</Trans>}
                description={
                  <Trans>Add the operations that make this item.</Trans>
                }
                primaryAction={
                  <Button
                    variant="secondary"
                    isDisabled={
                      !permissions.has(Permissions.Production.Jobs.Edit) ||
                      isAddingOperation ||
                      isDisabled
                    }
                    onClick={onAddItem}
                  >
                    <Trans>Add Operation</Trans>
                  </Button>
                }
              />
            ) : undefined
          }
        />
      </CardContent>
    </Card>
  );
};

export default JobBillOfProcess;

function StepsForm({
  operationId,
  isDisabled,
  steps,
  temporaryItems,
  materials,
  tools
}: {
  operationId: string;
  isDisabled: boolean;
  steps: JobOperationStep[];
  temporaryItems: TemporaryItems;
  materials: JobMaterial[];
  tools: OperationTool[];
}) {
  const fetcher = useFetcher<typeof newJobOperationStepAction>();
  const { t } = useLingui();
  const revalidator = useRevalidator();
  const sortOrderFetcher = useFetcher<{ success: boolean }>();
  const [type, setType] = useState<OperationStep["type"]>("Task");
  const [description, setDescription] = useState<JSONContent>({});
  const [numericControls, setNumericControls] = useState<string[]>([]);
  const toastedStepId = useRef<string | null>(null);

  // Initialize sort order state based on existing steps
  const [sortOrder, setSortOrder] = useState<string[]>(() =>
    [...steps]
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((step) => step.id || "")
  );

  const disclosure = useDisclosure();

  // Update sort order when steps change
  useEffect(() => {
    // Also when the last step is deleted: its id must leave the order.
    if (steps) {
      const sorted = [...steps]
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        .map((step) => step.id || "");
      setSortOrder(sorted);
    }
  }, [steps]);

  const onReorder = (newOrder: string[]) => {
    if (isDisabled) return;

    const updates: Record<string, number> = {};
    newOrder.forEach((id, index) => {
      updates[id] = index + 1;
    });
    setSortOrder(newOrder);
    updateSortOrder(updates);
  };

  const updateSortOrder = useDebounce(
    (updates: Record<string, number>) => {
      let formData = new FormData();
      formData.append("updates", JSON.stringify(updates));
      sortOrderFetcher.submit(formData, {
        method: "post",
        action: path.to.jobOperationStepOrder(operationId)
      });
    },
    1000,
    true
  );

  const typeOptions = useMemo(
    () =>
      procedureStepType.map((type) => ({
        label: (
          <HStack>
            <ProcedureStepTypeIcon type={type} className="mr-2" />
            {type}
          </HStack>
        ),
        value: type
      })),
    []
  );

  const { carbon } = useCarbon();
  const {
    id: userId,
    company: { id: companyId }
  } = useUser();
  const [allItems] = useItems();
  // Slides chosen while creating a step are buffered here (the step has no id yet); they're
  // attached to the new step right after it's created. See the effect below.
  // A buffered slide is image XOR model (imagePath / modelUploadId).
  const [draftSlides, setDraftSlides] = useState<
    {
      id: string;
      imagePath: string | null;
      modelUploadId: string | null;
      caption: string;
      size: SlideSize;
      annotations: SlideAnnotation[];
    }[]
  >([]);
  const [draftUploading, setDraftUploading] = useState(false);
  const draftFileInputRef = useRef<HTMLInputElement>(null);
  const draftModelInputRef = useRef<HTMLInputElement>(null);

  // Parts the operator can assign to a step. The whole bill of material is offered —
  // the BOM is the source of truth, and a line needn't be assigned to this operation
  // to be referenced by a step. Parts picked while CREATING a step are buffered here
  // and attached right after the step is created.
  const operationParts = useMemo(
    () =>
      (materials ?? []).map((m) => {
        const item = allItems.find((i) => i.id === m.itemId);
        return {
          id: m.id,
          name: item?.readableIdWithRevision ?? m.description ?? m.itemId,
          secondary: item
            ? (m.description ?? item.name ?? undefined)
            : undefined,
          quantity: m.quantity ?? 1
        };
      }),
    [materials, allItems]
  );
  const [draftParts, setDraftParts] = useState<string[]>([]);
  // Per-step share of each buffered part's BOM line (absent = the full line
  // quantity), keyed by jobMaterial id; written with the links on step create.
  const [draftPartQuantities, setDraftPartQuantities] = useState<
    Record<string, number>
  >({});

  // Tools the operator can assign to a step — the tool twin of operationParts/
  // draftParts. The whole tool LIBRARY is offered (keyed by tool item id); the
  // operation tool row is created server-side on attach when it doesn't exist
  // yet. Tools picked while CREATING a step are buffered here and attached
  // right after the step is created (see the effect below).
  const allTools = useTools();
  const operationTools = useMemo(() => {
    const opToolByToolId = new Map(
      (tools ?? []).flatMap((tl) =>
        tl.toolId ? [[tl.toolId, tl] as const] : []
      )
    );
    return allTools.map((tool) => ({
      id: tool.id,
      name: tool.readableIdWithRevision,
      secondary: tool.name ?? undefined,
      quantity: opToolByToolId.get(tool.id)?.quantity ?? 1,
      primary: opToolByToolId.has(tool.id)
    }));
  }, [tools, allTools]);
  const [draftTools, setDraftTools] = useState<string[]>([]);

  const itemMentions = useItemMentions((materials ?? []).map((m) => m.itemId));

  const onUploadImage = useImageUpload("parts");

  const onAddDraftSlide = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !carbon) return;
    setDraftUploading(true);
    try {
      const upload = isHeic(file.name, file.type)
        ? await convertHeicToJpeg(carbon, {
            bucket: getCompanyPrivateBucket(companyId),
            directory: `${companyId}/tmp`,
            file
          })
        : file;
      const ext = upload.name.split(".").pop();
      const fileName = `${companyId}/parts/${nanoid()}.${ext}`;
      const result = await storage(carbon)
        .company(companyId)
        .upload(fileName, upload);
      if (result.error || !result.data) {
        toastError(t`Failed to upload image`, result.error);
        return;
      }
      setDraftSlides((prev) => [
        ...prev,
        {
          id: nanoid(),
          imagePath: result.data.path,
          modelUploadId: null,
          caption: "",
          size: "medium",
          annotations: []
        }
      ]);
    } catch {
      toast.error(t`Failed to convert image`);
    } finally {
      setDraftUploading(false);
    }
  };

  // Upload a chosen 3D model, register it as a modelUpload (which also kicks the
  // assembler's STEP → GLB conversion), and buffer it as a draft model slide.
  const onAddDraftModel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !carbon) return;
    setDraftUploading(true);
    try {
      const modelUploadId = await uploadStepSlideModel(carbon, companyId, file);
      if (!modelUploadId) {
        toast.error(t`Failed to upload model`);
        return;
      }
      setDraftSlides((prev) => [
        ...prev,
        {
          id: nanoid(),
          imagePath: null,
          modelUploadId,
          caption: "",
          size: "medium",
          annotations: []
        }
      ]);
    } finally {
      setDraftUploading(false);
    }
  };

  // When the new step is created, attach any buffered slides to it, then revalidate so they
  // show on the step and reset the buffer for the next step.
  useEffect(() => {
    const newStepId = (fetcher.data as { id?: string | null } | undefined)?.id;
    if (!newStepId || draftSlides.length === 0 || !carbon) return;
    let cancelled = false;
    // Snapshot the batch so anything added for the next step survives this save.
    const batch = draftSlides;
    (async () => {
      const slideRows = batch.map((slide, index) => ({
        stepId: newStepId,
        imagePath: slide.imagePath,
        modelUploadId: slide.modelUploadId,
        caption: slide.caption || null,
        sortOrder: index + 1,
        size: slide.size,
        annotations: slide.annotations,
        companyId,
        createdBy: userId
      }));
      const { error } = await carbon
        .from("jobOperationStepSlide")
        .insert(slideRows);
      if (cancelled) return;
      if (error) {
        toastError(t`Failed to save slides`, error);
        return;
      }
      const savedIds = new Set(batch.map((slide) => slide.id));
      setDraftSlides((prev) => prev.filter((slide) => !savedIds.has(slide.id)));
      revalidator.revalidate();
    })();
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- keyed off the created step id
  }, [fetcher.data]);

  // When the new step is created, attach any buffered parts, then revalidate + reset.
  useEffect(() => {
    const newStepId = (fetcher.data as { id?: string | null } | undefined)?.id;
    if (!newStepId || draftParts.length === 0 || !carbon) return;
    let cancelled = false;
    const batch = draftParts;
    (async () => {
      // Omit the quantity column when unset so the default path still works
      // against a pre-migration schema (the column only ships on main).
      const { error } = await carbon.from("jobMaterialStep").insert(
        batch.map((jobMaterialId) => ({
          jobMaterialId,
          jobOperationStepId: newStepId,
          ...(draftPartQuantities[jobMaterialId] != null
            ? { quantity: draftPartQuantities[jobMaterialId] }
            : {})
        }))
      );
      if (cancelled) return;
      if (error) {
        toastError(t`Failed to save parts`, error);
        return;
      }
      const savedIds = new Set(batch);
      setDraftParts((prev) => prev.filter((id) => !savedIds.has(id)));
      setDraftPartQuantities({});
      revalidator.revalidate();
    })();
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- keyed off the created step id
  }, [fetcher.data]);

  // When the new step is created, attach any buffered tools, then revalidate + reset.
  // Goes through the step-tool route (not a direct insert) because the buffer holds
  // tool ITEM ids and the operation tool row may not exist yet — the route creates
  // it before linking. Sequential so a repeated tool never races its own creation.
  useEffect(() => {
    const newStepId = (fetcher.data as { id?: string | null } | undefined)?.id;
    if (!newStepId || draftTools.length === 0 || !carbon) return;
    let cancelled = false;
    const batch = draftTools;
    (async () => {
      let failed = false;
      for (const toolId of batch) {
        const fd = new FormData();
        fd.append("toolId", toolId);
        fd.append("stepId", newStepId);
        fd.append("linked", "true");
        const res = await fetch(path.to.jobOperationStepTool, {
          method: "POST",
          body: fd
        });
        if (!res.ok) failed = true;
      }
      if (cancelled) return;
      if (failed) {
        toast.error(t`Failed to save tools`);
        return;
      }
      const savedIds = new Set(batch);
      setDraftTools((prev) => prev.filter((id) => !savedIds.has(id)));
      revalidator.revalidate();
    })();
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- keyed off the created step id
  }, [fetcher.data]);

  const onCancelAddStep = () => {
    setType("Task");
    setDescription({});
    setNumericControls([]);
    setDraftSlides([]);
    setDraftParts([]);
    setDraftPartQuantities({});
    setDraftTools([]);
    disclosure.onClose();
  };

  if (isDisabled && temporaryItems[operationId]) {
    return (
      <Alert className="max-w-[420px] mx-auto my-8">
        <LuTriangleAlert />
        <AlertTitle>
          <Trans>Cannot add steps to unsaved operation</Trans>
        </AlertTitle>
        <AlertDescription>
          Please save the operation before adding steps.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <AddStepPanel
        isOpen={disclosure.isOpen}
        isDisabled={isDisabled}
        onOpen={disclosure.onOpen}
      >
        <ValidatedForm
          data-testid={getTestId("form", "operation.step")}
          action={path.to.newJobOperationStep}
          method="post"
          validator={operationStepValidator}
          fetcher={fetcher}
          resetAfterSubmit
          defaultValues={{
            id: undefined,
            name: "",
            description: "",
            type: "Task",
            unitOfMeasureCode: "",
            minValue: 0,
            maxValue: 0,
            listValues: [],
            sortOrder:
              steps.reduce((acc, a) => Math.max(acc, a.sortOrder ?? 0), 0) + 1,
            operationId
          }}
          onAfterSubmit={() => {
            const newStepId = (
              fetcher.data as { id?: string | null } | undefined
            )?.id;
            if (!newStepId || newStepId === toastedStepId.current) return;
            toastedStepId.current = newStepId;
            // Only clear the controlled fields once the step actually saved.
            setType("Task");
            setDescription({});
            setNumericControls([]);
            toast.success(t`Step added`);
            disclosure.onClose();
          }}
          className="w-full"
        >
          <Hidden name="operationId" />
          <Hidden name="sortOrder" />
          <Hidden name="description" value={JSON.stringify(description)} />
          <VStack spacing={4}>
            <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              <SelectControlled
                name="type"
                label={t`Type`}
                options={typeOptions}
                value={type}
                onChange={(option) => {
                  if (option) {
                    setType(option.value as OperationStep["type"]);
                  }
                }}
              />
              <Input name="name" label={t`Name`} />
            </div>

            <VStack
              spacing={2}
              className="w-full col-span-2 max-md:col-span-full"
            >
              <Label>
                <Trans>Description</Trans>
              </Label>
              <Editor
                label={t`Description`}
                initialValue={description}
                onUpload={onUploadImage}
                onChange={(value) => {
                  setDescription(value);
                }}
                mentions={[{ char: "@", items: itemMentions }]}
                className="[&_.is-empty]:text-muted-foreground min-h-[120px] p-4 rounded-lg border w-full"
              />
            </VStack>

            {type === "Measurement" && (
              <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                <UnitOfMeasure
                  name="unitOfMeasureCode"
                  label={t`Unit of Measure`}
                />

                <ToggleGroup
                  type="multiple"
                  value={numericControls}
                  onValueChange={setNumericControls}
                  className="justify-start items-start mt-6"
                >
                  <ToggleGroupItem size="sm" value="min">
                    <LuMinimize2 className="mr-2" />
                    <Trans>Minimum</Trans>
                  </ToggleGroupItem>
                  <ToggleGroupItem size="sm" value="max">
                    <LuMaximize2 className="mr-2" />
                    <Trans>Maximum</Trans>
                  </ToggleGroupItem>
                </ToggleGroup>

                {numericControls.includes("min") && (
                  <Number
                    name="minValue"
                    label={t`Minimum`}
                    formatOptions={{
                      minimumFractionDigits: 0,
                      maximumFractionDigits: 10
                    }}
                  />
                )}
                {numericControls.includes("max") && (
                  <Number
                    name="maxValue"
                    label={t`Maximum`}
                    formatOptions={{
                      minimumFractionDigits: 0,
                      maximumFractionDigits: 10
                    }}
                  />
                )}
              </div>
            )}
            {type === "List" && (
              <ArrayInput
                name="listValues"
                label={t`List Options`}
                isRequired
              />
            )}
            {type === "Inspection" && (
              <>
                <PhotoCaptures
                  name="photoCaptures"
                  defaultValue={null}
                  companyId={companyId}
                  isDisabled={isDisabled}
                />
                <InspectionResultSpec
                  defaultSpec={null}
                  defaultKey={null}
                  isDisabled={isDisabled}
                />
              </>
            )}

            <SlidesEditor
              slides={draftSlides.map((slide) => ({
                key: slide.id,
                imagePath: slide.imagePath,
                modelUploadId: slide.modelUploadId,
                caption: slide.caption,
                size: slide.size,
                annotations: slide.annotations
              }))}
              isDisabled={isDisabled}
              busy={draftUploading}
              fileInputRef={draftFileInputRef}
              onFileChange={onAddDraftSlide}
              modelInputRef={draftModelInputRef}
              onModelFileChange={onAddDraftModel}
              onRemove={(index) =>
                setDraftSlides((prev) => prev.filter((_, i) => i !== index))
              }
              onCaptionBlur={(index, caption) =>
                setDraftSlides((prev) =>
                  prev.map((slide, i) =>
                    i === index ? { ...slide, caption } : slide
                  )
                )
              }
              onAnnotationsChange={(index, annotations) =>
                setDraftSlides((prev) =>
                  prev.map((slide, i) =>
                    i === index ? { ...slide, annotations } : slide
                  )
                )
              }
            />

            <StepLinkEditor
              label={t`Parts`}
              addLabel={t`Add parts`}
              emptyLabel={t`No parts`}
              searchPlaceholder={t`Search parts...`}
              removeLabel={t`Remove part`}
              items={operationParts.map((p) => ({
                ...p,
                linkedQuantity: draftPartQuantities[p.id] ?? null
              }))}
              linkedIds={draftParts}
              isDisabled={isDisabled}
              onAdd={(partId) =>
                setDraftParts((prev) =>
                  prev.includes(partId) ? prev : [...prev, partId]
                )
              }
              onRemove={(partId) => {
                setDraftParts((prev) => prev.filter((id) => id !== partId));
                setDraftPartQuantities((prev) => {
                  const { [partId]: _removed, ...rest } = prev;
                  return rest;
                });
              }}
              onQuantityChange={(partId, quantity) =>
                setDraftPartQuantities((prev) => ({
                  ...prev,
                  [partId]: quantity
                }))
              }
            />

            <StepLinkEditor
              label={t`Tools`}
              addLabel={t`Add tools`}
              emptyLabel={t`No tools`}
              searchPlaceholder={t`Search tools...`}
              removeLabel={t`Remove tool`}
              icon={<LuHammer />}
              items={operationTools}
              linkedIds={draftTools}
              primaryGroupLabel={t`On this operation`}
              secondaryGroupLabel={t`All tools`}
              isDisabled={isDisabled}
              onAdd={(toolId) =>
                setDraftTools((prev) =>
                  prev.includes(toolId) ? prev : [...prev, toolId]
                )
              }
              onRemove={(toolId) =>
                setDraftTools((prev) => prev.filter((id) => id !== toolId))
              }
            />

            <AddStepActions
              onCancel={onCancelAddStep}
              isDisabled={isDisabled}
              isSubmitting={fetcher.state !== "idle"}
            />
          </VStack>
        </ValidatedForm>
      </AddStepPanel>

      {steps.length > 0 && (
        <div className="border rounded-lg ">
          <Reorder.Group
            axis="y"
            values={sortOrder}
            onReorder={onReorder}
            className="w-full"
          >
            {sortOrder.map((stepId) => {
              const step = steps.find((s) => s.id === stepId);
              if (!step) return null;
              const index = sortOrder.indexOf(stepId);
              return (
                <DraggableStepItem
                  key={stepId}
                  stepId={stepId}
                  isDisabled={isDisabled}
                >
                  {(dragControls) => (
                    <StepsListItem
                      attribute={step}
                      operationId={operationId}
                      typeOptions={typeOptions}
                      materials={materials}
                      tools={tools}
                      isDisabled={isDisabled}
                      dragControls={dragControls}
                      itemMentions={itemMentions}
                      className={cn(
                        index === 0 && "rounded-t-lg",
                        index === sortOrder.length - 1 &&
                          "rounded-b-lg border-none"
                      )}
                    />
                  )}
                </DraggableStepItem>
              );
            })}
          </Reorder.Group>
        </div>
      )}
    </div>
  );
}

// Parts assigned to an EXISTING job step — the step-side of the part↔step link. Toggles each
// jobMaterialStep link immediately via the material route. Job-tier twin of StepParts.
// Lists the method's whole bill of material — the BOM is the source of truth, and a
// line needn't be assigned to this operation to be referenced by a step.
function JobStepParts({
  step,
  materials,
  isDisabled
}: {
  step: JobOperationStep;
  materials: JobMaterial[];
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher();
  const [allItems] = useItems();

  const operationParts = (materials ?? []).map((m) => {
    const item = allItems.find((i) => i.id === m.itemId);
    const link = (m.jobMaterialStep ?? []).find(
      (s) => s.jobOperationStepId === step.id
    );
    return {
      id: m.id,
      name: item?.readableIdWithRevision ?? m.description ?? m.itemId,
      secondary: item ? (m.description ?? item.name ?? undefined) : undefined,
      quantity: m.quantity ?? 1,
      linkedQuantity: link?.quantity ?? null
    };
  });

  const linkedPartIds = (materials ?? [])
    .filter((m) =>
      (m.jobMaterialStep ?? []).some((s) => s.jobOperationStepId === step.id)
    )
    .map((m) => m.id);

  const toggle = (partId: string, linked: boolean, quantity?: number) => {
    if (!step.id) return;
    const fd = new FormData();
    fd.append("materialId", partId);
    fd.append("stepId", step.id);
    fd.append("linked", String(linked));
    if (linked && quantity !== undefined) {
      fd.append("quantity", String(quantity));
    }
    fetcher.submit(fd, {
      method: "post",
      action: path.to.jobOperationStepMaterial
    });
  };

  return (
    <StepLinkEditor
      label={t`Parts`}
      addLabel={t`Add parts`}
      emptyLabel={t`No parts`}
      searchPlaceholder={t`Search parts...`}
      removeLabel={t`Remove part`}
      items={operationParts}
      linkedIds={linkedPartIds}
      isDisabled={isDisabled}
      busy={fetcher.state !== "idle"}
      onAdd={(id) => toggle(id, true)}
      onRemove={(id) => toggle(id, false)}
      onQuantityChange={(id, quantity) => toggle(id, true, quantity)}
    />
  );
}

// Tools assigned to an EXISTING job step — the step-side of the tool↔step link. Toggles each
// jobOperationToolStep link immediately via the tool route. Job-tier twin of StepTools.
function JobStepTools({
  step,
  tools,
  isDisabled
}: {
  step: JobOperationStep;
  tools: OperationTool[];
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher();
  const allTools = useTools();

  // The whole tool LIBRARY is offered (keyed by tool item id) — an operation
  // needn't have a tool on its Tools tab first; picking one here creates the
  // operation tool row (quantity 1) server-side before linking it to the step.
  const opToolByToolId = new Map(
    (tools ?? []).flatMap((tl) => (tl.toolId ? [[tl.toolId, tl] as const] : []))
  );
  const stepTools = allTools.map((tool) => ({
    id: tool.id,
    name: tool.readableIdWithRevision,
    secondary: tool.name ?? undefined,
    quantity: opToolByToolId.get(tool.id)?.quantity ?? 1,
    primary: opToolByToolId.has(tool.id)
  }));

  const linkedToolIds = (tools ?? [])
    .filter((tl) =>
      (tl.jobOperationToolStep ?? []).some(
        (s) => s.jobOperationStepId === step.id
      )
    )
    .flatMap((tl) => (tl.toolId ? [tl.toolId] : []));
  const everyStepCount = (tools ?? []).filter(
    (tl) => !tl.jobOperationToolStep?.length
  ).length;

  const toggle = (toolId: string, linked: boolean) => {
    if (!step.id) return;
    const fd = new FormData();
    fd.append("toolId", toolId);
    fd.append("stepId", step.id);
    fd.append("linked", String(linked));
    fetcher.submit(fd, {
      method: "post",
      action: path.to.jobOperationStepTool
    });
  };

  return (
    <StepLinkEditor
      label={t`Tools`}
      addLabel={t`Add tools`}
      emptyLabel={t`No tools`}
      searchPlaceholder={t`Search tools...`}
      removeLabel={t`Remove tool`}
      icon={<LuHammer />}
      items={stepTools}
      primaryGroupLabel={t`On this operation`}
      secondaryGroupLabel={t`All tools`}
      linkedIds={linkedToolIds}
      isDisabled={isDisabled}
      busy={fetcher.state !== "idle"}
      onAdd={(id) => toggle(id, true)}
      onRemove={(id) => toggle(id, false)}
      note={everyStepCount > 0 && <EveryStepToolsNote count={everyStepCount} />}
    />
  );
}

// Reference images ("slides") for an EXISTING job step — upload, caption, resize, annotate,
// delete; persisted immediately via the job slide routes. Job-tier twin of the item
// StepSlides (BillOfProcess); reuses the shared SlidesEditor. Lets an operator's reference
// content be corrected on the job without recreating it, since the MES reads the job copy.
function JobStepSlides({
  step,
  isDisabled
}: {
  step: JobOperationStep;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher();
  const captionFetcher = useFetcher();
  const { carbon } = useCarbon();
  const {
    company: { id: companyId }
  } = useUser();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const slides = ((step.jobOperationStepSlide ?? []) as OperationStepSlide[])
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const nextSortOrder = () =>
    slides.reduce((m, s) => Math.max(m, s.sortOrder ?? 0), 0) + 1;

  const onAddFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !carbon || !step.id) return;
    setUploading(true);
    try {
      const upload = isHeic(file.name, file.type)
        ? await convertHeicToJpeg(carbon, {
            bucket: getCompanyPrivateBucket(companyId),
            directory: `${companyId}/tmp`,
            file
          })
        : file;
      const ext = upload.name.split(".").pop();
      const fileName = `${companyId}/parts/${nanoid()}.${ext}`;
      const result = await storage(carbon)
        .company(companyId)
        .upload(fileName, upload);
      if (result.error || !result.data) {
        toastError(t`Failed to upload image`, result.error);
        return;
      }
      const fd = new FormData();
      fd.append("stepId", step.id);
      fd.append("imagePath", result.data.path);
      fd.append("sortOrder", String(nextSortOrder()));
      fetcher.submit(fd, {
        method: "post",
        action: path.to.newJobOperationStepSlide
      });
    } catch {
      toast.error(t`Failed to convert image`);
    } finally {
      setUploading(false);
    }
  };

  // Upload a 3D model and attach it to the step as a model slide. The model-upload
  // API also starts the assembler's STEP → GLB conversion.
  const onAddModelFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !carbon || !step.id) return;
    setUploading(true);
    try {
      const modelUploadId = await uploadStepSlideModel(carbon, companyId, file);
      if (!modelUploadId) {
        toast.error(t`Failed to upload model`);
        return;
      }
      const fd = new FormData();
      fd.append("stepId", step.id);
      fd.append("modelUploadId", modelUploadId);
      fd.append("sortOrder", String(nextSortOrder()));
      fetcher.submit(fd, {
        method: "post",
        action: path.to.newJobOperationStepSlide
      });
    } finally {
      setUploading(false);
    }
  };

  // Update one slide: always carries the required fields (id → the route updates rather
  // than inserts; stepId + the slide's content field satisfy the validator) plus whatever
  // changed. Fields not sent are preserved, so a caption edit never wipes size/annotations
  // and vice-versa.
  function saveSlide(
    slide: OperationStepSlide,
    fields: Record<string, string>
  ) {
    const fd = new FormData();
    fd.append("id", slide.id);
    fd.append("stepId", slide.stepId);
    if (slide.imagePath) fd.append("imagePath", slide.imagePath);
    if (slide.modelUploadId) fd.append("modelUploadId", slide.modelUploadId);
    fd.append("sortOrder", String(slide.sortOrder ?? 1));
    for (const [key, value] of Object.entries(fields)) fd.append(key, value);
    captionFetcher.submit(fd, {
      method: "post",
      action: path.to.newJobOperationStepSlide
    });
  }

  return (
    <SlidesEditor
      slides={slides.map((s) => ({
        key: s.id,
        imagePath: s.imagePath,
        modelUploadId: s.modelUploadId,
        caption: s.caption,
        size: s.size,
        annotations: s.annotations
      }))}
      isDisabled={isDisabled}
      busy={uploading || fetcher.state !== "idle"}
      fileInputRef={fileInputRef}
      onFileChange={onAddFile}
      modelInputRef={modelInputRef}
      onModelFileChange={onAddModelFile}
      onRemove={(index) => {
        const slide = slides[index];
        if (!slide) return;
        fetcher.submit(null, {
          method: "post",
          action: path.to.deleteJobOperationStepSlide(slide.id)
        });
      }}
      onCaptionBlur={(index, caption) => {
        const slide = slides[index];
        if (slide && (slide.caption ?? "") !== caption)
          saveSlide(slide, { caption });
      }}
      onAnnotationsChange={(index, annotations) => {
        const slide = slides[index];
        if (slide)
          saveSlide(slide, { annotations: JSON.stringify(annotations) });
      }}
    />
  );
}

function DraggableStepItem({
  stepId,
  isDisabled,
  children
}: {
  stepId: string;
  isDisabled: boolean;
  children: (dragControls: DragControls) => ReactNode;
}) {
  const dragControls = useDragControls();
  return (
    <Reorder.Item
      key={stepId}
      value={stepId}
      dragListener={false}
      dragControls={dragControls}
    >
      {children(dragControls)}
    </Reorder.Item>
  );
}

function StepsListItem({
  attribute,
  operationId,
  typeOptions,
  materials,
  tools,
  isDisabled = false,
  dragControls,
  itemMentions,
  className
}: {
  attribute: JobOperationStep;
  operationId: string;
  typeOptions: { label: JSX.Element; value: string }[];
  materials: JobMaterial[];
  tools: OperationTool[];
  isDisabled?: boolean;
  dragControls?: DragControls;
  itemMentions: { id: string; label: string }[];
  className?: string;
}) {
  const {
    name,
    unitOfMeasureCode,
    minValue,
    maxValue,
    id,
    updatedBy,
    updatedAt,
    createdBy,
    createdAt
  } = attribute;

  const disclosure = useDisclosure();
  const deleteModalDisclosure = useDisclosure();
  const submitted = useRef(false);
  const fetcher = useAction<typeof editJobOperationStepAction>({
    onSettled: () => {
      if (submitted.current) {
        disclosure.onClose();
        submitted.current = false;
      }
    }
  });
  const duplicateStepFetcher = useFetcher();
  const { t } = useLingui();
  const { company } = useUser();
  const [description, setDescription] = useState<JSONContent>(() => {
    if (!attribute.description) return {};
    // Handle both object and string formats
    if (typeof attribute.description === "object") {
      return attribute.description as JSONContent;
    }
    try {
      return JSON.parse(attribute.description);
      // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
    } catch (e) {
      return {};
    }
  });

  const [type, setType] = useState<OperationStep["type"]>(attribute.type);
  const [numericControls, setNumericControls] = useState<string[]>(() => {
    const controls = [];
    if (type === "Measurement") {
      if (minValue !== null) {
        controls.push("min");
      }
      if (maxValue !== null) {
        controls.push("max");
      }
    }
    return controls;
  });

  const isUpdated = updatedBy !== null;
  const person = isUpdated ? updatedBy : createdBy;
  const date = updatedAt ?? createdAt;

  const unitOfMeasures = useUnitOfMeasure();

  const onUploadImage = useImageUpload("parts");

  if (!id) return null;

  return (
    <div className={cn("border-b p-6 bg-card", className)}>
      {disclosure.isOpen ? (
        <ValidatedForm
          action={path.to.jobOperationStep(id)}
          method="post"
          validator={operationStepValidator}
          fetcher={fetcher}
          resetAfterSubmit
          onSubmit={() => {
            disclosure.onClose();
          }}
          defaultValues={{
            ...attribute,
            operationId
          }}
          className="w-full"
        >
          <Hidden name="operationId" />
          <Hidden name="description" value={JSON.stringify(description)} />
          <VStack spacing={4}>
            <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              <SelectControlled
                name="type"
                label={t`Type`}
                options={typeOptions}
                onChange={(option) => {
                  if (option) {
                    setType(option.value as OperationStep["type"]);
                  }
                }}
              />
              <Input name="name" label={t`Name`} />
            </div>

            <VStack
              spacing={2}
              className="w-full col-span-2 max-md:col-span-full"
            >
              <Label>
                <Trans>Description</Trans>
              </Label>
              <Editor
                label={t`Description`}
                initialValue={description}
                onUpload={onUploadImage}
                onChange={(value) => {
                  setDescription(value);
                }}
                mentions={[{ char: "@", items: itemMentions }]}
                className="[&_.is-empty]:text-muted-foreground min-h-[120px] p-4 rounded-lg border w-full"
              />
            </VStack>

            {type === "Measurement" && (
              <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                <UnitOfMeasure
                  name="unitOfMeasureCode"
                  label={t`Unit of Measure`}
                />

                <ToggleGroup
                  type="multiple"
                  value={numericControls}
                  onValueChange={setNumericControls}
                  className="justify-start items-start mt-6"
                >
                  <ToggleGroupItem size="sm" value="min">
                    <LuMinimize2 className="mr-2" />
                    <Trans>Minimum</Trans>
                  </ToggleGroupItem>
                  <ToggleGroupItem size="sm" value="max">
                    <LuMaximize2 className="mr-2" />
                    <Trans>Maximum</Trans>
                  </ToggleGroupItem>
                </ToggleGroup>

                {numericControls.includes("min") && (
                  <Number
                    name="minValue"
                    label={t`Minimum`}
                    formatOptions={{
                      minimumFractionDigits: 0,
                      maximumFractionDigits: 10
                    }}
                  />
                )}
                {numericControls.includes("max") && (
                  <Number
                    name="maxValue"
                    label={t`Maximum`}
                    formatOptions={{
                      minimumFractionDigits: 0,
                      maximumFractionDigits: 10
                    }}
                  />
                )}
              </div>
            )}
            {type === "List" && (
              <ArrayInput
                name="listValues"
                label={t`List Options`}
                isRequired
              />
            )}
            {type === "Inspection" && (
              <>
                <PhotoCaptures
                  name="photoCaptures"
                  defaultValue={attribute.photoCaptures}
                  companyId={company.id}
                  isDisabled={isDisabled}
                />
                <InspectionResultSpec
                  defaultSpec={attribute.inspectionSpec}
                  defaultKey={attribute.key}
                  isDisabled={isDisabled}
                />
              </>
            )}
            <JobStepSlides step={attribute} isDisabled={isDisabled} />
            <JobStepParts
              step={attribute}
              materials={materials}
              isDisabled={isDisabled}
            />
            <JobStepTools
              step={attribute}
              tools={tools}
              isDisabled={isDisabled}
            />
            <HStack className="w-full justify-end" spacing={2}>
              <Button variant="secondary" onClick={disclosure.onClose}>
                Cancel
              </Button>
              <Submit
                isDisabled={fetcher.state !== "idle"}
                isLoading={fetcher.state !== "idle"}
              >
                Save
              </Submit>
            </HStack>
          </VStack>
        </ValidatedForm>
      ) : (
        <div className="flex flex-col gap-2 w-full">
          <div className="flex flex-1 justify-between items-center w-full">
            <HStack spacing={4} className="w-1/2">
              <IconButton
                aria-label={t`Drag handle`}
                icon={<LuGripVertical />}
                variant="ghost"
                disabled={isDisabled}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  if (!isDisabled && dragControls) dragControls.start(e);
                }}
                style={{ touchAction: "none" }}
              />
              <HStack spacing={4} className="flex-1">
                <div className="bg-muted border rounded-full flex items-center justify-center p-2">
                  <ProcedureStepTypeIcon type={type} />
                </div>
                <VStack spacing={0}>
                  <HStack>
                    <p className="text-foreground text-sm font-medium">
                      {attribute.name}
                    </p>
                    {attribute.description &&
                    Object.keys(attribute.description).length > 0 ? (
                      <Tooltip>
                        <TooltipTrigger>
                          <LuInfo className="text-muted-foreground size-3" />
                        </TooltipTrigger>
                        <TooltipContent side="right">
                          <p
                            className="prose prose-sm dark:prose-invert text-foreground text-sm"
                            dangerouslySetInnerHTML={{
                              __html: generateHTML(attribute.description)
                            }}
                          />
                        </TooltipContent>
                      </Tooltip>
                    ) : null}
                  </HStack>
                  {attribute.type === "Measurement" && (
                    <span className="text-xs text-muted-foreground">
                      <MeasurementLimits
                        minValue={attribute.minValue}
                        maxValue={attribute.maxValue}
                        unit={
                          unitOfMeasures.find(
                            (u) => u.value === unitOfMeasureCode
                          )?.label
                        }
                      />
                    </span>
                  )}
                </VStack>
              </HStack>
            </HStack>
            <div className="flex items-center justify-end gap-2">
              <HStack spacing={2}>
                <span className="text-xs text-muted-foreground">
                  {isUpdated ? "Updated" : "Created"}{" "}
                  <DateTime value={date} variant="relative" />
                </span>
                <EmployeeAvatar employeeId={person} withName={false} />
              </HStack>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    aria-label={t`Open menu`}
                    icon={<LuEllipsisVertical />}
                    variant="ghost"
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    shortcut={MENU_ITEM_SHORTCUTS.edit}
                    onClick={disclosure.onOpen}
                  >
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    shortcut={MENU_ITEM_SHORTCUTS.duplicate}
                    onClick={() =>
                      duplicateStepFetcher.submit(null, {
                        method: "post",
                        action: path.to.duplicateJobOperationStep(id)
                      })
                    }
                  >
                    Duplicate
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    shortcut={MENU_ITEM_SHORTCUTS.delete}
                    destructive
                    onClick={deleteModalDisclosure.onOpen}
                  >
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          {attribute.jobOperationStepRecord && (
            <PreviewStepRecords attribute={attribute} />
          )}
        </div>
      )}
      <ConfirmDelete
        action={path.to.deleteJobOperationStep(id)}
        isOpen={deleteModalDisclosure.isOpen}
        name={name}
        text={`Are you sure you want to delete the ${name} attribute from this operation? This cannot be undone.`}
        onCancel={() => {
          deleteModalDisclosure.onClose();
        }}
        onSubmit={() => {
          deleteModalDisclosure.onClose();
        }}
      />
    </div>
  );
}

function PreviewStepRecords({ attribute }: { attribute: JobOperationStep }) {
  if (
    !attribute.jobOperationStepRecord ||
    !Array.isArray(attribute.jobOperationStepRecord) ||
    attribute.jobOperationStepRecord.length === 0
  ) {
    // No records yet — don't render the empty bordered box (it shows as a stray line).
    return null;
  }

  const records = attribute.jobOperationStepRecord;

  return (
    <div className="mt-4">
      <div className="border rounded-lg overflow-hidden">
        {records.map((record, index) => (
          <div
            key={record.id || index}
            className={cn(
              "flex flex-1 items-center justify-between px-3 py-2",
              index !== records.length - 1 && "border-b"
            )}
          >
            <div className="flex w-1/2 items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground font-medium">
                Record {index + 1}
              </span>
              <div className="text-right font-medium">
                <PreviewStepRecord attribute={attribute} record={record} />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 w-1/2">
              <HStack spacing={2}>
                <span className="text-xs text-muted-foreground">
                  Created{" "}
                  <DateTime value={record.createdAt ?? ""} variant="relative" />
                </span>
                <EmployeeAvatar
                  employeeId={record.createdBy}
                  withName={false}
                />
              </HStack>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function PreviewStepRecord({
  attribute,
  record
}: {
  attribute: JobOperationStep;
  record: any;
}) {
  const unitOfMeasures = useUnitOfMeasure();
  const [employees] = usePeople();
  const numberFormatter = useNumberFormatter();

  return (
    <>
      {attribute.type === "Task" && (
        <Checkbox
          checked={record.booleanValue ?? false}
          aria-label={attribute.name}
        />
      )}
      {attribute.type === "Checkbox" && (
        <Checkbox
          checked={record.booleanValue ?? false}
          aria-label={attribute.name}
        />
      )}
      {attribute.type === "Value" && <p className="text-sm">{record.value}</p>}
      {attribute.type === "Measurement" &&
        typeof record.numericValue === "number" && (
          <p
            className={cn(
              "text-sm",
              attribute.minValue !== null &&
                attribute.minValue !== undefined &&
                record.numericValue < attribute.minValue &&
                "text-red-500",
              attribute.maxValue !== null &&
                attribute.maxValue !== undefined &&
                record.numericValue > attribute.maxValue &&
                "text-red-500"
            )}
          >
            {numberFormatter.format(record.numericValue)}{" "}
            {
              unitOfMeasures.find(
                (u) => u.value === attribute.unitOfMeasureCode
              )?.label
            }
          </p>
        )}
      {attribute.type === "Timestamp" && (
        <p className="text-sm">
          <DateTime value={record.value ?? ""} variant="absolute" />
        </p>
      )}
      {attribute.type === "List" && <p className="text-sm">{record.value}</p>}
      {attribute.type === "Person" && (
        <p className="text-sm">
          {employees.find((e) => e.id === record.userValue)?.name}
        </p>
      )}
      {attribute.type === "File" && record.value && (
        <div className="flex justify-end gap-2 text-xs">
          <LuPaperclip className="size-4 text-muted-foreground" />
          <a
            href={getPrivateUrl(record.value)}
            target="_blank"
            rel="noopener noreferrer"
          >
            View File
          </a>
        </div>
      )}
      {attribute.type === "Inspection" && (
        <div className="flex justify-end gap-2 items-center text-sm">
          <StepFileThumbnails
            files={record.jobOperationStepRecordFile ?? []}
            compact
          />
          <Checkbox
            checked={record.booleanValue ?? false}
            aria-label={attribute.name}
          />
        </div>
      )}
    </>
  );
}

function ParametersForm({
  operationId,
  isDisabled,
  parameters,
  temporaryItems
}: {
  operationId: string;
  isDisabled: boolean;
  parameters: OperationParameter[];
  temporaryItems: TemporaryItems;
}) {
  const fetcher = useFetcher<typeof newJobOperationParameterAction>();
  const { t } = useLingui();

  if (isDisabled && temporaryItems[operationId]) {
    return (
      <Alert className="max-w-[420px] mx-auto my-8">
        <LuTriangleAlert />
        <AlertTitle>
          <Trans>Cannot add parameters to unsaved operation</Trans>
        </AlertTitle>
        <AlertDescription>
          Please save the operation before adding parameters.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="p-6 border rounded-lg bg-card">
        <ValidatedForm
          action={path.to.newJobOperationParameter}
          method="post"
          validator={operationParameterValidator}
          fetcher={fetcher}
          resetAfterSubmit
          defaultValues={{
            id: undefined,
            key: "",
            value: "",
            operationId
          }}
          className="w-full"
        >
          <Hidden name="operationId" />
          <VStack spacing={4}>
            <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              <Input
                name="key"
                label={t`Key`}
                autoFocus={parameters.length === 0}
              />
              <Input name="value" label={t`Value`} />
            </div>
            <Submit
              leftIcon={<LuCirclePlus />}
              isDisabled={isDisabled || fetcher.state !== "idle"}
              isLoading={fetcher.state !== "idle"}
            >
              Add Parameter
            </Submit>
          </VStack>
        </ValidatedForm>
      </div>

      {parameters.length > 0 && (
        <div className="border rounded-lg">
          {[...parameters]
            .sort((a, b) =>
              String(a.id ?? "").localeCompare(String(b.id ?? ""))
            )
            .map((p, index) => (
              <ParametersListItem
                key={p.id}
                parameter={p}
                operationId={operationId}
                className={index === parameters.length - 1 ? "border-none" : ""}
              />
            ))}
        </div>
      )}
    </div>
  );
}

function ParametersListItem({
  parameter: { key, value, id, updatedBy, updatedAt, createdBy, createdAt },
  operationId,
  className
}: {
  parameter: OperationParameter;
  operationId: string;
  className?: string;
}) {
  const disclosure = useDisclosure();
  const deleteModalDisclosure = useDisclosure();
  const submitted = useRef(false);
  const fetcher = useAction<typeof editJobOperationParameterAction>({
    onSettled: () => {
      if (submitted.current) {
        disclosure.onClose();
        submitted.current = false;
      }
    }
  });
  const { t } = useLingui();

  const isUpdated = updatedBy !== null;
  const person = isUpdated ? updatedBy : createdBy;
  const date = updatedAt ?? createdAt;

  if (!id) return null;

  return (
    <div className={cn("border-b p-6", className)}>
      {disclosure.isOpen ? (
        <ValidatedForm
          action={path.to.jobOperationParameter(id)}
          method="post"
          validator={operationParameterValidator}
          fetcher={fetcher}
          resetAfterSubmit
          onSubmit={() => {
            disclosure.onClose();
          }}
          defaultValues={{
            id: id,
            key: key ?? "",
            value: value ?? "",
            operationId
          }}
          className="w-full"
        >
          <Hidden name="operationId" />
          <VStack spacing={4}>
            <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              <Input name="key" label={t`Key`} />
              <Input name="value" label={t`Value`} />
            </div>
            <HStack className="w-full justify-end" spacing={2}>
              <Button variant="secondary" onClick={disclosure.onClose}>
                Cancel
              </Button>
              <Submit
                isDisabled={fetcher.state !== "idle"}
                isLoading={fetcher.state !== "idle"}
              >
                Save
              </Submit>
            </HStack>
          </VStack>
        </ValidatedForm>
      ) : (
        <div className="flex flex-1 justify-between items-center w-full">
          <HStack spacing={4} className="w-1/2">
            <HStack spacing={4} className="flex-1">
              <div className="bg-muted border rounded-full flex items-center justify-center p-2">
                <LuActivity className="size-4" />
              </div>
              <VStack spacing={0}>
                <span className="text-sm font-medium">{key}</span>
              </VStack>
              <span className="text-base text-muted-foreground">{value}</span>
            </HStack>
          </HStack>
          <div className="flex items-center justify-end gap-2">
            <HStack spacing={2}>
              <span className="text-xs text-muted-foreground">
                {isUpdated ? "Updated" : "Created"}{" "}
                <DateTime value={date} variant="relative" />
              </span>
              <EmployeeAvatar employeeId={person} withName={false} />
            </HStack>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  aria-label={t`Open menu`}
                  icon={<LuEllipsisVertical />}
                  variant="ghost"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.edit}
                  onClick={disclosure.onOpen}
                >
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.delete}
                  destructive
                  onClick={deleteModalDisclosure.onOpen}
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      )}
      <ConfirmDelete
        action={path.to.deleteJobOperationParameter(id)}
        isOpen={deleteModalDisclosure.isOpen}
        name={key}
        text={`Are you sure you want to delete the ${key} parameter from this operation? This cannot be undone.`}
        onCancel={() => {
          deleteModalDisclosure.onClose();
        }}
        onSubmit={() => {
          deleteModalDisclosure.onClose();
        }}
      />
    </div>
  );
}

function OperationForm({
  item,
  itemId,
  isDisabled,
  job,
  locationId,
  workInstruction,
  setWorkInstructions,
  setTemporaryItems,
  setSelectedItemId,
  temporaryItems,
  onSubmit
}: {
  item: ItemWithData;
  itemId: string;
  isDisabled: boolean;
  job?: Job;
  locationId: string;
  workInstruction: JSONContent;
  setWorkInstructions: Dispatch<SetStateAction<PendingWorkInstructions>>;
  setTemporaryItems: Dispatch<SetStateAction<TemporaryItems>>;
  setSelectedItemId: Dispatch<SetStateAction<string | null>>;
  onSubmit: () => void;
  temporaryItems: TemporaryItems;
}) {
  const { jobId } = useParams();
  const { t } = useLingui();
  const { company } = useUser();
  const permissions = usePermissions();
  if (!jobId) throw new Error("jobId not found");

  const isNew = !!temporaryItems[item.id];
  const [procedureWasChanged, setProcedureWasChanged] = useState(false);
  const fetcher = useAction<
    typeof createOperationAction | typeof updateOperationAction
  >({
    onSuccess: () => {
      // The saved row replaces the temporary one when the page reloads.
      setTemporaryItems((prev) => {
        const { [item.id]: _, ...rest } = prev;
        return rest;
      });
      toast.success(isNew ? t`Operation created` : t`Operation updated`);
      // A new operation stays open: its other tabs unlock only once it is
      // saved. Creating it already copied the chosen procedure onto it.
      if (isNew) setProcedureWasChanged(false);
      else onSubmit();
    }
  });
  const { carbon } = useCarbon();
  const baseCurrency = company?.baseCurrencyCode ?? "USD";
  const currencyDecimals = useCurrencyDecimals(baseCurrency);
  const formId = useId();
  const keepForProcess = useProcessWorkCenter(formId);

  const machineDisclosure = useDisclosure();
  const laborDisclosure = useDisclosure();
  const assemblyDisclosure = useDisclosure();
  const [assemblyWasChanged, setAssemblyWasChanged] = useState(false);
  const assemblySyncDisclosure = useDisclosure();
  const setupDisclosure = useDisclosure();
  const costingDisclosure = useDisclosure();
  const procedureDisclosure = useDisclosure();
  const procedureSyncDisclosure = useDisclosure();

  const [processData, setProcessData] = useState<{
    description: string;
    laborRate: number;
    laborTime: number;
    laborUnit: string;
    laborUnitHint: string;
    machineRate: number;
    machineTime: number;
    machineUnit: string;
    machineUnitHint: string;
    operationMinimumCost: number;
    operationLeadTime: number;
    operationType: string;
    operationUnitCost: number;
    overheadRate: number;
    processId: string;
    procedureId: string;
    assemblyInstructionId: string;
    inspectionDocumentId: string;
    setupTime: number;
    setupUnit: string;
    setupUnitHint: string;
  }>({
    description: item.data.description ?? "",
    laborRate: item.data.laborRate ?? 0,
    laborTime: item.data.laborTime ?? 0,
    laborUnit: item.data.laborUnit ?? "Hours/Piece",
    laborUnitHint: getUnitHint(item.data.laborUnit),
    machineRate: item.data.machineRate ?? 0,
    machineTime: item.data.machineTime ?? 0,
    machineUnit: item.data.machineUnit ?? "Hours/Piece",
    machineUnitHint: getUnitHint(item.data.machineUnit),
    operationMinimumCost: item.data.operationMinimumCost ?? 0,
    operationLeadTime: item.data.operationLeadTime ?? 0,
    operationType: item.data.operationType ?? "Process",
    assemblyInstructionId: item.data.assemblyInstructionId ?? "",
    inspectionDocumentId: item.data.inspectionDocumentId ?? "",
    operationUnitCost: item.data.operationUnitCost ?? 0,
    overheadRate: item.data.overheadRate ?? 0,
    processId: item.data.processId ?? "",
    procedureId: item.data.procedureId ?? "",
    setupTime: item.data.setupTime ?? 0,
    setupUnit: item.data.setupUnit ?? "Total Minutes",
    setupUnitHint: getUnitHint(item.data.setupUnit)
  });

  const isDefaultDescription = useIsDefaultOperationDescription();

  // Picking a process fills its name (unless the person wrote one), units and
  // type, and the averages of its work centers' rates and its suppliers'
  // costs. A cost with nothing to average keeps its value. The work center
  // stays if it runs the new process, else the process's own.
  const processAutofill = useAutofillQuery({
    key: ["job-operation-process", processData.processId],
    enabled: Boolean(processData.processId),
    query: async () => {
      const [process, workCenters, supplierProcesses] = await Promise.all([
        carbon
          .from("process")
          .select("*")
          .eq("id", processData.processId)
          .single(),
        carbon
          .from("workCenterProcess")
          .select("workCenter(*)")
          .eq("processId", processData.processId)
          .eq("workCenter.active", true),
        carbon
          .from("supplierProcess")
          .select("*")
          .eq("processId", processData.processId)
      ]);
      if (process.error) throw process.error;
      // A failed read would leave no work centers, and clear a valid one.
      if (workCenters.error) throw workCenters.error;
      return {
        process: process.data,
        workCenters: workCenters.data.flatMap((wc) =>
          wc.workCenter ? [wc.workCenter] : []
        ),
        supplierProcesses: supplierProcesses.data ?? []
      };
    },
    values: processData,
    fields: ({ process, workCenters, supplierProcesses }) => {
      const average = (values: number[]) =>
        values.length
          ? values.reduce((acc, value) => acc + value, 0) / values.length
          : undefined;
      return {
        procedureId: "",
        description: isDefaultDescription(processData.description)
          ? (process.name ?? "")
          : undefined,
        laborUnit: process.defaultStandardFactor ?? "Hours/Piece",
        laborUnitHint: getUnitHint(process.defaultStandardFactor),
        laborRate: average(workCenters.map((wc) => wc.laborRate ?? 0)),
        machineUnit: process.defaultStandardFactor ?? "Hours/Piece",
        machineUnitHint: getUnitHint(process.defaultStandardFactor),
        machineRate: average(workCenters.map((wc) => wc.machineRate ?? 0)),
        overheadRate: average(workCenters.map((wc) => wc.overheadRate ?? 0)),
        operationMinimumCost: average(
          supplierProcesses.map((sp) => sp.minimumCost ?? 0)
        ),
        operationUnitCost: item.data.operationUnitCost ?? 0,
        operationLeadTime: average(
          supplierProcesses.map((sp) => sp.leadTime ?? 0)
        ),
        // processType and operationType share one enum — the process's type is
        // the default operation type.
        operationType: process.processType ?? "Process"
      };
    },
    onFill: (patch, { workCenters }) => {
      keepForProcess(workCenters, locationId);
      setProcessData((d) => ({ ...d, ...patch }));
    }
  });

  // Picking a work center fills its rates and units.
  const [workCenter, pickWorkCenter] = usePick(item.data.workCenterId ?? "");
  const workCenterAutofill = useAutofillQuery({
    key: ["job-operation-work-center", workCenter.value, workCenter.count],
    enabled: Boolean(workCenter.value),
    query: async () => {
      const picked = await carbon
        .from("workCenter")
        .select("*")
        .eq("id", workCenter.value)
        .single();
      if (picked.error) throw picked.error;
      return picked.data;
    },
    values: processData,
    fields: (workCenter) => ({
      laborRate: workCenter.laborRate ?? 0,
      laborUnit: workCenter.defaultStandardFactor ?? "Hours/Piece",
      laborUnitHint: getUnitHint(workCenter.defaultStandardFactor),
      machineRate: workCenter.machineRate ?? 0,
      machineUnit: workCenter.defaultStandardFactor ?? "Hours/Piece",
      machineUnitHint: getUnitHint(workCenter.defaultStandardFactor),
      overheadRate: workCenter.overheadRate ?? 0
    }),
    onFill: (patch) => setProcessData((d) => ({ ...d, ...patch }))
  });

  // Picking a supplier process fills its minimum cost and lead time.
  const [supplierProcess, pickSupplierProcess] = usePick(
    item.data.operationSupplierProcessId ?? ""
  );
  const supplierProcessAutofill = useAutofillQuery({
    key: [
      "job-operation-supplier-process",
      supplierProcess.value,
      supplierProcess.count
    ],
    enabled: Boolean(supplierProcess.value),
    query: async () => {
      const picked = await carbon
        .from("supplierProcess")
        .select("*")
        .eq("id", supplierProcess.value)
        .single();
      if (picked.error) throw picked.error;
      return picked.data;
    },
    values: processData,
    fields: (supplierProcess) => ({
      operationMinimumCost: supplierProcess.minimumCost ?? 0,
      operationUnitCost: 0, // TODO: get the unit cost from the purchase order history
      operationLeadTime: supplierProcess.leadTime ?? 0
    }),
    onFill: (patch) => setProcessData((d) => ({ ...d, ...patch }))
  });

  return (
    <ValidatedForm
      data-testid={getTestId("form", "job.operation")}
      action={
        temporaryItems[item.id]
          ? path.to.newJobOperation(jobId)
          : path.to.jobOperation(jobId, item.id!)
      }
      id={formId}
      method="post"
      defaultValues={item.data}
      validator={
        ["Draft", "Planned"].includes(job?.status ?? "")
          ? jobOperationValidator
          : jobOperationValidatorForReleasedJob
      }
      className="w-full flex flex-col gap-y-4"
      fetcher={fetcher}
    >
      <div>
        <Hidden name="id" />
        <Hidden name="jobMakeMethodId" />
        <Hidden name="order" />
      </div>
      <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3">
        <Process
          name="processId"
          label={t`Process`}
          isLoading={processAutofill.isFetching}
          onChange={(value) => {
            const processId = value?.value as string;
            if (processId) setProcessData((d) => ({ ...d, processId }));
          }}
        />
        <SelectControlled
          name="operationType"
          label={t`Operation Type`}
          termId="operation-type"
          placeholder={t`Operation Type`}
          options={operationTypes.map((o) => ({
            value: o,
            label: (
              <span className="flex items-center gap-2">
                <OperationTypeIcon type={o} />
                <span>{o}</span>
              </span>
            )
          }))}
          value={processData.operationType}
          onChange={(value) => {
            const next = (value?.value as string) ?? "Process";
            setProcessData((d) => ({
              ...d,
              operationType: next,
              // Each type has exactly one instruction source — clear the ones
              // that no longer apply (the upsert normalizes server-side too).
              ...(next !== "Process" ? { procedureId: "" } : {}),
              ...(next !== "Assembly" ? { assemblyInstructionId: "" } : {}),
              ...(next !== "Inspection" ? { inspectionDocumentId: "" } : {}),
              // Machine only applies to Process operations.
              ...(next !== "Process" ? { machineTime: 0 } : {}),
              // Crossing the in-house <-> Outside Processing boundary changes the
              // meaningful time units; reset to defaults. Switching between in-house
              // types keeps whatever units the user picked.
              ...((next === "Outside Processing") !==
              (d.operationType === "Outside Processing")
                ? {
                    setupUnit: "Total Minutes",
                    laborUnit: "Minutes/Piece",
                    machineUnit: "Minutes/Piece"
                  }
                : {})
            }));
          }}
        />

        {processData.operationType === "Outside Processing" ? (
          <>
            <SupplierProcess
              name="operationSupplierProcessId"
              label={t`Supplier`}
              processId={processData.processId}
              isOptional
              isLoading={supplierProcessAutofill.isFetching}
              onChange={(value) => {
                if (value) {
                  pickSupplierProcess(value?.value as string);
                }
              }}
            />
            <NumberControlled
              name="operationMinimumCost"
              label={t`Minimum Cost`}
              minValue={0}
              value={processData.operationMinimumCost}
              formatOptions={INPUT_FORMAT.rate(baseCurrency, currencyDecimals)}
              onChange={(newValue) =>
                setProcessData((d) => ({
                  ...d,
                  operationMinimumCost: newValue
                }))
              }
            />
            <NumberControlled
              name="operationUnitCost"
              label={t`Unit Cost`}
              minValue={0}
              value={processData.operationUnitCost}
              formatOptions={INPUT_FORMAT.rate(baseCurrency, currencyDecimals)}
              onChange={(newValue) =>
                setProcessData((d) => ({
                  ...d,
                  operationUnitCost: newValue
                }))
              }
            />
            <NumberControlled
              name="operationLeadTime"
              label={t`Lead Time`}
              minValue={0}
              value={processData.operationLeadTime}
              onChange={(newValue) =>
                setProcessData((d) => ({
                  ...d,
                  operationLeadTime: newValue
                }))
              }
            />
          </>
        ) : (
          <>
            <WorkCenter
              name="workCenterId"
              label={t`Work Center`}
              termId="work-center"
              autoSelectSingleOption={Boolean(processData.processId)}
              locationId={locationId}
              isOptional={["Draft", "Planned"].includes(job?.status ?? "")}
              processId={processData.processId}
              isLoading={workCenterAutofill.isFetching}
              onChange={(value) => {
                if (value) {
                  pickWorkCenter(value?.value as string);
                }
              }}
            />
          </>
        )}

        <InputControlled
          name="description"
          label={t`Description`}
          value={processData.description}
          onChange={(newValue) => {
            setProcessData((d) => ({ ...d, description: newValue }));
          }}
          className="col-span-2 max-md:col-span-full"
        />

        <Select
          name="operationOrder"
          label={t`Operation Order`}
          placeholder={t`Operation Order`}
          options={methodOperationOrders.map((o) => ({
            value: o,
            label: o
          }))}
        />
      </div>

      {processData.operationType !== "Outside Processing" && (
        <>
          <div className="border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
            <HStack
              className="w-full justify-between cursor-pointer"
              onClick={setupDisclosure.onToggle}
            >
              <HStack>
                <TimeTypeIcon type="Setup" />
                <Label>
                  <Trans>Setup</Trans>
                </Label>
              </HStack>
              <HStack>
                {(processData.setupTime ?? 0) > 0 && (
                  <Badge variant="secondary">
                    <TimeTypeIcon type="Setup" className="h-3 w-3 mr-1" />
                    {processData.setupTime} {processData.setupUnit}
                  </Badge>
                )}
                <IconButton
                  aria-expanded={setupDisclosure.isOpen}
                  icon={<LuChevronRight />}
                  aria-label={
                    setupDisclosure.isOpen ? t`Collapse Setup` : t`Expand Setup`
                  }
                  variant="ghost"
                  size="md"
                  onClick={(e) => {
                    e.stopPropagation();
                    setupDisclosure.onToggle();
                  }}
                  className={`transition-transform ${
                    setupDisclosure.isOpen ? "rotate-90" : ""
                  }`}
                />
              </HStack>
            </HStack>
            <div
              className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3 pb-4 ${
                setupDisclosure.isOpen ? "" : "hidden"
              }`}
            >
              <UnitHint
                name="setupHint"
                label={t`Setup`}
                value={processData.setupUnitHint}
                onChange={(hint) => {
                  setProcessData((d) => ({
                    ...d,
                    setupUnitHint: hint,
                    setupUnit:
                      hint === "Fixed" ? "Total Minutes" : "Minutes/Piece"
                  }));
                }}
              />
              <NumberControlled
                name="setupTime"
                label={t`Setup Time`}
                isOptional={false}
                minValue={0}
                value={processData.setupTime}
                onChange={(newValue) =>
                  setProcessData((d) => ({
                    ...d,
                    setupTime: newValue
                  }))
                }
              />
              <StandardFactor
                name="setupUnit"
                label={t`Setup Unit`}
                isOptional={false}
                hint={processData.setupUnitHint}
                value={processData.setupUnit}
                onChange={(newValue) => {
                  setProcessData((d) => ({
                    ...d,
                    setupUnit: newValue?.value ?? "Total Minutes"
                  }));
                }}
              />
            </div>
          </div>

          <div className="border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
            <HStack
              className="w-full justify-between cursor-pointer"
              onClick={laborDisclosure.onToggle}
            >
              <HStack>
                <TimeTypeIcon type="Labor" />
                <Label>
                  <Trans>Labor</Trans>
                </Label>
              </HStack>
              <HStack>
                {(processData.laborTime ?? 0) > 0 && (
                  <Badge variant="secondary">
                    <TimeTypeIcon type="Labor" className="h-3 w-3 mr-1" />
                    {processData.laborTime} {processData.laborUnit}
                  </Badge>
                )}
                <IconButton
                  data-testid={getTestId("action", "operation.showLabor")}
                  aria-expanded={laborDisclosure.isOpen}
                  icon={<LuChevronRight />}
                  aria-label={
                    laborDisclosure.isOpen ? t`Collapse Labor` : t`Expand Labor`
                  }
                  variant="ghost"
                  size="md"
                  onClick={(e) => {
                    e.stopPropagation();
                    laborDisclosure.onToggle();
                  }}
                  className={`transition-transform ${
                    laborDisclosure.isOpen ? "rotate-90" : ""
                  }`}
                />
              </HStack>
            </HStack>
            <div
              className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3 pb-4 ${
                laborDisclosure.isOpen ? "" : "hidden"
              }`}
            >
              <UnitHint
                name="laborHint"
                label={t`Labor`}
                value={processData.laborUnitHint}
                onChange={(hint) => {
                  setProcessData((d) => ({
                    ...d,
                    laborUnitHint: hint,
                    laborUnit:
                      hint === "Fixed" ? "Total Minutes" : "Minutes/Piece"
                  }));
                }}
              />
              <NumberControlled
                name="laborTime"
                label={t`Labor Time`}
                isOptional={false}
                minValue={0}
                value={processData.laborTime}
                onChange={(newValue) =>
                  setProcessData((d) => ({
                    ...d,
                    laborTime: newValue
                  }))
                }
              />
              <StandardFactor
                name="laborUnit"
                label={t`Labor Unit`}
                isOptional={false}
                hint={processData.laborUnitHint}
                value={processData.laborUnit}
                onChange={(newValue) => {
                  setProcessData((d) => ({
                    ...d,
                    laborUnit: newValue?.value ?? "Total Minutes"
                  }));
                }}
              />
            </div>
          </div>

          {processData.operationType === "Process" && (
            <div className="border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
              <HStack
                className="w-full justify-between cursor-pointer"
                onClick={machineDisclosure.onToggle}
              >
                <HStack>
                  <TimeTypeIcon type="Machine" />
                  <Label>
                    <Trans>Machine</Trans>
                  </Label>
                </HStack>
                <HStack>
                  {(processData.machineTime ?? 0) > 0 && (
                    <Badge variant="secondary">
                      <TimeTypeIcon type="Machine" className="h-3 w-3 mr-1" />
                      {processData.machineTime} {processData.machineUnit}
                    </Badge>
                  )}
                  <IconButton
                    aria-expanded={machineDisclosure.isOpen}
                    icon={<LuChevronRight />}
                    aria-label={
                      machineDisclosure.isOpen
                        ? t`Collapse Machine`
                        : t`Expand Machine`
                    }
                    variant="ghost"
                    size="md"
                    onClick={(e) => {
                      e.stopPropagation();
                      machineDisclosure.onToggle();
                    }}
                    className={`transition-transform ${
                      machineDisclosure.isOpen ? "rotate-90" : ""
                    }`}
                  />
                </HStack>
              </HStack>
              <div
                className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3 pb-4 ${
                  machineDisclosure.isOpen ? "" : "hidden"
                }`}
              >
                <UnitHint
                  name="machineHint"
                  label={t`Machine`}
                  value={processData.machineUnitHint}
                  onChange={(hint) => {
                    setProcessData((d) => ({
                      ...d,
                      machineUnitHint: hint,
                      machineUnit:
                        hint === "Fixed" ? "Total Minutes" : "Minutes/Piece"
                    }));
                  }}
                />
                <NumberControlled
                  name="machineTime"
                  label={t`Machine Time`}
                  isOptional={false}
                  minValue={0}
                  value={processData.machineTime}
                  onChange={(newValue) =>
                    setProcessData((d) => ({
                      ...d,
                      machineTime: newValue
                    }))
                  }
                />
                <StandardFactor
                  name="machineUnit"
                  label={t`Machine Unit`}
                  isOptional={false}
                  hint={processData.machineUnitHint}
                  value={processData.machineUnit}
                  onChange={(newValue) => {
                    setProcessData((d) => ({
                      ...d,
                      machineUnit: newValue?.value ?? "Total Minutes"
                    }));
                  }}
                />
              </div>
            </div>
          )}

          <div className="border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
            <HStack
              className="w-full justify-between cursor-pointer"
              onClick={costingDisclosure.onToggle}
            >
              <HStack>
                <LuDollarSign />
                <Label>Costing</Label>
              </HStack>
              <HStack>
                <IconButton
                  aria-expanded={costingDisclosure.isOpen}
                  icon={<LuChevronRight />}
                  aria-label={
                    costingDisclosure.isOpen
                      ? "Collapse Costing"
                      : "Expand Costing"
                  }
                  variant="ghost"
                  size="md"
                  onClick={(e) => {
                    e.stopPropagation();
                    costingDisclosure.onToggle();
                  }}
                  className={`transition-transform ${
                    costingDisclosure.isOpen ? "rotate-90" : ""
                  }`}
                />
              </HStack>
            </HStack>
            <div
              className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3 pb-4 ${
                costingDisclosure.isOpen ? "" : "hidden"
              }`}
            >
              <NumberControlled
                name="laborRate"
                label={t`Labor Rate`}
                minValue={0}
                value={processData.laborRate}
                formatOptions={INPUT_FORMAT.rate(
                  baseCurrency,
                  currencyDecimals
                )}
                onChange={(newValue) =>
                  setProcessData((d) => ({
                    ...d,
                    laborRate: newValue
                  }))
                }
              />
              {processData.operationType === "Process" && (
                <NumberControlled
                  name="machineRate"
                  label={t`Machine Rate`}
                  minValue={0}
                  value={processData.machineRate}
                  formatOptions={INPUT_FORMAT.rate(
                    baseCurrency,
                    currencyDecimals
                  )}
                  onChange={(newValue) =>
                    setProcessData((d) => ({
                      ...d,
                      machineRate: newValue
                    }))
                  }
                />
              )}
              <NumberControlled
                name="overheadRate"
                label={t`Overhead Rate`}
                minValue={0}
                value={processData.overheadRate}
                formatOptions={INPUT_FORMAT.rate(
                  baseCurrency,
                  currencyDecimals
                )}
                onChange={(newValue) =>
                  setProcessData((d) => ({
                    ...d,
                    overheadRate: newValue
                  }))
                }
              />
            </div>
          </div>

          {processData.operationType === "Process" && (
            <div className="border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
              <HStack
                className="w-full justify-between cursor-pointer"
                onClick={procedureDisclosure.onToggle}
              >
                <HStack>
                  <LuListChecks />
                  <Label>Procedure</Label>
                </HStack>
                <HStack>
                  {processData.procedureId && (
                    <Badge variant="secondary">
                      <LuListChecks className="h-3 w-3 mr-1" />
                      Procedure
                    </Badge>
                  )}
                  <IconButton
                    aria-expanded={procedureDisclosure.isOpen}
                    icon={<LuChevronRight />}
                    aria-label={
                      procedureDisclosure.isOpen
                        ? "Collapse Procedure"
                        : "Expand Procedure"
                    }
                    variant="ghost"
                    size="md"
                    onClick={(e) => {
                      e.stopPropagation();
                      procedureDisclosure.onToggle();
                    }}
                    className={`transition-transform ${
                      procedureDisclosure.isOpen ? "rotate-90" : ""
                    }`}
                  />
                </HStack>
              </HStack>
              <div
                className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-1 pb-4 ${
                  procedureDisclosure.isOpen ? "" : "hidden"
                }`}
              >
                <Procedure
                  name="procedureId"
                  label={t`Procedure`}
                  processId={processData.processId}
                  value={processData.procedureId}
                  onChange={(value) => {
                    if (value && value.value !== item.data.procedureId) {
                      setProcedureWasChanged(true);
                    }
                    setProcessData((d) => ({
                      ...d,
                      procedureId: value?.value as string
                    }));
                  }}
                />
                {!temporaryItems[item.id] && processData.procedureId && (
                  <div className="flex flex-col gap-2 w-auto">
                    {procedureWasChanged && (
                      <span className="text-sm text-muted-foreground">
                        The procedure was changed, but not synced to the
                        operation.
                      </span>
                    )}
                    <div>
                      <Button
                        variant="secondary"
                        rightIcon={<LuRefreshCcw />}
                        onClick={procedureSyncDisclosure.onOpen}
                      >
                        Sync Procedure
                      </Button>
                      <ProcedureSyncModal
                        open={procedureSyncDisclosure.isOpen}
                        operationId={item.id}
                        procedureId={processData.procedureId}
                        onClose={procedureSyncDisclosure.onClose}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {processData.operationType === "Assembly" && (
            <div className="border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
              <HStack
                className="w-full justify-between cursor-pointer"
                onClick={assemblyDisclosure.onToggle}
              >
                <HStack>
                  <OperationTypeIcon type="Assembly" />
                  <Label>Assembly Instruction</Label>
                </HStack>
                <HStack>
                  {processData.assemblyInstructionId && (
                    <Badge variant="secondary">
                      <OperationTypeIcon
                        type="Assembly"
                        className="h-3 w-3 mr-1"
                      />
                      Assembly Instruction
                    </Badge>
                  )}
                  <IconButton
                    aria-expanded={assemblyDisclosure.isOpen}
                    icon={<LuChevronRight />}
                    aria-label={
                      assemblyDisclosure.isOpen
                        ? "Collapse Assembly Instruction"
                        : "Expand Assembly Instruction"
                    }
                    variant="ghost"
                    size="md"
                    onClick={(e) => {
                      e.stopPropagation();
                      assemblyDisclosure.onToggle();
                    }}
                    className={`transition-transform ${
                      assemblyDisclosure.isOpen ? "rotate-90" : ""
                    }`}
                  />
                </HStack>
              </HStack>
              <div
                className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-1 pb-4 ${
                  assemblyDisclosure.isOpen ? "" : "hidden"
                }`}
              >
                <AssemblyInstruction
                  name="assemblyInstructionId"
                  label={t`Assembly Instruction`}
                  itemId={itemId}
                  value={processData.assemblyInstructionId}
                  onChange={(value) => {
                    if (
                      value &&
                      value.value !== item.data.assemblyInstructionId
                    ) {
                      setAssemblyWasChanged(true);
                    }
                    setProcessData((d) => ({
                      ...d,
                      assemblyInstructionId: value?.value as string
                    }));
                  }}
                />
                {!temporaryItems[item.id] &&
                  processData.assemblyInstructionId && (
                    <div className="flex flex-col gap-2 w-auto">
                      {assemblyWasChanged && (
                        <span className="text-sm text-muted-foreground">
                          The assembly instruction was changed, but its steps
                          were not synced to the operation.
                        </span>
                      )}
                      <div>
                        <Button
                          variant="secondary"
                          rightIcon={<LuRefreshCcw />}
                          isDisabled={
                            !permissions.has(syncAssemblyToOperationPermission)
                          }
                          onClick={assemblySyncDisclosure.onOpen}
                        >
                          Sync Assembly Steps
                        </Button>
                        <AssemblyStepsSyncModal
                          open={assemblySyncDisclosure.isOpen}
                          operationId={item.id}
                          assemblyInstructionId={
                            processData.assemblyInstructionId
                          }
                          onClose={assemblySyncDisclosure.onClose}
                        />
                      </div>
                    </div>
                  )}
              </div>
            </div>
          )}

          {processData.operationType === "Inspection" && (
            <div className="border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
              <HStack className="w-full justify-between">
                <HStack>
                  <OperationTypeIcon type="Inspection" />
                  <Label>Inspection Plan</Label>
                </HStack>
                {processData.inspectionDocumentId && (
                  <Badge variant="secondary">
                    <OperationTypeIcon
                      type="Inspection"
                      className="h-3 w-3 mr-1"
                    />
                    Inspection Plan
                  </Badge>
                )}
              </HStack>
              <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-1 pb-4">
                <InspectionDocument
                  name="inspectionDocumentId"
                  label={t`Inspection Plan`}
                  isOptional={false}
                  itemId={itemId}
                  value={processData.inspectionDocumentId}
                  onChange={(value) => {
                    setProcessData((d) => ({
                      ...d,
                      inspectionDocumentId: value?.value as string
                    }));
                  }}
                />
              </div>
            </div>
          )}
        </>
      )}
      <div className="flex w-full items-center justify-end p-2">
        <motion.div layout className="ml-auto mr-1 pt-2">
          <Submit isDisabled={isDisabled}>
            <Trans>Save</Trans>
          </Submit>
        </motion.div>
      </div>
    </ValidatedForm>
  );
}

type ProcedureSyncModalProps = {
  open?: boolean;
  operationId: string;
  procedureId: string;
  onClose: () => void;
};

function ProcedureSyncModal({
  open = true,
  onClose,
  ...props
}: ProcedureSyncModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent>
        <ProcedureSyncBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function ProcedureSyncBody({
  operationId,
  procedureId,
  onClose
}: Omit<ProcedureSyncModalProps, "open">) {
  const fetcher = useAction<typeof syncProcedureAction>({
    onSuccess: onClose
  });
  return (
    <ValidatedForm
      validator={procedureSyncValidator}
      action={path.to.jobOperationProcedureSync}
      method="post"
      fetcher={fetcher}
      defaultValues={{
        operationId,
        procedureId
      }}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Are you sure?</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody className="py-4">
        <Hidden name="operationId" />
        <Hidden name="procedureId" />
        <Alert variant="warning">
          <LuTriangleAlert className="h-4 w-4" />
          <AlertTitle>
            <Trans>Potential Data Loss</Trans>
          </AlertTitle>
          <AlertDescription>
            Syncing the procedure will update the operation with the new work
            instructions, steps, and parameters. Any steps that are not part of
            the procedure will be removed.
          </AlertDescription>
        </Alert>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Submit
          isLoading={fetcher.state !== "idle"}
          isDisabled={fetcher.state !== "idle"}
        >
          Sync
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}

type AssemblyStepsSyncModalProps = {
  open?: boolean;
  operationId: string;
  assemblyInstructionId: string;
  onClose: () => void;
};

function AssemblyStepsSyncModal({
  open = true,
  onClose,
  ...props
}: AssemblyStepsSyncModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent>
        <AssemblyStepsSyncBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function AssemblyStepsSyncBody({
  operationId,
  assemblyInstructionId,
  onClose
}: Omit<AssemblyStepsSyncModalProps, "open">) {
  const { t } = useLingui();
  const fetcher = useAction<typeof syncAssemblyAction>({
    onSuccess: ({ data }) => {
      if (data) {
        const synced = data.created + data.updated;
        const summary = t`Synced ${synced} steps to the BOP (${data.created} new, ${data.updated} updated, ${data.deleted} removed, ${data.slidesSynced} slides, ${data.toolsLinked} tool links)`;
        toast.success(
          data.partsUnmatched > 0
            ? `${summary} — ${t`${data.partsUnmatched} part links had no matching BOM line on the operation`}`
            : summary
        );
      }
      onClose();
    }
  });
  return (
    <ValidatedForm
      validator={syncAssemblyToBopValidator}
      action={path.to.assemblySyncBop(assemblyInstructionId)}
      method="post"
      fetcher={fetcher}
      defaultValues={{
        operationId
      }}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Are you sure?</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody className="py-4">
        <Hidden name="operationId" />
        <Alert variant="warning">
          <LuTriangleAlert className="h-4 w-4" />
          <AlertTitle>
            <Trans>Potential Data Loss</Trans>
          </AlertTitle>
          <AlertDescription>
            Syncing updates the operation's steps from the assembly instruction.
            Steps previously synced from an instruction are updated or removed
            to match; hand-authored steps are kept.
          </AlertDescription>
        </Alert>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Submit
          isLoading={fetcher.state !== "idle"}
          isDisabled={fetcher.state !== "idle"}
        >
          Sync
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}

type ProductionEventActivityProps = {
  item: Database["public"]["Tables"]["productionEvent"]["Row"];
};

const getActivityText = (
  item: Database["public"]["Tables"]["productionEvent"]["Row"]
) => {
  switch (item.type) {
    case "Setup":
      return item.duration
        ? `did ${formatDurationMilliseconds(item.duration * 1000)} of setup`
        : `started setup`;
    case "Labor":
      return item.duration
        ? `did ${formatDurationMilliseconds(item.duration * 1000)} of labor`
        : `started labor`;
    case "Machine":
      return item.duration
        ? `did ${formatDurationMilliseconds(item.duration * 1000)} of machine`
        : `started machine`;
    default:
      return "";
  }
};

const ProductionEventActivity = ({ item }: ProductionEventActivityProps) => {
  return (
    <Activity
      employeeId={item.employeeId ?? item.createdBy}
      activityMessage={getActivityText(item)}
      activityTime={item.startTime}
      activityIcon={
        item.type ? (
          <TimeTypeIcon
            type={item.type}
            className={cn(
              item.type === "Labor"
                ? "text-emerald-500"
                : item.type === "Machine"
                  ? "text-blue-500"
                  : "text-yellow-500"
            )}
          />
        ) : null
      }
    />
  );
};

function ToolsListItem({
  tool: { toolId, quantity, id, updatedBy, updatedAt, createdBy, createdAt },
  operationId,
  className
}: {
  tool: OperationTool;
  operationId: string;
  className?: string;
}) {
  const disclosure = useDisclosure();
  const deleteModalDisclosure = useDisclosure();
  const submitted = useRef(false);
  const fetcher = useAction<typeof editJobOperationToolAction>({
    onSettled: () => {
      if (submitted.current) {
        disclosure.onClose();
        submitted.current = false;
      }
    }
  });
  const { t } = useLingui();

  const tools = useTools();
  const tool = tools.find((t) => t.id === toolId);
  if (!tool || !id) return null;

  const isUpdated = updatedBy !== null;
  const person = isUpdated ? updatedBy : createdBy;
  const date = updatedAt ?? createdAt;

  return (
    <div className={cn("border-b p-6 bg-card", className)}>
      {disclosure.isOpen ? (
        <ValidatedForm
          action={path.to.jobOperationTool(id)}
          method="post"
          validator={operationToolValidator}
          fetcher={fetcher}
          resetAfterSubmit
          onSubmit={() => {
            disclosure.onClose();
          }}
          defaultValues={{
            id: id,
            toolId: toolId ?? "",
            quantity: quantity ?? 1,
            operationId
          }}
          className="w-full"
        >
          <Hidden name="operationId" />
          <VStack spacing={4}>
            <div className="w-full grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
              <Tool name="toolId" label={t`Tool`} autoFocus />
              <Number name="quantity" label={t`Quantity`} />
            </div>

            {/* Tool↔step assignment lives on the step editor now (not here). */}

            <HStack className="w-full justify-end" spacing={2}>
              <Button variant="secondary" onClick={disclosure.onClose}>
                Cancel
              </Button>
              <Submit
                isDisabled={fetcher.state !== "idle"}
                isLoading={fetcher.state !== "idle"}
              >
                Save
              </Submit>
            </HStack>
          </VStack>
        </ValidatedForm>
      ) : (
        <div className="flex flex-1 justify-between items-center w-full">
          <HStack spacing={4} className="w-1/2">
            <HStack spacing={4} className="flex-1">
              <div className="bg-muted border rounded-full flex items-center justify-center p-2">
                <LuHammer className="size-4" />
              </div>
              <VStack spacing={0}>
                <span className="text-sm font-medium">
                  {tool.readableIdWithRevision}
                </span>
                <span className="text-xs text-muted-foreground">
                  {tool.name}
                </span>
              </VStack>
              <span className="text-base text-muted-foreground text-right">
                {quantity}
              </span>
            </HStack>
          </HStack>
          <div className="flex items-center justify-end gap-2">
            <HStack spacing={2}>
              <span className="text-xs text-muted-foreground">
                {isUpdated ? "Updated" : "Created"}{" "}
                <DateTime value={date} variant="relative" />
              </span>
              <EmployeeAvatar employeeId={person} withName={false} />
            </HStack>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  aria-label={t`Open menu`}
                  icon={<LuEllipsisVertical />}
                  variant="ghost"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.edit}
                  onClick={disclosure.onOpen}
                >
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.delete}
                  destructive
                  onClick={deleteModalDisclosure.onOpen}
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      )}
      <ConfirmDelete
        action={path.to.deleteJobOperationTool(id)}
        isOpen={deleteModalDisclosure.isOpen}
        name={tool.readableIdWithRevision}
        text={`Are you sure you want to delete ${tool.readableIdWithRevision} from this operation? This cannot be undone.`}
        onCancel={() => {
          deleteModalDisclosure.onClose();
        }}
        onSubmit={() => {
          deleteModalDisclosure.onClose();
        }}
      />
    </div>
  );
}

function ToolsForm({
  operationId,
  isDisabled,
  tools,
  temporaryItems
}: {
  operationId: string;
  isDisabled: boolean;
  tools: OperationTool[];
  temporaryItems: TemporaryItems;
}) {
  const fetcher = useFetcher<typeof newJobOperationToolAction>();
  const { t } = useLingui();

  if (isDisabled && temporaryItems[operationId]) {
    return (
      <Alert className="max-w-[420px] mx-auto my-8">
        <LuTriangleAlert />
        <AlertTitle>
          <Trans>Cannot add tools to unsaved operation</Trans>
        </AlertTitle>
        <AlertDescription>
          Please save the operation before adding tools.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="p-6 border rounded-lg bg-card">
        <ValidatedForm
          action={path.to.newJobOperationTool}
          method="post"
          validator={operationToolValidator}
          fetcher={fetcher}
          resetAfterSubmit
          defaultValues={{
            id: undefined,
            toolId: "",
            quantity: 1,
            operationId
          }}
          className="w-full"
        >
          <Hidden name="operationId" />
          <VStack spacing={4}>
            <div className="w-full grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              <Tool name="toolId" label={t`Tool`} autoFocus />
              <Number name="quantity" label={t`Quantity`} />
            </div>

            {/* Tool↔step assignment lives on the step editor now, not here — a tool added
                from this form starts operation-level (shown on every step in the MES). */}

            <Submit
              leftIcon={<LuCirclePlus />}
              isDisabled={isDisabled || fetcher.state !== "idle"}
              isLoading={fetcher.state !== "idle"}
            >
              Save Tool
            </Submit>
          </VStack>
        </ValidatedForm>
      </div>

      {tools.length > 0 && (
        <div className="border rounded-lg">
          {[...tools]
            .sort((a, b) =>
              String(a.id ?? "").localeCompare(String(b.id ?? ""))
            )
            .map((t, index) => (
              <ToolsListItem
                key={t.id}
                tool={t}
                operationId={operationId}
                className={cn(
                  index === 0 && "rounded-t-lg",
                  index === tools.length - 1 && "rounded-b-lg border-none"
                )}
              />
            ))}
        </div>
      )}
    </div>
  );
}

type Message = {
  id: string;
  createdBy: string;
  createdAt: string;
  note: string;
};

function OperationChat({ jobOperationId }: { jobOperationId: string }) {
  const user = useUser();
  const [employees] = usePeople();
  const [messages, setMessages] = useState<Message[]>([]);
  const { t } = useLingui();
  const [isLoading, setIsLoading] = useState(false);
  // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
  const { carbon, accessToken } = useCarbon();

  const fetchChat = async () => {
    if (!carbon) return;
    flushSync(() => {
      setIsLoading(true);
    });

    const { data, error } = await carbon
      ?.from("jobOperationNote")
      .select("*")
      .eq("jobOperationId", jobOperationId)
      .order("createdAt", { ascending: true });

    if (error) {
      logger.error("Failed to update job bill of process", { error });
      return;
    }
    setMessages(data);
    setIsLoading(false);
  };

  useMount(() => {
    fetchChat();
  });

  useChangedRows<Message & { jobOperationId: string }>({
    companyId: user.company.id,
    table: "jobOperationNote",
    onResync: fetchChat,
    onChange: ({ op, rows }) => {
      if (op !== "INSERT") return;
      const notes = rows.filter((row) => row.jobOperationId === jobOperationId);
      setMessages((prev) => [
        ...prev,
        ...notes.filter((note) => !prev.some((m) => m.id === note.id))
      ]);
    }
  });

  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({
      block: "nearest",
      inline: "start",
      behavior: messages.length > 0 ? "smooth" : "auto"
    });
  }, [messages]);

  const [message, setMessage] = useState("");

  const notify = useDebounce(
    async () => {
      if (!carbon) return;

      const response = await fetch(path.to.api.messagingNotify, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          type: "jobOperationNote",
          operationId: jobOperationId
        }),
        credentials: "include" // This is sufficient for CORS with cookies
      });

      if (!response.ok) {
        logger.error("Failed to notify user");
      }
    },
    5000,
    true
  );

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (!message.trim()) return;

    const newMessage = {
      id: nanoid(),
      jobOperationId,
      createdBy: user.id,
      note: message,
      createdAt: new Date().toISOString(),
      companyId: user.company.id
    };

    flushSync(() => {
      setMessages((prev) => [...prev, newMessage]);
      setMessage("");
    });

    await Promise.all([
      carbon?.from("jobOperationNote").insert(newMessage),
      notify()
    ]);
  };

  return (
    <div className="flex flex-col h-[50dvh]">
      <ScrollArea className="flex-1 p-4">
        <Loading isLoading={isLoading}>
          <div className="flex flex-col gap-3">
            {messages.length === 0 ? (
              <div className="flex justify-center pt-16">
                <Empty />
              </div>
            ) : (
              messages.map((m) => {
                const createdBy = employees.find(
                  (employee) => employee.id === m.createdBy
                );
                const isUser = m.createdBy === user.id;
                return (
                  <div
                    key={m.id}
                    className={cn(
                      "flex gap-2 items-end",
                      isUser && "flex-row-reverse"
                    )}
                  >
                    <Avatar
                      src={createdBy?.avatarUrl ?? undefined}
                      name={createdBy?.name}
                    />

                    <div className="flex flex-col gap-1 max-w-[80%] ">
                      <div className="flex flex-col gap-1">
                        {!isUser && (
                          <span className="text-xs opacity-70">
                            {createdBy?.name}
                          </span>
                        )}
                        <div
                          className={cn(
                            "rounded-lg p-3 w-full flex flex-col gap-1",
                            isUser ? "bg-blue-500 text-white" : "bg-muted"
                          )}
                        >
                          <p className="text-sm">{m.note}</p>

                          <DateTime
                            value={m.createdAt}
                            variant="time"
                            className="text-xs opacity-70"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={messagesEndRef} style={{ height: 0 }} />
          </div>
        </Loading>
      </ScrollArea>

      <div>
        <form className="flex gap-2" onSubmit={handleSubmit}>
          <InputField
            className="flex-1"
            placeholder={t`Type a message...`}
            name="message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <Button
            className="h-10"
            aria-label={t`Send`}
            type="submit"
            leftIcon={<LuSend />}
          >
            Send
          </Button>
        </form>
      </div>
    </div>
  );
}
