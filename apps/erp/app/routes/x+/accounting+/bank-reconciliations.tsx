// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet, VStack } from "@carbon/react";
import { indexByMapped } from "@carbon/utils/arrays";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import BankReconciliationsTable from "~/modules/accounting/ui/BankReconciliation/BankReconciliationsTable";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Bank Reconciliations`,
  to: path.to.bankReconciliations
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.all(
      Permissions.Accounting.BankReconciliation.View,
      Permissions.Accounting.CompanyBankAccounts.View
    )
  );
  const [banks, reconciliations] = await Promise.all([
    api.accounting.getBankAccounts({}).then(dataOrThrow),
    api.accounting.getBankReconciliations({}).then(dataOrThrow)
  ]);
  const names = indexByMapped(
    banks,
    (bank) => bank.id,
    (bank) => bank.name
  );
  const open = new Set(
    reconciliations
      .filter((r) => r.status === "In Progress")
      .map((r) => r.bankAccountId)
  );
  return {
    accounts: banks
      .filter(
        (bank) => bank.active && bank.openingStatementDate && !open.has(bank.id)
      )
      .map(({ id, name }) => ({ value: id, label: name })),
    rows: reconciliations.map((row) => ({
      ...row,
      bankName: names.get(row.bankAccountId) ?? "—"
    }))
  };
}

export default function BankReconciliationsRoute() {
  const { rows } = useLoaderData<typeof loader>();
  return (
    <VStack spacing={0} className="h-full">
      <BankReconciliationsTable data={rows} />
      <RecordOutlet />
    </VStack>
  );
}
