// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Count,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  Status,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TruncatedTooltipText,
  VStack
} from "@carbon/react";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { useDeferredValue, useMemo, useState } from "react";
import { LuSearch } from "react-icons/lu";
import { Link } from "react-router";
import { DateTime, EmployeeAvatar, Enumerable } from "~/components";
import { useQuantityFormatter } from "~/hooks";
import type {
  PlanningRunActionChange,
  PlanningRunChange,
  PlanningRunDetail
} from "~/modules/production/types";
import { path } from "~/utils/path";
import {
  groupChangesByItem,
  itemNumberOf,
  matchesItemSearch,
  type RunItemGroup
} from "./planning-run-changes";
import { planningRunDurationMs } from "./planning-run-list-export";
import { PlanningRunActions } from "./PlanningRunActions";
import {
  CHANGE_ORDER,
  ChangeCounts,
  ChangeFilter,
  ChangeLine,
  ChangeLines,
  type ChangeType,
  DetailLine,
  type DetailPart,
  DiffDate,
  DiffValue,
  type FieldDiff,
  FieldDiffs,
  ItemLink,
  RunItems
} from "./PlanningRunParts";
import { PlanningRunStatus } from "./PlanningRunStatus";

const NOW_COLOR: Record<
  PlanningRunChange["now"]["status"],
  "gray" | "blue" | "green" | "orange" | "red"
> = {
  Planned: "gray",
  Firm: "blue",
  Converted: "green",
  Removed: "orange",
  Deleted: "red"
};

const NOW_LABEL: Record<PlanningRunChange["now"]["status"], MessageDescriptor> =
  {
    Planned: msg`Planned`,
    Firm: msg`Firm`,
    Converted: msg`Converted`,
    Removed: msg`Removed since`,
    Deleted: msg`Deleted`
  };

type Section = "orders" | "actions";

const ORDER_TYPE_LABEL: Record<
  PlanningRunChange["orderType"],
  MessageDescriptor
> = {
  Make: msg`Make`,
  Buy: msg`Buy`,
  Transfer: msg`Transfer`
};

type PlanningRunDrawerProps = {
  run: PlanningRunDetail;
  changes: PlanningRunChange[];
  actionChanges: PlanningRunActionChange[];
  /** An item to show first, from the MRP Runs list's item filter. */
  initialItemId?: string | null;
  open: boolean;
  onClose: () => void;
};

/**
 * One MRP run: what started it, how it ended, and everything it changed:
 * the planned orders, and the actions of the worklist. Each tab leads with
 * its counts, which are also its filter, then lists the changes by item.
 */
export function PlanningRunDrawer({
  run,
  changes,
  actionChanges,
  initialItemId,
  open,
  onClose
}: PlanningRunDrawerProps) {
  const { t } = useLingui();
  // the tab with something to show: the list's item, else the run's changes
  const [section, setSection] = useState<Section>(() => {
    const orders = initialItemId
      ? changes.filter((change) => change.itemId === initialItemId)
      : changes;
    const actions = initialItemId
      ? actionChanges.filter((change) => change.itemId === initialItemId)
      : actionChanges;
    return orders.length === 0 && actions.length > 0 ? "actions" : "orders";
  });
  const [shown, setShown] = useState<ChangeType | "All">("All");
  const [search, setSearch] = useState(() => {
    const change = initialItemId
      ? [...changes, ...actionChanges].find((c) => c.itemId === initialItemId)
      : undefined;
    return change ? itemNumberOf(change) : "";
  });

  // a run keeps up to 1,000 changes of each: typing stays quick while the
  // list catches up
  const deferredSearch = useDeferredValue(search);
  const matches = (
    change: Parameters<typeof matchesItemSearch>[0] & {
      change: ChangeType;
    }
  ) =>
    (shown === "All" || change.change === shown) &&
    matchesItemSearch(change, deferredSearch);
  const visible = useMemo(
    () => changes.filter(matches),
    // oxlint-disable-next-line react/exhaustive-deps -- `matches` reads these
    [changes, shown, deferredSearch]
  );
  const visibleActions = useMemo(
    () => actionChanges.filter(matches),
    // oxlint-disable-next-line react/exhaustive-deps -- `matches` reads these
    [actionChanges, shown, deferredSearch]
  );
  const routineCount = useMemo(
    () => actionChanges.filter((change) => change.routine).length,
    [actionChanges]
  );
  const formatCount = useNumberFormatter();

  // Most companies plan one location: then it is said once, not on every row.
  const locations = useMemo(
    () => [
      ...new Set(
        [...changes, ...actionChanges].map((change) => change.locationId)
      )
    ],
    [changes, actionChanges]
  );
  const oneLocation =
    locations.length === 1
      ? ((changes[0] ?? actionChanges[0])?.location?.name ?? null)
      : null;

  // the run's own counts: exact, where the kept changes stop at 1,000
  const orderCounts: Record<ChangeType, number> = {
    Created: run.plannedOrdersCreated,
    Updated: run.plannedOrdersUpdated,
    Deleted: run.plannedOrdersDeleted
  };
  const actionCounts: Record<ChangeType, number> = {
    Created: run.planningActionsCreated,
    Updated: run.planningActionsUpdated,
    Deleted: run.planningActionsDeleted
  };
  const total = (counts: Record<ChangeType, number>) =>
    counts.Created + counts.Updated + counts.Deleted;
  const counts = section === "orders" ? orderCounts : actionCounts;
  const kept = section === "orders" ? changes.length : actionChanges.length;
  const counted = total(counts);
  // a new search or filter starts at the top of the list
  const listKey = `${shown}|${deferredSearch}`;

  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent size="full">
        <DrawerHeader className="px-6 flex-shrink-0">
          <HStack spacing={2} className="items-center flex-wrap pr-10">
            <DrawerTitle>
              <Trans>
                MRP run, <DateTime value={run.startedAt} variant="absolute" />
              </Trans>
            </DrawerTitle>
            <PlanningRunStatus status={run.status} />
          </HStack>
        </DrawerHeader>
        <DrawerBody
          // phones: the run's facts stand clear of the title
          className="w-full flex-1 min-h-0 overflow-y-auto max-md:pt-4"
        >
          <VStack spacing={8} className="w-full">
            <RunSummary run={run} />

            <VStack spacing={3} className="w-full">
              <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                <Tabs
                  // phones: the tab row and its rule span the drawer, as the
                  // item rows under it do
                  className="max-md:-mx-4 max-md:w-[calc(100%+2rem)]"
                  value={section}
                  onValueChange={(value) => {
                    setSection(value as Section);
                    setShown("All");
                  }}
                >
                  <TabsList>
                    <TabsTrigger value="orders" className="gap-1.5">
                      <Trans>Planned orders</Trans>
                      <Count count={total(orderCounts)} />
                    </TabsTrigger>
                    <TabsTrigger value="actions" className="gap-1.5">
                      <Trans>Actions</Trans>
                      <Count count={total(actionCounts)} />
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                {oneLocation && (
                  <TruncatedTooltipText
                    tooltip={oneLocation}
                    className="min-w-0 flex-1 truncate text-sm text-muted-foreground"
                  >
                    <Trans>at {oneLocation}</Trans>
                  </TruncatedTooltipText>
                )}
              </div>

              {kept > 0 ? (
                <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
                  <InputGroup
                    size="sm"
                    className="w-full sm:order-last sm:ml-auto sm:w-64"
                  >
                    <InputLeftElement>
                      <LuSearch className="h-4 w-4 text-muted-foreground" />
                    </InputLeftElement>
                    <Input
                      aria-label={t`Search items`}
                      placeholder={t`Search items...`}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </InputGroup>
                  <ChangeFilter
                    counts={counts}
                    value={shown}
                    onChange={setShown}
                    note={
                      section === "actions" && routineCount > 0 ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              tabIndex={0}
                              className="underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <Plural
                                value={routineCount}
                                one="# of them routine"
                                other="# of them routine"
                              />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-72">
                            <Trans>
                              Updates that only moved an action's week, horizon,
                              order-by date or owner. Each item folds them into
                              one line.
                            </Trans>
                          </TooltipContent>
                        </Tooltip>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <ChangeCounts counts={counts} zeros />
              )}

              {counted > kept && kept > 0 && (
                <p className="text-sm text-muted-foreground">
                  {section === "orders" ? (
                    <Trans>
                      Showing the first {formatCount.format(kept)} of{" "}
                      {formatCount.format(counted)} planned-order changes. The
                      counts are complete.
                    </Trans>
                  ) : (
                    <Trans>
                      Showing the first {formatCount.format(kept)} of{" "}
                      {formatCount.format(counted)} action changes, routine
                      updates last. The counts are complete.
                    </Trans>
                  )}
                </p>
              )}

              {kept === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {/* a Failed or Skipped run can still have saved planned
                      orders in an earlier attempt: say what this tab lacks */}
                  {run.status === "Failed" ? (
                    section === "orders" ? (
                      <Trans>
                        The run failed before it saved any planned orders.
                      </Trans>
                    ) : (
                      <Trans>
                        The run failed before it wrote the worklist, so it
                        changed no actions.
                      </Trans>
                    )
                  ) : run.status === "Skipped" ? (
                    section === "orders" ? (
                      <Trans>
                        A newer run saved first, so this one saved no planned
                        orders.
                      </Trans>
                    ) : (
                      <Trans>
                        A newer run saved first, so this one changed no actions.
                      </Trans>
                    )
                  ) : counted > 0 ? (
                    <Trans>
                      This run ran before Carbon kept each change, so only its
                      counts are shown.
                    </Trans>
                  ) : section === "orders" ? (
                    <Trans>This run changed no planned orders.</Trans>
                  ) : (
                    <Trans>This run changed no actions.</Trans>
                  )}
                </p>
              ) : section === "actions" ? (
                visibleActions.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    <Trans>No changed actions found.</Trans>
                  </p>
                ) : (
                  <PlanningRunActions
                    key={listKey}
                    changes={visibleActions}
                    showLocation={!oneLocation}
                  />
                )
              ) : visible.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <Trans>No changed planned orders found.</Trans>
                </p>
              ) : (
                <PlanningRunOrders
                  key={listKey}
                  changes={visible}
                  showLocation={!oneLocation}
                />
              )}
            </VStack>
          </VStack>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

/**
 * The run's own record: what started it, who, how long, how much it planned.
 * Its change counts are the tabs' filters, so they are not repeated here.
 */
function RunSummary({ run }: { run: PlanningRunDetail }) {
  const { t } = useLingui();
  const count = useNumberFormatter();
  const facts: { label: string; value: ReactNode }[] = [
    { label: t`Trigger`, value: <Enumerable value={run.trigger} /> },
    {
      label: t`Started by`,
      value: <EmployeeAvatar employeeId={run.createdBy} />
    },
    {
      label: t`Duration`,
      value: formatDurationMilliseconds(planningRunDurationMs(run))
    },
    { label: t`Items planned`, value: count.format(run.itemCount) },
    // null: the run did not write the worklist, so the open count is not its own
    {
      label: t`Open actions`,
      value:
        run.openActionCount === null ? "—" : count.format(run.openActionCount)
    }
  ];

  return (
    <VStack spacing={3} className="w-full">
      <dl className="grid w-full grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
        {facts.map((fact) => (
          <div key={fact.label} className="flex min-w-0 flex-col gap-1">
            <dt className="text-muted-foreground">{fact.label}</dt>
            <dd className="[overflow-wrap:anywhere]">{fact.value}</dd>
          </div>
        ))}
      </dl>
      {run.triggerReason && (
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Reason</Trans>
          </span>
          <TruncatedTooltipText
            tooltip={run.triggerReason}
            className="line-clamp-2 [overflow-wrap:anywhere]"
          >
            {run.triggerReason}
          </TruncatedTooltipText>
        </div>
      )}
      {run.errorMessage && (
        <Alert variant="destructive">
          <AlertTitle>
            <Trans>Why the run failed</Trans>
          </AlertTitle>
          <AlertDescription className="[overflow-wrap:anywhere]">
            {run.errorMessage}
          </AlertDescription>
        </Alert>
      )}
    </VStack>
  );
}

/**
 * The planned orders one run changed: one row per item and order type (its
 * counts, what it moved the planned quantity by, its first due date) that
 * opens to its orders, each said in words with what an update changed.
 */
function PlanningRunOrders({
  changes,
  showLocation
}: {
  changes: PlanningRunChange[];
  showLocation: boolean;
}) {
  const { t } = useLingui();
  const formatQuantity = useQuantityFormatter();
  const groups = useMemo(() => groupChangesByItem(changes), [changes]);
  const net = (group: RunItemGroup<PlanningRunChange>) =>
    `${group.netQuantity > 0 ? "+" : ""}${formatQuantity(group.netQuantity)}`;

  return (
    <RunItems
      groups={groups}
      item={(group, phone) => (
        <ItemLink
          className={phone ? "max-w-full" : undefined}
          change={group.changes[0]!}
        />
      )}
      location={
        showLocation ? (group) => group.changes[0]!.location?.name : undefined
      }
      columns={[
        {
          // an item both made and bought is two rows: this tells them apart
          key: "type",
          header: <Trans>Type</Trans>,
          cell: (group) => t(ORDER_TYPE_LABEL[group.orderType])
        },
        {
          key: "changes",
          header: <Trans>Changes</Trans>,
          cell: (group) => (
            <ChangeCounts counts={group.counts} variant="compact" />
          )
        },
        {
          key: "net",
          header: <Trans>Quantity change</Trans>,
          className: "whitespace-nowrap tabular-nums",
          cell: net
        },
        {
          key: "due",
          header: <Trans>Earliest due</Trans>,
          className: "whitespace-nowrap tabular-nums",
          cell: (group) => (
            <DateTime value={group.firstDueDate} variant="date" fallback="—" />
          )
        }
      ]}
      phoneCounts={(group) => (
        <ChangeCounts counts={group.counts} variant="compact" />
      )}
      phoneContext={(group) => (
        <>
          <span>{t(ORDER_TYPE_LABEL[group.orderType])}</span>
          <span className="whitespace-nowrap tabular-nums">
            {t`Net ${net(group)}`}
          </span>
        </>
      )}
      changes={(group, className) => (
        <ChangeLines className={className}>
          {group.changes
            .toSorted(
              (a, b) =>
                CHANGE_ORDER[a.change] - CHANGE_ORDER[b.change] ||
                a.dueDate.localeCompare(b.dueDate)
            )
            .map((change) => (
              <OrderChange key={change.id} change={change} />
            ))}
        </ChangeLines>
      )}
    />
  );
}

/** One planned order the run changed, in words, with what an update moved. */
function OrderChange({ change }: { change: PlanningRunChange }) {
  const { t } = useLingui();
  const formatQuantity = useQuantityFormatter();

  const amount = (
    <span className="tabular-nums">{formatQuantity(change.quantity)}</span>
  );
  const due = <DateTime value={change.dueDate} variant="date" />;
  const supplier = change.supplier?.name;
  const sentence =
    change.orderType === "Make" ? (
      <Trans>
        Make {amount} by {due}
      </Trans>
    ) : change.orderType === "Buy" ? (
      supplier ? (
        <Trans>
          Buy {amount} from {supplier} by {due}
        </Trans>
      ) : (
        <Trans>
          Buy {amount} by {due}
        </Trans>
      )
    ) : (
      <Trans>
        Transfer {amount} by {due}
      </Trans>
    );

  const quantity = (value: number | null) =>
    value === null ? null : formatQuantity(value);
  const fields: FieldDiff[] = [];
  if (change.change === "Updated") {
    const text = (
      key: string,
      label: string,
      from: string | null,
      to: string | null
    ) =>
      fields.push({
        key,
        label,
        from: <DiffValue value={from} variant="old" />,
        to: <DiffValue value={to} variant="new" />
      });
    const date = (
      key: string,
      label: string,
      from: string | null,
      to: string | null
    ) =>
      fields.push({
        key,
        label,
        from: <DiffDate value={from} variant="old" />,
        to: <DiffDate value={to} variant="new" />
      });
    if (change.previousQuantity !== change.quantity) {
      text(
        "quantity",
        t`Quantity`,
        quantity(change.previousQuantity),
        quantity(change.quantity)
      );
    }
    if (change.previousDueDate !== change.dueDate) {
      date("due", t`Due`, change.previousDueDate, change.dueDate);
    }
    if (change.previousReleaseDate !== change.releaseDate) {
      date(
        "release",
        t`Release`,
        change.previousReleaseDate,
        change.releaseDate
      );
    }
    // an update sets every previous* column, so a null previous supplier on
    // one is "had none"
    if (change.previousSupplierId !== change.supplierId) {
      text(
        "supplier",
        t`Supplier`,
        change.previousSupplier?.name ?? null,
        supplier ?? null
      );
    }
    if (change.previousScrapQuantity !== change.scrapQuantity) {
      text(
        "scrap",
        t`Scrap`,
        quantity(change.previousScrapQuantity),
        quantity(change.scrapQuantity)
      );
    }
  }
  const changed = new Set(fields.map((field) => field.key));

  const project = change.planningSegmentId
    ? change.project
      ? [change.project.identifier, change.project.name]
          .filter(Boolean)
          .join(" ")
      : change.planningSegmentId
    : null;
  // a changed release date or scrap is in the diff: not said twice
  const details: DetailPart[] = [
    {
      key: "release",
      label: <Trans>Release</Trans>,
      value:
        change.releaseDate && !changed.has("release") ? (
          <DateTime value={change.releaseDate} variant="date" />
        ) : null
    },
    {
      key: "scrap",
      value:
        change.scrapQuantity > 0 && !changed.has("scrap") ? (
          <span className="tabular-nums">
            {t`${formatQuantity(change.scrapQuantity)} scrap`}
          </span>
        ) : null
    },
    { key: "project", text: project }
  ];

  return (
    <ChangeLine
      change={change.change}
      muted={change.change === "Deleted"}
      sentence={sentence}
      fields={
        fields.length > 0 ? (
          <FieldDiffs fields={fields} />
        ) : change.change === "Updated" ? (
          // the run rewrote what the drawer does not show: the order's level
          // in the bill of materials or how its quantity was worked out
          <NoVisibleChange />
        ) : undefined
      }
      detail={<DetailLine parts={details} />}
      status={
        // a deleted order's mark already says what became of it
        change.change === "Deleted" ? undefined : <OrderNow now={change.now} />
      }
    />
  );
}

/** What became of the order since the run: its status, and its job or PO. */
function OrderNow({ now }: { now: PlanningRunChange["now"] }) {
  const { t } = useLingui();
  return (
    <HStack spacing={2} className="whitespace-nowrap">
      <Status color={NOW_COLOR[now.status]}>{t(NOW_LABEL[now.status])}</Status>
      {now.job && (
        <Link to={path.to.job(now.job.id)} className="text-sm hover:underline">
          {now.job.readableId}
        </Link>
      )}
      {now.purchaseOrder && (
        <Link
          to={path.to.purchaseOrder(now.purchaseOrder.id)}
          className="text-sm hover:underline"
        >
          {now.purchaseOrder.readableId}
        </Link>
      )}
    </HStack>
  );
}

/**
 * An update that rewrote only what the drawer does not show: the order's
 * level in the bill of materials or how its quantity was worked out.
 */
function NoVisibleChange() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="w-fit whitespace-nowrap text-xs text-muted-foreground underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Trans>No visible change</Trans>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">
        <Trans>
          Quantity, dates and supplier are the same; MRP rewrote how it worked
          the order out.
        </Trans>
      </TooltipContent>
    </Tooltip>
  );
}
