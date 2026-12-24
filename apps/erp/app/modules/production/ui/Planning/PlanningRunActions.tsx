// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  HStack,
  Status,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuHistory } from "react-icons/lu";
import { Link } from "react-router";
import { DateTime, EmployeeAvatar } from "~/components";
import { useQuantityFormatter } from "~/hooks";
import type { PlanningRunActionChange } from "~/modules/production/types";
import { path } from "~/utils/path";
import { actionOrderType, itemNumberOf } from "./planning-run-changes";
import {
  PLANNING_ACTION_TYPE_ORDER,
  PlanningActionTypeBadge,
  type PlanningActionType,
  PlanningActionWords,
  usePlanningActionTypeLabels
} from "./PlanningActionLines";
import {
  CHANGE_ORDER,
  ChangeCounts,
  ChangeLine,
  ChangeLines,
  type ChangeType,
  DetailLine,
  DiffDate,
  DiffValue,
  type FieldDiff,
  FieldDiffs,
  ItemLink,
  RunItems
} from "./PlanningRunParts";

type NowStatus = PlanningRunActionChange["now"]["status"];

const NOW_COLOR: Record<
  NowStatus,
  "gray" | "blue" | "green" | "orange" | "red"
> = {
  Open: "blue",
  Dismissed: "gray",
  Actioned: "green",
  Removed: "orange",
  Deleted: "red"
};

const NOW_LABEL: Record<NowStatus, MessageDescriptor> = {
  Open: msg`Open`,
  Dismissed: msg`Dismissed`,
  Actioned: msg`Actioned`,
  Removed: msg`Removed since`,
  Deleted: msg`Deleted`
};

/** How a person reads each field an update can change, most telling first. */
const FIELD_LABEL: [string, MessageDescriptor][] = [
  ["suggestedQuantity", msg`Quantity`],
  ["suggestedDate", msg`Date`],
  ["supplierId", msg`Supplier`],
  ["status", msg`Status`],
  ["isASAP", msg`ASAP`],
  ["requiresManualAction", msg`Needs manual action`],
  ["plannedOrderId", msg`Planned order`],
  ["policyName", msg`Policy`],
  ["reason", msg`Reason`],
  ["triggerValues", msg`Trigger values`],
  ["latestOrderDate", msg`Order by`],
  ["periodId", msg`Week`],
  ["horizonDate", msg`Horizon date`],
  ["assignee", msg`Owner`]
];
const FIELD_ORDER = new Map(FIELD_LABEL.map(([field], i) => [field, i]));
const FIELD_NAME = new Map(FIELD_LABEL);

const DATE_FIELDS = new Set([
  "periodId",
  "horizonDate",
  "latestOrderDate",
  "suggestedDate"
]);

type Group = {
  key: string;
  itemId: string;
  first: PlanningRunActionChange;
  /** Deleted, created, then updated; routine updates apart. */
  changes: PlanningRunActionChange[];
  routine: PlanningRunActionChange[];
  counts: Record<ChangeType, number>;
  types: Map<PlanningActionType, number>;
  earliest: string | null;
};

/** The changes under their item and location, by item number. */
function groupByItem(changes: PlanningRunActionChange[]) {
  const byItem = new Map<string, Group>();
  for (const change of changes) {
    const key = `${change.itemId}|${change.locationId}`;
    let group = byItem.get(key);
    if (!group) {
      group = {
        key,
        itemId: change.itemId,
        first: change,
        changes: [],
        routine: [],
        counts: { Created: 0, Updated: 0, Deleted: 0 },
        types: new Map(),
        earliest: null
      };
      byItem.set(key, group);
    }
    (change.routine ? group.routine : group.changes).push(change);
    group.counts[change.change] += 1;
    group.types.set(change.type, (group.types.get(change.type) ?? 0) + 1);
    if (group.earliest === null || change.suggestedDate < group.earliest) {
      group.earliest = change.suggestedDate;
    }
  }
  const byImportance = (
    a: PlanningRunActionChange,
    b: PlanningRunActionChange
  ) =>
    CHANGE_ORDER[a.change] - CHANGE_ORDER[b.change] ||
    a.suggestedDate.localeCompare(b.suggestedDate);
  return [...byItem.values()]
    .map((group) => ({
      ...group,
      changes: group.changes.toSorted(byImportance),
      routine: group.routine.toSorted(byImportance)
    }))
    .toSorted(
      (a, b) =>
        itemNumberOf(a.first).localeCompare(itemNumberOf(b.first)) ||
        a.key.localeCompare(b.key)
    );
}

/**
 * The actions one run created, updated or deleted: one row per item (the
 * kinds of action, the counts, the first date) that opens to its changes,
 * each said as the worklist says it, with the fields an update changed.
 * Routine updates fold into one line per item. One item found is open.
 */
export function PlanningRunActions({
  changes,
  showLocation
}: {
  changes: PlanningRunActionChange[];
  showLocation: boolean;
}) {
  const groups = useMemo(() => groupByItem(changes), [changes]);
  return (
    <RunItems
      groups={groups}
      item={(group, phone) => (
        <ItemLink
          className={phone ? "max-w-full" : undefined}
          change={{ ...group.first, orderType: actionOrderType(group.first) }}
        />
      )}
      location={
        showLocation ? (group) => group.first.location?.name : undefined
      }
      columns={[
        {
          key: "actions",
          header: <Trans>Actions</Trans>,
          cell: (group) => <ActionTypes group={group} />
        },
        {
          key: "changes",
          header: <Trans>Changes</Trans>,
          cell: (group) => (
            <ChangeCounts counts={group.counts} variant="compact" />
          )
        },
        {
          key: "date",
          header: <Trans>Earliest date</Trans>,
          className: "whitespace-nowrap tabular-nums",
          cell: (group) => (
            <DateTime value={group.earliest} variant="date" fallback="—" />
          )
        }
      ]}
      phoneCounts={(group) => (
        <ChangeCounts counts={group.counts} variant="compact" />
      )}
      phoneContext={(group) => <ActionTypes group={group} />}
      changes={(group, className) => (
        <ItemChanges group={group} className={className} />
      )}
    />
  );
}

/** Kinds of action an item row shows before "+N": the row fits a laptop. */
const SHOWN_TYPES = 4;

/**
 * The kinds of action an item's changes are, as the worklist's icons, most
 * pressing first; past four, "+N" names the rest on hover.
 */
function ActionTypes({ group }: { group: Group }) {
  const labels = usePlanningActionTypeLabels();
  const types = [...group.types].toSorted(
    ([a], [b]) =>
      PLANNING_ACTION_TYPE_ORDER.indexOf(a) -
      PLANNING_ACTION_TYPE_ORDER.indexOf(b)
  );
  const rest = types.slice(SHOWN_TYPES);
  return (
    <HStack spacing={1} className="flex-nowrap">
      {types.slice(0, SHOWN_TYPES).map(([type, count]) => (
        <PlanningActionTypeBadge key={type} type={type} count={count} compact />
      ))}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              tabIndex={0}
              className="whitespace-nowrap rounded-sm px-1 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              +{rest.length}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {rest
              .map(([type, count]) =>
                count > 1 ? `${labels[type]} ·${count}` : labels[type]
              )
              .join(", ")}
          </TooltipContent>
        </Tooltip>
      )}
    </HStack>
  );
}

/**
 * An item's changes, most telling first, then its routine updates folded
 * into one line. An item with only routine updates shows them.
 */
function ItemChanges({
  group,
  className
}: {
  group: Group;
  className?: string;
}) {
  const onlyRoutine = group.changes.length === 0;
  const [showRoutine, setShowRoutine] = useState(onlyRoutine);
  return (
    <ChangeLines className={className}>
      {group.changes.map((change) => (
        <ActionChange key={change.id} change={change} />
      ))}
      {group.routine.length > 0 && !onlyRoutine && (
        <li className="flex min-h-11 items-center gap-2.5 py-1">
          <LuHistory className="size-4 shrink-0 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">
            <Plural
              value={group.routine.length}
              one="# routine update: only dates or the owner moved"
              other="# routine updates: only dates or the owner moved"
            />
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            aria-expanded={showRoutine}
            onClick={() => setShowRoutine((value) => !value)}
          >
            {showRoutine ? <Trans>Hide</Trans> : <Trans>Show</Trans>}
          </Button>
        </li>
      )}
      {showRoutine &&
        group.routine.map((change) => (
          <ActionChange key={change.id} change={change} />
        ))}
    </ChangeLines>
  );
}

/** One action the run changed, said as the worklist says it. */
function ActionChange({ change }: { change: PlanningRunActionChange }) {
  const { t } = useLingui();
  const formatQuantity = useQuantityFormatter();

  const target = change.target.job ? (
    <Link to={path.to.job(change.target.job.id)} className="hover:underline">
      {change.target.job.readableId}
    </Link>
  ) : change.target.purchaseOrder ? (
    <Link
      to={path.to.purchaseOrder(change.target.purchaseOrder.id)}
      className="hover:underline"
    >
      {change.target.purchaseOrder.readableId}
    </Link>
  ) : (
    "—"
  );
  const project = change.project
    ? [change.project.identifier, change.project.name].filter(Boolean).join(" ")
    : null;
  const orderBy = change.latestOrderDate;
  // the reason once: on the detail line, unless the update changed it
  const reasonChanged = change.fields.some(
    (entry) => entry.field === "reason" || entry.field === "policyName"
  );
  const why = reasonChanged
    ? null
    : [change.policyName, change.reason].filter(Boolean).join(": ");

  const fields: FieldDiff[] = change.fields
    .toSorted(
      (a, b) =>
        (FIELD_ORDER.get(a.field) ?? 99) - (FIELD_ORDER.get(b.field) ?? 99)
    )
    .map((entry) => {
      const name = FIELD_NAME.get(entry.field);
      return {
        key: entry.field,
        label: name ? t(name) : entry.field,
        from: (
          <FieldValue field={entry.field} value={entry.from} variant="old" />
        ),
        to: <FieldValue field={entry.field} value={entry.to} variant="new" />
      };
    });

  return (
    <ChangeLine
      change={change.change}
      muted={change.change === "Deleted"}
      sentence={
        <PlanningActionWords
          type={change.type}
          amount={
            <span className="tabular-nums">
              {formatQuantity(change.suggestedQuantity)}
            </span>
          }
          date={<DateTime value={change.suggestedDate} variant="date" />}
          target={target}
          targetKind={
            change.plannedOrderId
              ? "plannedOrder"
              : change.jobId
                ? "job"
                : "purchaseOrder"
          }
          fromProject={null}
        />
      }
      fields={fields.length > 0 ? <FieldDiffs fields={fields} /> : undefined}
      detail={
        // when to order, from whom, for which project, why
        <DetailLine
          parts={[
            {
              key: "orderBy",
              label: <Trans>Order by</Trans>,
              value: orderBy ? (
                <DateTime value={orderBy} variant="date" />
              ) : null
            },
            { key: "supplier", text: change.supplier?.name },
            { key: "project", text: project },
            { key: "why", text: why }
          ]}
        />
      }
      status={
        // a deleted action's mark already says what became of it
        change.change === "Deleted" ? undefined : (
          <Status color={NOW_COLOR[change.now.status]}>
            {t(NOW_LABEL[change.now.status])}
          </Status>
        )
      }
    />
  );
}

function FieldValue({
  field,
  value,
  variant
}: {
  field: string;
  value: unknown;
  variant: "old" | "new";
}) {
  const { t } = useLingui();
  if (field === "assignee" && typeof value === "string" && value) {
    return <EmployeeAvatar employeeId={value} size="xxs" />;
  }
  if (value === null || value === undefined || value === "") {
    return <DiffValue value={null} variant={variant} />;
  }
  if (DATE_FIELDS.has(field) && typeof value === "string") {
    return <DiffDate value={value} variant={variant} />;
  }
  // an id means nothing to a person: say the action now acts on one
  if (field === "plannedOrderId") {
    return <DiffValue value={t`Linked`} variant={variant} />;
  }
  const text =
    typeof value === "boolean"
      ? value
        ? t`Yes`
        : t`No`
      : typeof value === "object"
        ? Object.entries(value as Record<string, unknown>)
            .filter(([, entry]) => entry !== null && entry !== undefined)
            .map(([key, entry]) => `${key}: ${String(entry)}`)
            .join(", ")
        : String(value);
  return <DiffValue value={text} variant={variant} />;
}
