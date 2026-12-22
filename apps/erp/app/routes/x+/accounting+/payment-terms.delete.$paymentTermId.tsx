// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deletePaymentTerm } from "~/modules/accounting/accounting.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.PaymentTerms.View
  );
  const { paymentTermId } = params;
  if (!paymentTermId) throw notFound("paymentTermId not found");

  const paymentTerm = await api.accounting.getPaymentTerm({ paymentTermId });
  if (paymentTerm.error) {
    throw redirect(
      `${path.to.paymentTerms}?${getParams(request)}`,
      await flash(
        request,
        error(paymentTerm.error, "Failed to get payment term")
      )
    );
  }

  return { paymentTerm: paymentTerm.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Accounting.PaymentTerms.Full
  );

  const { paymentTermId } = params;
  if (!paymentTermId) {
    throw redirect(
      `${path.to.paymentTerms}?${getParams(request)}`,
      await flash(request, error(null, "Failed to get an payment term id"))
    );
  }

  const { error: deleteTypeError } = await deletePaymentTerm(
    client,
    paymentTermId
  );
  if (deleteTypeError) {
    throw redirect(
      `${path.to.paymentTerms}?${getParams(request)}`,
      await flash(
        request,
        error(deleteTypeError, "Failed to delete payment term")
      )
    );
  }

  throw redirect(
    `${path.to.paymentTerms}?${getParams(request)}`,
    await flash(request, success("Successfully deleted payment term"))
  );
}

export default function DeletePaymentTermRoute() {
  const { paymentTermId } = useParams();
  const { paymentTerm } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.paymentTerms);
  const { t } = useLingui();

  if (!paymentTermId || !paymentTerm) return null; // TODO - handle this better (404?)

  return (
    <ConfirmDelete
      action={path.to.deletePaymentTerm(paymentTermId)}
      name={paymentTerm.name}
      text={t`Are you sure you want to delete the payment term: ${paymentTerm.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
