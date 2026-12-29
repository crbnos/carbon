// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useMemo, useState } from "react";
import {
  LuChevronDown,
  LuPackageMinus,
  LuReceipt,
  LuTimer
} from "react-icons/lu";
import { useNavigate } from "react-router";
import Money from "~/components/Money";
import {
  useDateFormatter,
  useQuantityFormatter,
  useBaseCurrency
} from "~/hooks";
import type {
  ProjectCostType,
  TimesheetEntryStatus as TimesheetEntryStatusType
} from "~/modules/projects/projects.models";
import type {
  ElementLedgerRow,
  ElementOpenTimeRow
} from "~/modules/projects/projects.service";
import { useItems, usePeople } from "~/stores";
import { path } from "~/utils/path";
import {
  type ActualSort,
  type CostTypeFilter,
  type FoldedLedgerEntry,
  foldJobRows,
  ledgerLineType,
  matchesSearch,
  sortActualCards
} from "./cost-cards";
import {
  CostCard,
  CostToolbar,
  FigureSeparator,
  NoMatchingCosts,
  useCostTypeLabels
} from "./CostCards";
import { OpenTimeAction } from "./OpenTimeAction";
import type { PlanLineType } from "./plan-rows";
import { TimesheetEntryStatus } from "./TimesheetEntryStatus";

type JobEntry = Extract<FoldedLedgerEntry<ElementLedgerRow>, { kind: "job" }>;

type ActualCard = {
  key: string;
  type: PlanLineType;
  date: string;
  amount: number;
  searchText: (string | null | undefined)[];
  ledger?: ElementLedgerRow;
  job?: JobEntry;
  openTime?: ElementOpenTimeRow;
};

/**
 * The Charge cost item of a charge menu. With `disabledReason` it shows
 * disabled, with the reason as its tooltip.
 */
export function ChargeCostMenuItem({
  onClick,
  isDisabled,
  disabledReason
}: {
  onClick?: () => void;
  isDisabled?: boolean;
  disabledReason?: string | null;
}) {
  const item = (
    <DropdownMenuItem
      disabled={isDisabled || Boolean(disabledReason)}
      onClick={onClick}
    >
      <DropdownMenuIcon icon={<LuReceipt />} />
      <Trans>Charge cost</Trans>
    </DropdownMenuItem>
  );
  if (!disabledReason) return item;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled item fires no pointer events: the span does. */}
        <span tabIndex={0} className="block">
          {item}
        </span>
      </TooltipTrigger>
      <TooltipContent side="left" className="max-w-72">
        {disabledReason}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * What has been charged to an element and every element below it, as
 * cards: the project ledger rows, then the timesheet entries that are not
 * Posted yet (Posted time is in the ledger), each with its next step. A
 * job's rows are one card with their sum: the job holds the detail. The
 * Charge menu issues material, logs time or charges a cost to the element.
 */
export function ElementTimeAndMaterials({
  ledger,
  openTime,
  elementReadableId,
  laborCategories,
  onIssue,
  onLogTime,
  onCharge,
  chargeDisabledReason
}: {
  ledger: ElementLedgerRow[];
  openTime: ElementOpenTimeRow[];
  /** The element's own id: a row of an element below it names its element. */
  elementReadableId: string;
  laborCategories: { id: string; name: string }[];
  onIssue?: () => void;
  onLogTime?: () => void;
  onCharge?: () => void;
  /** Why Charge cost is off: the item shows disabled, with it as its tooltip. */
  chargeDisabledReason?: string | null;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const baseCurrency = useBaseCurrency();
  const formatQuantity = useQuantityFormatter();
  const { formatDate } = useDateFormatter();
  const typeLabels = useCostTypeLabels();
  const [items] = useItems();
  const [people] = usePeople();
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<CostTypeFilter>("all");
  const [sort, setSort] = useState<ActualSort>("newest");

  const costTypeLabels: Record<ProjectCostType, string> = {
    Material: t`Material`,
    Labor: t`Labor`,
    Machine: t`Machine`,
    Overhead: t`Overhead`,
    "Outside Processing": t`Outside Processing`,
    "Purchased Service": t`Purchased Service`,
    "Other Direct": t`Other Direct`,
    "Material Variance": t`Material Variance`,
    "Payback Variance": t`Payback Variance`,
    Burden: t`Burden`
  };
  const costTypeLabel = (costType: string) =>
    costTypeLabels[costType as ProjectCostType] ?? costType;

  const itemsById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items]
  );
  const peopleById = useMemo(
    () => new Map(people.map((person) => [person.id, person.name])),
    [people]
  );
  const categoriesById = useMemo(
    () => new Map(laborCategories.map((c) => [c.id, c.name])),
    [laborCategories]
  );

  const ledgerCards = useMemo<ActualCard[]>(
    () =>
      foldJobRows(ledger).map((entry) => {
        if (entry.kind === "job") {
          const jobItemId = entry.rows[0]?.jobItemId;
          const item = jobItemId ? itemsById.get(jobItemId) : undefined;
          return {
            key: entry.key,
            // A job builds a part: its plan line is a Material line.
            type: "material",
            date: entry.date,
            amount: entry.amount,
            searchText: [
              entry.jobReadableId,
              item?.readableIdWithRevision,
              item?.name,
              ...entry.rows.map((row) => row.readableId)
            ],
            job: entry
          };
        }
        const row = entry.row;
        const item = row.itemId ? itemsById.get(row.itemId) : undefined;
        return {
          key: row.id,
          type: ledgerLineType(row.costType),
          date: row.postingDate,
          amount: row.amount,
          searchText: [
            item?.readableIdWithRevision,
            item?.name,
            row.laborCategoryId
              ? categoriesById.get(row.laborCategoryId)
              : null,
            row.employeeId ? peopleById.get(row.employeeId) : null,
            row.documentType,
            row.costType,
            row.description,
            row.readableId
          ],
          ledger: row
        };
      }),
    [ledger, itemsById, categoriesById, peopleById]
  );
  const openTimeCards = useMemo<ActualCard[]>(
    () =>
      openTime.map((row) => ({
        key: row.id,
        type: "labor",
        date: row.entryDate,
        amount: 0,
        searchText: [
          categoriesById.get(row.laborCategoryId),
          peopleById.get(row.employeeId),
          row.status,
          row.readableId
        ],
        openTime: row
      })),
    [openTime, categoriesById, peopleById]
  );

  const visible = (cards: ActualCard[]) =>
    sortActualCards(
      cards.filter(
        (card) =>
          (typeFilter === "all" || card.type === typeFilter) &&
          matchesSearch([...card.searchText, typeLabels[card.type]], search)
      ),
      sort
    );
  const visibleLedger = visible(ledgerCards);
  const visibleOpenTime = visible(openTimeCards);

  const sorts = useMemo<{ value: ActualSort; label: string }[]>(
    () => [
      { value: "newest", label: t`Newest` },
      { value: "oldest", label: t`Oldest` },
      { value: "amount", label: t`Amount` }
    ],
    [t]
  );

  const hasActions = Boolean(
    onIssue || onLogTime || onCharge || chargeDisabledReason
  );
  const chargeMenu = hasActions ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" rightIcon={<LuChevronDown />}>
          <Trans>Charge</Trans>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {onIssue && (
          <DropdownMenuItem onClick={onIssue}>
            <DropdownMenuIcon icon={<LuPackageMinus />} />
            <Trans>Issue material</Trans>
          </DropdownMenuItem>
        )}
        {onLogTime && (
          <DropdownMenuItem onClick={onLogTime}>
            <DropdownMenuIcon icon={<LuTimer />} />
            <Trans>Log time</Trans>
          </DropdownMenuItem>
        )}
        {(onCharge || chargeDisabledReason) && (
          <ChargeCostMenuItem
            onClick={onCharge}
            disabledReason={chargeDisabledReason}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  const withSeparators = (parts: ReactNode[]) =>
    parts
      .filter(Boolean)
      .flatMap((part, index) =>
        index === 0 ? [part] : [<FigureSeparator key={`sep-${index}`} />, part]
      );

  // A row of an element below this one names that element.
  const elementBadge = (readableId: string | null) =>
    readableId && readableId !== elementReadableId ? (
      <span className="font-mono">{readableId}</span>
    ) : null;

  const ledgerCard = (card: ActualCard, row: ElementLedgerRow) => {
    const item = row.itemId ? itemsById.get(row.itemId) : undefined;
    const employee = row.employeeId ? peopleById.get(row.employeeId) : null;
    const title =
      card.type === "material" && item
        ? item.readableIdWithRevision
        : card.type === "labor" && row.laborCategoryId
          ? (categoriesById.get(row.laborCategoryId) ?? costTypeLabel("Labor"))
          : (row.description ?? row.documentType);
    const subtitle =
      card.type === "material" && item
        ? item.name
        : card.type === "labor"
          ? employee
          : costTypeLabel(row.costType);
    return (
      <CostCard
        key={card.key}
        type={card.type}
        title={title}
        subtitle={subtitle}
        badges={elementBadge(row.readableId)}
        figures={withSeparators([
          <span key="date">{formatDate(row.postingDate)}</span>,
          title !== row.documentType && (
            <span key="document">{row.documentType}</span>
          ),
          row.quantity !== null &&
            (card.type === "labor" || row.unitOfMeasureCode) && (
              <span key="quantity">
                {card.type === "labor"
                  ? t`${formatQuantity(row.quantity)} h`
                  : `${formatQuantity(row.quantity)} ${row.unitOfMeasureCode ?? ""}`}
              </span>
            ),
          row.costType === "Material Variance" && (
            <span key="costType">{costTypeLabel(row.costType)}</span>
          )
        ])}
        actions={
          <span className="px-1 text-sm font-medium tabular-nums">
            <Money value={row.amount} currency={baseCurrency} />
          </span>
        }
      />
    );
  };

  const jobCard = (card: ActualCard, job: JobEntry) => {
    const jobItemId = job.rows[0]?.jobItemId;
    const item = jobItemId ? itemsById.get(jobItemId) : undefined;
    const elementIds = [
      ...new Set(
        job.rows
          .map((row) => row.readableId)
          .filter((id): id is string => !!id && id !== elementReadableId)
      )
    ];
    return (
      <CostCard
        key={card.key}
        type="material"
        title={job.jobReadableId ?? t`Job`}
        subtitle={item?.readableIdWithRevision}
        badges={
          elementIds.length > 0 ? (
            <span className="font-mono">{elementIds.join(", ")}</span>
          ) : null
        }
        figures={withSeparators([
          <span key="date">{formatDate(job.date)}</span>,
          <span key="charges">
            <Plural value={job.rows.length} one="# charge" other="# charges" />
          </span>
        ])}
        actions={
          <span className="px-1 text-sm font-medium tabular-nums">
            <Money value={job.amount} currency={baseCurrency} />
          </span>
        }
        onOpen={() => navigate(path.to.job(job.jobId))}
      />
    );
  };

  const openTimeCard = (card: ActualCard, row: ElementOpenTimeRow) => (
    <CostCard
      key={card.key}
      type="labor"
      title={categoriesById.get(row.laborCategoryId) ?? costTypeLabel("Labor")}
      subtitle={peopleById.get(row.employeeId)}
      badges={
        <>
          {elementBadge(row.readableId)}
          <TimesheetEntryStatus
            status={row.status as TimesheetEntryStatusType}
          />
        </>
      }
      figures={withSeparators([
        <span key="date">{formatDate(row.entryDate)}</span>,
        <span key="hours">{t`${formatQuantity(row.hours)} h`}</span>
      ])}
      actions={<OpenTimeAction entry={row} />}
    />
  );

  if (ledger.length === 0 && openTime.length === 0) {
    return (
      <div className="flex w-full flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          <Trans>
            Nothing has been charged yet. Log time, issue material, or charge a
            job or purchase order to this element.
          </Trans>
        </p>
        {chargeMenu}
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-3">
      <CostToolbar
        search={search}
        onSearchChange={setSearch}
        type={typeFilter}
        onTypeChange={setTypeFilter}
        sort={sort}
        sorts={sorts}
        onSortChange={setSort}
        action={chargeMenu}
      />

      {visibleLedger.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {visibleLedger.map((card) =>
            card.job
              ? jobCard(card, card.job)
              : card.ledger
                ? ledgerCard(card, card.ledger)
                : null
          )}
        </div>
      )}

      {visibleOpenTime.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            <Trans>Time not posted yet</Trans>
          </span>
          {visibleOpenTime.map((card) =>
            card.openTime ? openTimeCard(card, card.openTime) : null
          )}
        </div>
      )}

      {visibleLedger.length === 0 && visibleOpenTime.length === 0 && (
        <NoMatchingCosts>
          <Trans>No charges match the filters.</Trans>
        </NoMatchingCosts>
      )}
    </div>
  );
}
