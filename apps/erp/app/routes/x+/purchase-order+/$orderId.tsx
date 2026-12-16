// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { getCompanyTimeZone } from "@carbon/database";
import { getPurchaseOrderDisplayId } from "@carbon/documents/utils";
import {
  canApproveRequest,
  canCancelRequest,
  getAdminApprovers,
  getLatestApprovalRequestForDocument
} from "@carbon/ee/approvals.server";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { RecordOutlet, VStack } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import { redirect } from "@carbon/utils/redirect";
import { isOwnSignaturePath } from "@carbon/utils/signature";
import { msg } from "@lingui/core/macro";
import type { FileObject } from "@supabase/storage-js";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { useParams } from "react-router";
import { PanelProvider, ResizablePanels } from "~/components/Layout/Panels";
import { getCurrencyByCode } from "~/modules/accounting/accounting.service";
import { purchaseOrderApprovalValidator } from "~/modules/purchasing/purchasing.models";
import {
  getDefaultAttachmentsForPO,
  getPendingPurchaseOrderForceDeleteRequest,
  getPurchaseOrderApproval,
  getSupplierInteractionDocuments,
  withoutStoredPurchaseOrderPdfs
} from "~/modules/purchasing/purchasing.service";
import {
  PurchaseOrderExplorer,
  PurchaseOrderForceDeleteBanner,
  PurchaseOrderHeader,
  PurchaseOrderProperties
} from "~/modules/purchasing/ui/PurchaseOrder";
import { getCompanySettings } from "~/modules/settings/settings.service";
import { forceDeleteApproval } from "~/modules/shared/shared.models";
import { getDatabaseClient } from "~/services/database.server";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

const logger = getLogger("erp", "purchase-order");

export const handle: Handle = {
  appBarSubtitle: msg`Purchase Order`,
  realtime: [
    { table: "purchaseOrder", column: "id", param: "orderId" },
    { table: "purchaseOrderLine", column: "purchaseOrderId", param: "orderId" },
    {
      // Receipts and invoices of this order share its supplier interaction
      // (`usePurchaseOrder`, `getSupplierInteraction`).
      table: "receipt",
      filter: ({ data }) =>
        data?.purchaseOrder?.supplierInteractionId
          ? `supplierInteractionId=eq.${data.purchaseOrder.supplierInteractionId}`
          : undefined
    },
    {
      table: "purchaseInvoice",
      filter: ({ data }) =>
        data?.purchaseOrder?.supplierInteractionId
          ? `supplierInteractionId=eq.${data.purchaseOrder.supplierInteractionId}`
          : undefined
    }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Orders`, to: path.to.purchaseOrders },
    (data) => data?.purchaseOrder?.purchaseOrderId
  )
};

export async function action(args: ActionFunctionArgs) {
  const input = await validator(purchaseOrderApprovalValidator).request(args, {
    params: ["orderId"]
  });
  if ("invalid" in input) return input.invalid;
  const { orderId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.purchasing.decidePurchaseOrderApproval({
    ...input.data,
    purchaseOrderId: orderId,
    locale: getPreferenceHeaders(args.request).locale
  });
  // A rejection whose approved version could not be put back still stands;
  // it is flashed as a failure so the approver sees the order needs fixing.
  const warning = result.data?.warning;
  return respond(
    args.request,
    warning ? { error: { message: warning } } : result
  ).redirect(path.to.purchaseOrderDetails(orderId), {
    message: `Approval request ${input.data.decision.toLowerCase()} successfully`
  });
}

const toAttachments = (docs: FileObject[], folder: string) =>
  docs.map((d) => ({
    source: "po" as const,
    name: d.name,
    size:
      (d.metadata as { size?: number } | null | undefined)?.size != null
        ? Math.round(((d.metadata as { size?: number }).size as number) / 1024)
        : null,
    path: `${folder}/${d.name}`
  }));

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(getPurchaseOrderDisplayId(data?.purchaseOrder), "Purchase Order");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, companyGroupId, userId, api } = await authorize(
    request,
    { "purchasing.purchaseOrders": "View" },
    { bypassRls: true }
  );

  const { orderId } = params;
  if (!orderId) throw new Error("Could not find orderId");

  const [purchaseOrder, lines, purchaseOrderDelivery] = await Promise.all([
    api.purchasing.getPurchaseOrder({ purchaseOrderId: orderId }),
    api.purchasing.getPurchaseOrderLines({ purchaseOrderId: orderId }),
    api.purchasing.getPurchaseOrderDelivery({ purchaseOrderId: orderId })
  ]);

  if (purchaseOrder.data?.companyId !== companyId) {
    throw redirect(
      path.to.purchaseOrders,
      await flash(
        request,
        error(null, "You are not authorized to view this purchase order")
      )
    );
  }

  if (purchaseOrder.error) {
    throw redirect(
      path.to.items,
      await flash(
        request,
        error(purchaseOrder.error, "Failed to load purchaseOrder")
      )
    );
  }

  if (companyId !== purchaseOrder.data?.companyId) {
    throw redirect(path.to.purchaseOrders);
  }

  const serviceRole = getCarbonServiceRole();
  // The tax a new line takes: the supplier's code (or bare percent), on the
  // order's date.
  const taxDate =
    purchaseOrder.data?.orderDate ??
    datetime.today(await getCompanyTimeZone(client, companyId)).toString();
  const db = getDatabaseClient();
  const [
    supplier,
    interaction,
    approvalRequest,
    companySettings,
    approval,
    currency,
    adminApprovers,
    forceDeleteRequest,
    forceDeleteReceipts,
    resolvedTax
  ] = await Promise.all([
    purchaseOrder.data?.supplierId
      ? api.purchasing.getSupplier({
          supplierId: purchaseOrder.data.supplierId
        })
      : null,
    api.purchasing.getSupplierInteraction({
      opportunityId: purchaseOrder.data.supplierInteractionId
    }),
    // Only fetch approval request if status is "Needs Approval"
    purchaseOrder.data?.status === "Needs Approval"
      ? getLatestApprovalRequestForDocument(
          serviceRole,
          "purchaseOrder",
          orderId
        )
      : Promise.resolve({ data: null, error: null }),
    getCompanySettings(serviceRole, companyId),
    // Who approved it, for the properties panel.
    getCompanyTimeZone(serviceRole, companyId).then((timezone) =>
      getPurchaseOrderApproval(serviceRole, {
        companyId,
        purchaseOrderId: orderId,
        timezone
      })
    ),
    purchaseOrder.data?.currencyCode
      ? getCurrencyByCode(
          serviceRole,
          companyGroupId,
          purchaseOrder.data.currencyCode
        )
      : null,
    // The Admin force-delete override (`$orderId.force-delete.tsx`).
    getAdminApprovers(serviceRole, companyId, userId).catch(() => ({
      isAdmin: false,
      names: new Map<string, string>()
    })),
    getPendingPurchaseOrderForceDeleteRequest(db, {
      companyId,
      purchaseOrderId: orderId
    }),
    // The receipts a force delete reverses, named in its modal and banner.
    api.purchasing.getPurchaseOrderForceDeleteReceipts({
      purchaseOrderId: orderId
    }),
    api.accounting.resolveLineTaxes({
      source: "purchase",
      supplierId: purchaseOrder.data?.supplierId,
      date: taxDate
    })
  ]);

  const defaultCc = supplier?.data?.defaultCc?.length
    ? supplier.data.defaultCc
    : (companySettings.data?.defaultSupplierCc ?? []);

  // Check if user can approve the request
  let canApprove = false;
  let approvalNeedsSignature = false;
  let canReopen = true; // Default to true (no approval request = can reopen)
  let canDelete = true; // Default to true (no approval request = can delete)

  if (
    approvalRequest.data &&
    purchaseOrder.data?.status === "Needs Approval" &&
    approvalRequest.data.status === "Pending" &&
    approvalRequest.data.requestedBy
  ) {
    const requestedBy = approvalRequest.data.requestedBy;
    const status = approvalRequest.data.status;

    canApprove = await canApproveRequest(
      serviceRole,
      {
        amount: approvalRequest.data.amount,
        documentType: approvalRequest.data.documentType,
        companyId: approvalRequest.data.companyId
      },
      userId
    );

    // With the setting on, an approver with no signature is sent to add one
    // first. approveRequest refuses them anyway; this only spares the round trip.
    if (
      canApprove &&
      companySettings.data?.requirePurchaseOrderApprovalSignature
    ) {
      const approver = await client
        .from("user")
        .select("signaturePath")
        .eq("id", userId)
        .single();
      approvalNeedsSignature = !isOwnSignaturePath(
        userId,
        approver.data?.signaturePath
      );
    }

    // Check if user can reopen: must be requester OR approver
    const isRequester = canCancelRequest(
      {
        requestedBy,
        status
      },
      userId
    );
    const isApprover = canApprove;
    canReopen = isRequester || isApprover;

    // Check if user can delete: only requester can delete POs in "Needs Approval"
    // Approvers should reject instead, normal users have no permission
    canDelete = isRequester;
  }

  const itemIds = Array.from(
    new Set(
      (lines.data ?? []).map((l) => l.itemId).filter((id): id is string => !!id)
    )
  );
  const supplierInteractionId = purchaseOrder.data?.supplierInteractionId;
  // One listing feeds both the documents panel and the attachment list, and
  // neither holds up the page. The attachment list leaves out the stored PO
  // PDFs, as the finalize email does: it attaches this order's new PDF itself.
  const files = supplierInteractionId
    ? getSupplierInteractionDocuments(
        serviceRole,
        companyId,
        supplierInteractionId
      )
    : Promise.resolve([]);
  const resolvedAttachments = Promise.all([
    getDefaultAttachmentsForPO(serviceRole, {
      companyId,
      supplierId: purchaseOrder.data?.supplierId ?? null,
      itemIds
    }),
    supplierInteractionId
      ? files.then((docs) =>
          withoutStoredPurchaseOrderPdfs(
            serviceRole,
            companyId,
            supplierInteractionId,
            docs
          )
        )
      : files
  ])
    .then(([defaults, adHocDocs]) => [
      ...defaults,
      ...toAttachments(
        adHocDocs,
        `${companyId}/supplier-interaction/${supplierInteractionId}`
      )
    ])
    .catch((error) => {
      logger.error("Failed to resolve purchase order attachments", {
        companyId,
        orderId,
        error
      });
      return [];
    });
  return {
    purchaseOrder: purchaseOrder.data,
    purchaseOrderDelivery: purchaseOrderDelivery.data,
    currency: currency?.data ?? null,
    lines: lines.data ?? [],
    files,
    interaction: interaction?.data,
    supplier: supplier?.data ?? null,
    approvalRequest: approvalRequest.data,
    approval,
    canApprove,
    approvalNeedsSignature,
    canReopen,
    canDelete,
    isAdmin: adminApprovers.isAdmin,
    forceDeleteApproval: forceDeleteApproval(
      adminApprovers.names,
      forceDeleteRequest?.requestedBy ?? userId,
      userId,
      forceDeleteRequest?.approverId
    ),
    forceDeleteRequest,
    // A failed read must not show an Admin "no receipts to reverse".
    forceDeleteReceipts: dataOrThrow(forceDeleteReceipts).map(
      (receipt) => receipt.readableId
    ),
    defaultCc,
    resolvedAttachments,
    resolvedTax: resolvedTax.data,
    taxDate
  };
}

export default function PurchaseOrderRoute() {
  const params = useParams();
  const { orderId } = params;
  if (!orderId) throw new Error("Could not find orderId");

  return (
    <PanelProvider>
      <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
        <PurchaseOrderHeader />
        <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
          <div className="flex flex-grow overflow-hidden">
            <ResizablePanels
              explorer={<PurchaseOrderExplorer />}
              content={
                <div className="bg-card h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent w-full">
                  <VStack spacing={4} className="p-4">
                    <PurchaseOrderForceDeleteBanner />
                    <RecordOutlet />
                  </VStack>
                </div>
              }
              properties={<PurchaseOrderProperties key={orderId} />}
            />
          </div>
        </div>
      </div>
    </PanelProvider>
  );
}
