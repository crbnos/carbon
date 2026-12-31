// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { CashFlowStatementResult } from "@carbon/database/cash-flow";
import { cn, MoneyText } from "@carbon/react";
import type {
  ReportColumnGranularity,
  ReportPeriodBucket
} from "@carbon/utils/accounting";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { memo, useEffect, useMemo, useRef } from "react";
import {
  LuCalculator,
  LuChevronDown,
  LuChevronRight,
  LuFolder,
  LuFolderOpen
} from "react-icons/lu";
import { useNavigate } from "react-router";
import {
  LevelLine,
  TreeView,
  treeRowFocusClassName,
  useRovingTreeFocus,
  useTree
} from "~/components/TreeView";
import { useCurrencyFormatter, useRealtime, useUrlParams } from "~/hooks";
import type { LedgerPath } from "~/modules/accounting/accounting.utils";
import {
  buildCashFlowTree,
  type CashFlowLabels,
  cashFlowRowTotal,
  type CashFlowTreeRow
} from "./cashFlowReport";
import { reportFrameClassName, useReportColumnStep } from "./ColumnStepper";
import { getPeriodColumnLabel } from "./MultiPeriodStatementTree";
import {
  treegridBodyProps,
  treegridNodeWrapperProps,
  treegridRowProps
} from "./treegrid";

const ACCOUNT_COLUMN_WIDTH = 360;
const PERIOD_COLUMN_WIDTH = 128;

type CashFlowColumn =
  | { key: string; label: string; isPartial?: boolean; isTotal?: false }
  | { key: "__total__"; label: string; isPartial?: false; isTotal: true };

type CashFlowStatementTreeProps = {
  statement: CashFlowStatementResult;
  periods: ReportPeriodBucket[];
  columns: ReportColumnGranularity | "total";
  showTranslated?: boolean;
  parentCurrency?: string | null;
  nativeCurrency?: string | null;
  search: string;
  /** When provided, clicking an account row opens its ledger drill-down. */
  ledgerPath?: LedgerPath;
};

function useCashFlowColumns(
  periods: ReportPeriodBucket[],
  columns: CashFlowStatementTreeProps["columns"]
) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const scrollRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLDivElement>(null);

  const bucketKeys = useMemo(
    () => periods.map((bucket) => bucket.key),
    [periods]
  );

  const displayColumns = useMemo<CashFlowColumn[]>(() => {
    const periodCols: CashFlowColumn[] = periods.map((bucket) => ({
      key: bucket.key,
      label:
        columns === "total"
          ? t`Total`
          : getPeriodColumnLabel(bucket, columns, locale),
      isPartial: bucket.isPartial
    }));
    if (periods.length > 1) {
      periodCols.push({
        key: "__total__",
        label: t`Total`,
        isTotal: true
      });
    }
    return periodCols;
  }, [periods, columns, locale, t]);

  const step = useReportColumnStep({
    count: displayColumns.length,
    label: (index) => displayColumns[index]?.label ?? null,
    detail: (index) =>
      displayColumns[index]?.isPartial ? t`To Date` : undefined
  });

  const visibleColumns = step.isPhone
    ? displayColumns.slice(step.index, step.index + 1)
    : displayColumns;

  // Mirror horizontal scroll from the tree onto the header so columns align.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const sync = () => {
      if (headerRef.current) {
        headerRef.current.scrollLeft = element.scrollLeft;
      }
    };
    element.addEventListener("scroll", sync, { passive: true });
    return () => element.removeEventListener("scroll", sync);
  }, []);

  const rowWidth = step.isPhone
    ? undefined
    : ACCOUNT_COLUMN_WIDTH + displayColumns.length * PERIOD_COLUMN_WIDTH + 16;

  return { bucketKeys, headerRef, rowWidth, scrollRef, step, visibleColumns };
}

function CashFlowColumnHeaders({ columns }: { columns: CashFlowColumn[] }) {
  const { t } = useLingui();
  return (
    <>
      <div
        role="columnheader"
        className="sticky left-0 z-[2] flex h-full shrink-0 items-center bg-card px-4"
        style={{ width: ACCOUNT_COLUMN_WIDTH }}
      >
        <Trans>Account</Trans>
      </div>
      {columns.map((column) => (
        <div
          key={column.key}
          role="columnheader"
          className={cn(
            "flex shrink-0 flex-col items-end justify-center px-2 text-right",
            column.isTotal && "border-l border-border font-semibold"
          )}
          style={{ width: PERIOD_COLUMN_WIDTH }}
        >
          <span className="whitespace-nowrap">{column.label}</span>
          {column.isPartial && (
            <span className="text-xs font-normal text-muted-foreground">
              {t`To Date`}
            </span>
          )}
        </div>
      ))}
    </>
  );
}

function CashFlowStatementTreeInner({
  statement,
  periods,
  columns,
  showTranslated = false,
  nativeCurrency,
  parentCurrency,
  search,
  ledgerPath
}: CashFlowStatementTreeProps) {
  const { t } = useLingui();
  const money = useCurrencyFormatter({
    currency: (showTranslated ? parentCurrency : nativeCurrency) ?? undefined
  });
  useRealtime("journal");
  const navigate = useNavigate();
  const [params] = useUrlParams();
  const parentRef = useRef<HTMLDivElement>(null);
  const { bucketKeys, headerRef, rowWidth, scrollRef, step, visibleColumns } =
    useCashFlowColumns(periods, columns);

  const labels = useMemo<CashFlowLabels>(
    () => ({
      operatingActivities: t`Operating Activities`,
      netIncome: t`Net Income`,
      nonCashAdjustments: t`Adjustments for Non-Cash Items`,
      workingCapital: t`Changes in Operating Assets and Liabilities`,
      netCashFromOperating: t`Net Cash from Operating Activities`,
      investingActivities: t`Investing Activities`,
      netCashFromInvesting: t`Net Cash from Investing Activities`,
      financingActivities: t`Financing Activities`,
      netCashFromFinancing: t`Net Cash from Financing Activities`,
      fxEffectOnCash: t`Effect of Exchange Rate Changes on Cash`,
      cashSummary: t`Cash Summary`,
      netChangeInCash: t`Net Increase (Decrease) in Cash`,
      beginningCash: t`Cash at Beginning of Period`,
      endingCash: t`Cash at End of Period`
    }),
    [t]
  );

  const tree = useMemo(
    () => buildCashFlowTree(statement, labels, search),
    [statement, labels, search]
  );

  const {
    nodes,
    selected,
    getTreeProps,
    selectNode,
    toggleExpandNode,
    virtualizer
  } = useTree<CashFlowTreeRow, undefined>({
    tree,
    parentRef,
    estimatedRowHeight: step.estimatedRowHeight,
    isEager: true
  });

  const rovingFocus = useRovingTreeFocus({
    selected,
    selectNode,
    getTreeProps,
    parentRef,
    virtualizer
  });

  const openLedger = (accountId: string) => {
    if (!ledgerPath) return;
    const qs = params.toString();
    navigate(qs ? `${ledgerPath(accountId)}?${qs}` : ledgerPath(accountId));
  };

  return (
    <div
      role="treegrid"
      aria-label={t`Statement of cash flows`}
      aria-colcount={visibleColumns.length + 1}
      className={cn("flex flex-col", reportFrameClassName)}
    >
      {step.isPhone && step.stepper}
      <div
        ref={headerRef}
        className={cn("shrink-0 overflow-x-hidden", step.isPhone && "sr-only")}
      >
        <div
          role="row"
          className="flex h-12 items-center border-b border-border bg-card pr-4 text-sm font-medium text-foreground/80"
          style={{ minWidth: rowWidth }}
        >
          <CashFlowColumnHeaders columns={visibleColumns} />
        </div>
      </div>

      <TreeView<CashFlowTreeRow>
        tree={tree}
        nodes={nodes}
        getTreeProps={treegridBodyProps(rovingFocus.getTreeProps)}
        getNodeProps={treegridNodeWrapperProps}
        virtualizer={virtualizer}
        parentRef={parentRef}
        scrollRef={scrollRef}
        parentClassName="flex-1 overflow-x-auto max-md:scroll-fade-x"
        contentMinWidth={rowWidth}
        renderNode={({ node, state }) => {
          const row = node.data;
          const isGroup =
            row.presentation === "section" || row.presentation === "subsection";
          const isSubtotal =
            row.presentation === "subtotal" ||
            row.presentation === "bottomLine";
          const isBottomLine = row.presentation === "bottomLine";
          const isExpanded = state.expanded;
          const isDrillable =
            row.presentation === "account" && !!row.accountId && !!ledgerPath;

          const activateRow = () => {
            selectNode(node.id, false);
            if (isGroup) {
              toggleExpandNode(node.id);
            } else if (isDrillable && row.accountId) {
              openLedger(row.accountId);
            }
          };

          return (
            <div
              role="row"
              {...treegridRowProps({
                level: node.level,
                hasChildren: node.hasChildren,
                expanded: isExpanded
              })}
              aria-selected={state.selected}
              {...rovingFocus.getRowProps(node.id)}
              className={cn(
                "flex h-8 cursor-pointer items-center pr-4 text-sm group/row max-md:h-11",
                treeRowFocusClassName,
                state.selected
                  ? "bg-muted hover:bg-accent"
                  : isBottomLine
                    ? "bg-muted/40 hover:bg-accent"
                    : "bg-transparent hover:bg-accent",
                (isGroup || isSubtotal) && "font-semibold",
                isSubtotal && !isBottomLine && "border-t border-border/60",
                isBottomLine && "border-y border-border"
              )}
              style={{ minWidth: rowWidth }}
              onClick={activateRow}
              onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  activateRow();
                }
              }}
            >
              <div
                role="rowheader"
                className={cn(
                  "sticky left-0 z-[1] flex h-full shrink-0 items-center overflow-hidden",
                  "max-md:static max-md:min-w-0 max-md:flex-1",
                  state.selected
                    ? "bg-muted group-hover/row:bg-accent"
                    : isBottomLine
                      ? "bg-muted/40 group-hover/row:bg-accent"
                      : "bg-card group-hover/row:bg-accent"
                )}
                style={
                  step.isPhone ? undefined : { width: ACCOUNT_COLUMN_WIDTH }
                }
              >
                <div className="flex h-9 items-center">
                  {Array.from({ length: node.level }).map((_, index) => (
                    <LevelLine key={index} isSelected={state.selected} />
                  ))}
                  <div
                    role="presentation"
                    className={cn(
                      "flex h-9 w-5 items-center justify-center",
                      node.hasChildren && "hover:bg-accent"
                    )}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (node.hasChildren) toggleExpandNode(node.id);
                    }}
                  >
                    {node.hasChildren ? (
                      isExpanded ? (
                        <LuChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <LuChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                      )
                    ) : (
                      <div className="h-9 w-5" />
                    )}
                  </div>
                </div>

                <div
                  className={cn(
                    "mr-2 flex h-5 w-5 shrink-0 items-center justify-center",
                    !isGroup && "max-md:hidden"
                  )}
                >
                  {isGroup &&
                    (isExpanded ? (
                      <LuFolderOpen className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <LuFolder className="h-4 w-4 text-muted-foreground" />
                    ))}
                </div>

                <div className="flex flex-1 items-center gap-2 overflow-hidden pr-2">
                  {row.presentation === "account" && row.number && (
                    <span className="shrink-0 text-muted-foreground">
                      {row.number}
                    </span>
                  )}
                  <span className="truncate">{row.name}</span>
                  {row.presentation === "computed" && (
                    <LuCalculator className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                </div>
              </div>

              {visibleColumns.map((column) => {
                // Collapsed sections show their subtotal right on the header row;
                // expanded sections show it on the dedicated bottom subtotal row.
                const hideGroupValue = isGroup && isExpanded;
                const value = hideGroupValue
                  ? null
                  : column.isTotal
                    ? cashFlowRowTotal(row, bucketKeys)
                    : (row.values[column.key] ?? 0);
                return (
                  <span
                    key={column.key}
                    role="gridcell"
                    className={cn(
                      "shrink-0 px-2 text-right tabular-nums",
                      isSubtotal || isBottomLine
                        ? "text-foreground"
                        : "text-muted-foreground",
                      column.isTotal && "border-l border-border",
                      isDrillable &&
                        "underline-offset-2 decoration-border group-hover/row:text-foreground group-hover/row:underline"
                    )}
                    style={{ width: PERIOD_COLUMN_WIDTH }}
                  >
                    {value == null ? (
                      ""
                    ) : (
                      <MoneyText value={value} formatter={money} />
                    )}
                  </span>
                );
              })}
            </div>
          );
        }}
      />

      {showTranslated && parentCurrency && (
        <div className="shrink-0 border-t border-border bg-card px-4 py-1.5 text-xs text-muted-foreground">
          <Trans>Showing in {parentCurrency}</Trans>
        </div>
      )}
    </div>
  );
}

const CashFlowStatementTree = memo(CashFlowStatementTreeInner);
CashFlowStatementTree.displayName = "CashFlowStatementTree";
export default CashFlowStatementTree;
