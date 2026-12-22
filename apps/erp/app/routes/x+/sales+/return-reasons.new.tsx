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
import { returnReasonValidator } from "~/modules/sales/sales.models";
import { upsertReturnReason } from "~/modules/sales/sales.service";
import ReturnReasonForm from "~/modules/sales/ui/ReturnReasons/ReturnReasonForm";
import { setCustomFields } from "~/utils/form";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Sales.ReturnReasons.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.ReturnReasons.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(returnReasonValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertReturnReason = await upsertReturnReason(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertReturnReason.error) {
    return modal
      ? insertReturnReason
      : redirect(
          requestReferrer(request) ??
            `${path.to.returnReasons}?${getParams(request)}`,
          await flash(
            request,
            error(insertReturnReason.error, "Failed to insert return reason")
          )
        );
  }

  return modal
    ? insertReturnReason
    : redirect(
        `${path.to.returnReasons}?${getParams(request)}`,
        await flash(request, success("Return reason created"))
      );
}

export default function NewReturnReasonRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: "",
    inventoryValueZero: false
  };

  return (
    <ReturnReasonForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
