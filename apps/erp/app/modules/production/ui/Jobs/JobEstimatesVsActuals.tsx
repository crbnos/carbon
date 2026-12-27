// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  HStack,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Table,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tbody,
  Td,
  Tfoot,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  toastError,
  useViewport,
  VStack
} from "@carbon/react";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { getItemReadableId } from "@carbon/utils/items";
import {
  getLocalTimeZone,
  parseAbsolute,
  toZoned
} from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { LuCircleChevronRight, LuNotebook } from "react-icons/lu";
import { Link, useParams } from "react-router";
import type { z } from "zod";
import { EmployeeAvatar, EmployeeAvatarGroup } from "~/components";
import { MethodIcon, TimeTypeIcon } from "~/components/Icons";
import Money from "~/components/Money";
import {
  useCurrencyFormatter,
  usePercentFormatter,
  useUser,
  useBaseCurrency
} from "~/hooks";
import { usePersistentPageTab } from "~/hooks/usePersistentPageTab";
import type { jobOperationValidator } from "~/modules/production/production.models";
import type { getJobMaterialsByMethodId } from "~/modules/production/production.service";
import type {
  JobOperation,
  ProductionEvent,
  ProductionQuantity
} from "~/modules/production/types";
import { useItems } from "~/stores";
import { makeDurations } from "~/utils/duration";
import { path } from "~/utils/path";
import { JobOperationStatus } from "./JobOperationStatus";

type Operation = z.infer<typeof jobOperationValidator> & {
  status: JobOperation["status"];
  operationQuantity: number | null;
  targetQuantity: number | null;
  reworkId: string | null;
  quantityComplete: number | null;
  quantityScrapped: number | null;
};

type JobMaterial = NonNullable<
  Awaited<ReturnType<typeof getJobMaterialsByMethodId>>["data"]
>[number];

type Material = Pick<
  JobMaterial,
  | "id"
  | "itemId"
  | "estimatedQuantity"
  | "methodType"
  | "quantityIssued"
  | "quantityToIssue"
  | "unitCost"
>;

const timeTypes = ["Setup", "Labor", "Machine"] as const;

const JobEstimatesVsActuals = ({
  operations,
  materials,
  productionEvents,
  productionQuantities,
  notes,
  asOf
}: {
  operations: Operation[];
  materials: Material[];
  productionEvents: Omit<ProductionEvent, "pauseReason">[];
  productionQuantities: ProductionQuantity[];
  notes: Database["public"]["Tables"]["jobOperationNote"]["Row"][];
  /** When the events were read: an open event's time runs to this instant. */
  asOf: string;
}) => {
  const { carbon } = useCarbon();
  const { jobId } = useParams();
  const { t } = useLingui();
  const [tab, setTab] = usePersistentPageTab(
    "estimates-vs-actual",
    ["processes", "materials"],
    "processes"
  );
  const user = useUser();
  if (!jobId) throw new Error("Could not find jobId");

  const [items] = useItems();
  const currencyFormatter = useCurrencyFormatter();
  const baseCurrency = useBaseCurrency();
  const percentFormatter = usePercentFormatter();

  const [currentUnitCosts, setCurrentUnitCosts] = useState<
    Record<string, number>
  >({});
  const getCurrentUnitCosts = async (itemIds: string[]) => {
    if (!carbon) return;
    const itemCosts = await carbon
      ?.from("itemCost")
      .select("itemId, unitCost")
      .in("itemId", itemIds);

    if (!itemCosts?.data) {
      toastError(t`Failed to fetch item costs`, itemCosts?.error);
      return;
    }

    setCurrentUnitCosts(
      itemCosts?.data?.reduce(
        (acc, itemCost) => {
          // @ts-expect-error TS2322 - TODO: fix type
          acc[itemCost.itemId] = itemCost.unitCost;
          return acc;
        },
        {} as Record<string, number>
      )
    );
  };

  useEffect(() => {
    getCurrentUnitCosts(materials.map((m) => m.itemId));
    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
  }, [materials]);

  const getEstimatedTime = (operation: Operation) => {
    const op = makeDurations(operation);

    return {
      total: op.duration,
      setup: op.setupDuration,
      labor: op.laborDuration,
      machine: op.machineDuration
    };
  };

  const getActualTime = (operation: Operation) => {
    const operationEvents = productionEvents.filter(
      (pe) => pe.jobOperationId === operation.id
    );
    const timeNow = parseAbsolute(asOf, getLocalTimeZone());
    const actualTimes = operationEvents.reduce(
      (acc, event) => {
        if (event.endTime && event.type) {
          acc[event.type.toLowerCase() as keyof typeof acc] +=
            (event.duration ?? 0) * 1000;
        } else if (event.startTime && event.type) {
          const startTime = toZoned(
            parseAbsolute(event.startTime, getLocalTimeZone()),
            getLocalTimeZone()
          );

          const difference = timeNow.compare(startTime);

          if (difference > 0) {
            acc[event.type.toLowerCase() as keyof typeof acc] += difference;
          }
        }
        return acc;
      },
      {
        setup: 0,
        labor: 0,
        machine: 0
      }
    );

    return {
      total: actualTimes.setup + actualTimes.labor + actualTimes.machine,
      ...actualTimes
    };
  };

  // Read the operation's own totals, not a sum of productionQuantity rows: a
  // desk "Mark as Complete" sets quantityComplete without writing any rows.
  const getCompleteQuantity = (operation: Operation) =>
    operation.quantityComplete ?? 0;

  const getScrapQuantity = (operation: Operation) =>
    operation.quantityScrapped ?? 0;

  const getEmployeeIds = (
    operation: Operation,
    type: "Setup" | "Labor" | "Machine"
  ) => {
    const operationEvents = productionEvents.filter(
      (pe) => pe.jobOperationId === operation.id && pe.type === type
    );
    const employeeIds = operationEvents.reduce((acc, pe) => {
      if (pe.employeeId) {
        acc.add(pe.employeeId);
      }
      return acc;
    }, new Set<string>());
    return Array.from(employeeIds);
  };

  const getJobOperationNotes = (operation: Operation) => {
    return notes.filter((n) => n.jobOperationId === operation.id);
  };

  const getNotes = (
    operation: Operation,
    type?: "Setup" | "Labor" | "Machine"
  ) => {
    const eventNotes = productionEvents
      .filter(
        (pe) =>
          pe.jobOperationId === operation.id &&
          (type === undefined || pe.type === type)
      )
      .map((pe) => ({
        employeeId: pe.employeeId,
        notes: pe.notes,
        createdAt: pe.createdAt,
        productionEventId: pe.id
      }));

    const quantityNotes = productionQuantities
      .filter((pq) => pq.jobOperationId === operation.id && type === undefined)
      .map((pq) => ({
        employeeId: pq.createdBy,
        notes: pq.notes,
        createdAt: pq.createdAt,
        productionEventId:
          pq.setupProductionEventId ??
          pq.laborProductionEventId ??
          pq.machineProductionEventId
      }));

    const notes = [...eventNotes, ...quantityNotes].filter((n) => n.notes);
    if (notes.length === 0) return null;
    return notes;
  };

  const getProcessesTotals = () => {
    let totalEstimated = 0;
    let totalActual = 0;
    let totalComplete = 0;
    let totalScrap = 0;

    operations.forEach((op) => {
      if (op.operationType !== "Outside Processing") {
        const est = getEstimatedTime(op);
        const act = getActualTime(op);
        totalEstimated += est.total;
        totalActual += act.total;
        totalComplete += getCompleteQuantity(op);
        totalScrap += getScrapQuantity(op);
      }
    });

    return {
      estimated: totalEstimated,
      actual: totalActual,
      percentage: totalEstimated > 0 ? totalActual / totalEstimated : 0,
      complete: totalComplete,
      scrap: totalScrap
    };
  };

  const getMaterialsTotals = () => {
    let totalEstimatedQty = 0;
    let totalActualQty = 0;
    let totalEstimatedCost = 0;
    let totalActualCost = 0;

    materials?.forEach((m) => {
      if (m.methodType !== "Make to Order") {
        totalEstimatedQty += m.estimatedQuantity ?? 0;
        totalActualQty += m.quantityIssued ?? 0;
        const currentCost = currentUnitCosts[m.itemId] ?? 0;
        totalEstimatedCost += (m.estimatedQuantity ?? 0) * (m.unitCost ?? 0);
        totalActualCost += (m.quantityIssued ?? 0) * currentCost;
      }
    });

    return {
      estimatedQty: totalEstimatedQty,
      actualQty: totalActualQty,
      percentage:
        totalEstimatedQty > 0 ? totalActualQty / totalEstimatedQty : 0,
      estimatedCost: totalEstimatedCost,
      actualCost: totalActualCost
    };
  };

  const processesTotals = getProcessesTotals();
  const materialsTotals = getMaterialsTotals();

  // Phones: one row per operation or material instead of the wide table.
  // A duration nobody has logged reads "–", not "0 milliseconds".
  const { isPhone } = useViewport();
  const duration = (ms: number) => (ms ? formatDurationMilliseconds(ms) : "–");
  const ratio = (actual: number, estimated: number) =>
    estimated ? percentFormatter.format(actual / estimated) : null;
  const phoneTotal = (label: ReactNode, value: ReactNode, isOver: boolean) => (
    <div className="flex items-center justify-between gap-3 py-3 font-semibold">
      <span>{label}</span>
      <span className={cn("tabular-nums", isOver && "text-red-500")}>
        {value}
      </span>
    </div>
  );

  return (
    <Tabs value={tab} onValueChange={setTab} className="w-full">
      <Card>
        <HStack className="justify-between items-start max-md:flex-col max-md:items-stretch max-md:space-x-0">
          <CardHeader>
            <CardTitle>
              <Trans>Estimates vs Actual</Trans>
            </CardTitle>
          </CardHeader>
          <CardAction className="flex flex-col gap-2">
            <TabsList className="grid grid-cols-2 max-md:w-full">
              <TabsTrigger value="processes">
                <Trans>Processes</Trans>
              </TabsTrigger>
              <TabsTrigger value="materials">
                <Trans>Material</Trans>
              </TabsTrigger>
            </TabsList>
          </CardAction>
        </HStack>
        <CardContent>
          <TabsContent value="processes">
            {isPhone ? (
              <div className="flex flex-col divide-y divide-border">
                {operations.map((operation) => {
                  if (operation.operationType === "Outside Processing")
                    return null;
                  const estimated = getEstimatedTime(operation);
                  const actual = getActualTime(operation);
                  const isOver = actual.total > estimated.total;
                  return (
                    <div
                      key={operation.id}
                      className="flex flex-col gap-1.5 py-3"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <JobOperationStatus operation={operation} />
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {operation.description}
                        </span>
                        {operation.reworkId && (
                          <Badge variant="red">
                            <Trans>Rework</Trans>
                          </Badge>
                        )}
                        <span
                          className={cn(
                            "shrink-0 text-sm tabular-nums text-muted-foreground",
                            isOver && "text-red-500"
                          )}
                        >
                          {ratio(actual.total, estimated.total)}
                        </span>
                        <Button asChild isIcon variant="ghost">
                          <Link
                            to={`${path.to.jobProductionEvents(
                              jobId
                            )}?filter=jobOperationId:eq:${operation.id}`}
                            aria-label={t`View Production Events`}
                          >
                            <LuCircleChevronRight
                              aria-hidden
                              className="size-4"
                            />
                          </Link>
                        </Button>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
                        <span>
                          <Trans>
                            Estimated{" "}
                            <span className="font-medium text-foreground tabular-nums">
                              {duration(estimated.total)}
                            </span>
                          </Trans>
                        </span>
                        <span>
                          <Trans>
                            Actual{" "}
                            <span
                              className={cn(
                                "font-medium text-foreground tabular-nums",
                                isOver && "text-red-500"
                              )}
                            >
                              {duration(actual.total)}
                            </span>
                          </Trans>
                        </span>
                        <span className="tabular-nums">
                          <Trans>
                            Complete {getCompleteQuantity(operation)}/
                            {operation.targetQuantity ??
                              operation.operationQuantity ??
                              0}
                          </Trans>
                        </span>
                        {getScrapQuantity(operation) > 0 && (
                          <span className="tabular-nums">
                            <Trans>Scrap {getScrapQuantity(operation)}</Trans>
                          </span>
                        )}
                      </div>
                      {timeTypes.map((type) => {
                        const key =
                          type.toLowerCase() as keyof typeof estimated;
                        if (estimated[key] === 0) return null;
                        const employeeIds = getEmployeeIds(operation, type);
                        return (
                          <div
                            key={type}
                            className="flex items-center gap-2 text-sm text-muted-foreground"
                          >
                            <TimeTypeIcon type={type} />
                            <span>{type}</span>
                            {employeeIds.length > 0 && (
                              <EmployeeAvatarGroup
                                employeeIds={employeeIds}
                                size="xs"
                                limit={3}
                              />
                            )}
                            <span className="ml-auto tabular-nums">
                              <Trans>
                                {duration(actual[key])} of{" "}
                                {duration(estimated[key])}
                              </Trans>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
                {phoneTotal(
                  <Trans>Total</Trans>,
                  <Trans>
                    {duration(processesTotals.actual)} of{" "}
                    {duration(processesTotals.estimated)}
                  </Trans>,
                  processesTotals.actual > processesTotals.estimated
                )}
              </div>
            ) : (
              <Table>
                <Thead>
                  <Tr>
                    <Th className="px-2" />
                    <Th className="px-2">Estimated</Th>
                    <Th className="px-2">Actual</Th>
                    <Th className="px-2">%</Th>
                    <Th className="px-2">Complete</Th>
                    <Th className="px-2">Scrap</Th>
                    <Th className="px-2" />
                  </Tr>
                </Thead>
                <Tbody>
                  {operations.map((operation) => {
                    const estimated = getEstimatedTime(operation);
                    const actual = getActualTime(operation);
                    const notes = getJobOperationNotes(operation);

                    const isOutside =
                      operation.operationType === "Outside Processing";
                    if (isOutside) return null;

                    return (
                      <>
                        <Tr
                          key={operation.id}
                          className="border-b border-border"
                        >
                          <Td className="border-r border-border px-2">
                            <HStack className="w-full justify-between ">
                              <HStack spacing={2}>
                                <span>{operation.description}</span>
                                {operation.reworkId && (
                                  <Badge variant="red">Rework</Badge>
                                )}
                              </HStack>
                              <JobOperationStatus operation={operation} />
                            </HStack>
                          </Td>
                          <Td className="px-2">
                            <span className="flex-shrink-0">
                              {formatDurationMilliseconds(estimated.total)}
                            </span>
                          </Td>
                          <Td className="px-2">
                            <span
                              className={cn(
                                "flex-shrink-0",
                                actual.total > estimated.total && "text-red-500"
                              )}
                            >
                              {formatDurationMilliseconds(actual.total)}
                            </span>
                          </Td>
                          <Td className="px-2">
                            <span
                              className={cn(
                                "line-clamp-1",
                                actual.total > estimated.total && "text-red-500"
                              )}
                            >
                              {estimated.total
                                ? percentFormatter.format(
                                    actual.total / estimated.total
                                  )
                                : null}
                            </span>
                          </Td>
                          <Td className="px-2">
                            {`${getCompleteQuantity(operation)}/${
                              operation.targetQuantity ??
                              operation.operationQuantity ??
                              0
                            }`}
                          </Td>
                          <Td className="px-2">
                            {getScrapQuantity(operation)}
                          </Td>
                          <Td className="px-2">
                            <HStack spacing={0} className="justify-end">
                              {notes && notes.length > 0 && (
                                <Popover>
                                  <PopoverTrigger asChild>
                                    <IconButton
                                      variant="ghost"
                                      icon={<LuNotebook />}
                                      aria-label={t`Notes`}
                                    />
                                  </PopoverTrigger>
                                  <PopoverContent className="w-96 max-h-[300px] overflow-y-auto scrollbar-thin scrollbar-thumb-rounded-full scrollbar-thumb-gray-300">
                                    <div className="flex flex-col gap-3 p-2">
                                      {notes.map((note, index) => (
                                        <div
                                          key={index}
                                          className="flex gap-2 items-center"
                                        >
                                          <div className="flex-shrink-0">
                                            <EmployeeAvatar
                                              employeeId={note.createdBy}
                                              size="sm"
                                              withName={false}
                                            />
                                          </div>
                                          <div
                                            className={cn(
                                              "flex-1 rounded-lg p-2 text-sm",
                                              note.createdBy === user.id
                                                ? "bg-blue-500 text-white"
                                                : "bg-muted"
                                            )}
                                          >
                                            {note.note}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </PopoverContent>
                                </Popover>
                              )}
                              <Button asChild isIcon variant="ghost">
                                <Link
                                  to={`${path.to.jobProductionEvents(
                                    jobId
                                  )}?filter=jobOperationId:eq:${operation.id}`}
                                  aria-label={t`View Production Events`}
                                >
                                  <LuCircleChevronRight
                                    aria-hidden
                                    className="size-4"
                                  />
                                </Link>
                              </Button>
                            </HStack>
                          </Td>
                        </Tr>

                        {timeTypes.map((type) => {
                          if (
                            estimated[
                              type.toLowerCase() as keyof typeof estimated
                            ] === 0
                          ) {
                            return null;
                          }
                          const employeeIds = getEmployeeIds(operation, type);
                          const notes = getNotes(operation, type);
                          return (
                            <Tr key={type} className="border-b border-border">
                              <Td className="border-r border-border pl-10">
                                <HStack className="justify-between w-full">
                                  <HStack>
                                    <TimeTypeIcon type={type} />
                                    <span>{type}</span>
                                  </HStack>
                                  {employeeIds.length > 0 && (
                                    <EmployeeAvatarGroup
                                      employeeIds={employeeIds}
                                      size="xs"
                                      limit={3}
                                    />
                                  )}
                                </HStack>
                              </Td>
                              <Td className="px-2">
                                {formatDurationMilliseconds(
                                  estimated[
                                    type.toLowerCase() as keyof typeof estimated
                                  ]
                                )}
                              </Td>
                              <Td className="px-2">
                                {formatDurationMilliseconds(
                                  actual[
                                    type.toLowerCase() as keyof typeof actual
                                  ]
                                )}
                              </Td>
                              <Td className="px-2">
                                {percentFormatter.format(
                                  actual[
                                    type.toLowerCase() as keyof typeof actual
                                  ] /
                                    estimated[
                                      type.toLowerCase() as keyof typeof estimated
                                    ]
                                )}
                              </Td>
                              <Td className="px-2" />
                              <Td className="px-2" />
                              <Td className="px-2">
                                <HStack spacing={0} className="justify-end">
                                  {notes && notes.length > 0 && (
                                    <Popover>
                                      <PopoverTrigger asChild>
                                        <IconButton
                                          variant="ghost"
                                          icon={<LuNotebook />}
                                          aria-label={t`Notes`}
                                        />
                                      </PopoverTrigger>
                                      <PopoverContent className="w-96 max-h-[300px] overflow-y-auto scrollbar-thin scrollbar-thumb-rounded-full scrollbar-thumb-gray-300">
                                        <div className="flex flex-col gap-3 p-2">
                                          {notes.map((note, index) => (
                                            <div
                                              key={index}
                                              className="flex gap-2 items-center"
                                            >
                                              <div className="flex-shrink-0">
                                                <EmployeeAvatar
                                                  employeeId={note.employeeId}
                                                  size="sm"
                                                  withName={false}
                                                />
                                              </div>
                                              <div className="flex-1 rounded-lg bg-muted p-2 text-sm">
                                                {note.notes}
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      </PopoverContent>
                                    </Popover>
                                  )}
                                  <Button asChild isIcon variant="ghost">
                                    <Link
                                      to={`${path.to.jobProductionEvents(
                                        jobId
                                      )}?filter=jobOperationId:eq:${
                                        operation.id
                                      }&filter=type:eq:${type}`}
                                      aria-label={t`View Production Events`}
                                    >
                                      <LuCircleChevronRight
                                        aria-hidden
                                        className="size-4"
                                      />
                                    </Link>
                                  </Button>
                                </HStack>
                              </Td>
                            </Tr>
                          );
                        })}
                      </>
                    );
                  })}
                </Tbody>
                <Tfoot>
                  <Tr className="font-bold bg-muted/50">
                    <Td className="border-r border-border px-2">
                      <Trans>Total</Trans>
                    </Td>
                    <Td className="px-2">
                      {formatDurationMilliseconds(processesTotals.estimated)}
                    </Td>
                    <Td
                      className={cn(
                        "px-2",
                        processesTotals.actual > processesTotals.estimated &&
                          "text-red-500"
                      )}
                    >
                      {formatDurationMilliseconds(processesTotals.actual)}
                    </Td>
                    <Td
                      className={cn(
                        processesTotals.actual > processesTotals.estimated &&
                          "text-red-500"
                      )}
                    >
                      {processesTotals.estimated > 0
                        ? percentFormatter.format(processesTotals.percentage)
                        : null}
                    </Td>
                    <Td className="px-2">{processesTotals.complete}</Td>
                    <Td className="px-2">{processesTotals.scrap}</Td>
                    <Td className="px-2" />
                  </Tr>
                </Tfoot>
              </Table>
            )}
          </TabsContent>
          <TabsContent value="materials">
            {isPhone ? (
              <div className="flex flex-col divide-y divide-border">
                {materials?.map((material) => {
                  const isMade = material.methodType === "Make to Order";
                  const isOver =
                    (material.quantityIssued ?? 0) >
                    (material.estimatedQuantity ?? 0);
                  const estimatedTotalCost =
                    (material.estimatedQuantity ?? 0) *
                    (material.unitCost ?? 0);
                  const actualTotalCost =
                    (material.quantityIssued ?? 0) *
                    (currentUnitCosts[material.itemId] ?? 0);
                  return (
                    <div key={material.id} className="flex flex-col gap-1 py-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <MethodIcon type={material.methodType} />
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {getItemReadableId(items, material.itemId)}
                        </span>
                        {!isMade && (
                          <span
                            className={cn(
                              "shrink-0 text-sm tabular-nums text-muted-foreground",
                              isOver && "text-red-500"
                            )}
                          >
                            {material.quantityIssued
                              ? ratio(
                                  material.quantityIssued,
                                  material.estimatedQuantity ?? 0
                                )
                              : null}
                          </span>
                        )}
                      </div>
                      {!isMade && (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 pl-6 text-sm text-muted-foreground tabular-nums">
                          <span className={cn(isOver && "text-red-500")}>
                            <Trans>
                              {material.quantityIssued ?? 0} of{" "}
                              {material.estimatedQuantity ?? 0}
                            </Trans>
                          </span>
                          <span
                            className={cn(
                              actualTotalCost > estimatedTotalCost &&
                                "text-red-500"
                            )}
                          >
                            <Trans>
                              {currencyFormatter.format(actualTotalCost)} of{" "}
                              {currencyFormatter.format(estimatedTotalCost)}
                            </Trans>
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
                {phoneTotal(
                  <Trans>Total</Trans>,
                  <Trans>
                    {currencyFormatter.format(materialsTotals.actualCost)} of{" "}
                    {currencyFormatter.format(materialsTotals.estimatedCost)}
                  </Trans>,
                  materialsTotals.actualCost > materialsTotals.estimatedCost
                )}
              </div>
            ) : (
              <Table>
                <Thead>
                  <Tr>
                    <Th>Material</Th>
                    <Th>Estimated</Th>
                    <Th>Actual</Th>
                    <Th>%</Th>

                    <Th>Estimated</Th>
                    <Th>Actual</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {materials?.map((material) => {
                    const exceedsEstimate =
                      material.quantityIssued &&
                      material.quantityIssued >
                        (material.estimatedQuantity ?? 0);
                    const currentUnitCost =
                      currentUnitCosts[material.itemId] ?? 0;

                    const estimatedTotalCost =
                      (material.estimatedQuantity ?? 0) *
                      (material.unitCost ?? 0);
                    const actualTotalCost =
                      (material.quantityIssued ?? 0) * currentUnitCost;

                    return (
                      <Tr key={material.id} className="border-b border-border">
                        <Td className="border-r border-border">
                          <HStack className="w-full justify-start">
                            <Tooltip>
                              <TooltipTrigger>
                                <MethodIcon type={material.methodType} />
                              </TooltipTrigger>
                              <TooltipContent>
                                {material.methodType}
                              </TooltipContent>
                            </Tooltip>
                            <span>
                              {getItemReadableId(items, material.itemId)}
                            </span>
                          </HStack>
                        </Td>
                        <Td>{material.estimatedQuantity}</Td>
                        <Td className={cn(exceedsEstimate && "text-red-500")}>
                          {material.methodType === "Make to Order" ? (
                            <MethodIcon type="Make to Order" />
                          ) : (
                            material.quantityIssued
                          )}
                        </Td>

                        <Td className={cn(exceedsEstimate && "text-red-500")}>
                          {material.methodType !== "Make to Order" &&
                          material.estimatedQuantity &&
                          material.quantityIssued
                            ? percentFormatter.format(
                                material.quantityIssued /
                                  material.estimatedQuantity
                              )
                            : null}
                        </Td>
                        <Td>
                          {material.methodType === "Make to Order" ? null : (
                            <VStack spacing={0} className="py-1">
                              <span className="text-sm">
                                <Money
                                  value={estimatedTotalCost}
                                  currency={baseCurrency}
                                />
                              </span>
                              <span className="text-xxs">
                                <Money
                                  value={material.unitCost ?? 0}
                                  currency={baseCurrency}
                                />
                              </span>
                            </VStack>
                          )}
                        </Td>
                        <Td>
                          {material.methodType === "Make to Order" ? null : (
                            <VStack spacing={0} className="py-1">
                              <span
                                className={cn(
                                  "text-sm",
                                  actualTotalCost > estimatedTotalCost &&
                                    "text-red-500"
                                )}
                              >
                                <Money
                                  value={actualTotalCost}
                                  currency={baseCurrency}
                                />
                              </span>
                              <span
                                className={cn(
                                  "text-xxs",
                                  currentUnitCost > material.unitCost &&
                                    "text-red-500"
                                )}
                              >
                                <Money
                                  value={currentUnitCost}
                                  currency={baseCurrency}
                                />
                              </span>
                            </VStack>
                          )}
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
                <Tfoot>
                  <Tr className="font-bold bg-muted/50">
                    <Td className="border-r border-border">
                      <Trans>Total</Trans>
                    </Td>
                    <Td>{materialsTotals.estimatedQty || null}</Td>
                    <Td
                      className={cn(
                        materialsTotals.actualQty >
                          materialsTotals.estimatedQty && "text-red-500"
                      )}
                    >
                      {materialsTotals.actualQty || null}
                    </Td>
                    <Td
                      className={cn(
                        materialsTotals.actualQty >
                          materialsTotals.estimatedQty && "text-red-500"
                      )}
                    >
                      {materialsTotals.estimatedQty > 0
                        ? percentFormatter.format(materialsTotals.percentage)
                        : null}
                    </Td>
                    <Td>
                      <VStack spacing={0} className="py-1">
                        <span className="text-sm">
                          <Money
                            value={materialsTotals.estimatedCost}
                            currency={baseCurrency}
                          />
                        </span>
                      </VStack>
                    </Td>
                    <Td>
                      <VStack spacing={0} className="py-1">
                        <span
                          className={cn(
                            "text-sm",
                            materialsTotals.actualCost >
                              materialsTotals.estimatedCost && "text-red-500"
                          )}
                        >
                          <Money
                            value={materialsTotals.actualCost}
                            currency={baseCurrency}
                          />
                        </span>
                      </VStack>
                    </Td>
                  </Tr>
                </Tfoot>
              </Table>
            )}
          </TabsContent>
        </CardContent>
      </Card>
    </Tabs>
  );
};

export default JobEstimatesVsActuals;
