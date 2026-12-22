// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { salesReturnOrderCreditValidator } from "~/modules/sales/sales.models";
import { createSalesReturnOrderCredit } from "~/modules/sales/sales.service";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

const logger = getLogger("erp", "sales-return-order");

/**
 * Feeds the Issue Credit modal: per-line creditable pool (received − already
 * credited over non-voided memos) with the pricing needed for the preview.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.Returns.View);

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const creditable = await api.sales.getCreditableQuantities({
    salesReturnOrderId: id
  });
  if (creditable.error) {
    logger.error("Failed to load creditable quantities", {
      error: creditable.error
    });
  }

  return { lines: creditable.data ?? [] };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, companyGroupId, userId } = await authorize(
    request,
    Permissions.all(
      Permissions.Invoicing.CreditMemos.Create,
      Permissions.Sales.Returns.View
    )
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const validation = await validator(salesReturnOrderCreditValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const memoDate = datetime
    .today(await getCompanyTimeZone(client, companyId))
    .toString();

  let memoId: string;
  try {
    // Throws on cap violations (creditable-quantity checks run under row locks)
    memoId = await createSalesReturnOrderCredit(client, getDatabaseClient(), {
      salesReturnOrderId: id,
      companyId,
      companyGroupId,
      userId,
      memoDate,
      lines: validation.data.lines
    });
  } catch (err) {
    return data(
      { success: false },
      await flash(
        request,
        error(
          err,
          err instanceof Error ? err.message : "Failed to issue credit"
        )
      )
    );
  }

  throw redirect(
    path.to.memo(memoId),
    await flash(request, success("Credit memo created"))
  );
}
