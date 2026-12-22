// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { isSalesInvoiceLocked } from "~/modules/invoicing/invoicing.models";
import {
  getSalesInvoice,
  getSalesInvoiceLine
} from "~/modules/invoicing/invoicing.service";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Invoicing.SalesInvoices.Full
  );
  const { lineId, invoiceId } = params;
  if (!lineId) throw notFound("lineId not found");
  if (!invoiceId) throw notFound("invoiceId not found");

  const invoice = await getSalesInvoice(client, invoiceId);
  await requireUnlocked({
    request,
    isLocked: isSalesInvoiceLocked(invoice.data?.status),
    redirectTo: path.to.salesInvoiceDetails(invoiceId),
    message: "Cannot delete lines on a locked sales invoice."
  });

  const salesInvoiceLine = await getSalesInvoiceLine(client, lineId);
  if (salesInvoiceLine.error) {
    throw redirect(
      path.to.salesInvoiceDetails(invoiceId),
      await flash(
        request,
        error(salesInvoiceLine.error, "Failed to get sales invoice line")
      )
    );
  }

  return { salesInvoiceLine: salesInvoiceLine.data };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, {
    params: ["invoiceId", "lineId"]
  });
  if ("invalid" in input) return input.invalid;
  const { invoiceId, lineId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.invoicing.deleteDraftSalesInvoiceLine({
    invoiceId,
    lineId
  });
  return respond(args.request, result).redirect(
    path.to.salesInvoiceDetails(invoiceId),
    { message: "Successfully deleted sales invoice line" }
  );
}

export default function DeleteSalesInvoiceLineRoute() {
  const { t } = useLingui();
  const { lineId, invoiceId } = useParams();
  const { salesInvoiceLine } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.salesInvoiceDetails(invoiceId!));

  if (!salesInvoiceLine) return null;
  if (!lineId) throw notFound("Could not find lineId");
  if (!invoiceId) throw notFound("Could not find invoiceId");

  return (
    <ConfirmDelete
      action={path.to.deleteSalesInvoiceLine(invoiceId, lineId)}
      name={t`Sales Invoice Line`}
      text={t`Are you sure you want to delete the sales invoice line for ${
        salesInvoiceLine.quantity ?? 0
      } ${salesInvoiceLine.description ?? ""}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
