// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { supplierQuoteStatusType } from "~/modules/purchasing/purchasing.models";
import { updateSupplierQuoteStatus } from "~/modules/purchasing/purchasing.service";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Purchasing.SupplierQuotes.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const status = formData.get(
    "status"
  ) as (typeof supplierQuoteStatusType)[number];

  if (!status || !supplierQuoteStatusType.includes(status)) {
    throw redirect(
      path.to.supplierQuote(id),
      await flash(request, error(null, "Invalid status"))
    );
  }

  const update = await updateSupplierQuoteStatus(client, {
    id,
    status,
    assignee: undefined,
    updatedBy: userId
  });
  if (update.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.supplierQuote(id),
      await flash(
        request,
        error(update.error, "Failed to update supplier quote status")
      )
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.supplierQuote(id),
    await flash(request, success("Updated supplier quote status"))
  );
}
