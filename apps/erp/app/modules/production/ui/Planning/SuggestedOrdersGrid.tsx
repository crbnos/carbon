// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import type { ColumnDef } from "@tanstack/react-table";
import type { ReactNode } from "react";
import { useCallback, useMemo } from "react";
import { LuCalendarClock, LuTrash } from "react-icons/lu";
import { EditableDate, EditableNumber } from "~/components/Editable";
import Grid from "~/components/Grid";
import { useQuantityFormatter } from "~/hooks";
import { planningOrderStart } from "~/modules/production/production.models";
import {
  ORDER_GRID_MAX_HEIGHT,
  QUANTITY_FIELD,
  SAVED,
  SectionTitle
} from "./PlanningOrderGridParts";
import {
  rescheduledFromToday,
  type SuggestedOrderDates,
  withDatesInStep
} from "./suggested-order-dates";
import {
  FirmQuantity,
  FirmToggleButton,
  SuggestionChip
} from "./SuggestedOrderFirmParts";
import type { SuggestedOrderFirm } from "./useSuggestedPlannedOrders";

// The drawer's Suggested Orders / Suggested Jobs: orders that do not exist
// yet. A cell edit changes a draft held by the planning grid; nothing is
// written until the drawer's Order / Make button creates them. The one
// exception is Firm / Unfirm on a row that stands for a planned order: it
// saves at once, with the row's quantity and due date.

/** A draft cell has nothing to persist: the grid's `onDataChange` is the save. */
const draftMutation = async () => SAVED;

type SuggestedOrder = SuggestedOrderDates & {
  quantity: number;
  /** The planned order the row stands for, if any. */
  plannedOrderId?: string;
};

type SuggestedOrdersGridProps<O extends SuggestedOrder> = {
  title: ReactNode;
  /** Shown at the right of the title — the "N More After <fence>" button. */
  titleAction?: ReactNode;
  orders: O[];
  /** Days between placing the order and receiving it, for the Order By date. */
  leadTime: number;
  /** Today on the location's calendar (ISO), to flag an order-by date that has
   *  already passed. */
  todayIso: string;
  quantityHeader: string;
  /** Header of the "last day to act" column: a purchase is ordered by that
   *  day, a job is started by it. */
  orderByHeader: string;
  isDisabled?: boolean;
  /** Changes when the rows were re-read from the suggestions, so a cell
   *  editor left open cannot show one row's value on another. */
  resetKey?: number;
  onChange: (orders: O[]) => void;
  onAdd: () => void;
  /** Firm / Unfirm on a row that stands for a planned order
   *  (`useSuggestedPlannedOrders`). Left out, no row has the control. */
  firm?: SuggestedOrderFirm<O>;
};

/** A grid row: the order, with what its planned order says baked in. `Grid`
 *  copies its rows a render after it gets them, so a cell that read the
 *  planned order from a closure would describe the next rows. */
type Row<O> = O & {
  firmStatus: "Planned" | "Firm" | null;
  /** A Firm row the planner edited: its control saves the edit. */
  isFirmEdited: boolean;
  firmAction: ReturnType<SuggestedOrderFirm<O>["actionOf"]>;
};

function withoutRowFields<O>({
  firmStatus: _status,
  isFirmEdited: _edited,
  firmAction: _action,
  ...order
}: Row<O>): O {
  return order as unknown as O;
}

export function SuggestedOrdersGrid<O extends SuggestedOrder>({
  title,
  titleAction,
  orders,
  leadTime,
  todayIso,
  quantityHeader,
  orderByHeader,
  isDisabled = false,
  resetKey,
  onChange,
  onAdd,
  firm
}: SuggestedOrdersGridProps<O>) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const formatQuantity = useQuantityFormatter();

  const editableComponents = useMemo(
    () => ({
      quantity: EditableNumber<Row<O>>(draftMutation, QUANTITY_FIELD),
      dueDate: EditableDate<Row<O>>(draftMutation),
      startDate: EditableDate<Row<O>>(draftMutation)
    }),
    []
  );

  const rows = useMemo<Row<O>[]>(
    () =>
      orders.map((order) => ({
        ...order,
        firmStatus: firm?.statusOf(order) ?? null,
        isFirmEdited:
          firm?.statusOf(order) === "Firm" && firm.isEditedOf(order),
        firmAction: firm?.actionOf(order) ?? null
      })),
    [orders, firm]
  );

  const onGridChange = useCallback(
    (next: Row<O>[]) =>
      onChange(
        withDatesInStep(next.map(withoutRowFields), orders, leadTime, todayIso)
      ),
    [onChange, orders, leadTime, todayIso]
  );

  const rescheduledDue = formatDate(
    parseDate(todayIso).add({ days: leadTime }).toString(),
    undefined,
    locale
  );

  const columns = useMemo<ColumnDef<Row<O>>[]>(() => {
    const cols: ColumnDef<Row<O>>[] = [
      {
        accessorKey: "quantity",
        header: quantityHeader,
        size: 110,
        cell: ({ row }) => {
          const value = (
            <span className="block min-w-[72px] tabular-nums">
              {formatQuantity(row.original.quantity)}
            </span>
          );
          return row.original.firmStatus === "Firm" ? (
            <FirmQuantity>{value}</FirmQuantity>
          ) : (
            value
          );
        }
      },
      {
        accessorKey: "dueDate",
        header: t`Due Date`,
        size: 128,
        cell: ({ row }) => (
          <span className="block min-w-[104px] tabular-nums">
            {row.original.dueDate
              ? formatDate(row.original.dueDate, undefined, locale)
              : "—"}
          </span>
        )
      },
      {
        // The last day to place the order and still receive it by the due
        // date; red once it has passed.
        accessorKey: "startDate",
        header: orderByHeader,
        size: 150,
        cell: ({ row }) => {
          const orderBy = planningOrderStart(row.original, leadTime);
          if (!orderBy) return "—";
          const isLate = orderBy < todayIso;
          return (
            <span className="flex items-center gap-1">
              <span
                className={
                  isLate
                    ? "tabular-nums font-medium text-red-500"
                    : "tabular-nums"
                }
              >
                {formatDate(orderBy, undefined, locale)}
              </span>
              {isLate && !isDisabled && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={t`Reschedule from today`}
                      icon={<LuCalendarClock />}
                      onClick={(event) => {
                        // keep the click from opening the cell's editor
                        event.stopPropagation();
                        onChange(
                          orders.map((order, index) =>
                            index === row.index
                              ? rescheduledFromToday(order, leadTime, todayIso)
                              : order
                          )
                        );
                      }}
                    />
                  </TooltipTrigger>
                  <TooltipContent>
                    <Trans>Reschedule from today, due {rescheduledDue}</Trans>
                  </TooltipContent>
                </Tooltip>
              )}
            </span>
          );
        }
      }
    ];

    // Firm keeps the planned order out of MRP's hands: its quantity and dates
    // stay through every run. Only a row that stands for one has it, and only
    // for a person who may change planned orders. MRP's suggestion for that
    // planned order (an Expedite of a Firm one) sits beside it.
    const hasAction = rows.some((order) => !!order.firmAction);
    if (firm && (firm.canChange || hasAction)) {
      cols.push({
        id: "firm",
        header: "",
        size: 128,
        cell: ({ row }) => {
          const status = row.original.firmStatus;
          if (!status) return null;
          const suggestion = row.original.firmAction;
          return (
            <span className="flex items-center gap-1.5">
              {suggestion && (
                <SuggestionChip
                  action={suggestion.action}
                  suggestedQuantity={suggestion.suggestedQuantity}
                  todayIso={firm.todayIso}
                  handlers={firm.actionHandlers}
                />
              )}
              {firm.canChange && (
                <FirmToggleButton
                  status={status}
                  isEdited={row.original.isFirmEdited}
                  isLoading={firm.changingId === row.original.plannedOrderId}
                  isDisabled={firm.changingId !== null || firm.isBusy}
                  onToggle={() => firm.onToggle(withoutRowFields(row.original))}
                />
              )}
            </span>
          );
        }
      });
    }

    // A suggestion is unsaved state until Order is pressed, so removing one
    // costs nothing and needs no confirmation — one click, as price breaks do.
    if (!isDisabled) {
      cols.push({
        id: "remove",
        header: "",
        size: 48,
        cell: ({ row }) => (
          <button
            type="button"
            aria-label={t`Remove order`}
            className="rounded p-1 text-muted-foreground transition-colors hover:text-destructive"
            onClick={(event) => {
              event.stopPropagation();
              onChange(orders.filter((_, index) => index !== row.index));
            }}
          >
            <LuTrash className="size-4" />
          </button>
        )
      });
    }

    return cols;
  }, [
    quantityHeader,
    orderByHeader,
    formatQuantity,
    locale,
    leadTime,
    todayIso,
    rescheduledDue,
    isDisabled,
    orders,
    rows,
    onChange,
    firm,
    t
  ]);

  return (
    <div className="flex w-full flex-col gap-2">
      <SectionTitle action={titleAction}>{title}</SectionTitle>
      <Grid<Row<O>>
        key={resetKey}
        data={rows}
        columns={columns}
        canEdit={!isDisabled}
        editableComponents={editableComponents}
        onDataChange={onGridChange}
        onNewRow={!isDisabled ? onAdd : undefined}
        contained={false}
        withSimpleSorting={false}
        maxHeight={ORDER_GRID_MAX_HEIGHT}
      />
    </div>
  );
}
