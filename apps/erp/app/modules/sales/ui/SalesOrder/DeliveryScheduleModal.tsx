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
import type {
  DeliveryPlanError,
  DeliveryScheduleFrequency,
  PlannedDelivery
} from "~/modules/sales/sales.utils";
import {
  compareDeliveries,
  deliveryScheduleFrequencies,
  MAX_DELIVERIES,
  MIN_DELIVERIES,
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

/** A generated delivery with the user's edits applied. Its `calculatedDate`
 *  is its key: each date is added from the first at a growing step, so no two
 *  rows of a plan share one, and an edit never changes it. */
type DeliveryRowValue = PlannedDelivery & {
  /** The planner moved the delivery off a weekend or holiday. */
  wasMoved: boolean;
};

const DEFAULT_DELIVERY_COUNT = MIN_DELIVERIES;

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

/** The sentence for each reason a schedule cannot be planned. */
function useDeliveryPlanErrorText() {
  const { t } = useLingui();
  const { locale } = useLocale();
  return (error: DeliveryPlanError): string => {
    switch (error.code) {
      case "firstDate":
        return t`Enter a valid first delivery date.`;
      case "quantity":
        return t`Enter a total quantity above zero.`;
      case "frequency":
        return t`Choose how often the deliveries come.`;
      case "countNotWhole":
        return t`Enter a whole number of deliveries.`;
      case "countRange":
        return t`A delivery schedule has ${MIN_DELIVERIES} to ${MAX_DELIVERIES} deliveries.`;
      case "endDate":
        return t`Enter a valid end date.`;
      case "endBeforeFirst":
        return t`The end date is before the first delivery.`;
      case "tooSmall":
        return t`The total quantity is too small for this number of deliveries.`;
      case "noWorkingDay": {
        const date = formatDate(error.date, undefined, locale);
        return t`There is no working day near ${date}.`;
      }
    }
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

const sumSaleQuantity = (lines: SalesOrderLine[]) =>
  lines.reduce((sum, l) => sum + (l.saleQuantity ?? 0), 0);

/** The generator inputs the dialog opens with: a reschedule starts at its
 *  first replaced delivery, a new schedule at the line's promised date. */
function initialGeneratorInputs(args: {
  line: SalesOrderLine;
  schedule?: SalesOrderDeliverySchedule;
  replacedLines: SalesOrderLine[];
  companyToday: string;
}): GeneratorInputs {
  const { line, schedule, replacedLines, companyToday } = args;
  if (schedule) {
    return {
      startDate: replacedLines[0]?.promisedDate ?? schedule.startDate,
      frequency: schedule.frequency,
      endBy: schedule.endDate ? "date" : "count",
      endDate: schedule.endDate ?? "",
      count: Math.max(replacedLines.length, DEFAULT_DELIVERY_COUNT),
      totalQuantity: sumSaleQuantity(replacedLines)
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
}

/** The schedule being drafted: the generator inputs, the rows they plan with
 *  the user's edits, and what the totals say about them. */
function useDeliveryScheduleDraft(args: {
  line: SalesOrderLine;
  schedule?: SalesOrderDeliverySchedule;
  scheduleLines: SalesOrderLine[];
  holidays: ReadonlySet<string>;
}) {
  const { line, schedule, scheduleLines, holidays } = args;
  const companyToday = useCompanyToday();

  // In date order whatever order the caller passes: the first replaced
  // delivery is where a reschedule starts.
  const orderedLines = scheduleLines.toSorted(compareDeliveries);
  const kept = new Set(schedule?.keptLineIds ?? []);
  const keptLines = orderedLines.filter((l) => kept.has(l.id!));
  const replacedLines = orderedLines.filter((l) => !kept.has(l.id!));

  const [inputs, setInputs] = useState<GeneratorInputs>(() =>
    initialGeneratorInputs({ line, schedule, replacedLines, companyToday })
  );
  // The quantity the deliveries replace: a different total changes the
  // order's quantity, so the dialog says so.
  const replacedTotal = schedule
    ? sumSaleQuantity(replacedLines)
    : (line.saleQuantity ?? 0);
  // Hand edits to the generated rows, by `calculatedDate`. A new generator
  // input regenerates the rows and drops them.
  const [edits, setEdits] = useState<Record<string, RowEdit>>({});

  const updateInputs = (patch: Partial<GeneratorInputs>) => {
    setInputs((prev) => ({ ...prev, ...patch }));
    setEdits({});
  };

  const updateRow = (key: string, patch: RowEdit) => {
    setEdits((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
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

  const rows: DeliveryRowValue[] = (plan.data ?? []).map((row) => ({
    ...row,
    wasMoved: row.date !== row.calculatedDate,
    ...edits[row.calculatedDate]
  }));
  const scheduled = rows.reduce((sum, row) => sum + row.quantity, 0);
  const isComplete =
    rows.length > 0 && rows.every((row) => !!row.date && row.quantity > 0);
  const isBalanced = equals(scheduled, inputs.totalQuantity);

  // ISO dates compare in order. Past-due deliveries always ship, so a
  // back-dated schedule becomes one large shipment.
  const pastCount = rows.filter(
    (row) => row.date && row.date < companyToday
  ).length;

  return {
    inputs,
    updateInputs,
    planError: plan.error,
    rows,
    updateRow,
    keptLines,
    replacedTotal,
    scheduled,
    isBalanced,
    pastCount,
    canSubmit: !!plan.data && isComplete && isBalanced
  };
}

function DeliveryScheduleBody({
  line,
  schedule,
  scheduleLines = [],
  onClose
}: Omit<DeliveryScheduleModalProps, "open">) {
  const { orderId } = useParams();
  if (!orderId) throw new Error("Could not find orderId");
  const [items] = useItems();

  const isReschedule = !!schedule;
  const action = schedule
    ? path.to.salesOrderDeliverySchedule(orderId, schedule.id)
    : path.to.salesOrderLineSchedule(orderId, line.id!);
  const { holidays, failed: holidaysFailed } = useScheduleHolidays(
    path.to.salesOrderLineSchedule(orderId, line.id!)
  );

  const rules = useRuleViolations({ action, onSuccess: onClose });
  const draft = useDeliveryScheduleDraft({
    line,
    schedule,
    scheduleLines,
    holidays
  });
  const { inputs, rows } = draft;

  const itemName = getItemReadableId(items, line.itemId) ?? "";

  return (
    <>
      <ValidatedForm
        method="post"
        action={action}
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
        <DeliveryScheduleHeader
          isReschedule={isReschedule}
          itemName={itemName}
        />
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
            <DeliveryPlanFields inputs={inputs} onChange={draft.updateInputs} />
            <DeliveryScheduleNotices
              holidaysFailed={holidaysFailed}
              planError={draft.planError}
              totalQuantity={inputs.totalQuantity}
              replacedTotal={draft.replacedTotal}
              pastCount={draft.pastCount}
            />
            {draft.keptLines.length > 0 && (
              <KeptDeliveriesTable lines={draft.keptLines} />
            )}
            {rows.length > 0 && (
              <DeliveryRowsTable rows={rows} onChangeRow={draft.updateRow} />
            )}
          </VStack>
        </ModalBody>
        <DeliveryScheduleFooter
          scheduled={draft.scheduled}
          totalQuantity={inputs.totalQuantity}
          isBalanced={draft.isBalanced}
          isReschedule={isReschedule}
          isBusy={rules.fetcher.state !== "idle"}
          canSubmit={draft.canSubmit}
          onClose={onClose}
        />
      </ValidatedForm>
      {rules.violationModal}
    </>
  );
}

function DeliveryScheduleHeader({
  isReschedule,
  itemName
}: {
  isReschedule: boolean;
  itemName: string;
}) {
  return (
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
  );
}

const numberOrZero = (value: number) => (Number.isNaN(value) ? 0 : value);

/** First delivery, frequency, how the schedule ends, and its total. */
function DeliveryPlanFields({
  inputs,
  onChange
}: {
  inputs: GeneratorInputs;
  onChange: (patch: Partial<GeneratorInputs>) => void;
}) {
  const { t } = useLingui();
  const frequencyLabels = useDeliveryFrequencyLabels();

  const frequencyOptions = deliveryScheduleFrequencies.map((frequency) => ({
    value: frequency,
    label: frequencyLabels[frequency]
  }));
  const endByOptions = [
    { value: "date", label: t`End date` },
    { value: "count", label: t`Number of deliveries` }
  ];

  return (
    <div className="grid w-full grid-cols-1 gap-x-4 gap-y-4 md:grid-cols-2">
      <DatePicker
        name="startDate"
        label={t`First Delivery`}
        value={inputs.startDate}
        onChange={(value) => onChange({ startDate: value ?? "" })}
      />
      <Select
        name="frequency"
        label={t`Frequency`}
        options={frequencyOptions}
        onChange={(option) => {
          if (option) {
            onChange({ frequency: option.value as DeliveryScheduleFrequency });
          }
        }}
      />
      <Select
        name="endBy"
        label={t`End By`}
        options={endByOptions}
        onChange={(option) => {
          if (option) onChange({ endBy: option.value as EndBy });
        }}
      />
      {inputs.endBy === "date" ? (
        <DatePicker
          name="endDate"
          label={t`End Date`}
          isRequired
          value={inputs.endDate}
          onChange={(value) => onChange({ endDate: value ?? "" })}
        />
      ) : (
        <NumberControlled
          name="count"
          label={t`Number of Deliveries`}
          isOptional={false}
          value={inputs.count}
          minValue={MIN_DELIVERIES}
          maxValue={MAX_DELIVERIES}
          step={1}
          onChange={(value) => onChange({ count: numberOrZero(value) })}
        />
      )}
      <NumberControlled
        name="totalQuantity"
        label={t`Total Quantity`}
        value={inputs.totalQuantity}
        minValue={0}
        onChange={(value) => onChange({ totalQuantity: numberOrZero(value) })}
      />
    </div>
  );
}

/** Why the schedule cannot be planned, and what it changes beyond itself. */
function DeliveryScheduleNotices({
  holidaysFailed,
  planError,
  totalQuantity,
  replacedTotal,
  pastCount
}: {
  holidaysFailed: boolean;
  planError: DeliveryPlanError | null;
  totalQuantity: number;
  replacedTotal: number;
  pastCount: number;
}) {
  const planErrorText = useDeliveryPlanErrorText();
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);
  const totalText = quantityFormatter.format(totalQuantity);
  const replacedTotalText = quantityFormatter.format(replacedTotal);
  const changesOrderQuantity =
    totalQuantity > 0 && !equals(totalQuantity, replacedTotal);

  return (
    <>
      {holidaysFailed && (
        <Alert variant="warning">
          <AlertDescription>
            <Trans>
              The holidays could not be loaded. Deliveries move off weekends
              only.
            </Trans>
          </AlertDescription>
        </Alert>
      )}
      {planError && (
        <p className="text-sm text-destructive">{planErrorText(planError)}</p>
      )}
      {changesOrderQuantity && (
        <Alert>
          <AlertDescription>
            <Trans>
              The deliveries add up to {totalText}, not {replacedTotalText}: the
              order quantity changes.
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
    </>
  );
}

/** The deliveries a reschedule leaves as they are. */
function KeptDeliveriesTable({ lines }: { lines: SalesOrderLine[] }) {
  const { locale } = useLocale();
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);
  return (
    <VStack spacing={2} className="w-full">
      <span className="text-sm font-medium">
        <Trans>Kept deliveries</Trans>
      </span>
      <p className="text-xs text-muted-foreground">
        <Trans>
          These deliveries have shipped, or another record such as a job or a
          shipment names them. They stay as they are.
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
          {lines.map((kept) => (
            <Tr key={kept.id}>
              <Td>{formatDate(kept.promisedDate, undefined, locale)}</Td>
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
  );
}

/** The generated deliveries, each date and quantity editable. */
function DeliveryRowsTable({
  rows,
  onChangeRow
}: {
  rows: DeliveryRowValue[];
  onChangeRow: (key: string, patch: RowEdit) => void;
}) {
  return (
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
        {rows.map((row, index) => (
          <DeliveryRow
            key={row.calculatedDate}
            row={row}
            deliveryNumber={index + 1}
            onChange={(patch) => onChangeRow(row.calculatedDate, patch)}
          />
        ))}
      </Tbody>
    </Table>
  );
}

function DeliveryRow({
  row,
  deliveryNumber,
  onChange
}: {
  row: DeliveryRowValue;
  deliveryNumber: number;
  onChange: (patch: RowEdit) => void;
}) {
  const { t } = useLingui();
  return (
    <Tr>
      <Td className="tabular-nums">{deliveryNumber}</Td>
      <Td>
        <HStack spacing={2}>
          <DatePickerBase
            aria-label={t`Date of delivery ${deliveryNumber}`}
            value={row.date ? parseDate(row.date) : null}
            onChange={(value) =>
              onChange({ date: value ? value.toString() : "" })
            }
          />
          {row.wasMoved && <MovedDeliveryHint row={row} />}
        </HStack>
      </Td>
      <Td>
        <NumberField
          aria-label={t`Quantity of delivery ${deliveryNumber}`}
          value={row.quantity}
          minValue={0}
          formatOptions={SCALE_FORMAT}
          onChange={(value) => onChange({ quantity: numberOrZero(value) })}
        >
          <NumberInput className="text-right tabular-nums" />
        </NumberField>
      </Td>
    </Tr>
  );
}

/** Says which non-working day the planner moved a delivery off. */
function MovedDeliveryHint({ row }: { row: DeliveryRowValue }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const calculatedText = formatDate(row.calculatedDate, undefined, locale);
  return (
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
        <Trans>Moved from {calculatedText}, a weekend or holiday.</Trans>
      </TooltipContent>
    </Tooltip>
  );
}

function DeliveryScheduleFooter({
  scheduled,
  totalQuantity,
  isBalanced,
  isReschedule,
  isBusy,
  canSubmit,
  onClose
}: {
  scheduled: number;
  totalQuantity: number;
  isBalanced: boolean;
  isReschedule: boolean;
  isBusy: boolean;
  canSubmit: boolean;
  onClose: () => void;
}) {
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);
  const scheduledText = quantityFormatter.format(scheduled);
  const totalText = quantityFormatter.format(totalQuantity);
  const differenceText = quantityFormatter.format(totalQuantity - scheduled);

  return (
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
          <Button variant="secondary" isDisabled={isBusy} onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Submit withBlocker={false} isDisabled={!canSubmit}>
            {isReschedule ? <Trans>Reschedule</Trans> : <Trans>Schedule</Trans>}
          </Submit>
        </HStack>
      </HStack>
    </ModalFooter>
  );
}

export default DeliveryScheduleModal;
