// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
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
import { useLocale } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { Fragment, useMemo, useState } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuSearch,
  LuSquareArrowOutUpRight
} from "react-icons/lu";
import { Link } from "react-router";
import { EmployeeAvatar, Enumerable } from "~/components";
import { useQuantityFormatter } from "~/hooks";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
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
type ItemType = Database["public"]["Enums"]["itemType"];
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

  const visible = useMemo(
    () =>
      changes.filter(
        (change) =>
          (shown === "All" || change.change === shown) &&
          matchesItemSearch(change, search)
      ),
    [changes, shown, search]
  );
  const groups = useMemo(() => groupChangesByItem(visible), [visible]);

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
              <h3 className="text-sm font-medium">
                <Trans>Planned orders changed</Trans>
              </h3>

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
                      <Trans>All ({changes.length})</Trans>
                    </ToggleGroupItem>
                    {CHANGE_TYPES.map((type) => (
                      <ToggleGroupItem
                        key={type}
                        value={type}
                        disabled={countByType[type] === 0}
                      >
                        {t(CHANGE_LABEL[type])} ({countByType[type]})
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
              )}

              {changedCount > changes.length && changes.length > 0 && (
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    Showing the first {changes.length} of {changedCount}{" "}
                    planned-order changes. The counts above are complete.
                  </Trans>
                </p>
              )}

              {changes.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {changedCount > 0 ? (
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
                  groups={groups}
                  // one item found: open it, so its orders show at once
                  expandAll={groups.length === 1}
                />
              ) : (
                <OrdersTable changes={visible} />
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
  const facts: { label: string; value: ReactNode }[] = [
    { label: t`Trigger`, value: <Enumerable value={run.trigger} /> },
    { label: t`Reason`, value: run.triggerReason ?? "—" },
    {
      label: t`Started by`,
      value: <EmployeeAvatar employeeId={run.createdBy} />
    },
    {
      label: t`Duration`,
      value: formatDurationMilliseconds(planningRunDurationMs(run))
    },
    { label: t`Items`, value: run.itemCount },
    {
      label: t`Planned orders`,
      value: t`${run.plannedOrdersCreated} created, ${run.plannedOrdersUpdated} updated, ${run.plannedOrdersDeleted} deleted`
    },
    {
      label: t`Actions`,
      value: t`${run.planningActionsCreated} created, ${run.planningActionsUpdated} updated, ${run.planningActionsDeleted} deleted`
    },
    // null: the run did not write the worklist, so the open count is not its own
    { label: t`Open actions`, value: run.openActionCount ?? "—" }
  ];

  return (
    <VStack spacing={3} className="w-full">
      <dl className="grid w-full grid-cols-1 gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {facts.map((fact) => (
          <div key={fact.label} className="flex flex-col gap-1">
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
 * order's location; the icon opens the item's record.
 */
function ItemLink({ change }: { change: PlanningRunChange }) {
  const { t } = useLingui();
  const record = itemRecordLink(change.item?.type ?? null, change.itemId);
  const planning = planningLinkOf(change);
  return (
    <HStack spacing={1} className="items-start">
      <VStack spacing={0} className="w-auto min-w-0">
        {planning ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                to={planning}
                className="font-medium whitespace-nowrap hover:underline"
              >
                {itemNumberOf(change)}
              </Link>
            </TooltipTrigger>
            <TooltipContent>{t`Open in Material Planning`}</TooltipContent>
          </Tooltip>
        ) : (
          <span className="font-medium whitespace-nowrap">
            {itemNumberOf(change)}
          </span>
        )}
        {change.item?.name && (
          <span className="text-xs text-muted-foreground">
            {change.item.name}
          </span>
        )}
      </VStack>
      {record && (
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              asChild
              aria-label={t`Open item`}
              variant="ghost"
              size="sm"
              icon={<LuSquareArrowOutUpRight />}
            >
              <Link to={record} />
            </IconButton>
          </TooltipTrigger>
          <TooltipContent>{t`Open item`}</TooltipContent>
        </Tooltip>
      )}
    </HStack>
  );
}

/** The item's record by its type; null for a type with no record page here. */
function itemRecordLink(type: ItemType | null, itemId: string) {
  switch (type) {
    case "Part":
    case "Material":
    case "Tool":
    case "Consumable":
    case "Service":
      return getLinkToItemDetails(type, itemId);
    default:
      return null;
  }
}

function ItemsTable({
  groups,
  expandAll
}: {
  groups: RunItemGroup<PlanningRunChange>[];
  expandAll: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const formatQuantity = useQuantityFormatter();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="w-full overflow-x-auto">
      <Table className="min-w-[860px] [&_td]:px-4 [&_th]:px-4 [&_th]:whitespace-nowrap">
        <Thead>
          <Tr>
            <Th className="w-px" />
            <Th>
              <Trans>Item</Trans>
            </Th>
            <Th>
              <Trans>Location</Trans>
            </Th>
            <Th>
              <Trans>Type</Trans>
            </Th>
            <Th>
              <Trans>Changes</Trans>
            </Th>
            <Th className="text-right">
              <Trans>Net quantity</Trans>
            </Th>
            <Th>
              <Trans>First due</Trans>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {groups.map((group) => {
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
                  <Td>{first.location?.name ?? "—"}</Td>
                  <Td>
                    <Enumerable value={group.orderType} />
                  </Td>
                  <Td>
                    <HStack spacing={1} className="flex-wrap">
                      {CHANGE_TYPES.filter(
                        (type) => group.counts[type] > 0
                      ).map((type) => (
                        <Status key={type} color={CHANGE_COLOR[type]}>
                          {group.counts[type]} {t(CHANGE_LABEL[type])}
                        </Status>
                      ))}
                    </HStack>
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
                    <Td colSpan={7} className="bg-muted/30 !p-0">
                      <div className="py-2 pl-12 pr-4">
                        <OrdersTable changes={group.changes} nested />
                      </div>
                    </Td>
                  </Tr>
                )}
              </Fragment>
            );
          })}
        </Tbody>
      </Table>
    </div>
  );
}

/**
 * One row per planned order. Nested under an item, it leaves out the item,
 * location and type its group already shows.
 */
function OrdersTable({
  changes,
  nested = false
}: {
  changes: PlanningRunChange[];
  nested?: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const formatQuantity = useQuantityFormatter();
  const date = (value: string | null) =>
    value ? formatDate(value, undefined, locale) : null;
  // only a company that plans projects on their own sees the column
  const showProject = changes.some((change) => change.planningSegmentId);
  const rows = nested
    ? changes
    : changes.toSorted(
        (a, b) =>
          itemNumberOf(a).localeCompare(itemNumberOf(b)) ||
          a.dueDate.localeCompare(b.dueDate)
      );

  return (
    <div className="w-full overflow-x-auto">
      <Table
        className={
          nested
            ? "min-w-[760px] [&_td]:px-3 [&_th]:px-3 [&_th]:whitespace-nowrap"
            : "min-w-[1080px] [&_td]:px-4 [&_th]:px-4 [&_th]:whitespace-nowrap"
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
                <Th>
                  <Trans>Location</Trans>
                </Th>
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
              <Trans>Release date</Trans>
            </Th>
            <Th>
              <Trans>Supplier</Trans>
            </Th>
            <Th>
              <Trans>Now</Trans>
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
                    <span className="text-xs text-muted-foreground">
                      <Trans>No change to quantity, dates or supplier</Trans>
                    </span>
                  )}
                </VStack>
              </Td>
              {!nested && (
                <>
                  <Td>
                    <ItemLink change={change} />
                  </Td>
                  <Td>{change.location?.name ?? "—"}</Td>
                </>
              )}
              {showProject && (
                <Td>
                  {change.planningSegmentId
                    ? change.project
                      ? [change.project.identifier, change.project.name]
                          .filter(Boolean)
                          .join(" ")
                      : change.planningSegmentId
                    : t`Common`}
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
                            : t`+${formatQuantity(change.previousScrapQuantity)} scrap`
                        }
                        current={t`+${formatQuantity(change.scrapQuantity)} scrap`}
                      />
                    </span>
                  )}
                </VStack>
              </Td>
              <Td className="whitespace-nowrap">
                <Before
                  previous={date(change.previousDueDate)}
                  current={date(change.dueDate)}
                />
              </Td>
              <Td className="whitespace-nowrap">
                <Before
                  previous={date(change.previousReleaseDate)}
                  current={date(change.releaseDate)}
                />
              </Td>
              <Td>
                <Before
                  previous={change.previousSupplier?.name ?? null}
                  current={change.supplier?.name ?? "—"}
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
    </div>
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

/** A value an update changed, as "before → after"; else the value alone. */
function Before({
  previous,
  current,
  changed
}: {
  previous: string | null;
  current: string | null;
  changed?: boolean;
}) {
  const isChanged = changed ?? (previous !== null && previous !== current);
  if (!isChanged) return <>{current ?? "—"}</>;
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted-foreground line-through">
        {previous ?? "—"}
      </span>{" "}
      → {current ?? "—"}
    </span>
  );
}
