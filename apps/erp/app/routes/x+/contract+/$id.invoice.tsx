// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { batchTrigger } from "@carbon/jobs";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { contractAutomationGate } from "~/modules/sales/sales.models";
import type { DraftedContractInvoice } from "~/modules/sales/sales.service";
import {
  generateContractInvoicesNow,
  getContract
} from "~/modules/sales/sales.service";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  // Drafts sales invoices, so the invoicing permission is required too.
  const { client, companyId, userId } = await authorize(
    request,
    contractAutomationGate
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const contract = await getContract(client, id, companyId);
  if (contract.error || contract.data?.companyId !== companyId) {
    throw redirect(
      path.to.contracts,
      await flash(request, error(contract.error, "Contract not found"))
    );
  }

  if (contract.data.status !== "Active") {
    throw redirect(
      requestReferrer(request) ?? path.to.contractDetails(id),
      await flash(
        request,
        error(null, "Only an active contract can be invoiced")
      )
    );
  }

  const timeZone = await getCompanyTimeZone(client, companyId);

  let invoices: DraftedContractInvoice[];
  let invoiceIds: string[];
  try {
    ({ invoices, invoiceIds } = await generateContractInvoicesNow(
      getDatabaseClient(),
      {
        companyId,
        asOf: datetime.today(timeZone).toString(),
        customerContractId: id,
        userId,
        billingBasis: contract.data.billingBasis ?? "Schedule"
      }
    ));
  } catch (err) {
    throw redirect(
      requestReferrer(request) ?? path.to.contractDetails(id),
      await flash(
        request,
        error(
          err,
          err instanceof Error ? err.message : "Failed to generate invoices"
        )
      )
    );
  }

  if (invoiceIds.length === 0) {
    throw redirect(
      requestReferrer(request) ?? path.to.contractDetails(id),
      await flash(request, success("Nothing is due on this contract yet"))
    );
  }

  // Held invoices and Draft Only stay drafts; the rest post (and email, or
  // send via Stripe) in the background via carbon/invoice.automate.
  const toAutomate = invoices.filter(
    (i) => i.mode !== "Draft Only" && !i.holdReason
  );
  if (toAutomate.length > 0) {
    await batchTrigger(
      "invoice-automate",
      toAutomate.map((i) => ({
        payload: {
          companyId,
          invoiceId: i.invoiceId,
          mode: i.mode,
          contractId: id
        }
      }))
    );

    throw redirect(
      requestReferrer(request) ?? path.to.contractDetails(id),
      await flash(
        request,
        success(
          `Drafted ${invoiceIds.length} invoice(s); posting ${toAutomate.length} automatically`
        )
      )
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.contractDetails(id),
    await flash(
      request,
      success(
        invoiceIds.length === 1
          ? "Drafted 1 contract invoice"
          : `Drafted ${invoiceIds.length} contract invoices`
      )
    )
  );
}
