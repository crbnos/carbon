// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { copyQuote } from "~/modules/sales/sales.service";
import { getDatabaseClient } from "~/services/database.server";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    Permissions.Sales.Quotes.Create
  );

  const { quoteId: id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const asRevision = formData.get("asRevision") === "true";
  const quoteId = String(formData.get("quoteId"));

  if (!quoteId)
    return {
      success: false,
      message: "Invalid form data"
    };

  const serviceRole = await getCarbonServiceRole();

  const copy = await copyQuote(serviceRole, getDatabaseClient(), {
    sourceId: quoteId,
    targetId: asRevision ? quoteId : "",
    companyId: companyId,
    userId: userId
  });

  if (copy.error) {
    return {
      success: false,
      message: "Failed to duplicate quote"
    };
  }

  return {
    success: true,
    data: {
      newQuoteId: copy.data?.newQuoteId
    }
  };
}
