// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { isSupplierQuoteLocked } from "~/modules/purchasing/purchasing.models";
import {
  deleteSupplierQuoteLine,
  getSupplierQuote
} from "~/modules/purchasing/purchasing.service";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(
    request,
    Permissions.Purchasing.SupplierQuotes.Full
  );

  const { id, lineId } = params;
  if (!id) throw new Error("Could not find supplierQuoteId");
  if (!lineId) throw new Error("Could not find supplierQuoteLineId");

  const { client: viewClient } = await authorize(
    request,
    Permissions.Purchasing.SupplierQuotes.View
  );
  const quote = await getSupplierQuote(viewClient, id);
  await requireUnlocked({
    request,
    isLocked: isSupplierQuoteLocked(quote.data?.status),
    redirectTo: path.to.supplierQuote(id),
    message: "Cannot modify a locked supplier quote. Reopen it first."
  });

  const deleteLine = await deleteSupplierQuoteLine(client, lineId);

  if (deleteLine.error) {
    return data(
      path.to.supplierQuoteLine(id, lineId),
      await flash(
        request,
        error(deleteLine.error, "Failed to delete quote line")
      )
    );
  }

  throw redirect(path.to.supplierQuote(id));
}
