// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useCompanyToday, useUser } from "~/hooks";
import { intercompanyTransactionValidator } from "~/modules/accounting/accounting.models";
import { IntercompanyTransactionForm } from "~/modules/accounting/ui/Intercompany";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.Intercompany.Create
  );

  const companies = await api.accounting.getCompaniesInGroup({});

  return {
    companies: companies.data ?? []
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(intercompanyTransactionValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.accounting.createIntercompanyTransaction(input.data);
  return respond(args.request, result).redirect(
    `${path.to.intercompany}?${getParams(args.request)}`,
    { message: "IC transaction created" }
  );
}

export default function NewIntercompanyTransactionRoute() {
  const { companies } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();
  const { company } = useUser();

  const companyToday = useCompanyToday();
  const initialValues = {
    sourceCompanyId: company.id,
    targetCompanyId: "",
    amount: 0,
    currencyCode: "",
    description: "",
    debitAccountId: "",
    creditAccountId: "",
    postingDate: companyToday
  };

  return (
    <IntercompanyTransactionForm
      initialValues={initialValues}
      companies={companies}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
