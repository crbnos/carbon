// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import { datetime } from "@carbon/utils/datetime";
import { parseDate } from "@internationalized/date";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { hasAccountingCutover } from "~/modules/accounting/accounting.utils";
import type { InventoryReconciliationEligibility } from "~/modules/inventory/inventory.service";
import { InventoryValuationWorkbench } from "~/modules/inventory/ui";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Inventory Valuation`,
  to: path.to.inventoryValuation
};

function parseOptionalCalendarDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try {
    const parsed = parseDate(value);
    return parsed.toString() === value ? value : null;
  } catch {
    return null;
  }
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, api, permissions } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const url = new URL(request.url);
  const companyToday = datetime
    .today(await getCompanyTimeZone(client, companyId))
    .toString();
  // Invalid bookmark dates fall back to company today so the report and date
  // picker never 500; write endpoints still strictly reject invalid dates.
  const asOfDate =
    parseOptionalCalendarDate(url.searchParams.get("asOfDate")) ?? companyToday;
  const groupBy: "location" | "item" =
    url.searchParams.get("groupBy") === "item" ? "item" : "location";
  const locationId = url.searchParams.get("locationId") || null;

  // The tie-out only means something once journals count — skip it entirely
  // before the accounting cutover (tieOut: null hides the panel).
  const companySettings = await api.settings.getCompanySettings({});
  const accountingCutoverDate =
    companySettings.data?.accountingCutoverDate ?? null;
  const accountingSetUp = hasAccountingCutover(companySettings.data);
  const canCreateJournal = holdsGate(
    permissions,
    Permissions.Accounting.JournalEntries.Create,
    companyId
  );

  const [valuation, tieOut, eligibilityResult, draftResult, locations] =
    await Promise.all([
      api.inventory.getInventoryValuation({ asOfDate, locationId }),
      accountingSetUp
        ? api.inventory.getInventoryValuationTieOut({ asOfDate })
        : Promise.resolve({ data: null, error: null }),
      accountingSetUp
        ? api.inventory.getInventoryReconciliationEligibility({ asOfDate })
        : Promise.resolve({ data: null, error: null }),
      accountingSetUp && canCreateJournal
        ? api.inventory.getInventoryReconciliationDraft({ asOfDate })
        : Promise.resolve({ data: null, error: null }),
      client
        .from("location")
        .select("id, name")
        .eq("companyId", companyId)
        .order("name")
    ]);

  // A failed valuation query must surface, not render as an empty report.
  if (valuation.error) {
    throw new Error(valuation.error.message);
  }

  const reconciliationEligibilityError = Boolean(
    eligibilityResult.error || draftResult.error
  );
  const reconciliationEligibility: InventoryReconciliationEligibility | null =
    reconciliationEligibilityError || !eligibilityResult.data
      ? null
      : eligibilityResult.data.allowed && draftResult.data
        ? {
            allowed: false,
            code: "DUPLICATE_DRAFT",
            reason: draftResult.data.reason,
            companyToday: eligibilityResult.data.companyToday,
            existingDraftJournalId: draftResult.data.id,
            existingDraftJournalEntryId: draftResult.data.journalEntryId
          }
        : eligibilityResult.data;

  return {
    asOfDate,
    companyToday: eligibilityResult.data?.companyToday ?? companyToday,
    accountingCutoverDate,
    groupBy,
    locationId,
    rows: valuation.data ?? [],
    tieOut: tieOut.data ?? null,
    // A failed tie-out must read as "unavailable", not "nothing to tie out" —
    // this is a financial control surface.
    tieOutError: Boolean(tieOut.error),
    reconciliationEligibility,
    reconciliationEligibilityError,
    locations: locations.data ?? []
  };
}

export default function InventoryValuationRoute() {
  const {
    asOfDate,
    companyToday,
    accountingCutoverDate,
    groupBy,
    locationId,
    rows,
    tieOut,
    tieOutError,
    reconciliationEligibility,
    reconciliationEligibilityError,
    locations
  } = useLoaderData<typeof loader>();
  return (
    <InventoryValuationWorkbench
      rows={rows}
      tieOut={tieOut}
      tieOutError={tieOutError}
      asOfDate={asOfDate}
      companyToday={companyToday}
      accountingCutoverDate={accountingCutoverDate}
      reconciliationEligibility={reconciliationEligibility}
      reconciliationEligibilityError={reconciliationEligibilityError}
      groupBy={groupBy}
      locationId={locationId}
      locations={locations}
    />
  );
}
