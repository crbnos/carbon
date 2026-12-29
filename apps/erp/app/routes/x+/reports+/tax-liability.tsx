// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { Combobox, cn, DatePicker, HStack, VStack } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { parseDate } from "@internationalized/date";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { Table } from "~/components";
import Money from "~/components/Money";
import { useUrlParams, useBaseCurrency } from "~/hooks";
import type { TaxLiabilityRow } from "~/modules/accounting/accounting.service";
import { getTaxLiabilityBaseTotals } from "~/modules/accounting/accounting.service";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Tax Liability`,
  to: path.to.taxLiability,
  module: "accounting"
};

// A bad bookmark must not 500 — an unparseable date falls back to the default.
function parseDateParam(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return parseDate(raw).toString();
  } catch {
    return null;
  }
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { api, client, companyId } = await authorize(
    request,
    Permissions.Accounting.TaxLiability.View
  );

  const url = new URL(request.url);
  // Default: quarter to date in the company's calendar.
  const today = datetime.today(await getCompanyTimeZone(client, companyId));
  const quarterStart = today.set({
    month: today.month - ((today.month - 1) % 3),
    day: 1
  });
  let from =
    parseDateParam(url.searchParams.get("from")) ?? quarterStart.toString();
  let to = parseDateParam(url.searchParams.get("to")) ?? today.toString();
  if (to < from) [from, to] = [to, from];
  const taxAuthorityId = url.searchParams.get("taxAuthorityId") || null;

  const filters = { startDate: from, endDate: to, taxAuthorityId };
  const [rows, baseTotals, authorities] = await Promise.all([
    api.accounting.getTaxLiability(filters).then(dataOrThrow),
    getTaxLiabilityBaseTotals(getDatabaseClient(), companyId, filters),
    api.accounting.getTaxAuthoritiesList({})
  ]);

  return {
    from,
    to,
    taxAuthorityId,
    rows,
    baseTotals,
    authorities: (authorities.data ?? []).map((a) => ({
      value: a.id,
      label: a.name
    }))
  };
}

type TaxLiabilityDisplayRow = Omit<
  TaxLiabilityRow,
  "taxAuthorityId" | "authorityName" | "componentName"
> & {
  key: string;
  authority: string;
  component: string;
  isTotal: boolean;
};

export default function TaxLiabilityRoute() {
  const { from, to, taxAuthorityId, rows, baseTotals, authorities } =
    useLoaderData<typeof loader>();
  const { t } = useLingui();
  const [, setParams] = useUrlParams();
  const baseCurrency = useBaseCurrency();
  const displayRows = useMemo<TaxLiabilityDisplayRow[]>(() => {
    const out: TaxLiabilityDisplayRow[] = rows.map((row, index) => ({
      key: `${row.taxAuthorityId ?? ""}:${row.componentName ?? ""}:${index}`,
      authority: row.authorityName ?? t`No authority`,
      component: row.componentName ?? t`No tax code`,
      taxableSales: row.taxableSales,
      exemptSales: row.exemptSales,
      taxCollected: row.taxCollected,
      taxablePurchases: row.taxablePurchases,
      selfAssessedTax: row.selfAssessedTax,
      recoverableTax: row.recoverableTax,
      netDue: row.netDue,
      isTotal: false
    }));
    if (rows.length > 0) {
      // Tax adds up across components; a line's taxable base repeats on
      // each component's row, so its totals come from the server, per line.
      const sum = (pick: (row: TaxLiabilityRow) => number) =>
        round(rows.reduce((total, row) => total + pick(row), 0));
      out.push({
        key: "total",
        authority: t`Total`,
        component: "",
        taxableSales: baseTotals.taxableSales,
        exemptSales: baseTotals.exemptSales,
        taxCollected: sum((row) => row.taxCollected),
        taxablePurchases: baseTotals.taxablePurchases,
        selfAssessedTax: sum((row) => row.selfAssessedTax),
        recoverableTax: sum((row) => row.recoverableTax),
        netDue: sum((row) => row.netDue),
        isTotal: true
      });
    }
    return out;
  }, [rows, baseTotals, t]);

  const columns = useMemo<ColumnDef<TaxLiabilityDisplayRow>[]>(() => {
    const amount =
      (key: keyof TaxLiabilityRow & keyof TaxLiabilityDisplayRow) =>
      ({ row }: { row: { original: TaxLiabilityDisplayRow } }) => (
        <span
          className={cn(
            "tabular-nums",
            row.original.isTotal && "font-semibold"
          )}
        >
          <Money value={row.original[key] as number} currency={baseCurrency} />
        </span>
      );
    const amountColumn = (
      key:
        | "taxableSales"
        | "exemptSales"
        | "taxCollected"
        | "taxablePurchases"
        | "selfAssessedTax"
        | "recoverableTax"
        | "netDue",
      header: string
    ): ColumnDef<TaxLiabilityDisplayRow> => ({
      accessorKey: key,
      header,
      cell: amount(key),
      meta: { exportValue: (row: TaxLiabilityDisplayRow) => row[key] }
    });

    return [
      {
        accessorKey: "authority",
        header: t`Authority`,
        cell: ({ row }) => (
          <span className={cn(row.original.isTotal && "font-semibold")}>
            {row.original.authority}
          </span>
        ),
        meta: { exportValue: (row: TaxLiabilityDisplayRow) => row.authority }
      },
      {
        accessorKey: "component",
        header: t`Component`,
        cell: ({ row }) => row.original.component,
        meta: { exportValue: (row: TaxLiabilityDisplayRow) => row.component }
      },
      amountColumn("taxableSales", t`Taxable Sales`),
      amountColumn("exemptSales", t`Exempt Sales`),
      amountColumn("taxCollected", t`Tax Collected`),
      amountColumn("taxablePurchases", t`Taxable Purchases`),
      amountColumn("selfAssessedTax", t`Self-Assessed Tax`),
      amountColumn("recoverableTax", t`Recoverable Tax`),
      amountColumn("netDue", t`Net Due`)
    ];
  }, [t, baseCurrency]);

  const filters = (
    <HStack>
      <span className="text-sm text-muted-foreground whitespace-nowrap">
        <Trans>From:</Trans>
      </span>
      <DatePicker
        size="sm"
        value={parseDate(from)}
        onChange={(value) => setParams({ from: value?.toString() ?? from })}
      />
      <span className="text-sm text-muted-foreground whitespace-nowrap">
        <Trans>To:</Trans>
      </span>
      <DatePicker
        size="sm"
        value={parseDate(to)}
        onChange={(value) => setParams({ to: value?.toString() ?? to })}
      />
      {/* A fixed box: the trigger alone does not hold its width in this row. */}
      <div className="w-48 shrink-0">
        <Combobox
          size="sm"
          className="w-full"
          options={authorities}
          value={taxAuthorityId ?? undefined}
          placeholder={t`All authorities`}
          isClearable
          onChange={(value) => setParams({ taxAuthorityId: value || null })}
        />
      </div>
    </HStack>
  );

  return (
    <VStack spacing={0} className="h-full">
      <div className="flex-1 w-full">
        {/* Every row is returned at once; search, sort and pagination are
            URL-driven controls this loader does not read. */}
        <Table<TaxLiabilityDisplayRow>
          data={displayRows}
          columns={columns}
          count={displayRows.length}
          title={t`Tax Liability`}
          primaryAction={filters}
          withPagination={false}
          withSearch={false}
          withSimpleSorting={false}
        />
      </div>
    </VStack>
  );
}
