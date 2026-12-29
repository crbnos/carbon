// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { data, useLoaderData } from "react-router";
import { DocumentPage, DocumentSidebar } from "~/components/DocumentPage";
import { memoPage, memoValidator } from "~/modules/invoicing/invoicing.models";
import {
  getMemo,
  getSettlementRelatedItems,
  upsertMemo
} from "~/modules/invoicing/invoicing.service";
import {
  MemoApplicationsPanel,
  MemoDocuments,
  MemoForm,
  MemoHeader
} from "~/modules/invoicing/ui";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

/**
 * The memo detail page is one shared URL (so every inbound path.to.memo(id)
 * link keeps working), but its crumb is party-aware: supplier memos are Vendor
 * Credits (AP), customer memos are Credit Memos (AR), followed by the memo id.
 */
export const handle: Handle = {
  breadcrumb: (_params: unknown, data: unknown) => {
    const memo = (
      data as
        | { memo?: { supplierId?: string | null; memoId?: string } }
        | undefined
    )?.memo;
    return [
      memo?.supplierId
        ? { breadcrumb: msg`Supplier Credits`, to: path.to.supplierCredits }
        : { breadcrumb: msg`Credit Memos`, to: path.to.creditMemos },
      { breadcrumb: memo?.memoId }
    ];
  }
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(
    data?.memo?.memoId,
    data?.memo?.supplierId ? "Supplier Credit" : "Credit Memo"
  );

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.some(
      Permissions.Invoicing.SupplierCredits.View,
      Permissions.Invoicing.CreditMemos.View
    )
  );
  const { memoId } = params;
  if (!memoId) throw notFound("Missing memoId");

  const memo = await api.invoicing.getMemo({ id: memoId });
  if (memo.error || !memo.data) {
    throw redirect(
      path.to.invoicing,
      await flash(request, error(memo.error, "Failed to load memo"))
    );
  }
  await authorize(request, { [memoPage(memo.data)]: "View" });

  const applications = await api.invoicing.getMemoApplications({ memoId });

  return {
    memo: memo.data,
    applications: applications.data ?? [],
    relatedItems: getSettlementRelatedItems(client, companyId, {
      journalId: memo.data.journalId,
      targets: (applications.data ?? []).map(({ target }) => ({
        targetSalesInvoiceId: target.type === "salesInvoice" ? target.id : null,
        targetPurchaseInvoiceId:
          target.type === "purchaseInvoice" ? target.id : null,
        targetMemoId: target.type === "memo" ? target.id : null,
        targetReimbursementId:
          target.type === "reimbursement" ? target.id : null
      })),
      salesReturnOrderId: memo.data.salesReturnOrderId,
      purchaseReturnOrderId: memo.data.purchaseReturnOrderId,
      rentalAgreementId: memo.data.rentalAgreementId
    })
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, companyGroupId, userId } = await authorize(
    request,
    Permissions.some(
      Permissions.Invoicing.SupplierCredits.Edit,
      Permissions.Invoicing.CreditMemos.Edit
    )
  );
  const { memoId } = params;
  if (!memoId) throw notFound("Missing memoId");

  const formData = await request.formData();
  const validation = await validator(memoValidator).validate(formData);
  if (validation.error) {
    return validationError(validation.error);
  }

  // Only Draft memos are editable; Posted/Voided are immutable.
  const existing = await getMemo(client, memoId, companyId);
  if (existing.error || !existing.data) {
    throw redirect(
      path.to.invoicing,
      await flash(request, error(existing.error, "Failed to load memo"))
    );
  }
  await authorize(request, { [memoPage(existing.data)]: "Edit" });
  if (existing.data.status !== "Draft") {
    throw redirect(
      path.to.memo(memoId),
      await flash(request, error(null, "Only draft memos can be edited"))
    );
  }

  const { id: _omitId, ...memoData } = validation.data;
  const update = await upsertMemo(client, {
    ...memoData,
    id: memoId,
    companyId,
    companyGroupId,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });
  if (update.error) {
    return data(
      {},
      await flash(request, error(update.error, "Failed to update memo"))
    );
  }

  throw redirect(
    path.to.memo(memoId),
    await flash(request, success("Memo updated"))
  );
}

export default function MemoDetailRoute() {
  const { memo, applications } = useLoaderData<typeof loader>();

  const initialValues = {
    id: memo.id,
    memoId: memo.memoId,
    direction: memo.direction,
    customerId: memo.customerId ?? "",
    supplierId: memo.supplierId ?? "",
    memoDate: memo.memoDate,
    currencyCode: memo.currencyCode ?? "",
    exchangeRate: Number(memo.exchangeRate ?? 1),
    // `amount` is the gross; the form edits the net and recomputes the tax.
    netAmount: round(Number(memo.amount ?? 0) - Number(memo.taxAmount ?? 0)),
    taxCodeId: memo.taxCodeId ?? "",
    taxAmount: Number(memo.taxAmount ?? 0),
    reference: memo.reference ?? "",
    notes: memo.notes ?? "",
    status: memo.status ?? undefined
  };

  // The saved tax: while the code is unchanged the form, like `upsertMemo`,
  // keeps the rate it implies (a memo made from lines with a bare percent has
  // tax and no code).
  const storedTax = {
    amount: Number(memo.amount ?? 0),
    taxAmount: Number(memo.taxAmount ?? 0),
    taxCodeId: memo.taxCodeId ?? null
  };

  const type = memo.supplierId ? "supplierCredit" : "creditMemo";

  return (
    <DocumentPage
      header={<MemoHeader />}
      sidebar={
        <DocumentSidebar
          documents={<MemoDocuments />}
          activity={{
            entityType: "memo",
            entityId: memo.id,
            refreshKey: `${memo.updatedAt ?? ""}:${memo.status}`
          }}
        />
      }
    >
      <MemoForm
        initialValues={initialValues}
        storedTax={storedTax}
        type={type}
      />
      <MemoApplicationsPanel
        rows={applications}
        currencyCode={memo.currencyCode ?? "USD"}
      />
    </DocumentPage>
  );
}
