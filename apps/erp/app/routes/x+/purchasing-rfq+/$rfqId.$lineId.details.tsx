// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Fragment } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { CadModel, DeferredFiles } from "~/components";
import { usePermissions, useRouteData } from "~/hooks";
import {
  isRfqLocked,
  purchasingRfqLineValidator
} from "~/modules/purchasing/purchasing.models";
import {
  getPurchasingRFQ,
  getPurchasingRFQLine,
  getSupplierInteractionLineDocuments,
  updatePurchasingRFQLine
} from "~/modules/purchasing/purchasing.service";
import type { PurchasingRFQ } from "~/modules/purchasing/types";
import { PurchasingRFQLineForm } from "~/modules/purchasing/ui/PurchasingRfq";
import {
  SupplierInteractionLineDocuments,
  SupplierInteractionLineNotes
} from "~/modules/purchasing/ui/SupplierInteraction";
import { getModelByItemId } from "~/modules/shared/shared.service";
import { setCustomFields } from "~/utils/form";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

const logger = getLogger("erp", "purchasing-rfq-line-details");

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { companyId } = await authorize(
    request,
    Permissions.Purchasing.Rfqs.View
  );

  const { rfqId, lineId } = params;
  if (!rfqId) throw new Error("Could not find rfqId");
  if (!lineId) throw new Error("Could not find lineId");

  const serviceRole = getCarbonServiceRole();

  const line = await getPurchasingRFQLine(serviceRole, lineId);

  if (line.error) {
    throw redirect(
      path.to.purchasingRfq(rfqId),
      await flash(request, error(line.error, "Failed to load line"))
    );
  }

  // The service role bypasses RLS and lineId comes from the URL: the line must
  // belong to this company and to the RFQ in the URL.
  if (
    line.data.companyId !== companyId ||
    line.data.purchasingRfqId !== rfqId
  ) {
    logger.error("Purchasing RFQ line not found for company", {
      companyId,
      rfqId,
      lineId
    });
    throw notFound("Purchasing RFQ line not found");
  }

  // purchasingRfqLines is the one line view that exposes modelPath without the
  // model's id, so read the whole row off the item instead — only when the line
  // says there is a model at all.
  const model =
    line.data?.modelPath && line.data.itemId
      ? await getModelByItemId(serviceRole, line.data.itemId)
      : null;

  return {
    line: line.data,
    model,
    files: getSupplierInteractionLineDocuments(serviceRole, companyId, lineId)
  };
};

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client: viewClient } = await authorize(
    request,
    Permissions.Purchasing.Rfqs.View
  );
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Purchasing.Rfqs.Edit
  );

  const { rfqId, lineId } = params;
  if (!rfqId) throw new Error("Could not find rfqId");
  if (!lineId) throw new Error("Could not find lineId");

  const rfq = await getPurchasingRFQ(viewClient, rfqId);
  await requireUnlocked({
    request,
    isLocked: isRfqLocked(rfq.data?.status),
    redirectTo: path.to.purchasingRfq(rfqId),
    message: "Cannot modify a locked RFQ. Reopen it first."
  });

  const formData = await request.formData();

  const validation = await validator(purchasingRfqLineValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const updateLine = await updatePurchasingRFQLine(client, {
    id: lineId,
    ...d,
    companyId,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });

  if (updateLine.error) {
    throw redirect(
      path.to.purchasingRfqLine(rfqId, lineId),
      await flash(request, error(updateLine.error, "Failed to update RFQ line"))
    );
  }

  throw redirect(path.to.purchasingRfqLine(rfqId, lineId));
}

export default function PurchasingRFQLine() {
  const { line, model, files } = useLoaderData<typeof loader>();

  const permissions = usePermissions();

  const { rfqId, lineId } = useParams();
  if (!rfqId) throw new Error("Could not find rfqId");
  if (!lineId) throw new Error("Could not find lineId");

  const rfqData = useRouteData<{
    rfqSummary: PurchasingRFQ;
  }>(path.to.purchasingRfq(rfqId));

  const isReadOnly = isRfqLocked(rfqData?.rfqSummary?.status);

  const initialValues = {
    ...line,
    id: line.id ?? undefined,
    purchasingRfqId: line.purchasingRfqId ?? "",
    description: line.description ?? "",
    itemId: line.itemId ?? "",
    quantity: line.quantity ?? [1],
    order: line.order ?? 1,
    purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode ?? "",
    inventoryUnitOfMeasureCode: line.inventoryUnitOfMeasureCode ?? "",
    conversionFactor: line.conversionFactor ?? 1,
    itemType: (line.itemType ?? "Part") as
      | "Part"
      | "Material"
      | "Tool"
      | "Consumable"
  };

  return (
    <Fragment key={lineId}>
      <PurchasingRFQLineForm key={lineId} initialValues={initialValues} />
      <SupplierInteractionLineNotes
        id={line.id}
        table="purchasingRfqLine"
        title="Notes"
        subTitle={line.itemReadableId ?? ""}
        internalNotes={line.internalNotes as JSONContent}
        externalNotes={line.externalNotes as JSONContent}
      />
      <DeferredFiles resolve={files}>
        {(resolvedFiles) => (
          <SupplierInteractionLineDocuments
            files={resolvedFiles ?? []}
            id={rfqId}
            lineId={lineId}
            type="Purchasing Request for Quote"
          />
        )}
      </DeferredFiles>
      <CadModel
        isReadOnly={
          isReadOnly || !permissions.has(Permissions.Purchasing.Rfqs.Edit)
        }
        metadata={{
          purchasingRfqLineId: line.id ?? undefined,
          itemId: line.itemId ?? undefined
        }}
        modelUpload={model}
        title="CAD Model"
        uploadClassName="aspect-square min-h-[420px] max-h-[70vh]"
        viewerClassName="aspect-square min-h-[420px] max-h-[70vh]"
      />

      <RecordOutlet />
    </Fragment>
  );
}
