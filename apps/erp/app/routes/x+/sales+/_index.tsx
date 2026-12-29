// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import {
  anyOf,
  holdsGate,
  pagesOf,
  Permissions
} from "@carbon/database/access";
import { round } from "@carbon/database/precision";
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
import { FunnelChart } from "@carbon/react/FunnelChart";
import { getLocalTimeZone, parseDate, today } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useDateFormatter, useNumberFormatter } from "@react-aria/i18n";
import type { DateRange } from "@react-types/datepicker";
import { Suspense, useMemo, useState } from "react";
import {
  LuChevronDown,
  LuClock,
  LuEllipsisVertical,
  LuFile,
  LuInbox
} from "react-icons/lu";
import {
  RiProgress2Line,
  RiProgress4Line,
  RiProgress8Line
} from "react-icons/ri";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData } from "react-router";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  CustomerAvatar,
  DateSelect,
  Empty,
  Hyperlink,
  MetricCard
} from "~/components";
import { CSVLink } from "~/components/CSVLink";
import { useCurrencyFormatter } from "~/hooks/useCurrencyFormatter";
import { KPIs, OPEN_SALES_ORDER_STATUSES } from "~/modules/sales/sales.models";
import type { Quotation, SalesOrder, SalesRFQ } from "~/modules/sales/types";
import QuoteStatus from "~/modules/sales/ui/Quotes/QuoteStatus";
import { SalesStatus } from "~/modules/sales/ui/SalesOrder";
import { SalesRFQStatus } from "~/modules/sales/ui/SalesRFQ";
import type { loader as kpiLoader } from "~/routes/api+/sales.kpi.$key";
import { useCustomers } from "~/stores";
import {
  DASHBOARD_DOCUMENT_TABLE,
  DASHBOARD_PARTY_CELL
} from "~/utils/dashboard-table";
import { path } from "~/utils/path";

const OPEN_RFQ_STATUSES = ["Ready for Quote", "Draft"] as const;
const OPEN_QUOTE_STATUSES = ["Sent", "Draft"] as const;

const chartConfig = {
  value: {
    color: "hsl(var(--primary))"
  }
} satisfies ChartConfig;

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, api, permissions } = await authorize(
    request,
    anyOf(pagesOf("sales"), "View")
  );

  // RLS reads the whole module, so each section checks its own page.
  const can = {
    salesOrders: holdsGate(
      permissions,
      Permissions.Sales.SalesOrders.View,
      companyId
    ),
    quotes: holdsGate(permissions, Permissions.Sales.Quotes.View, companyId),
    rfqs: holdsGate(permissions, Permissions.Sales.Rfqs.View, companyId)
  };
  const none = { data: [], count: 0 } as const;

  const [openSalesOrders, openQuotes, openRFQs] = await Promise.all([
    can.salesOrders
      ? client
          .from("salesOrder")
          .select("id, salesOrderId, status, customerId, assignee, createdAt", {
            count: "exact"
          })
          .in("status", OPEN_SALES_ORDER_STATUSES)
          .eq("companyId", companyId)
          .limit(10)
      : none,
    can.quotes
      ? client
          .from("quote")
          .select("id, quoteId, status, customerId, assignee, createdAt", {
            count: "exact"
          })
          .in("status", OPEN_QUOTE_STATUSES)
          .eq("companyId", companyId)
          .limit(10)
      : none,
    can.rfqs
      ? client
          .from("salesRfq")
          .select("id, rfqId, status, customerId, assignee, createdAt", {
            count: "exact"
          })
          .in("status", OPEN_RFQ_STATUSES)
          .eq("companyId", companyId)
          .limit(10)
      : none
  ]);

  return {
    can,
    kpis: KPIs.filter((kpi) => holdsGate(permissions, kpi.gate, companyId)).map(
      (kpi) => kpi.key
    ),
    openSalesOrders: openSalesOrders,
    openQuotes: openQuotes,
    openRFQs: openRFQs,
    assignedToMe:
      can.salesOrders || can.quotes || can.rfqs
        ? api.sales.getSalesDocumentsAssignedToMe({}).then(dataOrThrow)
        : Promise.resolve([])
  };
}

export default function SalesDashboard() {
  const { t } = useLingui();
  const { can, kpis, openSalesOrders, openQuotes, openRFQs, assignedToMe } =
    useLoaderData<typeof loader>();

  const mergedOpenDocs = useMemo(() => {
    const merged = [
      ...(openSalesOrders.data?.map((doc) => ({
        ...doc,
        type: "salesOrder"
      })) ?? []),
      ...(openQuotes.data?.map((doc) => ({ ...doc, type: "quote" })) ?? []),
      ...(openRFQs.data?.map((doc) => ({ ...doc, type: "rfq" })) ?? [])
    ].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

    return merged;
  }, [openSalesOrders, openQuotes, openRFQs]);

  const dateFormatter = useDateFormatter({
    month: "short",
    day: "numeric"
  });

  const currencyCompactFormatter = useCurrencyFormatter({ compact: true });
  const currencyFormatter = useCurrencyFormatter();
  const numberFormatter = useNumberFormatter({
    maximumFractionDigits: 0,
    notation: "compact",
    compactDisplay: "short"
  });

  const [customerId, setCustomerId] = useState<string>("all");
  const [customers] = useCustomers();
  const customerOptions = useMemo(() => {
    return [
      {
        label: t`All Customers`,
        value: "all"
      },
      ...customers.map((customer) => ({
        label: customer.name,
        value: customer.id
      }))
    ];
  }, [customers, t]);

  const [interval, setInterval] = useState("month");
  const [pickedKpi, setSelectedKpi] = useState<string>("salesOrderRevenue");
  // The pick, else the first KPI the person can see.
  const selectedKpi = (kpis as readonly string[]).includes(pickedKpi)
    ? pickedKpi
    : (kpis[0] ?? "");
  const [dateRange, setDateRange] = useState<DateRange | null>(() => {
    const end = today("UTC");
    const start = end.add({ months: -1 });
    return { start, end };
  });

  const selectedKpiData = KPIs.find((k) => k.key === selectedKpi) || KPIs[0];

  const kpiFetcher = useLoaderQuery<typeof kpiLoader>(
    kpis.length
      ? `${path.to.api.salesKpi(
          selectedKpiData.key
        )}?start=${dateRange?.start.toString()}&end=${dateRange?.end.toString()}&interval=${interval}${
          customerId === "all" ? "" : `&customerId=${customerId}`
        }`
      : null
  );
  const isFetching = kpiFetcher.isFetching || !kpiFetcher.data;

  const steps = useMemo(() => {
    const defaultSteps = [
      {
        id: "rfqs",
        label: t`RFQs`,
        value: 0,
        colorClassName: "text-violet-600"
      },
      {
        id: "quotes",
        label: t`Quotes`,
        value: 0,
        colorClassName: "text-blue-600"
      },
      {
        id: "salesOrders",
        label: t`Sales Orders`,
        value: 0,
        additionalValue: 0,
        colorClassName: "text-teal-500"
      }
    ];

    if (!kpiFetcher.data?.data) {
      return defaultSteps;
    }

    const getKpiValue = (name: string) =>
      kpiFetcher.data?.data?.find(
        (item) => "name" in item && item.name === name
      )?.value ?? 0;

    return [
      {
        ...defaultSteps[0],
        value: getKpiValue("RFQs")
      },
      {
        ...defaultSteps[1],
        value: getKpiValue("Quotes")
      },
      {
        ...defaultSteps[2],
        value: getKpiValue("Sales Orders"),
        additionalValue: getKpiValue("Revenue")
      }
    ];
  }, [kpiFetcher.data?.data, t]);

  const kpiLabels: Record<string, string> = useMemo(
    () => ({
      quoteCount: t`Quotes`,
      rfqCount: t`RFQs`,
      salesFunnel: t`Sales Funnel`,
      salesOrderCount: t`Sales Orders`,
      salesOrderRevenue: t`Sales Revenue`
    }),
    [t]
  );

  const onIntervalChange = (value: string) => {
    const end = today("UTC");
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

    // For salesFunnel, find the Revenue item
    if (selectedKpi === "salesFunnel") {
      return kpiFetcher.data.data.find(
        (item) => "name" in item && item.name === "Revenue"
      );
    }

    // For other KPIs, calculate total
    return {
      value:
        kpiFetcher.data.data.reduce((acc, curr) => acc + curr.value, 0) ?? 0
    };
  }, [kpiFetcher.data?.data, selectedKpi]);

  const previousTotalData = useMemo(() => {
    if (!kpiFetcher.data?.previousPeriodData) return null;

    // For salesFunnel, find the Revenue item
    if (selectedKpi === "salesFunnel") {
      return kpiFetcher.data.previousPeriodData.find(
        (item) => "name" in item && item.name === "Revenue"
      );
    }

    // For other KPIs, calculate total
    return {
      value:
        kpiFetcher.data.previousPeriodData.reduce(
          (acc, curr) => acc + curr.value,
          0
        ) ?? 0
    };
  }, [kpiFetcher.data?.previousPeriodData, selectedKpi]);

  const total = totalData?.value ?? 0;
  const previousTotal = previousTotalData?.value ?? 0;

  const percentageChange =
    previousTotal === 0
      ? total > 0
        ? 100
        : 0
      : ((total - previousTotal) / previousTotal) * 100;

  const isMoneyKpi = ["salesOrderRevenue", "salesFunnel"].includes(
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

    // Handle different data formats based on KPI type
    if (selectedKpi === "salesFunnel") {
      return [
        ["Name", "Value"],
        ...kpiFetcher.data.data.map((item) => [
          "name" in item ? item.name : "",
          item.value
        ])
      ];
    }

    return [
      ["Date", "Value"],
      ...kpiFetcher.data.data.map((item) => [
        "date" in item
          ? item.date
          : "month" in item
            ? item.month
            : // @ts-expect-error
              item.monthKey,
        item.value
      ])
    ];
  }, [kpiFetcher.data?.data, selectedKpi]);

  const csvFilename = useMemo(() => {
    const startDate = dateRange?.start.toString();
    const endDate = dateRange?.end.toString();
    return `${kpiLabels[selectedKpiData.key]}_${startDate}_to_${endDate}${
      customerId === "all"
        ? ""
        : `_${customers.find((c) => c.id === customerId)?.name}`
    }.csv`;
  }, [
    dateRange?.start,
    dateRange?.end,
    kpiLabels,
    selectedKpiData.key,
    customerId,
    customers
  ]);

  return (
    <div className="flex flex-col gap-4 w-full p-4 h-[calc(100dvh-var(--header-height))] overflow-y-auto scrollbar-thin scrollbar-thumb-rounded-full scrollbar-thumb-muted-foreground bg-card">
      <h1 className="sr-only">
        <Trans>Sales Dashboard</Trans>
      </h1>
      <div className="grid w-full gap-4 grid-cols-1 lg:grid-cols-3 max-md:grid-cols-2 max-md:gap-3 max-md:[&>:last-child:nth-child(odd)]:col-span-2">
        {can.rfqs && (
          <MetricCard
            icon={<RiProgress2Line />}
            title={<Trans>Open RFQs</Trans>}
            value={openRFQs.count ?? 0}
            to={`${
              path.to.salesRfqs
            }?filter=status:in:${OPEN_RFQ_STATUSES.join(",")}`}
            linkLabel={t`View Open RFQs`}
          />
        )}

        {can.quotes && (
          <MetricCard
            icon={<RiProgress4Line />}
            title={<Trans>Open Quotes</Trans>}
            value={openQuotes.count ?? 0}
            to={`${
              path.to.quotes
            }?filter=status:in:${OPEN_QUOTE_STATUSES.join(",")}`}
            linkLabel={t`View Open Quotes`}
          />
        )}

        {can.salesOrders && (
          <MetricCard
            icon={<RiProgress8Line />}
            title={<Trans>Open Sales Orders</Trans>}
            value={openSalesOrders.count ?? 0}
            to={`${
              path.to.salesOrders
            }?filter=status:in:${OPEN_SALES_ORDER_STATUSES.join(",")}`}
            linkLabel={t`View Open Orders`}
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
                  aria-label={t`Customer`}
                  value={customerId}
                  onChange={setCustomerId}
                  options={customerOptions}
                  size="sm"
                  className="min-w-[160px] gap-4 max-md:min-w-0"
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
              {selectedKpi === "salesFunnel" ? (
                <FunnelChart
                  steps={steps}
                  currencyFormatter={currencyCompactFormatter}
                  numberFormatter={numberFormatter}
                />
              ) : (
                <ChartContainer
                  config={chartConfig}
                  aria-label={chartLabel}
                  summary={chartSummary}
                  className="aspect-auto h-[30dvw] md:h-[23dvw] w-full max-md:h-[150px]"
                >
                  <BarChart
                    accessibilityLayer
                    data={kpiFetcher.data?.data ?? []}
                  >
                    <CartesianGrid vertical={false} />
                    <YAxis
                      dataKey="value"
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(value) => {
                        return ["salesOrderRevenue"].includes(
                          selectedKpiData.key
                        )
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
                            ["salesOrderRevenue"].includes(selectedKpiData.key)
                              ? currencyFormatter.format(value as number)
                              : numberFormatter.format(value as number)
                          }
                        />
                      }
                    />
                    <Bar dataKey="value" fill="var(--color-value)" radius={2} />
                  </BarChart>
                </ChartContainer>
              )}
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
                        <Trans>Customer</Trans>
                      </Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {mergedOpenDocs.map((doc) => {
                      switch (doc.type) {
                        case "salesOrder":
                          return (
                            <SalesOrderDocumentRow
                              key={doc.id}
                              doc={doc as unknown as SalesOrder}
                            />
                          );
                        case "quote":
                          return (
                            <QuoteDocumentRow
                              key={doc.id}
                              doc={doc as unknown as Quotation}
                            />
                          );
                        case "rfq":
                          return (
                            <RfqDocumentRow
                              key={doc.id}
                              doc={doc as unknown as SalesRFQ}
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
          <CardHeader className="flex-row gap-2">
            <LuInbox className="text-muted-foreground" />
            <CardTitle>
              <Trans>Assigned to Me</Trans>
            </CardTitle>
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
                {(assignedDocs) =>
                  assignedDocs.length > 0 ? (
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
                            <Trans>Customer</Trans>
                          </Th>
                        </Tr>
                      </Thead>
                      <Tbody>
                        {assignedDocs.map((doc) => {
                          switch (doc.type) {
                            case "salesOrder":
                              return (
                                <SalesOrderDocumentRow
                                  key={doc.id}
                                  doc={doc as unknown as SalesOrder}
                                />
                              );
                            case "quote":
                              return (
                                <QuoteDocumentRow
                                  key={doc.id}
                                  doc={doc as unknown as Quotation}
                                />
                              );
                            case "rfq":
                              return (
                                <RfqDocumentRow
                                  key={doc.id}
                                  doc={doc as unknown as SalesRFQ}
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
                  )
                }
              </Await>
            </Suspense>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function SalesOrderDocumentRow({ doc }: { doc: SalesOrder }) {
  return (
    <Tr>
      <Td>
        <Hyperlink className="max-md:min-h-11" to={path.to.salesOrder(doc.id!)}>
          <HStack spacing={1}>
            <RiProgress8Line className="size-4 shrink-0" />
            <span>{doc.salesOrderId}</span>
          </HStack>
        </Hyperlink>
      </Td>
      <Td>
        <SalesStatus status={doc.status} />
      </Td>
      <Td className={DASHBOARD_PARTY_CELL}>
        <CustomerAvatar className="truncate" customerId={doc.customerId} />
      </Td>
    </Tr>
  );
}

function QuoteDocumentRow({ doc }: { doc: Quotation }) {
  return (
    <Tr>
      <Td>
        <Hyperlink className="max-md:min-h-11" to={path.to.quote(doc.id!)}>
          <HStack spacing={1}>
            <RiProgress4Line className="size-4 shrink-0" />
            <span>{doc.quoteId}</span>
          </HStack>
        </Hyperlink>
      </Td>
      <Td>
        <QuoteStatus status={doc.status} />
      </Td>
      <Td className={DASHBOARD_PARTY_CELL}>
        <CustomerAvatar className="truncate" customerId={doc.customerId} />
      </Td>
    </Tr>
  );
}

function RfqDocumentRow({ doc }: { doc: SalesRFQ }) {
  return (
    <Tr>
      <Td>
        <Hyperlink className="max-md:min-h-11" to={path.to.salesRfq(doc.id!)}>
          <HStack spacing={1}>
            <RiProgress2Line className="size-4 shrink-0" />
            <span>{doc.rfqId}</span>
          </HStack>
        </Hyperlink>
      </Td>
      <Td>
        <SalesRFQStatus status={doc.status} />
      </Td>
      <Td className={DASHBOARD_PARTY_CELL}>
        <CustomerAvatar className="truncate" customerId={doc.customerId} />
      </Td>
    </Tr>
  );
}
