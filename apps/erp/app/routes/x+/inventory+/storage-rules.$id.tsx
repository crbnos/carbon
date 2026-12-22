// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { requireFeature } from "@carbon/ee/plan.server";
import { upsertEnforcementRule } from "@carbon/ee/rules.server";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ConditionAst } from "@carbon/utils/rules";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { storageRuleValidator } from "~/modules/inventory/inventory.models";
import StorageRuleForm from "~/modules/inventory/ui/StorageRules/StorageRuleForm";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Inventory.StorageRules.View
  );
  const { id } = params;
  if (!id) throw notFound("id required");
  const rule = await api.shared.getEnforcementRule({ family: "storage", id });
  if (rule.error || !rule.data) throw notFound("Rule not found");
  return { rule: rule.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Inventory.StorageRules.Edit
  );

  await requireFeature({
    request,
    companyId,
    feature: "STORAGE_RULES",
    redirectTo: path.to.storageRules
  });

  const { id } = params;
  if (!id) throw new Error("id required");

  const formData = await request.formData();
  const validation = await validator(storageRuleValidator).validate(formData);
  if (validation.error) return validationError(validation.error);

  const update = await upsertEnforcementRule(client, "storage", companyId, {
    ...validation.data,
    id,
    description: validation.data.description ?? null,
    updatedBy: userId
  });

  if (update.error) {
    return data(
      {},
      await flash(request, error(update.error, "Failed to update rule"))
    );
  }

  throw redirect(`${path.to.storageRules}?${getParams(request)}`);
}

export default function EditStorageRuleRoute() {
  const { rule } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.storageRules);
  return (
    <StorageRuleForm
      initialValues={{
        ...((rule ?? {}) as Record<string, unknown>),
        conditionAst: (rule as { conditionAst: unknown })
          .conditionAst as unknown as ConditionAst
      }}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
