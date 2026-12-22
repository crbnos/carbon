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
import {
  isQuoteLocked,
  quoteShipmentValidator
} from "~/modules/sales/sales.models";
import { getQuote, upsertQuoteShipment } from "~/modules/sales/sales.service";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Sales.Quotes.Edit
  );

  const { quoteId } = params;
  if (!quoteId) throw new Error("Could not find quoteId");

  const { client: viewClient } = await authorize(
    request,
    Permissions.Sales.Quotes.View
  );
  const quote = await getQuote(viewClient, quoteId);
  await requireUnlocked({
    request,
    isLocked: isQuoteLocked(quote.data?.status),
    redirectTo: path.to.quote(quoteId),
    message: "Cannot modify a locked quote. Reopen it first."
  });

  const formData = await request.formData();
  const validation = await validator(quoteShipmentValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const updateQuoteShipment = await upsertQuoteShipment(client, {
    ...validation.data,
    id: quoteId,
    updatedBy: userId
  });
  if (updateQuoteShipment.error) {
    throw redirect(
      path.to.quoteDetails(quoteId),
      await flash(
        request,
        error(updateQuoteShipment.error, "Failed to update quote shipment")
      )
    );
  }

  throw redirect(
    path.to.quoteDetails(quoteId),
    await flash(request, success("Updated quote shipment"))
  );
}
