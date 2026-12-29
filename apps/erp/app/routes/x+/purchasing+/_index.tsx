// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import {
  anyOf,
  holdsGate,
  pagesOf,
  Permissions
} from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import type { ApprovalRequest } from "@carbon/ee/approvals";
import { getPendingApprovalsForApprover } from "@carbon/ee/approvals.server";
import { getLogger } from "@carbon/logger";
import { useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  Combobox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Loading,
  Skeleton,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  VStack,
  MoneyText
} from "@carbon/react";
import type { ChartConfig } from "@carbon/react/Chart";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent
} from "@carbon/react/Chart";
import {
  getLocalTimeZone,
  now,
  parseDate,
  toCalendarDateTime
} from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useDateFormatter, useNumberFormatter } from "@react-aria/i18n";
import type { DateRange } from "@react-types/datepicker";
import { Suspense, useMemo, useState } from "react";
import {
  LuChevronDown,
  LuClock,
  LuCreditCard,
  LuEllipsisVertical,
  LuFile,
  LuHandCoins,
  LuInbox,
  LuLayoutList,
  LuPackageSearch,
  LuShieldAlert
} from "react-icons/lu";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData } from "react-router";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  DateSelect,
  Empty,
  Hyperlink,
  MetricCard,
  SupplierAvatar
} from "~/components";
import { CSVLink } from "~/components/CSVLink";
import HeadlineMoney from "~/components/HeadlineMoney";
import { useUser } from "~/hooks";
import { useCurrencyFormatter } from "~/hooks/useCurrencyFormatter";
import type { PurchaseInvoice } from "~/modules/invoicing/types";
import { PurchaseInvoicingStatus } from "~/modules/invoicing/ui";
import { KPIs } from "~/modules/purchasing/purchasing.models";
import type { PurchaseOrder, SupplierQuote } from "~/modules/purchasing/types";
import {
  ApprovePurchaseOrdersButton,
  PurchasingStatus
} from "~/modules/purchasing/ui/PurchaseOrder";
import { SupplierStatusIndicator } from "~/modules/purchasing/ui/Supplier/SupplierStatusIndicator";
import { SupplierQuoteStatus } from "~/modules/purchasing/ui/SupplierQuote";
import type { loader as kpiLoader } from "~/routes/api+/purchasing.kpi.$key";
import { useSuppliers } from "~/stores/suppliers";
import {
  DASHBOARD_DOCUMENT_TABLE,
  DASHBOARD_PARTY_CELL
} from "~/utils/dashboard-table";
import { path } from "~/utils/path";

const logger = getLogger("erp", "purchasing", "dashboard");

const OPEN_SUPPLIER_QUOTE_STATUSES = ["Active"] as const;
// The purchaseInvoices view's statuses: it derives Partially Paid, Paid and
// Overdue from settlements and the due date, so a paid bill stays Open in the
// purchaseInvoice table.
const OPEN_INVOICE_STATUSES = [
  "Draft",
  "Return",
  "Pending",
  "Open",
  "Partially Paid",
  "Overdue"
] as const;
const OPEN_PURCHASE_ORDER_STATUSES = [
  "Draft",
  "To Review",
  "To Receive",
  "To Receive and Invoice",
  "Needs Approval",
  "Planned",
  "To Invoice"
] as const;

// The page that owns each force deleted document type.
const FORCE_DELETE_DOCUMENT_GATES = {
  purchaseInvoice: Permissions.Invoicing.PurchaseInvoices.View,
  salesInvoice: Permissions.Invoicing.SalesInvoices.View,
  receipt: Permissions.Inventory.Receipts.View,
  payment: Permissions.Invoicing.Payments.View
} as const satisfies Record<
  Database["public"]["Enums"]["forceDeleteDocumentType"],
  PageGate
>;

const chartConfig = {
  value: {
    color: "hsl(var(--primary))"
  }
} satisfies ChartConfig;

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, userId, companyId, api, permissions } = await authorize(
    request,
    anyOf(pagesOf("purchasing"), "View")
  );

  // RLS reads the whole module, so each section checks its own page.
  const can = {
    purchaseOrders: holdsGate(
      permissions,
      Permissions.Purchasing.PurchaseOrders.View,
      companyId
    ),
    supplierQuotes: holdsGate(
      permissions,
      Permissions.Purchasing.SupplierQuotes.View,
      companyId
    ),
    purchaseInvoices: holdsGate(
      permissions,
      Permissions.Invoicing.PurchaseInvoices.View,
      companyId
    ),
    suppliers: holdsGate(
      permissions,
      Permissions.Purchasing.Suppliers.View,
      companyId
    )
  };
  const none = { data: [], count: 0, error: null };

  const serviceRole = getCarbonServiceRole();

  // Get pending approval requests to find which POs the user can approve
  const pendingApprovals = await getPendingApprovalsForApprover(
    serviceRole,
    userId,
    companyId
  );

  // The pending request of each purchase order the user can approve: the
  // latest one, as the requests come newest first.
  const approvalRequestIdByPoId = new Map<string, string>();
  for (const approval of pendingApprovals.data ?? []) {
    if (
      approval.documentType === "purchaseOrder" &&
      approval.documentId &&
      !approvalRequestIdByPoId.has(approval.documentId)
    ) {
      approvalRequestIdByPoId.set(approval.documentId, approval.id);
    }
  }
  const approvalPoIds = [...approvalRequestIdByPoId.keys()];

  // Extract supplier IDs that need approval and user can approve
  const approvalSupplierIds =
    pendingApprovals.data
      ?.filter(
        (approval: ApprovalRequest) =>
          approval.documentType === "supplier" && approval.documentId
      )
      .map((approval: ApprovalRequest) => approval.documentId!)
      .filter((id): id is string => !!id) ?? [];

  // Purchase order force deletes waiting for this Admin (another Admin asked).
  const approvalForceDeleteIds =
    pendingApprovals.data
      ?.filter(
        (approval: ApprovalRequest) =>
          approval.documentType === "purchaseOrderForceDelete" &&
          approval.documentId
      )
      .map((approval: ApprovalRequest) => approval.documentId!)
      .filter((id): id is string => !!id) ?? [];

  // Invoice, receipt and payment force deletes waiting for this Admin.
  const approvalDocumentForceDeleteIds =
    pendingApprovals.data
      ?.filter(
        (approval: ApprovalRequest) =>
          approval.documentType === "documentForceDelete" && approval.documentId
      )
      .map((approval: ApprovalRequest) => approval.documentId!)
      .filter((id): id is string => !!id) ?? [];

  const [
    openPurchaseOrders,
    openPurchaseOrderTotal,
    openPurchaseInvoices,
    openSupplierQuotes,
    purchaseOrdersNeedingApproval,
    suppliersNeedingApproval,
    forceDeletesNeedingApproval,
    documentForceDeletesNeedingApproval
  ] = await Promise.all([
    can.purchaseOrders
      ? client
          .from("purchaseOrder")
          .select(
            "id, purchaseOrderId, status, supplierId, assignee, createdAt",
            {
              count: "exact"
            }
          )
          .in("status", OPEN_PURCHASE_ORDER_STATUSES)
          .eq("companyId", companyId)
          .limit(10)
      : none,
    can.purchaseOrders
      ? api.purchasing.getOpenPurchaseOrderTotal({}).then(dataOrThrow)
      : 0,
    can.purchaseInvoices
      ? client
          .from("purchaseInvoices")
          .select("id, invoiceId, status, supplierId, assignee, createdAt", {
            count: "exact"
          })
          .in("status", OPEN_INVOICE_STATUSES)
          .eq("companyId", companyId)
          .order("createdAt", { ascending: false })
          .order("id", { ascending: false })
          .limit(10)
      : none,
    can.supplierQuotes
      ? client
          .from("supplierQuote")
          .select(
            "id, supplierQuoteId, status, supplierId, assignee, createdAt",
            {
              count: "exact"
            }
          )
          .in("status", OPEN_SUPPLIER_QUOTE_STATUSES)
          .eq("companyId", companyId)
          .limit(10)
      : none,
    can.purchaseOrders && approvalPoIds.length > 0
      ? client
          .from("purchaseOrder")
          .select(
            "id, purchaseOrderId, status, supplierId, assignee, createdAt"
          )
          .eq("status", "Needs Approval")
          .eq("companyId", companyId)
          .in("id", approvalPoIds)
      : { data: [], error: null },
    can.suppliers && approvalSupplierIds.length > 0
      ? client
          .from("supplier")
          .select("id, name, supplierStatus")
          .eq("supplierStatus", "Pending")
          .eq("companyId", companyId)
          .in("id", approvalSupplierIds)
      : { data: [], error: null },
    // Service role: the request table is serviceOnly.
    can.purchaseOrders && approvalForceDeleteIds.length > 0
      ? serviceRole
          .from("purchaseOrderForceDeleteRequest")
          .select(
            "id, purchaseOrderId, purchaseOrderReadableId, requestedBy, createdAt, purchaseOrder(supplierId)"
          )
          .in("status", ["Pending", "Approving"])
          .eq("companyId", companyId)
          .in("id", approvalForceDeleteIds)
      : { data: [], error: null },
    approvalDocumentForceDeleteIds.length > 0
      ? serviceRole
          .from("forceDeleteRequest")
          .select("id, documentType, documentId, documentReadableId")
          .in("status", ["Pending", "Approving"])
          .eq("companyId", companyId)
          .in("id", approvalDocumentForceDeleteIds)
      : { data: [], error: null }
  ]);

  // A failed count must not read as "no open invoices".
  if (openPurchaseInvoices.error) {
    logger.error("Failed to load open purchase invoices", {
      companyId,
      error: openPurchaseInvoices.error
    });
    throw new Response("Failed to load open purchase invoices", {
      status: 500
    });
  }

  const assignedToMePromise =
    can.purchaseOrders || can.supplierQuotes || can.purchaseInvoices
      ? api.purchasing.getPurchasingDocumentsAssignedToMe({}).then(dataOrThrow)
      : Promise.resolve([]);

  return {
    can,
    kpis: KPIs.filter((kpi) => holdsGate(permissions, kpi.gate, companyId)).map(
      (kpi) => kpi.key
    ),
    openPurchaseOrders: openPurchaseOrders,
    openPurchaseOrderTotal,
    openSupplierQuotes: openSupplierQuotes,
    openPurchaseInvoices: openPurchaseInvoices,
    purchaseOrdersNeedingApproval: {
      ...purchaseOrdersNeedingApproval,
      // The request the user sees, so a bulk approval skips an order that
      // was resubmitted since.
      data: (purchaseOrdersNeedingApproval.data ?? []).flatMap((po) => {
        const approvalRequestId = approvalRequestIdByPoId.get(po.id);
        return approvalRequestId ? [{ ...po, approvalRequestId }] : [];
      })
    },
    suppliersNeedingApproval: suppliersNeedingApproval,
    forceDeletesNeedingApproval: forceDeletesNeedingApproval,
    documentForceDeletesNeedingApproval: {
      ...documentForceDeletesNeedingApproval,
      data: (documentForceDeletesNeedingApproval.data ?? []).filter((request) =>
        holdsGate(
          permissions,
          FORCE_DELETE_DOCUMENT_GATES[request.documentType],
          companyId
        )
      )
    },
    assignedToMe: assignedToMePromise
  };
}

export default function PurchaseDashboard() {
  const {
    can,
    kpis,
    openPurchaseOrders,
    openPurchaseOrderTotal,
    openSupplierQuotes,
    openPurchaseInvoices,
    purchaseOrdersNeedingApproval,
    suppliersNeedingApproval,
    forceDeletesNeedingApproval,
    documentForceDeletesNeedingApproval,
    assignedToMe
  } = useLoaderData<typeof loader>();

  const mergedOpenDocs = useMemo(() => {
    const merged = [
      ...(openPurchaseOrders.data?.map((doc) => ({
        ...doc,
        type: "purchaseOrder"
      })) ?? []),
      ...(openSupplierQuotes.data?.map((doc) => ({
        ...doc,
        type: "supplierQuote"
      })) ?? []),
      ...(openPurchaseInvoices.data?.map((doc) => ({
        ...doc,
        type: "purchaseInvoice"
      })) ?? []),
      ...(purchaseOrdersNeedingApproval.data?.map((doc) => ({
        ...doc,
        type: "purchaseOrder"
      })) ?? [])
    ]
      .filter(
        (doc, index, self) =>
          index ===
          self.findIndex((d) => d.id === doc.id && d.type === doc.type)
      )
      .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

    return merged;
  }, [
    openPurchaseOrders,
    openSupplierQuotes,
    openPurchaseInvoices,
    purchaseOrdersNeedingApproval
  ]);

  const { t } = useLingui();

  const dateFormatter = useDateFormatter({
    month: "short",
    day: "numeric"
  });

  const { company } = useUser();

  const currencyCompactFormatter = useCurrencyFormatter({
    currency: company.baseCurrencyCode,
    compact: true,
    wholeUnits: true
  });
  const currencyFormatter = useCurrencyFormatter();
  const numberFormatter = useNumberFormatter({
    maximumFractionDigits: 0,
    notation: "compact",
    compactDisplay: "short"
  });

  const [supplierId, setSupplierId] = useState<string>("all");
  const [suppliers] = useSuppliers();
  const supplierOptions = useMemo(() => {
    return [
      { label: t`All Suppliers`, value: "all" },
      ...suppliers.map((supplier) => ({
        label: supplier.name,
        value: supplier.id
      }))
    ];
  }, [suppliers, t]);

  const [interval, setInterval] = useState("month");
  const [pickedKpi, setSelectedKpi] = useState<string>("purchaseOrderAmount");
  // The pick, else the first KPI the person can see.
  const selectedKpi = (kpis as readonly string[]).includes(pickedKpi)
    ? pickedKpi
    : (kpis[0] ?? "");
  const [dateRange, setDateRange] = useState<DateRange | null>(() => {
    const end = toCalendarDateTime(now("UTC"));
    const start = end.add({ months: -1 });
    return { start, end };
  });

  const selectedKpiData = KPIs.find((k) => k.key === selectedKpi) || KPIs[0];

  const kpiFetcher = useLoaderQuery<typeof kpiLoader>(
    kpis.length
      ? `${path.to.api.purchasingKpi(
          selectedKpiData.key
        )}?start=${dateRange?.start.toString()}&end=${dateRange?.end.toString()}&interval=${interval}${
          supplierId === "all" ? "" : `&supplierId=${supplierId}`
        }`
      : null
  );
  const isFetching = kpiFetcher.isFetching || !kpiFetcher.data;

  const kpiLabels: Record<string, string> = useMemo(
    () => ({
      supplierQuoteCount: t`Supplier Quotes`,
      purchaseOrderCount: t`Purchase Orders`,
      purchaseInvoiceCount: t`Purchase Invoices`,
      purchaseOrderAmount: t`Purchase Order Amount`,
      purchaseInvoiceAmount: t`Purchase Invoice Amount`
    }),
    [t]
  );

  const onIntervalChange = (value: string) => {
    const end = toCalendarDateTime(now("UTC"));
    if (value === "week") {
      const start = end.add({ days: -7 });
      setDateRange({ start, end });
    } else if (value === "month") {
      const start = end.add({ months: -1 });
      setDateRange({ start, end });
    } else if (value === "quarter") {
      const start = end.add({ months: -3 });
      setDateRange({ start, end });
    } else if (value === "year") {
      const start = end.add({ years: -1 });
      setDateRange({ start, end });
    }

    setInterval(value);
  };

  const totalData = useMemo(() => {
    if (!kpiFetcher.data?.data) return null;
    return {
      value: kpiFetcher.data.data.reduce((acc, curr) => acc + curr.value, 0)
    };
  }, [kpiFetcher.data?.data]);

  const previousTotalData = useMemo(() => {
    if (!kpiFetcher.data?.previousPeriodData) return null;
    return {
      value: kpiFetcher.data.previousPeriodData.reduce(
        (acc, curr) => acc + curr.value,
        0
      )
    };
  }, [kpiFetcher.data?.previousPeriodData]);

  const total = totalData?.value ?? 0;
  const previousTotal = previousTotalData?.value ?? 0;

  const percentageChange =
    previousTotal === 0
      ? total > 0
        ? 100
        : 0
      : ((total - previousTotal) / previousTotal) * 100;

  const isMoneyKpi = ["purchaseOrderAmount", "purchaseInvoiceAmount"].includes(
    selectedKpiData.key
  );
  const formatValue = (value: number) =>
    isMoneyKpi
      ? currencyFormatter.format(value)
      : numberFormatter.format(value);

  const formattedTotal = formatValue(total);
  const kpiLabel = kpiLabels[selectedKpiData.key];
  const chartLabel = ["week", "month"].includes(interval)
    ? t`${kpiLabel} by day`
    : t`${kpiLabel} by month`;
  const chartChange = `${percentageChange >= 0 ? "+" : ""}${round(percentageChange, 0)}%`;
  const chartSummary = t`Total ${formattedTotal}, ${chartChange} versus the previous period`;

  const csvData = useMemo(() => {
    if (!kpiFetcher.data?.data) return [];
    return [
      ["Date", "Value"],
      ...kpiFetcher.data.data.map((item) => [
        "date" in item ? item.date : item.monthKey,
        item.value
      ])
    ];
  }, [kpiFetcher.data?.data]);

  const csvFilename = useMemo(() => {
    const startDate = dateRange?.start.toString();
    const endDate = dateRange?.end.toString();
    return `${kpiLabels[selectedKpiData.key]}_${startDate}_to_${endDate}.csv`;
  }, [dateRange, kpiLabels, selectedKpiData.key]);

  return (
    <div className="flex flex-col gap-4 w-full p-4 h-[calc(100dvh-var(--header-height))] overflow-y-auto scrollbar-thin scrollbar-thumb-rounded-full scrollbar-thumb-muted-foreground bg-card">
      <h1 className="sr-only">
        <Trans>Purchasing Dashboard</Trans>
      </h1>
      <div className="grid w-full gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 max-md:grid-cols-2 max-md:gap-3 max-md:[&>:last-child:nth-child(odd)]:col-span-2">
        {can.supplierQuotes && (
          <MetricCard
            icon={<LuPackageSearch />}
            title={<Trans>Active Supplier Quotes</Trans>}
            value={openSupplierQuotes.count ?? 0}
            to={`${
              path.to.supplierQuotes
            }?filter=status:in:${OPEN_SUPPLIER_QUOTE_STATUSES.join(",")}`}
            linkLabel={t`View Active Quotes`}
          />
        )}

        {can.purchaseOrders && (
          <MetricCard
            icon={<LuLayoutList />}
            title={<Trans>Open Purchase Orders</Trans>}
            value={openPurchaseOrders.count ?? 0}
            to={`${
              path.to.purchaseOrders
            }?filter=status:in:${OPEN_PURCHASE_ORDER_STATUSES.join(",")}`}
            linkLabel={t`View Open POs`}
          />
        )}

        {can.purchaseOrders && (
          <MetricCard
            icon={<LuHandCoins />}
            title={<Trans>Open Purchase Order Value</Trans>}
            value={
              <HeadlineMoney
                value={openPurchaseOrderTotal}
                currency={company.baseCurrencyCode}
              />
            }
            to={`${
              path.to.purchaseOrders
            }?filter=status:in:${OPEN_PURCHASE_ORDER_STATUSES.join(",")}`}
            linkLabel={t`View Open POs`}
          />
        )}

        {can.purchaseInvoices && (
          <MetricCard
            icon={<LuCreditCard />}
            title={<Trans>Open Purchase Invoices</Trans>}
            value={openPurchaseInvoices.count ?? 0}
            to={`${
              path.to.invoicingPurchasing
            }?filter=status:in:${OPEN_INVOICE_STATUSES.join(",")}`}
            linkLabel={t`View Open Invoices`}
          />
        )}
      </div>

      {kpis.length > 0 && (
        <Card>
          <HStack className="justify-between items-center max-md:flex-col max-md:items-stretch">
            <CardHeader>
              <div className="flex w-full justify-start items-center gap-2 max-md:flex-wrap">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="secondary"
                      rightIcon={<LuChevronDown />}
                      className="hover:bg-background/80"
                    >
                      <span>{kpiLabels[selectedKpiData.key]}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="bottom" align="start">
                    <DropdownMenuRadioGroup
                      value={selectedKpi}
                      onValueChange={setSelectedKpi}
                    >
                      {KPIs.filter((kpi) => kpis.includes(kpi.key)).map(
                        (kpi) => (
                          <DropdownMenuRadioItem key={kpi.key} value={kpi.key}>
                            {kpiLabels[kpi.key]}
                          </DropdownMenuRadioItem>
                        )
                      )}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>

                <Combobox
                  asButton
                  aria-label={t`Supplier`}
                  value={supplierId}
                  onChange={setSupplierId}
                  options={supplierOptions}
                  size="sm"
                  className="font-medium text-sm min-w-[160px] gap-4 max-md:min-w-0"
                />
              </div>
            </CardHeader>
            <CardAction className="flex-row items-center gap-2 max-md:pt-0">
              <DateSelect
                value={interval}
                onValueChange={onIntervalChange}
                dateRange={dateRange}
                onDateRangeChange={setDateRange}
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    variant="secondary"
                    icon={<LuEllipsisVertical />}
                    aria-label={t`More`}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem>
                    <CSVLink
                      data={csvData}
                      filename={csvFilename}
                      className="flex flex-row items-center gap-2"
                    >
                      <DropdownMenuIcon icon={<LuFile />} />
                      <Trans>Export CSV</Trans>
                    </CSVLink>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </CardAction>
          </HStack>
          <CardContent className="flex-col gap-4">
            <VStack className="pl-[3px]" spacing={0}>
              {isFetching ? (
                <div className="flex flex-col gap-0.5 w-full">
                  <Skeleton className="h-8 w-[120px]" />
                  <Skeleton className="h-4 w-[50px]" />
                </div>
              ) : (
                <>
                  <p className="text-3xl font-medium tracking-tighter">
                    {isMoneyKpi ? (
                      <MoneyText value={total} formatter={currencyFormatter} />
                    ) : (
                      numberFormatter.format(total)
                    )}
                  </p>
                  {percentageChange >= 0 ? (
                    <Badge variant="green">
                      +{round(percentageChange, 0)}%
                    </Badge>
                  ) : (
                    <Badge variant="red">{round(percentageChange, 0)}%</Badge>
                  )}
                </>
              )}
            </VStack>
            <Loading
              isLoading={isFetching}
              className="h-[30dvw] md:h-[23dvw] w-full max-md:h-[150px]"
            >
              <ChartContainer
                config={chartConfig}
                aria-label={chartLabel}
                summary={chartSummary}
                className="aspect-auto h-[30dvw] md:h-[23dvw] w-full max-md:h-[150px]"
              >
                <BarChart accessibilityLayer data={kpiFetcher.data?.data ?? []}>
                  <CartesianGrid vertical={false} />
                  <YAxis
                    dataKey="value"
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(value) => {
                      return [
                        "purchaseOrderAmount",
                        "purchaseInvoiceAmount"
                      ].includes(selectedKpiData.key)
                        ? currencyCompactFormatter.format(value as number)
                        : numberFormatter.format(value as number);
                    }}
                  />
                  <XAxis
                    dataKey={
                      ["week", "month"].includes(interval) ? "date" : "month"
                    }
                    tickLine={false}
                    tickMargin={8}
                    minTickGap={32}
                    axisLine={false}
                    tickFormatter={(value) => {
                      if (!value) return "";
                      return ["week", "month"].includes(interval)
                        ? dateFormatter.format(
                            parseDate(value).toDate(getLocalTimeZone())
                          )
                        : value.slice(0, 3);
                    }}
                  />
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        labelFormatter={
                          ["week", "month"].includes(interval)
                            ? (value) =>
                                dateFormatter.format(
                                  parseDate(value).toDate(getLocalTimeZone())
                                )
                            : (value) => (
                                <span className="font-mono">{value}</span>
                              )
                        }
                        formatter={(value) =>
                          [
                            "purchaseOrderAmount",
                            "purchaseInvoiceAmount"
                          ].includes(selectedKpiData.key)
                            ? currencyFormatter.format(value as number)
                            : numberFormatter.format(value as number)
                        }
                      />
                    }
                  />
                  <Bar dataKey="value" fill="var(--color-value)" radius={2} />
                </BarChart>
              </ChartContainer>
            </Loading>
          </CardContent>
        </Card>
      )}
      <div className="grid w-full gap-4 grid-cols-1 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row gap-2">
            <LuClock className="text-muted-foreground" />
            <CardTitle>
              <Trans>Recently Created</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4">
            <div className="min-h-[200px] max-h-[360px] w-full overflow-y-auto">
              {mergedOpenDocs.length > 0 ? (
                <Table className={DASHBOARD_DOCUMENT_TABLE}>
                  <Thead>
                    <Tr>
                      <Th>
                        <Trans>Document</Trans>
                      </Th>
                      <Th>
                        <Trans>Status</Trans>
                      </Th>
                      <Th className="w-full">
                        <Trans>Supplier</Trans>
                      </Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {mergedOpenDocs.map((doc) => {
                      switch (doc.type) {
                        case "purchaseOrder":
                          return (
                            <PurchaseOrderDocumentRow
                              key={doc.id}
                              doc={doc as unknown as PurchaseOrder}
                            />
                          );
                        case "supplierQuote":
                          return (
                            <SupplierQuoteRow
                              key={doc.id}
                              doc={doc as unknown as SupplierQuote}
                            />
                          );
                        case "purchaseInvoice":
                          return (
                            <PurchaseInvoiceRow
                              key={doc.id}
                              doc={doc as unknown as PurchaseInvoice}
                            />
                          );
                        default:
                          return null;
                      }
                    })}
                  </Tbody>
                </Table>
              ) : (
                <div className="flex justify-center items-center h-full">
                  <Empty />
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center gap-2">
            <LuInbox className="text-muted-foreground" />
            <CardTitle>
              <Trans>Assigned to Me</Trans>
            </CardTitle>
            {/* Right-aligned; the negative margin keeps the header as tall
                as the card beside it. */}
            <CardAction className="ml-auto -my-2 p-0 text-foreground">
              <ApprovePurchaseOrdersButton
                purchaseOrders={purchaseOrdersNeedingApproval.data ?? []}
              />
            </CardAction>
          </CardHeader>
          <CardContent className="min-h-[200px] p-4">
            <Suspense fallback={<Loading isLoading />}>
              <Await
                resolve={assignedToMe}
                errorElement={
                  <div>
                    <Trans>Error loading assigned documents</Trans>
                  </div>
                }
              >
                {(assignedDocs) => (
                  <AssignedDocumentsTable
                    assignedDocs={assignedDocs}
                    purchaseOrdersNeedingApproval={
                      purchaseOrdersNeedingApproval.data ?? []
                    }
                    suppliersNeedingApproval={
                      suppliersNeedingApproval.data ?? []
                    }
                    forceDeletesNeedingApproval={[
                      ...(forceDeletesNeedingApproval.data ?? []).map(
                        (request) => ({
                          id: request.id,
                          readableId: request.purchaseOrderReadableId,
                          to: request.purchaseOrderId
                            ? path.to.purchaseOrder(request.purchaseOrderId)
                            : null,
                          supplierId: request.purchaseOrder?.supplierId ?? null
                        })
                      ),
                      ...(documentForceDeletesNeedingApproval.data ?? []).map(
                        (request) => ({
                          id: request.id,
                          readableId: request.documentReadableId,
                          to: forceDeleteDocumentPath(
                            request.documentType,
                            request.documentId
                          ),
                          supplierId: null
                        })
                      )
                    ]}
                  />
                )}
              </Await>
            </Suspense>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

type AssignedDocument = {
  id: string;
  type:
    | "purchaseOrder"
    | "supplierQuote"
    | "purchaseInvoice"
    | "supplier"
    | "purchaseOrderForceDelete";
  [key: string]: unknown;
};

type ForceDeleteApproval = {
  id: string;
  readableId: string;
  /** The record's page; null once a purchase order is gone. */
  to: string | null;
  supplierId: string | null;
};

/** A force deleted document's page, by its type. */
function forceDeleteDocumentPath(
  documentType: Database["public"]["Enums"]["forceDeleteDocumentType"],
  documentId: string
): string {
  switch (documentType) {
    case "purchaseInvoice":
      return path.to.purchaseInvoiceDetails(documentId);
    case "salesInvoice":
      return path.to.salesInvoiceDetails(documentId);
    case "receipt":
      return path.to.receiptDetails(documentId);
    case "payment":
      return path.to.payment(documentId);
  }
}

function AssignedDocumentsTable({
  assignedDocs,
  purchaseOrdersNeedingApproval,
  suppliersNeedingApproval,
  forceDeletesNeedingApproval
}: {
  assignedDocs: Array<{ id: string; type: string; [key: string]: unknown }>;
  purchaseOrdersNeedingApproval: Array<{
    id: string;
    purchaseOrderId: string;
    status: string;
    supplierId: string | null;
    assignee: string | null;
    createdAt: string | null;
  }>;
  suppliersNeedingApproval: Array<{
    id: string;
    name: string;
    supplierStatus: string | null;
  }>;
  forceDeletesNeedingApproval: ForceDeleteApproval[];
}) {
  // Merge assigned docs with purchase orders needing approval
  // Deduplicate: if a PO is both assigned and needs approval, prefer the assigned version
  const assignedPurchaseOrderIds = new Set(
    assignedDocs
      .filter((doc) => doc.type === "purchaseOrder")
      .map((doc) => doc.id)
  );

  const approvalDocs = purchaseOrdersNeedingApproval
    .filter((po) => !assignedPurchaseOrderIds.has(po.id))
    .map((doc) => ({
      ...doc,
      type: "purchaseOrder" as const
    }));

  const supplierDocs = suppliersNeedingApproval.map((doc) => ({
    ...doc,
    type: "supplier" as const
  }));

  const forceDeleteDocs = forceDeletesNeedingApproval.map((doc) => ({
    ...doc,
    type: "purchaseOrderForceDelete" as const
  }));

  const allDocs = [
    ...forceDeleteDocs,
    ...assignedDocs,
    ...approvalDocs,
    ...supplierDocs
  ] as AssignedDocument[];

  if (allDocs.length === 0) {
    return (
      <div className="flex justify-center items-center h-full">
        <Empty />
      </div>
    );
  }

  return (
    <Table className={DASHBOARD_DOCUMENT_TABLE}>
      <Thead>
        <Tr>
          <Th>
            <Trans>Document</Trans>
          </Th>
          <Th>
            <Trans>Status</Trans>
          </Th>
          <Th className="w-full">
            <Trans>Supplier</Trans>
          </Th>
        </Tr>
      </Thead>
      <Tbody>
        {allDocs.map((doc) => (
          <DocumentRow key={doc.id} doc={doc} />
        ))}
      </Tbody>
    </Table>
  );
}

function DocumentRow({ doc }: { doc: AssignedDocument }) {
  switch (doc.type) {
    case "purchaseOrder":
      return <PurchaseOrderDocumentRow doc={doc as unknown as PurchaseOrder} />;
    case "supplierQuote":
      return <SupplierQuoteRow doc={doc as unknown as SupplierQuote} />;
    case "purchaseInvoice":
      return <PurchaseInvoiceRow doc={doc as unknown as PurchaseInvoice} />;
    case "supplier":
      return (
        <SupplierApprovalRow
          doc={
            doc as unknown as {
              id: string;
              name: string;
              supplierStatus: string | null;
            }
          }
        />
      );
    case "purchaseOrderForceDelete":
      return (
        <ForceDeleteApprovalRow doc={doc as unknown as ForceDeleteApproval} />
      );
    default:
      return null;
  }
}

function ForceDeleteApprovalRow({ doc }: { doc: ForceDeleteApproval }) {
  return (
    <Tr>
      <Td>
        {doc.to ? (
          <Hyperlink className="max-md:min-h-11" to={doc.to}>
            <HStack spacing={1}>
              <LuShieldAlert className="size-4 shrink-0" />
              <span>{doc.readableId}</span>
            </HStack>
          </Hyperlink>
        ) : (
          <span>{doc.readableId}</span>
        )}
      </Td>
      <Td>
        <Badge variant="red">
          <Trans>Force delete</Trans>
        </Badge>
      </Td>
      <Td className={DASHBOARD_PARTY_CELL}>
        {doc.supplierId && (
          <SupplierAvatar className="truncate" supplierId={doc.supplierId} />
        )}
      </Td>
    </Tr>
  );
}

function SupplierQuoteRow({ doc }: { doc: SupplierQuote }) {
  return (
    <Tr>
      <Td>
        <Hyperlink
          className="max-md:min-h-11"
          to={path.to.supplierQuote(doc.id!)}
        >
          <HStack spacing={1}>
            <LuPackageSearch className="size-4 shrink-0" />
            <span>{doc.supplierQuoteId}</span>
          </HStack>
        </Hyperlink>
      </Td>
      <Td>
        <SupplierQuoteStatus status={doc.status} />
      </Td>
      <Td className={DASHBOARD_PARTY_CELL}>
        <SupplierAvatar className="truncate" supplierId={doc.supplierId} />
      </Td>
    </Tr>
  );
}

function PurchaseOrderDocumentRow({ doc }: { doc: PurchaseOrder }) {
  return (
    <Tr>
      <Td>
        <Hyperlink
          className="max-md:min-h-11"
          to={path.to.purchaseOrder(doc.id!)}
        >
          <HStack spacing={1}>
            <LuLayoutList className="size-4 shrink-0" />
            <span>{doc.purchaseOrderId}</span>
          </HStack>
        </Hyperlink>
      </Td>
      <Td>
        <PurchasingStatus status={doc.status} />
      </Td>
      <Td className={DASHBOARD_PARTY_CELL}>
        <SupplierAvatar className="truncate" supplierId={doc.supplierId} />
      </Td>
    </Tr>
  );
}

function PurchaseInvoiceRow({ doc }: { doc: PurchaseInvoice }) {
  return (
    <Tr>
      <Td>
        <Hyperlink
          className="max-md:min-h-11"
          to={path.to.purchaseInvoice(doc.id!)}
        >
          <HStack spacing={1}>
            <LuCreditCard className="size-4 shrink-0" />
            <span>{doc.invoiceId}</span>
          </HStack>
        </Hyperlink>
      </Td>
      <Td>
        {/* @ts-expect-error - Return type is not defined */}
        <PurchaseInvoicingStatus status={doc.status} />
      </Td>
      <Td className={DASHBOARD_PARTY_CELL}>
        <SupplierAvatar className="truncate" supplierId={doc.supplierId} />
      </Td>
    </Tr>
  );
}

function SupplierApprovalRow({
  doc
}: {
  doc: { id: string; name: string; supplierStatus: string | null };
}) {
  return (
    <Tr>
      <Td>
        <Hyperlink className="max-md:min-h-11" to={path.to.supplier(doc.id)}>
          <SupplierAvatar supplierId={doc.id} />
        </Hyperlink>
      </Td>
      <Td>
        <SupplierStatusIndicator status={doc.supplierStatus as "Pending"} />
      </Td>
      <Td>-</Td>
    </Tr>
  );
}
