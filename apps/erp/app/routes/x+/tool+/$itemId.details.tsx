// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { JSONContent } from "@carbon/react";
import { Menubar, VStack } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import { Suspense } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { CadModel, DeferredFiles } from "~/components";
import { usePermissions, useRouteData } from "~/hooks";
import {
  itemManufacturingValidator,
  toolValidator
} from "~/modules/items/items.models";
import {
  getItemChangeNoticeDataOnce,
  getMakeMethodByIdOnce,
  getMakeMethodsOnce,
  getMethodCorrectionsData,
  getRevisionLock
} from "~/modules/items/items.service";
import type { ItemFile, MakeMethod, ToolSummary } from "~/modules/items/types";
import {
  ChangeNoticeDraftLockReason,
  getChangeNoticeDraftLock,
  ItemChangeNotices,
  ItemOpenChangeNoticeAlert,
  LockedHint
} from "~/modules/items/ui/ChangeNotice";
import {
  BillOfMaterial,
  BillOfProcess,
  DangerousGoodsForm,
  ItemDocuments,
  ItemNotes,
  ItemRiskRegister,
  MakeMethodTools,
  MethodCorrections
} from "~/modules/items/ui/Item";
import ItemManufacturingForm from "~/modules/items/ui/Item/ItemManufacturingForm";
import { toMethodCorrectionsProps } from "~/modules/items/ui/Item/MethodCorrections";
import type { MethodItemType, MethodType } from "~/modules/shared/types";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Parts.Tools.View,
    { bypassRls: true }
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const url = new URL(request.url);
  const requestedMethodId = url.searchParams.get("methodId");

  const [makeMethods, revisionLock, changeNoticeData] = await Promise.all([
    getMakeMethodsOnce(client, itemId, companyId),
    getRevisionLock(client, { itemId, companyId }),
    // Tool → CO traceability (4b): CO history for this tool + type labels.
    getItemChangeNoticeDataOnce(client, itemId, companyId)
  ]);
  const revisionStatus = revisionLock.revisionStatus;
  const releaseControl = revisionLock.releaseControl;
  // Include CO-owned draft methods so a revision/new-part item created by an open
  // Change Notice still shows its BOM/BOP on the item master. The draft is the same
  // makeMethod the CO edits, so the two surfaces stay in sync. Active is still
  // preferred below, so a Version CO's item keeps its live method as the default.
  const selectable = makeMethods.data ?? [];
  const makeMethod = requestedMethodId
    ? (selectable.find((m) => m.id === requestedMethodId) ??
      selectable.find((m) => m.status === "Active") ??
      selectable[0])
    : (selectable.find((m) => m.status === "Active") ?? selectable[0]);

  if (!makeMethod) {
    return {
      methodData: null,
      tags: [],
      revisionStatus,
      releaseControl,
      ...changeNoticeData
    };
  }

  const fullMethod = await getMakeMethodByIdOnce(
    client,
    makeMethod.id,
    companyId
  );
  if (fullMethod.error || !fullMethod.data) {
    return {
      methodData: null,
      tags: [],
      revisionStatus,
      releaseControl,
      ...changeNoticeData
    };
  }

  const [
    methodMaterials,
    methodOperations,
    methodCorrections,
    tags,
    toolManufacturing
  ] = await Promise.all([
    api.items.getMethodMaterialsByMakeMethod({
      makeMethodId: fullMethod.data.id
    }),
    api.items.getMethodOperationsByMakeMethodId({
      makeMethodId: fullMethod.data.id
    }),
    getMethodCorrectionsData(client, fullMethod.data.id, companyId),
    api.shared.getTagsList({ table: "operation" }),
    api.items.getItemManufacturing({ id: itemId })
  ]);

  return {
    methodData: {
      makeMethod: fullMethod.data,
      methodMaterials:
        methodMaterials.data?.map((m) => ({
          ...m,
          description: m.item?.name ?? "",
          methodType: m.methodType as MethodType,
          itemType: m.itemType as MethodItemType
        })) ?? [],
      methodOperations:
        methodOperations.data?.map((operation) => ({
          ...operation,
          workCenterId: operation.workCenterId ?? undefined,
          operationSupplierProcessId:
            operation.operationSupplierProcessId ?? undefined,
          workInstruction: operation.workInstruction as JSONContent | null
        })) ?? [],
      corrections: toMethodCorrectionsProps(methodCorrections.data),
      toolManufacturing: toolManufacturing.data
    },
    tags: tags.data ?? [],
    revisionStatus,
    releaseControl,
    ...changeNoticeData
  };
}

// The details form, and the manufacturing card (`intent=manufacturing`).
const intentForm = z.object({ intent: zfd.text(z.string().optional()) });

export async function action(args: ActionFunctionArgs) {
  const input = await validator(intentForm).request(args, {
    params: ["itemId"]
  });
  if ("invalid" in input) return input.invalid;
  const { itemId } = input.params;
  const formData = input.formData ?? new FormData();
  const { api } = await authorize(args.request);

  if (input.data.intent === "manufacturing") {
    const validation = await validator(itemManufacturingValidator).validate(
      formData
    );
    if (validation.error) return validationError(validation.error);
    const result = await api.items.updateItemManufacturing({
      ...validation.data,
      itemId,
      customFields: setCustomFields(formData)
    });
    return respond(args.request, result).redirect(path.to.toolDetails(itemId), {
      message: "Updated tool manufacturing",
      onError: path.to.tool(itemId)
    });
  }

  const validation = await validator(toolValidator).validate(formData);
  if (validation.error) return validationError(validation.error);
  const result = await api.items.updateTool({
    ...validation.data,
    id: itemId,
    customFields: setCustomFields(formData)
  });
  return respond(args.request, result).redirect(path.to.tool(itemId), {
    message: "Updated tool"
  });
}

export default function ToolDetailsRoute() {
  const { t } = useLingui();
  const { itemId } = useParams();
  if (!itemId) throw new Error("Could not find itemId");

  const permissions = usePermissions();
  const {
    methodData,
    tags,
    revisionStatus,
    releaseControl,
    changeNotices,
    changeNoticeTypes
  } = useLoaderData<typeof loader>();

  const draftLock = getChangeNoticeDraftLock(
    methodData?.makeMethod.changeOrderId,
    changeNotices
  );
  const lockReason = draftLock ? (
    <ChangeNoticeDraftLockReason lock={draftLock} />
  ) : undefined;
  const lockHint = lockReason ? <LockedHint reason={lockReason} /> : undefined;

  const toolData = useRouteData<{
    toolSummary: ToolSummary;
    files: Promise<ItemFile[]>;
    makeMethods: Promise<PostgrestResponse<MakeMethod>>;
  }>(path.to.tool(itemId));

  if (!toolData) throw new Error("Could not find tool data");

  const manufacturingInitialValues = methodData?.toolManufacturing
    ? {
        ...methodData.toolManufacturing,
        lotSize: methodData.toolManufacturing.lotSize ?? 0,
        ...getCustomFields(methodData.toolManufacturing.customFields)
      }
    : null;

  return (
    <VStack spacing={4} className="p-4">
      {permissions.is("employee") &&
        methodData &&
        ["Make", "Buy and Make"].includes(
          toolData.toolSummary?.replenishmentSystem ?? ""
        ) && (
          <Suspense fallback={<Menubar />}>
            <Await resolve={toolData?.makeMethods}>
              {(makeMethods) => (
                <MakeMethodTools
                  itemId={methodData.makeMethod.itemId}
                  makeMethods={makeMethods?.data ?? []}
                  type="Tool"
                  currentMethodId={methodData.makeMethod.id}
                />
              )}
            </Await>
          </Suspense>
        )}
      {permissions.is("employee") && (
        <ItemOpenChangeNoticeAlert changeNotices={changeNotices ?? []} />
      )}
      {permissions.is("employee") && methodData && (
        <>
          {["Make", "Buy and Make"].includes(
            toolData.toolSummary?.replenishmentSystem ?? ""
          ) && (
            <>
              {manufacturingInitialValues && (
                <ItemManufacturingForm
                  key={itemId}
                  initialValues={manufacturingInitialValues}
                  withConfiguration={false}
                />
              )}
            </>
          )}
          <ItemNotes
            id={toolData.toolSummary?.id ?? null}
            title={toolData.toolSummary?.name ?? ""}
            subTitle={toolData.toolSummary?.readableIdWithRevision ?? ""}
            notes={toolData.toolSummary?.notes as JSONContent}
          />
          {["Make", "Buy and Make"].includes(
            toolData.toolSummary?.replenishmentSystem ?? ""
          ) && (
            <>
              {/* Keyed by method version, not item: each list keeps per-version
                  state (the work instructions it edits, unsaved lines), and
                  switching versions must not carry it over. */}
              <BillOfProcess
                key={`bop:${methodData.makeMethod.id}`}
                makeMethod={methodData.makeMethod}
                // @ts-expect-error
                operations={methodData.methodOperations ?? []}
                materials={methodData.methodMaterials ?? []}
                tags={tags}
                revisionStatus={revisionStatus}
                releaseControl={releaseControl}
                isDisabled={!!draftLock}
                disabledReason={lockReason}
              />
              <BillOfMaterial
                key={`bom:${methodData.makeMethod.id}`}
                makeMethod={methodData.makeMethod}
                // @ts-expect-error
                materials={methodData.methodMaterials ?? []}
                // @ts-expect-error
                operations={methodData.methodOperations}
                replenishmentSystem={toolData.toolSummary?.replenishmentSystem}
                revisionStatus={revisionStatus}
                releaseControl={releaseControl}
                isDisabled={!!draftLock}
                disabledReason={lockReason}
              />
              <MethodCorrections
                key={`corrections:${methodData.makeMethod.id}`}
                makeMethod={methodData.makeMethod}
                {...methodData.corrections}
                routingOperations={methodData.methodOperations}
                tags={tags}
                revisionStatus={revisionStatus}
                releaseControl={releaseControl}
                isDisabled={!!draftLock}
                disabledReason={lockReason}
              />
            </>
          )}
        </>
      )}
      {permissions.is("employee") && (
        <>
          <DangerousGoodsForm itemId={itemId} type="Tool" />
          <DeferredFiles resolve={toolData?.files}>
            {(resolvedFiles) => (
              <ItemDocuments
                files={resolvedFiles}
                itemId={itemId}
                modelUpload={toolData.toolSummary ?? undefined}
                type="Tool"
                isReadOnly={!!draftLock}
                titleExtras={lockHint}
              />
            )}
          </DeferredFiles>

          <CadModel
            isReadOnly={
              !permissions.has(Permissions.Parts.Tools.Edit) || !!draftLock
            }
            metadata={{ itemId }}
            modelUpload={toolData?.toolSummary ?? null}
            title={t`CAD Model`}
            titleExtras={lockHint}
          />

          <ItemRiskRegister itemId={itemId} />
          <ItemChangeNotices
            changeNotices={changeNotices ?? []}
            types={changeNoticeTypes ?? []}
          />
        </>
      )}
    </VStack>
  );
}
