// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  Button,
  cn,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  Status,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  VStack
} from "@carbon/react";
import { formatDate, formatDateTime } from "@carbon/utils/date";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { Fragment, useDeferredValue, useMemo, useState } from "react";
import { LuChevronDown, LuChevronRight, LuSearch } from "react-icons/lu";
import { Link } from "react-router";
import { EmployeeAvatar, Enumerable } from "~/components";
import { Pill } from "~/components/Diff";
import { useQuantityFormatter } from "~/hooks";
import type {
  PlanningRunChange,
  PlanningRunDetail
} from "~/modules/production/types";
import { path } from "~/utils/path";
import {
  groupChangesByItem,
  itemNumberOf,
  matchesItemSearch,
  planningLinkOf,
  type RunItemGroup
} from "./planning-run-changes";
import { planningRunDurationMs } from "./planning-run-list-export";
import { PlanningRunStatus } from "./PlanningRunStatus";

type ChangeType = Database["public"]["Enums"]["planningRunChangeType"];
type View = "items" | "orders";

const CHANGE_COLOR: Record<ChangeType, "green" | "blue" | "red"> = {
  Created: "green",
  Updated: "blue",
  Deleted: "red"
};

const CHANGE_LABEL: Record<ChangeType, MessageDescriptor> = {
  Created: msg`Created`,
  Updated: msg`Updated`,
  Deleted: msg`Deleted`
};

/** A count's word: "3 created". */
const CHANGE_COUNT_LABEL: Record<ChangeType, MessageDescriptor> = {
  Created: msg`created`,
  Updated: msg`updated`,
  Deleted: msg`deleted`
};

const CHANGE_TYPES: ChangeType[] = ["Created", "Updated", "Deleted"];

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

type PlanningRunDrawerProps = {
  run: PlanningRunDetail;
  changes: PlanningRunChange[];
  /** An item to show first, from the MRP Runs list's item filter. */
  initialItemId?: string | null;
  open: boolean;
  onClose: () => void;
};

/** One MRP run: what started it, how it ended, and the planned orders it changed. */
export function PlanningRunDrawer({
  run,
  changes,
  initialItemId,
  open,
  onClose
}: PlanningRunDrawerProps) {
  const { t } = useLingui();
  const [view, setView] = useState<View>("items");
  const [shown, setShown] = useState<ChangeType | "All">("All");
  const [search, setSearch] = useState(() => {
    const change = initialItemId
      ? changes.find((c) => c.itemId === initialItemId)
      : undefined;
    return change ? itemNumberOf(change) : "";
  });

  const countByType = useMemo(() => {
    const counts: Record<ChangeType, number> = {
      Created: 0,
      Updated: 0,
      Deleted: 0
    };
    for (const change of changes) counts[change.change] += 1;
    return counts;
  }, [changes]);

  // a run keeps up to 1,000 changes: typing stays quick while the table
  // catches up
  const deferredSearch = useDeferredValue(search);
  const visible = useMemo(
    () =>
      changes.filter(
        (change) =>
          (shown === "All" || change.change === shown) &&
          matchesItemSearch(change, deferredSearch)
      ),
    [changes, shown, deferredSearch]
  );
  const groups = useMemo(() => groupChangesByItem(visible), [visible]);
  const formatCount = useNumberFormatter();

  // Most companies plan one location: then it is said once, not on every row.
  const locations = useMemo(
    () => [...new Set(changes.map((change) => change.locationId))],
    [changes]
  );
  const oneLocation =
    locations.length === 1 ? (changes[0]?.location?.name ?? null) : null;

  const changedCount =
    run.plannedOrdersCreated +
    run.plannedOrdersUpdated +
    run.plannedOrdersDeleted;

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
              <Trans>MRP run, {formatDateTime(run.startedAt)}</Trans>
            </DrawerTitle>
            <PlanningRunStatus status={run.status} />
          </HStack>
        </DrawerHeader>
        <DrawerBody className="w-full flex-1 min-h-0 overflow-y-auto">
          <VStack spacing={8} className="w-full">
            <RunSummary run={run} />

            <VStack spacing={3} className="w-full">
              <div className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2">
                <h3 className="text-sm font-medium">
                  <Trans>Planned orders changed</Trans>
                </h3>
                {oneLocation && (
                  <span
                    className="min-w-0 truncate text-sm text-muted-foreground"
                    title={oneLocation}
                  >
                    <Trans>at {oneLocation}</Trans>
                  </span>
                )}
              </div>

              {changes.length > 0 && (
                <div className="flex w-full flex-wrap items-center gap-3">
                  <InputGroup size="sm" className="w-64">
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
                  <ToggleGroup
                    type="single"
                    size="sm"
                    aria-label={t`View`}
                    value={view}
                    onValueChange={(value) => {
                      if (value) setView(value as View);
                    }}
                  >
                    <ToggleGroupItem value="items">
                      <Trans>By item</Trans>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="orders">
                      <Trans>By order</Trans>
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <ToggleGroup
                    type="single"
                    size="sm"
                    aria-label={t`Change`}
                    className="ml-auto"
                    value={shown}
                    onValueChange={(value) => {
                      if (value) setShown(value as ChangeType | "All");
                    }}
                  >
                    <ToggleGroupItem value="All">
                      <Trans>All ({formatCount.format(changes.length)})</Trans>
                    </ToggleGroupItem>
                    {CHANGE_TYPES.map((type) => (
                      <ToggleGroupItem
                        key={type}
                        value={type}
                        disabled={countByType[type] === 0}
                      >
                        {t(CHANGE_LABEL[type])} (
                        {formatCount.format(countByType[type])})
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
              )}

              {changedCount > changes.length && changes.length > 0 && (
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    Showing the first {formatCount.format(changes.length)} of{" "}
                    {formatCount.format(changedCount)} planned-order changes.
                    The counts above are complete.
                  </Trans>
                </p>
              )}

              {changes.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {run.status === "Failed" ? (
                    <Trans>
                      The run failed, so it saved no planned orders.
                    </Trans>
                  ) : run.status === "Skipped" ? (
                    <Trans>
                      A newer run saved first, so this one saved no planned
                      orders.
                    </Trans>
                  ) : changedCount > 0 ? (
                    <Trans>
                      No planned-order changes were kept for this run.
                    </Trans>
                  ) : (
                    <Trans>This run changed no planned orders.</Trans>
                  )}
                </p>
              ) : visible.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <Trans>No changed planned orders match.</Trans>
                </p>
              ) : view === "items" ? (
                <ItemsTable
                  // a new search or filter starts at the top of the list
                  key={`${shown}|${deferredSearch}`}
                  groups={groups}
                  showLocation={!oneLocation}
                  // one item found: open it, so its orders show at once
                  expandAll={groups.length === 1}
                />
              ) : (
                <OrdersTable
                  key={`${shown}|${deferredSearch}`}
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

function RunSummary({ run }: { run: PlanningRunDetail }) {
  const { t } = useLingui();
  const count = useNumberFormatter();
  const n = (value: number) => count.format(value);
  const facts: { label: string; value: ReactNode; wide?: boolean }[] = [
    { label: t`Trigger`, value: <Enumerable value={run.trigger} /> },
    {
      label: t`Reason`,
      value: run.triggerReason ? (
        <span className="line-clamp-3" title={run.triggerReason}>
          {run.triggerReason}
        </span>
      ) : (
        "—"
      ),
      wide: true
    },
    {
      label: t`Started by`,
      value: <EmployeeAvatar employeeId={run.createdBy} />
    },
    {
      label: t`Duration`,
      value: formatDurationMilliseconds(planningRunDurationMs(run))
    },
    { label: t`Items`, value: n(run.itemCount) },
    {
      label: t`Planned orders`,
      value: (
        <ChangeCounts
          counts={{
            Created: run.plannedOrdersCreated,
            Updated: run.plannedOrdersUpdated,
            Deleted: run.plannedOrdersDeleted
          }}
          zeros
        />
      ),
      wide: true
    },
    {
      label: t`Actions`,
      value: (
        <ChangeCounts
          counts={{
            Created: run.planningActionsCreated,
            Updated: run.planningActionsUpdated,
            Deleted: run.planningActionsDeleted
          }}
          zeros
        />
      ),
      wide: true
    },
    // null: the run did not write the worklist, so the open count is not its own
    {
      label: t`Open actions`,
      value: run.openActionCount === null ? "—" : n(run.openActionCount)
    }
  ];

  return (
    <VStack spacing={3} className="w-full">
      <dl className="grid w-full grid-cols-2 gap-x-8 gap-y-3 text-sm lg:grid-cols-4">
        {facts.map((fact) => (
          <div
            key={fact.label}
            className={cn(
              "flex min-w-0 flex-col gap-1",
              fact.wide && "col-span-2 lg:col-span-1"
            )}
          >
            <dt className="text-muted-foreground">{fact.label}</dt>
            <dd className="[overflow-wrap:anywhere]">{fact.value}</dd>
          </div>
        ))}
      </dl>
      {run.errorMessage && (
        <p className="w-full rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive [overflow-wrap:anywhere]">
          {run.errorMessage}
        </p>
      )}
    </VStack>
  );
}

/**
 * The item's number opens its order drawer in Material Planning at the
 * order's location.
 */
function ItemLink({ change }: { change: PlanningRunChange }) {
  const { t } = useLingui();
  const planning = planningLinkOf(change);
  return (
    // a long number or name, even one with no spaces, wraps inside the cell
    // rather than widening the table past the drawer
    <VStack spacing={0} className="w-auto min-w-40 max-w-72">
      {planning ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              to={planning}
              className="max-w-full truncate font-medium hover:underline"
            >
              {itemNumberOf(change)}
            </Link>
          </TooltipTrigger>
          <TooltipContent>{t`Open in Material Planning`}</TooltipContent>
        </Tooltip>
      ) : (
        <span
          className="max-w-full truncate font-medium"
          title={itemNumberOf(change)}
        >
          {itemNumberOf(change)}
        </span>
      )}
      {change.item?.name && (
        <span
          className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]"
          title={change.item.name}
        >
          {change.item.name}
        </span>
      )}
    </VStack>
  );
}

function ItemsTable({
  groups,
  showLocation,
  expandAll
}: {
  groups: RunItemGroup<PlanningRunChange>[];
  showLocation: boolean;
  expandAll: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const formatQuantity = useQuantityFormatter();
  const [limit, setLimit] = useState(PAGE);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const columns = showLocation ? 7 : 6;
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <VStack spacing={2} className="w-full">
      <Table className="min-w-[760px] [&_td]:px-4 [&_th]:px-4 [&_th]:whitespace-nowrap">
        <Thead>
          <Tr>
            <Th className="w-px" />
            <Th>
              <Trans>Item</Trans>
            </Th>
            {showLocation && (
              <Th>
                <Trans>Location</Trans>
              </Th>
            )}
            <Th>
              <Trans>Type</Trans>
            </Th>
            <Th>
              <Trans>Changes</Trans>
            </Th>
            <Th className="text-right">
              <Trans>Quantity change</Trans>
            </Th>
            <Th>
              <Trans>Earliest due</Trans>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {groups.slice(0, limit).map((group) => {
            const first = group.changes[0]!;
            const isOpen = expandAll || expanded.has(group.key);
            return (
              <Fragment key={group.key}>
                <Tr>
                  <Td className="w-px">
                    <IconButton
                      aria-label={isOpen ? t`Hide orders` : t`Show orders`}
                      aria-expanded={isOpen}
                      variant="ghost"
                      size="sm"
                      icon={isOpen ? <LuChevronDown /> : <LuChevronRight />}
                      onClick={() => toggle(group.key)}
                      isDisabled={expandAll}
                    />
                  </Td>
                  <Td>
                    <ItemLink change={first} />
                  </Td>
                  {showLocation && (
                    <Td>
                      <LocationName name={first.location?.name} />
                    </Td>
                  )}
                  <Td>
                    <Enumerable value={group.orderType} />
                  </Td>
                  <Td>
                    <ChangeCounts counts={group.counts} />
                  </Td>
                  <Td className="text-right tabular-nums whitespace-nowrap">
                    {group.netQuantity > 0 ? "+" : ""}
                    {formatQuantity(group.netQuantity)}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {group.firstDueDate
                      ? formatDate(group.firstDueDate, undefined, locale)
                      : "—"}
                  </Td>
                </Tr>
                {isOpen && (
                  <Tr>
                    <Td colSpan={columns} className="bg-muted/30 !p-0">
                      <div className="py-2 pl-12 pr-4">
                        <OrdersTable
                          changes={group.changes}
                          showLocation={false}
                          nested
                        />
                      </div>
                    </Td>
                  </Tr>
                )}
              </Fragment>
            );
          })}
        </Tbody>
      </Table>
      <ShowMore
        shown={Math.min(limit, groups.length)}
        total={groups.length}
        onMore={() => setLimit((current) => current + PAGE)}
      />
    </VStack>
  );
}

/**
 * One row per planned order. Nested under an item, it leaves out the item,
 * location and type its group already shows.
 */
function OrdersTable({
  changes,
  showLocation,
  nested = false
}: {
  changes: PlanningRunChange[];
  showLocation: boolean;
  nested?: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const formatQuantity = useQuantityFormatter();
  const [limit, setLimit] = useState(PAGE);
  const date = (value: string | null) =>
    value ? formatDate(value, undefined, locale) : null;
  // only a company that plans projects on their own sees the column
  const showProject = changes.some((change) => change.planningSegmentId);
  const sorted = useMemo(
    () =>
      nested
        ? changes
        : changes.toSorted(
            (a, b) =>
              itemNumberOf(a).localeCompare(itemNumberOf(b)) ||
              a.dueDate.localeCompare(b.dueDate)
          ),
    [changes, nested]
  );
  const rows = nested ? sorted : sorted.slice(0, limit);

  return (
    <VStack spacing={2} className="w-full">
      <Table
        className={
          nested
            ? "min-w-[760px] [&_td]:px-3 [&_th]:px-3 [&_th]:whitespace-nowrap"
            : "min-w-[960px] [&_td]:px-4 [&_th]:px-4 [&_th]:whitespace-nowrap"
        }
      >
        <Thead>
          <Tr>
            <Th>
              <Trans>Change</Trans>
            </Th>
            {!nested && (
              <>
                <Th>
                  <Trans>Item</Trans>
                </Th>
                {showLocation && (
                  <Th>
                    <Trans>Location</Trans>
                  </Th>
                )}
              </>
            )}
            {showProject && (
              <Th>
                <Trans>Project</Trans>
              </Th>
            )}
            {!nested && (
              <Th>
                <Trans>Type</Trans>
              </Th>
            )}
            <Th className="text-right">
              <Trans>Quantity</Trans>
            </Th>
            <Th>
              <Trans>Due date</Trans>
            </Th>
            <Th>
              <Trans>Supplier</Trans>
            </Th>
            <Th>
              <Trans>Status now</Trans>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {rows.map((change) => (
            <Tr key={change.id}>
              <Td>
                <VStack spacing={1}>
                  <Status color={CHANGE_COLOR[change.change]}>
                    {t(CHANGE_LABEL[change.change])}
                  </Status>
                  {change.change === "Updated" && !showsAChange(change) && (
                    // the run rewrote what the drawer does not show: the
                    // order's level in the bill of materials or how its
                    // quantity was worked out
                    <span
                      className="whitespace-nowrap text-xs text-muted-foreground"
                      title={t`Quantity, dates and supplier are the same; MRP rewrote how it worked the order out.`}
                    >
                      <Trans>No visible change</Trans>
                    </span>
                  )}
                </VStack>
              </Td>
              {!nested && (
                <>
                  <Td>
                    <ItemLink change={change} />
                  </Td>
                  {showLocation && (
                    <Td>
                      <LocationName name={change.location?.name} />
                    </Td>
                  )}
                </>
              )}
              {showProject && (
                <Td>
                  <ClampedText
                    text={
                      change.planningSegmentId
                        ? change.project
                          ? [change.project.identifier, change.project.name]
                              .filter(Boolean)
                              .join(" ")
                          : change.planningSegmentId
                        : t`Common`
                    }
                  />
                </Td>
              )}
              {!nested && (
                <Td>
                  <Enumerable value={change.orderType} />
                </Td>
              )}
              <Td className="text-right tabular-nums">
                <VStack spacing={0} className="items-end">
                  <Before
                    previous={
                      change.previousQuantity === null
                        ? null
                        : formatQuantity(change.previousQuantity)
                    }
                    current={formatQuantity(change.quantity)}
                  />
                  {(change.scrapQuantity > 0 ||
                    (change.previousScrapQuantity ?? 0) > 0) && (
                    <span className="text-xs text-muted-foreground">
                      <Before
                        previous={
                          change.previousScrapQuantity === null
                            ? null
                            : t`${formatQuantity(change.previousScrapQuantity)} scrap`
                        }
                        current={t`${formatQuantity(change.scrapQuantity)} scrap`}
                      />
                    </span>
                  )}
                </VStack>
              </Td>
              <Td className="whitespace-nowrap">
                {/* the release date follows the due date by the lead time,
                    so it is read under it rather than in a column of its own */}
                <VStack spacing={0}>
                  <Before
                    previous={date(change.previousDueDate)}
                    current={date(change.dueDate)}
                  />
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    {t`Release`}
                    <Before
                      previous={date(change.previousReleaseDate)}
                      current={date(change.releaseDate)}
                    />
                  </span>
                </VStack>
              </Td>
              <Td>
                <Before
                  previous={change.previousSupplier?.name ?? null}
                  current={change.supplier?.name ?? null}
                  // an update sets every previous* column, so a null
                  // previous supplier on one is "had none"
                  changed={
                    change.change === "Updated" &&
                    change.previousSupplierId !== change.supplierId
                  }
                />
              </Td>
              <Td>
                <OrderNow now={change.now} />
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
      {!nested && (
        <ShowMore
          shown={rows.length}
          total={sorted.length}
          onMore={() => setLimit((current) => current + PAGE)}
        />
      )}
    </VStack>
  );
}

/** Rows drawn at first, and added by each Show more: a run keeps up to 1,000. */
const PAGE = 100;

function ShowMore({
  shown,
  total,
  onMore
}: {
  shown: number;
  total: number;
  onMore: () => void;
}) {
  const count = useNumberFormatter();
  if (shown >= total) return null;
  return (
    <HStack spacing={3} className="w-full justify-center py-2">
      <span className="text-sm text-muted-foreground">
        <Trans>
          Showing {count.format(shown)} of {count.format(total)}
        </Trans>
      </span>
      <Button variant="secondary" size="sm" onClick={onMore}>
        <Trans>Show more</Trans>
      </Button>
    </HStack>
  );
}

/**
 * A run's counts on one line, colored as the change badges: "2 created · 1
 * deleted". `zeros` keeps the types at 0, for the run's own totals.
 */
function ChangeCounts({
  counts,
  zeros = false
}: {
  counts: Record<ChangeType, number>;
  zeros?: boolean;
}) {
  const { t } = useLingui();
  const count = useNumberFormatter();
  const shown = CHANGE_TYPES.filter((type) => zeros || counts[type] > 0);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 whitespace-nowrap">
      {shown.map((type, i) => (
        <Fragment key={type}>
          {i > 0 && <span className="text-muted-foreground">·</span>}
          <span
            className={cn(
              "tabular-nums",
              counts[type] === 0
                ? "text-muted-foreground"
                : COUNT_COLOR[CHANGE_COLOR[type]]
            )}
          >
            {count.format(counts[type])} {t(CHANGE_COUNT_LABEL[type])}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

const COUNT_COLOR: Record<"green" | "blue" | "red", string> = {
  green: "text-green-500",
  blue: "text-blue-500",
  red: "text-red-500"
};

/** A name that may be long: two lines at most, the whole of it on hover. */
function ClampedText({ text }: { text: string }) {
  return (
    <span
      className="line-clamp-2 min-w-24 max-w-56 [overflow-wrap:anywhere]"
      title={text}
    >
      {text}
    </span>
  );
}

function LocationName({ name }: { name: string | null | undefined }) {
  return name ? <ClampedText text={name} /> : <>—</>;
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

/** Whether an update changed a value the drawer shows. */
function showsAChange(change: PlanningRunChange) {
  return (
    change.previousQuantity !== change.quantity ||
    change.previousScrapQuantity !== change.scrapQuantity ||
    change.previousDueDate !== change.dueDate ||
    change.previousReleaseDate !== change.releaseDate ||
    change.previousSupplierId !== change.supplierId
  );
}

/**
 * A value an update changed, as the audit log shows one: the old value red,
 * the new green; else the value alone.
 */
function Before({
  previous,
  current,
  changed
}: {
  previous: string | null;
  current: string | null;
  changed?: boolean;
}) {
  const { t } = useLingui();
  const isChanged = changed ?? (previous !== null && previous !== current);
  if (!isChanged) {
    return current === null ? <>—</> : <ClampedText text={current} />;
  }
  // a supplier set where there was none, or taken away: the empty side
  // reads "none" rather than a colored dash
  const side = (value: string | null, variant: "old" | "new") =>
    value === null ? (
      <span className="text-xs text-muted-foreground">{t`none`}</span>
    ) : (
      <Pill variant={variant} title={value}>
        {value}
      </Pill>
    );
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {side(previous, "old")}
      <span className="text-muted-foreground">→</span>
      {side(current, "new")}
    </span>
  );
}
