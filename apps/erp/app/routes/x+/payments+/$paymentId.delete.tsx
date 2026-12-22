// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { deletePayment } from "~/modules/invoicing/invoicing.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

/**
 * Action-only route — the delete confirmation modal (ConfirmDelete) posts here.
 * The payment table's RLS DELETE policy restricts deletes to Draft payments, so
 * a non-draft delete fails at the database; the UI also hides the action.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId } = await authorize(
    request,
    Permissions.Invoicing.Payments.Full
  );

  const { paymentId } = params;
  if (!paymentId) {
    throw redirect(
      path.to.payments,
      await flash(request, error(null, "Failed to get a payment id"))
    );
  }

  const remove = await deletePayment(getDatabaseClient(), paymentId, companyId);
  if (remove.error) {
    throw redirect(
      path.to.payment(paymentId),
      await flash(request, error(remove.error, "Failed to delete payment"))
    );
  }

  throw redirect(
    path.to.payments,
    await flash(request, success("Successfully deleted payment"))
  );
}
