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
import { purchaseReturnOrderCreditValidator } from "~/modules/purchasing/purchasing.models";
import { createPurchaseReturnOrderCredit } from "~/modules/purchasing/purchasing.service";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

const logger = getLogger("erp", "purchase-return-order");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Purchasing.Returns.View);

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const result = await api.purchasing.getCreditableQuantitiesForPurchaseReturn({
    purchaseReturnOrderId: id
  });

  if (result.error) {
    logger.error("Failed to load creditable quantities", {
      error: result.error
    });
    return { lines: [] };
  }

  return { lines: result.data ?? [] };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, companyGroupId, userId } = await authorize(
    request,
    Permissions.all(
      Permissions.Invoicing.SupplierCredits.Create,
      Permissions.Purchasing.Returns.View
    )
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const validation = await validator(
    purchaseReturnOrderCreditValidator
  ).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const memoDate = datetime
    .today(await getCompanyTimeZone(client, companyId))
    .toString();

  let memoId: string;
  try {
    // Throws on cap violations (creditable checks run under row locks)
    memoId = await createPurchaseReturnOrderCredit(
      client,
      getDatabaseClient(),
      {
        purchaseReturnOrderId: id,
        companyId,
        companyGroupId,
        userId,
        memoDate,
        lines: validation.data.lines
      }
    );
  } catch (err) {
    throw redirect(
      path.to.purchaseReturnOrderDetails(id),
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
    await flash(request, success("Created draft credit memo"))
  );
}
