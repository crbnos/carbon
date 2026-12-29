// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { purchasingRfqSuppliersValidator } from "~/modules/purchasing/purchasing.models";
import { upsertPurchasingRFQSuppliers } from "~/modules/purchasing/purchasing.service";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Purchasing.Rfqs.Edit
  );

  const { rfqId: id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const validation = await validator(purchasingRfqSuppliersValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { purchasingRfqId, supplierIds } = validation.data;

  const update = await upsertPurchasingRFQSuppliers(
    client,
    purchasingRfqId,
    supplierIds,
    companyId,
    userId
  );

  if (update.error) {
    return data(
      {},
      await flash(request, error(update.error, "Failed to update suppliers"))
    );
  }

  return data({}, await flash(request, success("Updated suppliers")));
}
