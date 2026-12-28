// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import BankReconciliationWorkspace from "~/modules/accounting/ui/BankReconciliation/BankReconciliationWorkspace";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Bank Reconciliations`, to: path.to.bankReconciliations },
    (data) => data?.reconciliation?.reconciliationId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.reconciliation?.reconciliationId, "Bank Reconciliation");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.all(
      Permissions.Accounting.BankReconciliation.View,
      Permissions.Accounting.CompanyBankAccounts.View,
      Permissions.Accounting.JournalEntries.View
    )
  );
  const search = new URL(request.url).searchParams;
  const bankAccountId = search.get("bankAccountId");
  const openingPage = Number(search.get("openingPage")) || undefined;
  const id = params.bankReconciliationId;
  if (!bankAccountId || !id) throw notFound("Bank reconciliation not found");
  const [banks, reconciliation] = await Promise.all([
    api.accounting.getBankAccounts({}).then(dataOrThrow),
    api.accounting
      .getBankReconciliation({
        id,
        bankAccountId,
        openingPage,
        includeSuggestions: false
      })
      .then(dataOrThrow)
  ]);
  const bank = banks.find((row) => row.id === bankAccountId);
  if (!bank) throw notFound("Bank account not found");
  return { bank, reconciliation, openingPage };
}

export default function BankReconciliationRoute() {
  const { bank, reconciliation, openingPage } = useLoaderData<typeof loader>();
  return (
    <BankReconciliationWorkspace
      key={reconciliation.id}
      bank={bank}
      reconciliation={reconciliation}
      openingPage={openingPage}
    />
  );
}
