// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { equals } from "@carbon/database/precision";
import { useRuleViolations } from "@carbon/ee/rules";
import { ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  Button,
  DatePicker as DatePickerBase,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  NumberField,
  NumberInput,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  VStack
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { getItemReadableId } from "@carbon/utils/items";
import { parseDate } from "@internationalized/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import { useEffect, useMemo, useState } from "react";
import { LuInfo } from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import {
  DatePicker,
  Hidden,
  NumberControlled,
  Select,
  Submit
} from "~/components/Form";
import { useCompanyToday } from "~/hooks";
import { deliveryScheduleFormValidator } from "~/modules/sales/sales.models";
import type { DeliveryScheduleFrequency } from "~/modules/sales/sales.utils";
import {
  deliveryScheduleFrequencies,
  planDeliverySchedule
} from "~/modules/sales/sales.utils";
import type { SalesOrderLine } from "~/modules/sales/types";
import type { loader as scheduleLoader } from "~/routes/x+/sales-order+/$orderId.$lineId.schedule";
import { useItems } from "~/stores/items";
import { path } from "~/utils/path";

/** A delivery schedule as the order route loads it. */
export type SalesOrderDeliverySchedule = {
  id: string;
  frequency: DeliveryScheduleFrequency;
  startDate: string;
  endDate: string | null;
  /** The deliveries a reschedule keeps, as the server decides them. */
  keptLineIds: string[];
};

type EndBy = "date" | "count";

/** What the rows are generated from. Changing any of it regenerates them. */
type GeneratorInputs = {
  startDate: string;
  frequency: DeliveryScheduleFrequency;
  endBy: EndBy;
  endDate: string;
  count: number;
  totalQuantity: number;
};

type RowEdit = { date?: string; quantity?: number };

const DEFAULT_DELIVERY_COUNT = 2;

/** The deliveries of a schedule in order: by promised date, then line order. */
export function compareDeliveries(a: SalesOrderLine, b: SalesOrderLine) {
  return (
    (a.promisedDate ?? "\uffff").localeCompare(b.promisedDate ?? "\uffff") ||
    a.sortOrder - b.sortOrder
  );
}

export type ScheduledLineEntry =
  | { type: "line"; line: SalesOrderLine }
  | { type: "schedule"; scheduleId: string; lines: SalesOrderLine[] };

/** Unscheduled lines in their order; the deliveries of a schedule together,
 *  where its first line sits, by promised date then line order. */
export function groupLinesBySchedule(
  lines: SalesOrderLine[]
): ScheduledLineEntry[] {
  const byScheduleId = new Map<string, SalesOrderLine[]>();
  for (const line of lines) {
    if (!line.deliveryScheduleId) continue;
    const group = byScheduleId.get(line.deliveryScheduleId) ?? [];
    group.push(line);
    byScheduleId.set(line.deliveryScheduleId, group);
  }
  const entries: ScheduledLineEntry[] = [];
  const placed = new Set<string>();
  for (const line of lines) {
    const scheduleId = line.deliveryScheduleId;
    if (!scheduleId) {
      entries.push({ type: "line", line });
      continue;
    }
    if (placed.has(scheduleId)) continue;
    placed.add(scheduleId);
    entries.push({
      type: "schedule",
      scheduleId,
      lines: (byScheduleId.get(scheduleId) ?? []).toSorted(compareDeliveries)
    });
  }
  return entries;
}

/** How each frequency reads. */
export function useDeliveryFrequencyLabels(): Record<
  DeliveryScheduleFrequency,
  string
> {
  const { t } = useLingui();
  return {
    Week: t`Weekly`,
    "2 Weeks": t`Every 2 weeks`,
    Month: t`Monthly`,
    Quarter: t`Quarterly`
  };
}

type DeliveryScheduleModalProps = {
  /** The line to schedule, or the first delivery of the schedule. */
  line: SalesOrderLine;
  /** Set to reschedule this schedule. */
  schedule?: SalesOrderDeliverySchedule;
  /** Every delivery of `schedule`. */
  scheduleLines?: SalesOrderLine[];
  open?: boolean;
  onClose: () => void;
};

/** Split a sales order line into dated deliveries, or replace the deliveries
 *  of a schedule that have not shipped. */
const DeliveryScheduleModal = ({
  open = true,
  onClose,
  ...props
}: DeliveryScheduleModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
  >
    <ModalContent size="xlarge">
      <DeliveryScheduleBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

/** The holidays the deliveries move off. The body mounts when the dialog
 *  opens, so they are read once per open. */
function useScheduleHolidays(url: string) {
  const fetcher = useFetcher<typeof scheduleLoader>();
  useEffect(() => {
    fetcher.load(url);
    // oxlint-disable-next-line react/exhaustive-deps -- fetcher.load is stable; read again only for a new url
  }, [url]);
  const holidays = useMemo(
    () => new Set<string>(fetcher.data?.holidays ?? []),
    [fetcher.data]
  );
  return { holidays, failed: fetcher.data?.holidaysFailed ?? false };
}

function DeliveryScheduleBody({
  line,
  schedule,
  scheduleLines = [],
  onClose
}: Omit<DeliveryScheduleModalProps, "open">) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { orderId } = useParams();
  if (!orderId) throw new Error("Could not find orderId");
  const [items] = useItems();
  const companyToday = useCompanyToday();
  const frequencyLabels = useDeliveryFrequencyLabels();
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);

  const isReschedule = !!schedule;
  const { holidays, failed: holidaysFailed } = useScheduleHolidays(
    path.to.salesOrderLineSchedule(orderId, line.id!)
  );

  const rules = useRuleViolations({
    action: schedule
      ? path.to.salesOrderDeliverySchedule(orderId, schedule.id)
      : path.to.salesOrderLineSchedule(orderId, line.id!),
    onSuccess: onClose
  });

  const kept = new Set(schedule?.keptLineIds ?? []);
  const keptLines = scheduleLines.filter((l) => kept.has(l.id!));
  const replacedLines = scheduleLines.filter((l) => !kept.has(l.id!));

  const [inputs, setInputs] = useState<GeneratorInputs>(() => {
    if (schedule) {
      return {
        startDate: replacedLines[0]?.promisedDate ?? schedule.startDate,
        frequency: schedule.frequency,
        endBy: schedule.endDate ? "date" : "count",
        endDate: schedule.endDate ?? "",
        count: Math.max(replacedLines.length, DEFAULT_DELIVERY_COUNT),
        totalQuantity: replacedLines.reduce(
          (sum, l) => sum + (l.saleQuantity ?? 0),
          0
        )
      };
    }
    return {
      startDate: line.promisedDate ?? companyToday,
      frequency: "Month",
      endBy: "count",
      endDate: "",
      count: DEFAULT_DELIVERY_COUNT,
      totalQuantity: line.saleQuantity ?? 0
    };
  });
  // The quantity the deliveries replace: a different total changes the
  // order's quantity, so the dialog says so.
  const replacedTotal = schedule
    ? replacedLines.reduce((sum, l) => sum + (l.saleQuantity ?? 0), 0)
    : (line.saleQuantity ?? 0);
  // Hand edits to the generated rows, by index. A new generator input
  // regenerates the rows and drops them.
  const [edits, setEdits] = useState<Record<number, RowEdit>>({});

  const updateInputs = (patch: Partial<GeneratorInputs>) => {
    setInputs((prev) => ({ ...prev, ...patch }));
    setEdits({});
  };

  const updateRow = (index: number, patch: RowEdit) => {
    setEdits((prev) => ({ ...prev, [index]: { ...prev[index], ...patch } }));
  };

  const plan = useMemo(
    () =>
      planDeliverySchedule({
        firstDate: inputs.startDate,
        frequency: inputs.frequency,
        end:
          inputs.endBy === "date"
            ? { endDate: inputs.endDate }
            : { count: inputs.count },
        totalQuantity: inputs.totalQuantity,
        holidays
      }),
    [inputs, holidays]
  );

  const planned = plan.data ?? [];
  const rows = planned.map((row, index) => ({ ...row, ...edits[index] }));
  const scheduled = rows.reduce((sum, row) => sum + row.quantity, 0);
  const difference = inputs.totalQuantity - scheduled;
  const isBalanced = equals(scheduled, inputs.totalQuantity);
  const isComplete =
    rows.length > 0 && rows.every((row) => !!row.date && row.quantity > 0);

  // ISO dates compare in order. Past-due deliveries always ship, so a
  // back-dated schedule becomes one large shipment.
  const pastCount = rows.filter(
    (row) => row.date && row.date < companyToday
  ).length;

  const scheduledText = quantityFormatter.format(scheduled);
  const totalText = quantityFormatter.format(inputs.totalQuantity);
  const replacedTotalText = quantityFormatter.format(replacedTotal);
  const differenceText = quantityFormatter.format(difference);

  const frequencyOptions = deliveryScheduleFrequencies.map((frequency) => ({
    value: frequency,
    label: frequencyLabels[frequency]
  }));
  const endByOptions = [
    { value: "date", label: t`End date` },
    { value: "count", label: t`Number of deliveries` }
  ];

  const itemName = getItemReadableId(items, line.itemId) ?? "";

  return (
    <>
      <ValidatedForm
        method="post"
        action={
          schedule
            ? path.to.salesOrderDeliverySchedule(orderId, schedule.id)
            : path.to.salesOrderLineSchedule(orderId, line.id!)
        }
        validator={deliveryScheduleFormValidator}
        fetcher={rules.fetcher}
        defaultValues={{
          startDate: inputs.startDate,
          frequency: inputs.frequency,
          endBy: inputs.endBy,
          endDate: inputs.endDate || undefined,
          count: inputs.count,
          totalQuantity: inputs.totalQuantity
        }}
      >
        <ModalHeader>
          <ModalTitle>
            {isReschedule ? (
              <Trans>Reschedule Deliveries</Trans>
            ) : (
              <Trans>Schedule Deliveries</Trans>
            )}
          </ModalTitle>
          <ModalDescription>
            {isReschedule ? (
              <Trans>
                Replace the deliveries of {itemName} that have not shipped.
              </Trans>
            ) : (
              <Trans>Split {itemName} into dated deliveries.</Trans>
            )}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          {schedule ? (
            <Hidden name="deliveryScheduleId" value={schedule.id} />
          ) : (
            <Hidden name="salesOrderLineId" value={line.id!} />
          )}
          <Hidden
            name="rows"
            value={JSON.stringify(
              rows.map(({ date, quantity }) => ({ date, quantity }))
            )}
          />
          <VStack spacing={4}>
            <div className="grid w-full grid-cols-1 gap-x-4 gap-y-4 md:grid-cols-2">
              <DatePicker
                name="startDate"
                label={t`First Delivery`}
                onChange={(value) => updateInputs({ startDate: value ?? "" })}
              />
              <Select
                name="frequency"
                label={t`Frequency`}
                options={frequencyOptions}
                onChange={(option) => {
                  if (option) {
                    updateInputs({
                      frequency: option.value as DeliveryScheduleFrequency
                    });
                  }
                }}
              />
              <Select
                name="endBy"
                label={t`End By`}
                options={endByOptions}
                onChange={(option) => {
                  if (option) updateInputs({ endBy: option.value as EndBy });
                }}
              />
              {inputs.endBy === "date" ? (
                <DatePicker
                  name="endDate"
                  label={t`End Date`}
                  isRequired
                  value={inputs.endDate}
                  onChange={(value) => updateInputs({ endDate: value ?? "" })}
                />
              ) : (
                <NumberControlled
                  name="count"
                  label={t`Number of Deliveries`}
                  isOptional={false}
                  value={inputs.count}
                  minValue={DEFAULT_DELIVERY_COUNT}
                  step={1}
                  onChange={(value) =>
                    updateInputs({ count: Number.isNaN(value) ? 0 : value })
                  }
                />
              )}
              <NumberControlled
                name="totalQuantity"
                label={t`Total Quantity`}
                value={inputs.totalQuantity}
                minValue={0}
                onChange={(value) =>
                  updateInputs({
                    totalQuantity: Number.isNaN(value) ? 0 : value
                  })
                }
              />
            </div>

            {holidaysFailed && (
              <Alert variant="warning">
                <AlertDescription>
                  <Trans>
                    The holidays could not be loaded. Deliveries move off
                    weekends only.
                  </Trans>
                </AlertDescription>
              </Alert>
            )}
            {plan.error && (
              <p className="text-sm text-destructive">{plan.error}</p>
            )}
            {inputs.totalQuantity > 0 &&
              !equals(inputs.totalQuantity, replacedTotal) && (
                <Alert>
                  <AlertDescription>
                    <Trans>
                      The deliveries add up to {totalText}, not{" "}
                      {replacedTotalText}: the order quantity changes.
                    </Trans>
                  </AlertDescription>
                </Alert>
              )}
            {pastCount > 0 && (
              <Alert variant="warning">
                <AlertDescription>
                  <Plural
                    value={pastCount}
                    one="# delivery is before today. A past-due delivery ships with the next shipment."
                    other="# deliveries are before today. Past-due deliveries ship together with the next shipment."
                  />
                </AlertDescription>
              </Alert>
            )}

            {keptLines.length > 0 && (
              <VStack spacing={2} className="w-full">
                <span className="text-sm font-medium">
                  <Trans>Kept deliveries</Trans>
                </span>
                <p className="text-xs text-muted-foreground">
                  <Trans>
                    These deliveries have shipped, been invoiced, or are on a
                    job, shipment, invoice, contract or return. They stay as
                    they are.
                  </Trans>
                </p>
                <Table>
                  <Thead>
                    <Tr>
                      <Th>
                        <Trans>Date</Trans>
                      </Th>
                      <Th className="text-right">
                        <Trans>Quantity</Trans>
                      </Th>
                      <Th className="text-right">
                        <Trans>Shipped</Trans>
                      </Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {keptLines.map((kept) => (
                      <Tr key={kept.id}>
                        <Td>
                          {formatDate(kept.promisedDate, undefined, locale)}
                        </Td>
                        <Td className="text-right tabular-nums">
                          {quantityFormatter.format(kept.saleQuantity ?? 0)}
                        </Td>
                        <Td className="text-right tabular-nums">
                          {quantityFormatter.format(kept.quantitySent ?? 0)}
                        </Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </VStack>
            )}

            {rows.length > 0 && (
              <Table>
                <Thead>
                  <Tr>
                    <Th className="w-12">#</Th>
                    <Th>
                      <Trans>Date</Trans>
                    </Th>
                    <Th className="text-right">
                      <Trans>Quantity</Trans>
                    </Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {rows.map((row, index) => {
                    const plannedRow = planned[index];
                    const wasMoved =
                      !!plannedRow &&
                      plannedRow.date !== plannedRow.calculatedDate;
                    const calculatedText = plannedRow
                      ? formatDate(plannedRow.calculatedDate, undefined, locale)
                      : "";
                    const deliveryNumber = index + 1;
                    return (
                      <Tr key={plannedRow?.calculatedDate ?? index}>
                        <Td className="tabular-nums">{deliveryNumber}</Td>
                        <Td>
                          <HStack spacing={2}>
                            <DatePickerBase
                              aria-label={t`Date of delivery ${deliveryNumber}`}
                              value={row.date ? parseDate(row.date) : null}
                              onChange={(value) =>
                                updateRow(index, {
                                  date: value ? value.toString() : ""
                                })
                              }
                            />
                            {wasMoved && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="text-muted-foreground">
                                    <LuInfo
                                      className="size-4"
                                      aria-label={t`Moved off a non-working day`}
                                    />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <Trans>
                                    Moved from {calculatedText}, a weekend or
                                    holiday.
                                  </Trans>
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </HStack>
                        </Td>
                        <Td>
                          <NumberField
                            aria-label={t`Quantity of delivery ${deliveryNumber}`}
                            value={row.quantity}
                            minValue={0}
                            formatOptions={SCALE_FORMAT}
                            onChange={(value) =>
                              updateRow(index, {
                                quantity: Number.isNaN(value) ? 0 : value
                              })
                            }
                          >
                            <NumberInput className="text-right tabular-nums" />
                          </NumberField>
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </Table>
            )}
          </VStack>
        </ModalBody>
        <ModalFooter>
          <HStack className="w-full justify-between">
            <VStack spacing={0} className="text-sm tabular-nums">
              <span>
                <Trans>
                  Scheduled {scheduledText} of {totalText}
                </Trans>
              </span>
              {!isBalanced && (
                <span className="text-destructive">
                  <Trans>Difference: {differenceText}</Trans>
                </span>
              )}
            </VStack>
            <HStack>
              <Button
                variant="secondary"
                isDisabled={rules.fetcher.state !== "idle"}
                onClick={onClose}
              >
                <Trans>Cancel</Trans>
              </Button>
              <Submit
                withBlocker={false}
                isDisabled={!plan.data || !isComplete || !isBalanced}
              >
                {isReschedule ? (
                  <Trans>Reschedule</Trans>
                ) : (
                  <Trans>Schedule</Trans>
                )}
              </Submit>
            </HStack>
          </HStack>
        </ModalFooter>
      </ValidatedForm>
      {rules.violationModal}
    </>
  );
}

export default DeliveryScheduleModal;
