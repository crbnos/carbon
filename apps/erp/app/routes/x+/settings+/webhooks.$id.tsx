// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { requireFeature } from "@carbon/ee/plan.server";
import { upsertWebhook } from "@carbon/ee/webhooks.server";
import { validationError, validator } from "@carbon/form";
import { checkWebhookUrl } from "@carbon/jobs/url-guard";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { webhookValidator } from "~/modules/settings/settings.models";
import { WebhookForm } from "~/modules/settings/ui/Webhooks";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Settings.Webhooks.View);

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const webhook = await api.settings.getWebhook({ id });
  if (webhook.error) {
    throw redirect(
      path.to.webhooks,
      await flash(request, error(webhook.error, "Failed to load webhook"))
    );
  }

  return {
    webhook: webhook.data
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.Webhooks.View
  );

  await requireFeature({
    request,
    companyId,
    feature: "WEBHOOKS",
    redirectTo: path.to.webhooks
  });

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const validation = await validator(webhookValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  // Delivery refuses a private address; say so while the URL is on screen. A
  // failed lookup may pass later, so it does not block the save.
  const urlVerdict = await checkWebhookUrl(validation.data.url);
  if (!urlVerdict.ok && !urlVerdict.retryable) {
    return validationError({ fieldErrors: { url: urlVerdict.reason } });
  }

  const updateWebhook = await upsertWebhook(client, {
    id,
    ...validation.data
  });

  if (updateWebhook.error) {
    return data(
      {},
      await flash(
        request,
        error(updateWebhook.error, "Failed to update webhook")
      )
    );
  }

  throw redirect(
    `${path.to.webhooks}?${getParams(request)}`,
    await flash(request, success("Updated webhook"))
  );
}

export default function EditWebhookRoute() {
  const dialog = useRouteDialog();
  const { webhook } = useLoaderData<typeof loader>();

  const initialValues = {
    id: webhook?.id ?? undefined,
    name: webhook?.name ?? "",
    url: webhook?.url ?? "",
    table: webhook?.table ?? "",
    onInsert: webhook?.onInsert ?? false,
    onUpdate: webhook?.onUpdate ?? false,
    onDelete: webhook?.onDelete ?? false,
    active: webhook?.active ?? false
  };

  return (
    <WebhookForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
