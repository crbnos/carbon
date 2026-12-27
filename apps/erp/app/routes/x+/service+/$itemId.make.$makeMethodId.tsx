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
import { Suspense } from "react";
import { LuLock } from "react-icons/lu";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { DeferredFiles } from "~/components";
import { usePermissions } from "~/hooks";
import {
  ChangeNoticeDraftLockReason,
  getChangeNoticeDraftLock
} from "~/modules/items/ui/ChangeNotice";
import { ItemDocuments, MakeMethodTools } from "~/modules/items/ui/Item";
import { MethodSummary } from "~/modules/items/ui/MethodEditor/MethodSummary";
import type { ItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Services.View);

  const { itemId, makeMethodId } = params;
  if (!itemId) throw new Error("Could not find itemId");
  if (!makeMethodId) throw new Error("Could not find makeMethodId");

  const [makeMethod, methodSummary] = await Promise.all([
    api.items.getMakeMethodById({ makeMethodId }),
    api.items.getMethodSummary({ root: { type: "make", id: makeMethodId } })
  ]);

  if (makeMethod.error) {
    throw redirect(
      path.to.serviceDetails(itemId),
      await flash(
        request,
        error(makeMethod.error, "Failed to load make method")
      )
    );
  }

  if (methodSummary.error) {
    throw redirect(
      path.to.serviceDetails(itemId),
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
    files: api.items
      .getItemFiles({ itemId: makeMethod.data.itemId })
      .then(dataOrThrow),
    makeMethods: api.items.getMakeMethods({ itemId: makeMethod.data.itemId })
  };
}

export default function ServiceMakeMethodPage() {
  const loaderData = useLoaderData<typeof loader>();
  const permissions = usePermissions();
  const { makeMethod, makeMethods } = loaderData;

  const { itemId, makeMethodId } = useParams();
  if (!itemId) throw new Error("Could not find itemId");
  if (!makeMethodId) throw new Error("Could not find makeMethodId");

  // A hint only: the commit refuses a notice-owned method.
  const draftLock = getChangeNoticeDraftLock(makeMethod.changeOrderId, null);

  return (
    <VStack spacing={4} className="p-4">
      <Suspense fallback={<Menubar />}>
        <Await resolve={makeMethods}>
          {(makeMethods) => (
            <MakeMethodTools
              itemId={makeMethod.itemId}
              makeMethods={makeMethods.data ?? []}
              type="Service"
              currentMethodId={makeMethod.id}
            />
          )}
        </Await>
      </Suspense>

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
          !permissions.has(Permissions.Parts.Services.Edit) ||
          makeMethod.status !== "Draft" ||
          !!draftLock
        }
      />
      {permissions.is("employee") && (
        <DeferredFiles resolve={loaderData.files}>
          {(files) => (
            <ItemDocuments
              files={files}
              itemId={makeMethod.itemId}
              type={loaderData.itemType}
            />
          )}
        </DeferredFiles>
      )}
    </VStack>
  );
}
