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
import { noQuoteReasonValidator } from "~/modules/sales/sales.models";
import { upsertNoQuoteReason } from "~/modules/sales/sales.service";
import NoQuoteReasonForm from "~/modules/sales/ui/NoQuoteReasons/NoQuoteReasonForm";
import { setCustomFields } from "~/utils/form";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Sales.NoQuoteReasons.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.NoQuoteReasons.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(noQuoteReasonValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertNoQuoteReason = await upsertNoQuoteReason(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertNoQuoteReason.error) {
    return modal
      ? insertNoQuoteReason
      : redirect(
          requestReferrer(request) ??
            `${path.to.noQuoteReasons}?${getParams(request)}`,
          await flash(
            request,
            error(insertNoQuoteReason.error, "Failed to insert no quote reason")
          )
        );
  }

  return modal
    ? insertNoQuoteReason
    : redirect(
        `${path.to.noQuoteReasons}?${getParams(request)}`,
        await flash(request, success("No quote reason created"))
      );
}

export default function NewCustomerStatusesRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: ""
  };

  return (
    <NoQuoteReasonForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
