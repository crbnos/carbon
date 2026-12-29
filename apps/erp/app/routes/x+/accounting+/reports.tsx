// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import {
  Badge,
  Heading,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  PrefetchLink,
  Subheading
} from "@carbon/react";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import type { IconType } from "react-icons";
import {
  LuArrowLeftRight,
  LuArrowUpDown,
  LuBanknote,
  LuBookmark,
  LuBookOpen,
  LuBoxes,
  LuBriefcase,
  LuFactory,
  LuFileSpreadsheet,
  LuGauge,
  LuHandCoins,
  LuPin,
  LuReceipt,
  LuRecycle,
  LuScale,
  LuSearch,
  LuTrash2,
  LuTrendingUp,
  LuTruck,
  LuUsers
} from "react-icons/lu";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { data, useFetcher, useLoaderData } from "react-router";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { PinnedCard, PinToggle } from "~/components/ReportPin";
import { useDrawerItem } from "~/hooks";
import { reportPinValidator } from "~/modules/accounting/accounting.models";
import { upsertReportPin } from "~/modules/accounting/accounting.service";
import { reportViewPath } from "~/modules/accounting/ui/Reports/CloseReports/closeReportLinks";
import { useCanReadLedger } from "~/modules/accounting/ui/Reports/useLedgerPath";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const meta: MetaFunction = () => {
  return [{ title: "Carbon | Reports" }];
};

export const handle: Handle = {
  breadcrumb: msg`Reports`,
  to: path.to.reports
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId, userId, api } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const [pins, savedViews] = await Promise.all([
    api.accounting.getReportPins({}),
    api.accounting.getReportViews({ companyId })
  ]);

  return {
    currentUserId: userId,
    pinOverrides: pins.data ?? [],
    savedViews: savedViews.data ?? []
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const validation = await validator(reportPinValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const { reportKey, pinned } = validation.data;

  const result = await upsertReportPin(client, {
    reportKey,
    pinned: pinned === "true",
    userId,
    companyId
  });

  if (result.error) {
    return data(
      {},
      await flash(request, error(result.error, "Failed to update pin"))
    );
  }

  return {};
}

type ReportDefinition = {
  key: string;
  name: string;
  description: string;
  to: string;
  icon: IconType;
  category: string;
  defaultPinned: boolean;
};

type SavedView = Awaited<ReturnType<typeof loader>>["savedViews"][number];

// Saved views reuse the reportPin table (free-text reportKey) via a namespaced
// key, so pinning a view needs no separate schema. Views default to unpinned.
const viewPinKey = (view: SavedView) => `view:${view.id}`;

export default function ReportsIndexRoute() {
  const { currentUserId, pinOverrides, savedViews } =
    useLoaderData<typeof loader>();
  const { t } = useLingui();
  const [search, setSearch] = useState("");
  const viewPendingDelete = useDrawerItem<SavedView>();
  const pinFetcher = useFetcher<typeof action>();
  const canReadLedger = useCanReadLedger();

  // The core financial statements default to pinned; users can pin/unpin from
  // the cards and list rows below (persisted per user + company).
  const reports = useMemo<ReportDefinition[]>(
    () =>
      [
        {
          key: "income-statement",
          name: t`Income Statement`,
          description: t`Revenue and expenses over a period`,
          to: path.to.incomeStatement,
          icon: LuTrendingUp,
          category: t`Financial Statements`,
          defaultPinned: true
        },
        {
          key: "executive-pnl",
          name: t`Executive P&L`,
          description: t`Condensed P&L with margins and key subtotals`,
          to: path.to.executivePnl,
          icon: LuBriefcase,
          category: t`Financial Statements`,
          defaultPinned: false
        },
        {
          key: "balance-sheet",
          name: t`Balance Sheet`,
          description: t`Assets, liabilities and equity as of a date`,
          to: path.to.balanceSheet,
          icon: LuScale,
          category: t`Financial Statements`,
          defaultPinned: true
        },
        {
          key: "cash-flow-statement",
          name: t`Statement of Cash Flows`,
          description: t`Cash inflows and outflows from operating, investing and financing activities`,
          to: path.to.cashFlowStatement,
          icon: LuArrowLeftRight,
          category: t`Financial Statements`,
          defaultPinned: true
        },
        {
          key: "tax-liability",
          name: t`Tax Liability`,
          description: t`Tax collected and recoverable by authority, and the net due`,
          to: path.to.taxLiability,
          icon: LuFileSpreadsheet,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "trial-balance",
          name: t`Trial Balance`,
          description: t`Account balances with debits and credits`,
          to: path.to.trialBalance,
          icon: LuFileSpreadsheet,
          category: t`Close Reports`,
          defaultPinned: true
        },
        {
          key: "general-ledger",
          name: t`General Ledger`,
          description: t`Every posted journal line in a period`,
          to: path.to.generalLedger,
          icon: LuBookOpen,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "sales-detail",
          name: t`Sales Detail`,
          description: t`Every invoice and memo line posted in a period, with GL tie-out`,
          to: path.to.salesDetailReport,
          icon: LuReceipt,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "production",
          name: t`Production`,
          description: t`Opening to closing work in progress by job, with GL tie-out`,
          to: path.to.productionReport,
          icon: LuFactory,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "inventory-valuation",
          name: t`Inventory Valuation`,
          description: t`On-hand value by location or item, with GL tie-out`,
          to: path.to.inventoryValuation,
          icon: LuBoxes,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "revenue-waterfall",
          name: t`Deferred Revenue Waterfall`,
          description: t`When deferred, accrued and lease-interest revenue will be recognized`,
          to: path.to.revenueWaterfall,
          icon: LuFileSpreadsheet,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "lease-net-investment",
          name: t`Net Investment in Leases`,
          description: t`Sales-type lease balances, the next interest and payments due by fiscal year`,
          to: path.to.leaseNetInvestment,
          icon: LuScale,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "lease-liabilities",
          name: t`Lease Liabilities`,
          description: t`Lessee lease balances, maturity analysis and lease cost`,
          to: path.to.leaseLiabilities,
          icon: LuScale,
          category: t`Close Reports`,
          defaultPinned: false
        },
        {
          key: "revenue",
          name: t`Revenue`,
          description: t`Slice revenue by customer, customer type, or any dimension`,
          to: path.to.analyticsReport("revenue"),
          icon: LuUsers,
          category: t`Analytics`,
          defaultPinned: false
        },
        {
          key: "expenses",
          name: t`Expenses`,
          description: t`Slice expenses by location, cost center, or any dimension`,
          to: path.to.analyticsReport("expenses"),
          icon: LuTruck,
          category: t`Analytics`,
          defaultPinned: false
        },
        {
          key: "purchases",
          name: t`Purchases`,
          description: t`Spend by supplier, item, or category — your biggest cost drivers`,
          to: path.to.purchasesReport,
          icon: LuHandCoins,
          category: t`Analytics`,
          defaultPinned: false
        },
        {
          key: "assets",
          name: t`Assets`,
          description: t`Slice asset activity by location, item, or any dimension`,
          to: path.to.analyticsReport("assets"),
          icon: LuBanknote,
          category: t`Analytics`,
          defaultPinned: false
        },
        {
          key: "inventory-change",
          name: t`Inventory`,
          description: t`What drove inventory up or down, by any dimension`,
          to: path.to.analyticsReport("inventory-change"),
          icon: LuArrowUpDown,
          category: t`Analytics`,
          defaultPinned: false
        },
        {
          key: "rental-utilization",
          name: t`Rental Utilization`,
          description: t`Time and dollar utilization of the rental fleet by asset and class`,
          to: path.to.rentalUtilization,
          icon: LuGauge,
          category: t`Analytics`,
          defaultPinned: false
        },
        {
          key: "scrap",
          name: t`Scrap`,
          description: t`Biggest causes of scrap by reason, item, or work center`,
          to: path.to.analyticsReport("scrap"),
          icon: LuRecycle,
          category: t`Analytics`,
          defaultPinned: false
        },
        {
          key: "ar-aging",
          name: t`AR Aging`,
          description: t`Open receivables by customer and age`,
          to: path.to.arAging,
          icon: LuHandCoins,
          category: t`Aging`,
          defaultPinned: false
        },
        {
          key: "ap-aging",
          name: t`AP Aging`,
          description: t`Open payables by supplier and age`,
          to: path.to.apAging,
          icon: LuBanknote,
          category: t`Aging`,
          defaultPinned: false
        }
      ].filter((report) => report.key !== "general-ledger" || canReadLedger),
    [canReadLedger, t]
  );

  // Persisted overrides + optimistic in-flight toggle
  const isPinned = (report: ReportDefinition): boolean => {
    if (
      pinFetcher.formData &&
      pinFetcher.formData.get("reportKey") === report.key
    ) {
      return pinFetcher.formData.get("pinned") === "true";
    }
    const override = pinOverrides.find((p) => p.reportKey === report.key);
    return override?.pinned ?? report.defaultPinned;
  };

  const togglePin = (report: ReportDefinition, pinned: boolean) => {
    pinFetcher.submit(
      { reportKey: report.key, pinned: String(pinned) },
      { method: "post", action: path.to.reports }
    );
  };

  const isViewPinned = (view: SavedView): boolean => {
    const key = viewPinKey(view);
    if (pinFetcher.formData && pinFetcher.formData.get("reportKey") === key) {
      return pinFetcher.formData.get("pinned") === "true";
    }
    return pinOverrides.find((p) => p.reportKey === key)?.pinned ?? false;
  };

  const toggleViewPin = (view: SavedView, pinned: boolean) => {
    pinFetcher.submit(
      { reportKey: viewPinKey(view), pinned: String(pinned) },
      { method: "post", action: path.to.reports }
    );
  };

  const filtered = useMemo(() => {
    const lower = search.trim().toLowerCase();
    if (!lower) return reports;
    return reports.filter(
      (report) =>
        report.name.toLowerCase().includes(lower) ||
        report.description.toLowerCase().includes(lower)
    );
  }, [reports, search]);

  const categories = useMemo(() => {
    const result = new Map<string, ReportDefinition[]>();
    for (const report of filtered) {
      const list = result.get(report.category) ?? [];
      list.push(report);
      result.set(report.category, list);
    }
    return [...result.entries()];
  }, [filtered]);

  const pinnedReports = reports.filter(isPinned);
  const pinnedViews = savedViews.filter(isViewPinned);
  const hasPinned = pinnedReports.length > 0 || pinnedViews.length > 0;

  return (
    <div className="h-[calc(100dvh-var(--header-height))] w-full overflow-y-auto bg-card">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 p-8 max-md:gap-6 max-md:p-4">
        {/* Phones: the app bar already titles the page. */}
        <div className="flex items-center justify-between gap-4 max-md:[&>h1]:hidden">
          <Heading as="h1" size="h1">
            <Trans>Reporting</Trans>
          </Heading>
          <InputGroup size="sm" className="w-64 max-md:w-full">
            <InputLeftElement>
              <LuSearch className="h-4 w-4 text-muted-foreground" />
            </InputLeftElement>
            <Input
              placeholder={t`Search`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </InputGroup>
        </div>

        {hasPinned && (
          <div>
            <SectionHeading>
              <LuPin className="h-3 w-3" />
              <Trans>Pinned</Trans>
            </SectionHeading>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {pinnedReports.map((report) => (
                <PinnedCard
                  key={report.key}
                  to={report.to}
                  icon={report.icon}
                  name={report.name}
                  pinned
                  onToggle={(next) => togglePin(report, next)}
                  pinLabel={t`Pin ${report.name}`}
                  unpinLabel={t`Unpin ${report.name}`}
                />
              ))}
              {pinnedViews.map((view) => (
                <PinnedCard
                  key={view.id}
                  to={reportViewPath(view)}
                  icon={LuBookmark}
                  name={view.name}
                  pinned
                  onToggle={(next) => toggleViewPin(view, next)}
                  pinLabel={t`Pin ${view.name}`}
                  unpinLabel={t`Unpin ${view.name}`}
                />
              ))}
            </div>
          </div>
        )}

        {categories.map(([category, categoryReports]) => {
          // Saved views belong to a report card (by reportKey); show them
          // directly beneath the category that hosts that card.
          const categoryViews = savedViews.filter((view) =>
            categoryReports.some((report) => report.key === view.reportKey)
          );
          return (
            <div key={category} className="flex flex-col gap-8">
              <div>
                <SectionHeading>{category}</SectionHeading>
                <div className="overflow-hidden rounded-lg border border-border">
                  {categoryReports.map((report, index) => (
                    // The name is the link, stretched over the row; the pin is a
                    // sibling so no button sits inside the link.
                    <div
                      key={report.key}
                      className={
                        "relative flex cursor-pointer items-center gap-3 bg-card/70 px-4 py-2.5 transition-colors hover:bg-accent/40" +
                        (index > 0 ? " border-t border-border" : "")
                      }
                    >
                      <report.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <PrefetchLink
                        to={report.to}
                        className="text-sm font-medium max-md:shrink-0 max-md:whitespace-nowrap outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                      >
                        {report.name}
                      </PrefetchLink>
                      <span className="truncate text-sm text-muted-foreground">
                        {report.description}
                      </span>
                      <span className="relative z-10 ml-auto">
                        <PinToggle
                          pinned={isPinned(report)}
                          onToggle={(next) => togglePin(report, next)}
                          unpinLabel={t`Unpin ${report.name}`}
                          pinLabel={t`Pin ${report.name}`}
                        />
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              {categoryViews.length > 0 && (
                <div>
                  <SectionHeading>
                    <LuBookmark className="h-3 w-3" />
                    <Trans>Saved Views</Trans>
                  </SectionHeading>
                  <div className="overflow-hidden rounded-lg border border-border">
                    {categoryViews.map((view, index) => (
                      <div
                        key={view.id}
                        className={
                          "relative flex cursor-pointer items-center gap-3 bg-card/70 px-4 py-2.5 transition-colors hover:bg-accent/40" +
                          (index > 0 ? " border-t border-border" : "")
                        }
                      >
                        <LuBookmark className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <PrefetchLink
                          to={reportViewPath(view)}
                          className="text-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                        >
                          {view.name}
                        </PrefetchLink>
                        <span className="truncate text-sm text-muted-foreground">
                          {
                            categoryReports.find(
                              (report) => report.key === view.reportKey
                            )?.name
                          }
                        </span>
                        <span className="relative z-10 ml-auto flex items-center gap-1">
                          {view.visibility === "Company" && (
                            <Badge variant="secondary">
                              <Trans>Shared</Trans>
                            </Badge>
                          )}
                          <PinToggle
                            pinned={isViewPinned(view)}
                            onToggle={(next) => toggleViewPin(view, next)}
                            unpinLabel={t`Unpin ${view.name}`}
                            pinLabel={t`Pin ${view.name}`}
                          />
                          {view.createdBy === currentUserId && (
                            <IconButton
                              aria-label={t`Delete ${view.name}`}
                              variant="ghost"
                              size="sm"
                              className="text-muted-foreground/50 hover:text-destructive-foreground"
                              icon={<LuTrash2 />}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                viewPendingDelete.open(view);
                              }}
                            />
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <p className="text-sm text-muted-foreground">
            <Trans>No reports match your search.</Trans>
          </p>
        )}
      </div>
      {viewPendingDelete.item && (
        <ConfirmDelete
          isOpen={viewPendingDelete.isOpen}
          action={path.to.deleteReportView(viewPendingDelete.item.id)}
          name={viewPendingDelete.item.name}
          text={t`Are you sure you want to delete the "${viewPendingDelete.item.name}" view? This cannot be undone.`}
          onCancel={viewPendingDelete.close}
          onSubmit={viewPendingDelete.close}
        />
      )}
    </div>
  );
}

const SectionHeading = ({ children }: { children: ReactNode }) => (
  <Subheading className="mb-3 flex items-center gap-1.5">{children}</Subheading>
);
