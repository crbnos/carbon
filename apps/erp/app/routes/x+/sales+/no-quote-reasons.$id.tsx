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
import { noQuoteReasonValidator } from "~/modules/sales/sales.models";
import { upsertNoQuoteReason } from "~/modules/sales/sales.service";
import NoQuoteReasonForm from "~/modules/sales/ui/NoQuoteReasons/NoQuoteReasonForm";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Sales.NoQuoteReasons.View
  );

  const { id } = params;
  if (!id) throw notFound("id not found");

  const noQuoteReason = await api.sales.getNoQuoteReason({
    noQuoteReasonId: id
  });

  if (noQuoteReason.error) {
    throw redirect(
      path.to.noQuoteReasons,
      await flash(
        request,
        error(noQuoteReason.error, "Failed to get no quote reason")
      )
    );
  }

  return {
    noQuoteReason: noQuoteReason.data
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Sales.NoQuoteReasons.Edit
  );

  const formData = await request.formData();
  const validation = await validator(noQuoteReasonValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id) throw new Error("id not found");

  const updateNoQuoteReason = await upsertNoQuoteReason(client, {
    id,
    ...d,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });

  if (updateNoQuoteReason.error) {
    return data(
      {},
      await flash(
        request,
        error(updateNoQuoteReason.error, "Failed to update no quote reason")
      )
    );
  }

  throw redirect(
    path.to.noQuoteReasons,
    await flash(request, success("Updated no quote reason"))
  );
}

export default function EditNoQuoteReasonRoute() {
  const { noQuoteReason } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: noQuoteReason.id ?? undefined,
    name: noQuoteReason.name ?? "",
    ...getCustomFields(noQuoteReason.customFields)
  };

  return (
    <NoQuoteReasonForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
