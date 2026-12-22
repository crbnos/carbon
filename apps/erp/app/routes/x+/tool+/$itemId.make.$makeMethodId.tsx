// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { Alert, AlertDescription, Menubar, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import { LuLock } from "react-icons/lu";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { CadModel, DeferredFiles } from "~/components";
import { usePermissions } from "~/hooks/usePermissions";
import { getRevisionLock } from "~/modules/items/items.service";
import {
  ChangeNoticeDraftLockReason,
  getChangeNoticeDraftLock
} from "~/modules/items/ui/ChangeNotice";
import {
  ItemDocuments,
  MakeMethodTools,
  ReleaseLockAlert
} from "~/modules/items/ui/Item";
import { getReleaseLockFlags } from "~/modules/items/ui/Item/ReleaseLockAlert";
import { MethodSummary } from "~/modules/items/ui/MethodEditor/MethodSummary";
import type { ItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Parts.Tools.View
  );

  const { itemId, makeMethodId } = params;
  if (!itemId) throw new Error("Could not find itemId");
  if (!makeMethodId) throw new Error("Could not find makeMethodId");

  const [makeMethod, methodSummary, revisionLock] = await Promise.all([
    api.items.getMakeMethodById({ makeMethodId }),
    api.items.getMethodSummary({ root: { type: "make", id: makeMethodId } }),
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

  if (methodSummary.error) {
    throw redirect(
      path.to.toolDetails(itemId),
      await flash(request, error(methodSummary.error, "Failed to load method"))
    );
  }

  // A subcomponent opens on its top-level item's route, so its type can differ
  // from the route's: the Files card checks permissions and records uploads by it.
  const subItem = await api.items
    .getItem({ id: makeMethod.data.itemId })
    .then(dataOrThrow);

  return {
    itemType: subItem.type as ItemType,
    makeMethod: makeMethod.data,
    methodSummary: methodSummary.data,
    model: api.shared
      .getModelByItemId({ itemId: makeMethod.data.itemId })
      .then(dataOrThrow),
    files: api.items
      .getItemFiles({ itemId: makeMethod.data.itemId })
      .then(dataOrThrow),
    makeMethods: api.items.getMakeMethods({ itemId: makeMethod.data.itemId }),
    revisionStatus: revisionLock.revisionStatus,
    releaseControl: revisionLock.releaseControl
  };
}

export default function ToolMakeMethodPage() {
  const { t } = useLingui();
  const loaderData = useLoaderData<typeof loader>();
  const permissions = usePermissions();
  const { makeMethod, makeMethods, revisionStatus, releaseControl } =
    loaderData;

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
      <MethodSummary
        root={{ type: "make", id: makeMethodId }}
        summary={loaderData.methodSummary}
        isDisabled={
          !permissions.has(Permissions.Parts.Tools.Edit) ||
          makeMethod.status !== "Draft" ||
          isReleaseLocked ||
          !!draftLock
        }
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
              isReadOnly={!permissions.has(Permissions.Parts.Tools.Edit)}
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
