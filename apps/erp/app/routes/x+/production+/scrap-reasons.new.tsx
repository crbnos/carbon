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
import { scrapReasonValidator } from "~/modules/production/production.models";
import { upsertScrapReason } from "~/modules/production/production.service";
import ScrapReasonForm from "~/modules/production/ui/ScrapReasons/ScrapReasonForm";
import { setCustomFields } from "~/utils/form";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Production.ScrapReasons.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Production.ScrapReasons.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(scrapReasonValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertScrapReason = await upsertScrapReason(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertScrapReason.error) {
    return modal
      ? insertScrapReason
      : redirect(
          requestReferrer(request) ??
            `${path.to.scrapReasons}?${getParams(request)}`,
          await flash(
            request,
            error(insertScrapReason.error, "Failed to insert scrap reason")
          )
        );
  }

  return modal
    ? insertScrapReason
    : redirect(
        `${path.to.scrapReasons}?${getParams(request)}`,
        await flash(request, success("Scrap reason created"))
      );
}

export default function NewCustomerStatusesRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: ""
  };

  return (
    <ScrapReasonForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
