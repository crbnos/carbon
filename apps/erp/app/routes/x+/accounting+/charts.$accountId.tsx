// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import {
  accountValidator,
  groupAccountValidator
} from "~/modules/accounting/accounting.models";
import {
  getAccount,
  upsertAccount
} from "~/modules/accounting/accounting.service";
import {
  ChartOfAccountForm,
  GroupAccountForm
} from "~/modules/accounting/ui/ChartOfAccounts";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.ChartOfAccounts.View
  );

  const { accountId } = params;
  if (!accountId) throw notFound("accountId not found");

  const [account, groupAccounts] = await Promise.all([
    api.accounting.getAccount({ accountId }),
    api.accounting.getGroupAccounts({})
  ]);

  return {
    account: account?.data ?? null,
    groupAccounts: groupAccounts.data ?? []
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId, companyGroupId } = await authorize(
    request,
    Permissions.Accounting.ChartOfAccounts.Edit
  );

  // Root accounts (Balance Sheet, Income Statement) cannot be modified
  const { accountId } = params;
  if (accountId) {
    const existing = await getAccount(client, accountId);
    if (existing.data?.isSystem) {
      throw redirect(
        path.to.chartOfAccounts,
        await flash(request, error(null, "Root accounts cannot be modified"))
      );
    }
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "group") {
    const validation = await validator(groupAccountValidator).validate(
      formData
    );

    if (validation.error) {
      return validationError(validation.error);
    }

    const { id, ...d } = validation.data;
    if (!id || id !== accountId) throw notFound("Account not found");

    const updateAccount = await upsertAccount(client, {
      id,
      ...d,
      companyGroupId,
      number: null,
      isGroup: true,
      consolidatedRate: "Average",
      parentId: d.parentId || undefined,
      updatedBy: userId
    });

    if (updateAccount.error) {
      return data(
        {},
        await flash(
          request,
          error(updateAccount.error, "Failed to update group")
        )
      );
    }

    throw redirect(
      path.to.chartOfAccounts,
      await flash(request, success("Updated group"))
    );
  }

  const validation = await validator(accountValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id || id !== accountId) throw notFound("Account not found");

  const updateAccount = await upsertAccount(client, {
    id,
    ...d,
    companyGroupId,
    parentId: d.parentId || undefined,
    customFields: setCustomFields(formData),
    updatedBy: userId
  });

  if (updateAccount.error) {
    return data(
      {},
      await flash(
        request,
        error(updateAccount.error, "Failed to update account")
      )
    );
  }

  throw redirect(
    path.to.chartOfAccounts,
    await flash(request, success("Updated account"))
  );
}

export default function EditChartOfAccountsRoute() {
  const { account, groupAccounts } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.chartOfAccounts);

  if (account?.isGroup) {
    const groupInitialValues = {
      id: account.id,
      name: account.name ?? "",
      parentId: account.parentId ?? undefined,
      accountType: account.accountType ?? undefined,
      class: account.class ?? "Asset",
      incomeBalance: account.incomeBalance ?? "Balance Sheet"
    };

    return (
      <GroupAccountForm
        key={account.id}
        initialValues={groupInitialValues}
        groupAccounts={groupAccounts}
        open={dialog.open}
        onClose={dialog.close}
      />
    );
  }

  const initialValues = {
    id: account?.id ?? undefined,
    number: account?.number ?? "",
    name: account?.name ?? "",
    parentId: account?.parentId ?? undefined,
    isGroup: account?.isGroup ?? false,
    accountType: account?.accountType ?? undefined,
    cashFlowCategory: account?.cashFlowCategory ?? undefined,
    class: account?.class ?? "Asset",
    incomeBalance: account?.incomeBalance ?? "Balance Sheet",
    consolidatedRate: account?.consolidatedRate ?? "Average",
    allowability: account?.allowability ?? "Allowable",
    unallowableReason: account?.unallowableReason ?? undefined,
    elementOfCost: account?.elementOfCost ?? undefined,
    ...getCustomFields(account?.customFields)
  };

  return (
    <ChartOfAccountForm
      key={initialValues.id}
      initialValues={initialValues}
      groupAccounts={groupAccounts}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
