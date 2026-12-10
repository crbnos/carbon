// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { JSONContent } from "@carbon/react";
import { Alert, AlertDescription, Menubar, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import { LuLock } from "react-icons/lu";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { CadModel, DeferredFiles } from "~/components";
import { usePermissions } from "~/hooks/usePermissions";
import {
  getMethodCorrectionsData,
  getRevisionLock
} from "~/modules/items/items.service";
import {
  ChangeNoticeDraftLockReason,
  getChangeNoticeDraftLock
} from "~/modules/items/ui/ChangeNotice";
import {
  ItemDocuments,
  MakeMethodTools,
  MethodCorrections,
  ReleaseLockAlert
} from "~/modules/items/ui/Item";
import { toMethodCorrectionsProps } from "~/modules/items/ui/Item/MethodCorrections";
import { getReleaseLockFlags } from "~/modules/items/ui/Item/ReleaseLockAlert";
import { MethodEditor } from "~/modules/items/ui/MethodEditor/MethodEditor";
import type { ItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(request, {
    "parts.tools": "View"
  });

  const { itemId, makeMethodId } = params;
  if (!itemId) throw new Error("Could not find itemId");
  if (!makeMethodId) throw new Error("Could not find makeMethodId");

  const [
    makeMethod,
    methodOperations,
    tags,
    methodDocument,
    methodDraft,
    revisionLock
  ] = await Promise.all([
    api.items.getMakeMethodById({ makeMethodId }),
    api.items.getMethodOperationsByMakeMethodId({ makeMethodId }),
    api.shared.getTagsList({ table: "operation" }),
    api.items.getMethodDocument({ root: { type: "make", id: makeMethodId } }),
    api.items.getMethodDraft({ root: { type: "make", id: makeMethodId } }),
    getRevisionLock(client, { itemId, companyId })
  ]);

  if (makeMethod.error) {
    throw redirect(
      path.to.toolDetails(itemId),
      await flash(
        request,
        error(makeMethod.error, "Failed to load make method")
      )
    );
  }

  if (methodOperations.error) {
    throw redirect(
      path.to.toolDetails(itemId),
      await flash(
        request,
        error(methodOperations.error, "Failed to load method operations")
      )
    );
  }
  if (methodDocument.error || methodDraft.error) {
    throw redirect(
      path.to.toolDetails(itemId),
      await flash(
        request,
        error(
          methodDocument.error ?? methodDraft.error,
          "Failed to load method"
        )
      )
    );
  }

  // A subcomponent opens on its top-level item's route, so its type can differ
  // from the route's: the Files card checks permissions and records uploads by it.
  const [methodCorrections, subItem] = await Promise.all([
    getMethodCorrectionsData(client, makeMethodId, companyId),
    api.items.getItem({ id: makeMethod.data.itemId }).then(dataOrThrow)
  ]);

  return {
    corrections: toMethodCorrectionsProps(methodCorrections.data),
    itemType: subItem.type as ItemType,
    makeMethod: makeMethod.data,
    methodDocument: methodDocument.data,
    methodDraft: methodDraft.data.draft,
    methodOperations:
      methodOperations.data?.map((operation) => ({
        ...operation,
        description: operation.description ?? "",
        procedureId: operation.procedureId ?? undefined,
        assemblyInstructionId: operation.assemblyInstructionId ?? undefined,
        inspectionDocumentId: operation.inspectionDocumentId ?? undefined,
        operationSupplierProcessId:
          operation.operationSupplierProcessId ?? undefined,
        operationMinimumCost: operation.operationMinimumCost ?? 0,
        operationLeadTime: operation.operationLeadTime ?? 0,
        operationUnitCost: operation.operationUnitCost ?? 0,
        tags: operation.tags ?? [],
        workCenterId: operation.workCenterId ?? undefined,
        workInstruction: operation.workInstruction as JSONContent | null
      })) ?? [],
    model: api.shared
      .getModelByItemId({ itemId: makeMethod.data.itemId })
      .then(dataOrThrow),
    files: api.items
      .getItemFiles({ itemId: makeMethod.data.itemId })
      .then(dataOrThrow),
    makeMethods: api.items.getMakeMethods({ itemId: makeMethod.data.itemId }),
    tags: tags.data ?? [],
    revisionStatus: revisionLock.revisionStatus,
    releaseControl: revisionLock.releaseControl
  };
}

export default function ToolMakeMethodPage() {
  const { t } = useLingui();
  const loaderData = useLoaderData<typeof loader>();
  const permissions = usePermissions();
  const {
    makeMethod,
    makeMethods,
    methodOperations,
    tags,
    revisionStatus,
    releaseControl
  } = loaderData;

  const { itemId, makeMethodId } = useParams();
  if (!itemId) throw new Error("Could not find itemId");
  if (!makeMethodId) throw new Error("Could not find makeMethodId");

  // Hints only: the commit refuses a released or notice-owned method.
  const { isProductionRevision, isReleaseLocked } = getReleaseLockFlags({
    revisionStatus,
    releaseControl
  });
  const draftLock = getChangeNoticeDraftLock(makeMethod.changeOrderId, null);

  return (
    <VStack spacing={4} className="p-4">
      <Suspense fallback={<Menubar />}>
        <Await resolve={makeMethods}>
          {(makeMethods) => (
            <MakeMethodTools
              itemId={makeMethod.itemId}
              makeMethods={makeMethods.data ?? []}
              type="Tool"
              currentMethodId={makeMethod.id}
            />
          )}
        </Await>
      </Suspense>

      {isProductionRevision && <ReleaseLockAlert isLocked={isReleaseLocked} />}
      {draftLock && (
        <Alert variant="warning">
          <LuLock />
          <AlertDescription>
            <ChangeNoticeDraftLockReason lock={draftLock} />
          </AlertDescription>
        </Alert>
      )}
      <MethodEditor
        root={{ type: "make", id: makeMethodId }}
        document={loaderData.methodDocument}
        draft={loaderData.methodDraft}
        isDisabled={
          !permissions.has({ "parts.tools": "Edit" }) ||
          makeMethod.status !== "Draft" ||
          isReleaseLocked ||
          !!draftLock
        }
        title={t`Method`}
      />
      <MethodCorrections
        key={`corrections:${makeMethod.id}`}
        makeMethod={makeMethod}
        {...loaderData.corrections}
        routingOperations={methodOperations as never}
        tags={tags}
        revisionStatus={revisionStatus}
        releaseControl={releaseControl}
      />
      {permissions.is("employee") && (
        <DeferredFiles resolve={loaderData.files}>
          {(files) => (
            <Await resolve={loaderData.model}>
              {(model) => (
                <ItemDocuments
                  files={files}
                  itemId={makeMethod.itemId}
                  modelUpload={model}
                  type={loaderData.itemType}
                />
              )}
            </Await>
          )}
        </DeferredFiles>
      )}
      <Suspense fallback={null}>
        <Await resolve={loaderData.model}>
          {(model) => (
            <CadModel
              key={`cad:${model.itemId}`}
              isReadOnly={!permissions.has({ "parts.tools": "Edit" })}
              metadata={{
                itemId: model?.itemId ?? undefined
              }}
              modelUpload={model ?? null}
              title={t`CAD Model`}
              uploadClassName="aspect-square min-h-[420px] max-h-[70vh]"
              viewerClassName="aspect-square min-h-[420px] max-h-[70vh]"
            />
          )}
        </Await>
      </Suspense>
    </VStack>
  );
}
