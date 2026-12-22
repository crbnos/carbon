// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { duplicatePriceListValidator } from "~/modules/sales/sales.models";
import { duplicatePriceOverrides } from "~/modules/sales/sales.service";
import { getDatabaseClient } from "~/services/database.server";
import { getParams, path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.PriceLists.Create
  );

  const formData = await request.formData();
  const validation = await validator(duplicatePriceListValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const {
    sourceCustomerId,
    sourceCustomerTypeId,
    targetCustomerId,
    targetCustomerTypeId,
    conflictStrategy
  } = validation.data;

  let overrideIds: string[] | undefined;
  if (validation.data.overrideIds) {
    try {
      const parsed = z
        .array(z.string())
        .parse(JSON.parse(validation.data.overrideIds));
      overrideIds = parsed.length ? parsed : undefined;
    } catch {
      return validationError({
        fieldErrors: { overrideIds: "Invalid override IDs" }
      });
    }
  }

  const result = await duplicatePriceOverrides(
    client,
    getDatabaseClient(),
    companyId,
    userId,
    {
      customerId: sourceCustomerId,
      customerTypeId: sourceCustomerTypeId
    },
    {
      customerId: targetCustomerId,
      customerTypeId: targetCustomerTypeId
    },
    { overrideIds, conflictStrategy }
  );

  if (result.error) {
    throw redirect(
      `${path.to.salesPriceList}?${getParams(request)}`,
      await flash(
        request,
        error(result.error, "Failed to duplicate price list")
      )
    );
  }

  const parts = [];
  if (result.duplicated > 0) parts.push(`${result.duplicated} duplicated`);
  if (result.skipped > 0) parts.push(`${result.skipped} skipped`);
  if (result.overwritten > 0) parts.push(`${result.overwritten} overwritten`);
  const message = parts.length > 0 ? parts.join(", ") : "Nothing to duplicate";

  throw redirect(
    `${path.to.salesPriceList}?${getParams(request)}`,
    await flash(request, success(message))
  );
}
