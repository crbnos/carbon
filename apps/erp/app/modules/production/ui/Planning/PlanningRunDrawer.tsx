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
  Status,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  ToggleGroup,
  ToggleGroupItem,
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
import { useMemo, useState } from "react";
import { EmployeeAvatar, Enumerable } from "~/components";
import { useQuantityFormatter } from "~/hooks";
import type {
  PlanningRunChange,
  PlanningRunDetail
} from "~/modules/production/types";
import { planningRunDurationMs } from "./planning-run-list-export";
import { PlanningRunStatus } from "./PlanningRunStatus";

type ChangeType = Database["public"]["Enums"]["planningRunChangeType"];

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

type PlanningRunDrawerProps = {
  run: PlanningRunDetail;
  changes: PlanningRunChange[];
  open: boolean;
  onClose: () => void;
};

/** One MRP run: what started it, how it ended, and the planned orders it changed. */
export function PlanningRunDrawer({
  run,
  changes,
  open,
  onClose
}: PlanningRunDrawerProps) {
  const { t } = useLingui();
  const [shown, setShown] = useState<ChangeType | "All">("All");

  const countByType = useMemo(() => {
    const counts: Record<ChangeType, number> = {
      Created: 0,
      Updated: 0,
      Deleted: 0
    };
    for (const change of changes) counts[change.change] += 1;
    return counts;
  }, [changes]);

  const visible = useMemo(() => {
    const filtered =
      shown === "All"
        ? changes
        : changes.filter((change) => change.change === shown);
    // the read orders by item id, which a planner never sees
    return filtered.toSorted(
      (a, b) =>
        itemNumber(a).localeCompare(itemNumber(b)) ||
        a.dueDate.localeCompare(b.dueDate)
    );
  }, [changes, shown]);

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
              <HStack className="w-full justify-between flex-wrap">
                <h3 className="text-sm font-medium">
                  <Trans>Planned orders changed</Trans>
                </h3>
                {changes.length > 0 && (
                  <ToggleGroup
                    type="single"
                    size="sm"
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
                )}
              </HStack>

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
              ) : (
                <ChangesTable changes={visible} />
              )}
            </VStack>
          </VStack>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function itemNumber(change: PlanningRunChange) {
  return change.item?.readableIdWithRevision ?? change.itemId;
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

function ChangesTable({ changes }: { changes: PlanningRunChange[] }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const formatQuantity = useQuantityFormatter();
  const date = (value: string | null) =>
    value ? formatDate(value, undefined, locale) : null;
  // only a company that plans projects on their own sees the column
  const showProject = changes.some((change) => change.planningSegmentId);

  return (
    <div className="w-full overflow-x-auto">
      <Table className="min-w-[960px] [&_td]:px-4 [&_th]:px-4 [&_th]:whitespace-nowrap">
        <Thead>
          <Tr>
            <Th>
              <Trans>Change</Trans>
            </Th>
            <Th>
              <Trans>Item</Trans>
            </Th>
            <Th>
              <Trans>Location</Trans>
            </Th>
            {showProject && (
              <Th>
                <Trans>Project</Trans>
              </Th>
            )}
            <Th>
              <Trans>Type</Trans>
            </Th>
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
          </Tr>
        </Thead>
        <Tbody>
          {changes.map((change) => (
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
              <Td>
                <VStack spacing={0} className="min-w-0">
                  <span className="font-medium whitespace-nowrap">
                    {itemNumber(change)}
                  </span>
                  {change.item?.name && (
                    <span className="text-xs text-muted-foreground">
                      {change.item.name}
                    </span>
                  )}
                </VStack>
              </Td>
              <Td>{change.location?.name ?? "—"}</Td>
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
              <Td>
                <Enumerable value={change.orderType} />
              </Td>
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
                  // an update sets every previous* column, so a null previous
                  // supplier on one is "had none", not "not recorded"
                  changed={
                    change.change === "Updated" &&
                    change.previousSupplierId !== change.supplierId
                  }
                />
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </div>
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
