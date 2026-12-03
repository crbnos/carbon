// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import {
  isEscalatedDisposition,
  salesReturnOrderDispositionValidator
} from "~/modules/sales/sales.models";
import { setSalesReturnOrderLineDisposition } from "~/modules/sales/sales.service";
import { getDatabaseClient } from "~/services/database.server";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(request, {
    "sales.returns": "Edit"
  });

  const { id, lineId } = params;
  if (!id) throw notFound("Could not find id");
  if (!lineId) throw notFound("Could not find lineId");

  const redirectTo =
    requestReferrer(request) ?? path.to.salesReturnOrderLine(id, lineId);

  const formData = await request.formData();
  // Scrap and Rework are quality decisions — they escalate to an Issue (the
  // line's issue route), which sets the disposition after the NCR is created.
  if (isEscalatedDisposition(String(formData.get("disposition")))) {
    throw redirect(
      redirectTo,
      await flash(
        request,
        error(
          null,
          "Scrap and Rework are set by escalating the line to an Issue"
        )
      )
    );
  }

  const validation = await validator(
    salesReturnOrderDispositionValidator
  ).validate(formData);
  if (validation.error) {
    return validationError(validation.error);
  }

  const { disposition } = validation.data;

  if (validation.data.lineId !== lineId) {
    throw redirect(
      redirectTo,
      await flash(
        request,
        error(null, "This line does not belong to this return order")
      )
    );
  }

  const result = await setSalesReturnOrderLineDisposition(
    client,
    getDatabaseClient(),
    {
      lineId,
      companyId,
      disposition,
      userId
    }
  );

  if (result.error) {
    throw redirect(
      redirectTo,
      await flash(request, error(result.error, "Failed to update disposition"))
    );
  }

  throw redirect(
    redirectTo,
    await flash(request, success("Disposition updated"))
  );
}
