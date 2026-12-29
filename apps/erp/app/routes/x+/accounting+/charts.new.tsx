// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData, useSearchParams } from "react-router";
import { accountValidator } from "~/modules/accounting/accounting.models";
import { upsertAccount } from "~/modules/accounting/accounting.service";
import type {
  AccountClass,
  AccountIncomeBalance
} from "~/modules/accounting/types";
import { ChartOfAccountForm } from "~/modules/accounting/ui/ChartOfAccounts";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.ChartOfAccounts.Create
  );

  const groupAccounts = await api.accounting.getGroupAccounts({});

  return {
    groupAccounts: groupAccounts.data ?? []
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyGroupId, userId } = await authorize(
    request,
    Permissions.Accounting.ChartOfAccounts.Create
  );

  const formData = await request.formData();
  const validation = await validator(accountValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertAccount = await upsertAccount(client, {
    ...d,
    parentId: d.parentId || undefined,
    companyGroupId,
    customFields: setCustomFields(formData, { isCreate: true }),
    createdBy: userId
  });
  if (insertAccount.error) {
    return data(
      {},
      await flash(
        request,
        error(insertAccount.error, "Failed to insert account")
      )
    );
  }

  const accountId = insertAccount.data?.id;
  if (!accountId) {
    return data(
      {},
      await flash(request, error(null, "Failed to insert account"))
    );
  }

  throw redirect(
    path.to.chartOfAccounts,
    await flash(request, success("Account created"))
  );
}

export default function NewAccountRoute() {
  const { groupAccounts } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.chartOfAccounts);
  const [searchParams] = useSearchParams();
  const parentId = searchParams.get("parentId") ?? undefined;

  const initialValues = {
    name: "",
    number: "",
    parentId,
    isGroup: false,
    accountType: undefined,
    class: "Asset" as AccountClass,
    incomeBalance: "Balance Sheet" as AccountIncomeBalance,
    consolidatedRate: "Average" as const,
    allowability: "Allowable" as const
  };

  return (
    <ChartOfAccountForm
      initialValues={initialValues}
      groupAccounts={groupAccounts}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
