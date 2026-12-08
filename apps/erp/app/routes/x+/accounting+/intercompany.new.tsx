// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { useCompanyToday } from "~/hooks";
import { intercompanyTransactionValidator } from "~/modules/accounting/accounting.models";
import { createIntercompanyTransaction } from "~/modules/accounting/accounting.service";
import { IntercompanyTransactionForm } from "~/modules/accounting/ui/Intercompany";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(request, {
    "accounting.intercompany": "Create"
  });

  const companies = await api.accounting.getCompaniesInGroup({});

  return {
    companies: companies.data ?? []
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyGroupId, userId } = await authorize(request, {
    "accounting.intercompany": "Create"
  });

  const formData = await request.formData();
  const validation = await validator(intercompanyTransactionValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const result = await createIntercompanyTransaction(client, {
    ...validation.data,
    companyGroupId,
    userId
  });

  if (result.error) {
    return data(
      {},
      await flash(
        request,
        error(result.error, "Failed to create IC transaction")
      )
    );
  }

  throw redirect(
    `${path.to.intercompany}?${getParams(request)}`,
    await flash(request, success("IC transaction created"))
  );
}

export default function NewIntercompanyTransactionRoute() {
  const { companies } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const companyToday = useCompanyToday();
  const initialValues = {
    sourceCompanyId: "",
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
