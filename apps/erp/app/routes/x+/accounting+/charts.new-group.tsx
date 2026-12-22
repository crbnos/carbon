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
import { groupAccountValidator } from "~/modules/accounting/accounting.models";
import { upsertAccount } from "~/modules/accounting/accounting.service";
import type {
  AccountClass,
  AccountIncomeBalance
} from "~/modules/accounting/types";
import { GroupAccountForm } from "~/modules/accounting/ui/ChartOfAccounts";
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
  const validation = await validator(groupAccountValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _, ...d } = validation.data;

  const insertAccount = await upsertAccount(client, {
    ...d,
    number: null,
    isGroup: true,
    consolidatedRate: "Average",
    parentId: d.parentId || undefined,
    companyGroupId,
    createdBy: userId
  });

  if (insertAccount.error) {
    return data(
      {},
      await flash(request, error(insertAccount.error, "Failed to create group"))
    );
  }

  throw redirect(
    path.to.chartOfAccounts,
    await flash(request, success("Group created"))
  );
}

export default function NewGroupAccountRoute() {
  const { groupAccounts } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.chartOfAccounts);
  const [searchParams] = useSearchParams();
  const parentId = searchParams.get("parentId") ?? undefined;

  const initialValues = {
    name: "",
    parentId,
    class: "Asset" as AccountClass,
    incomeBalance: "Balance Sheet" as AccountIncomeBalance
  };

  return (
    <GroupAccountForm
      initialValues={initialValues}
      groupAccounts={groupAccounts}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
