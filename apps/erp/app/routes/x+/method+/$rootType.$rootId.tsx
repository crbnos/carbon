// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { ITEM_TYPE_PAGES } from "@carbon/database/access";
import { jobStatus } from "@carbon/database/lifecycle";
import { Badge, Button } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuArrowLeft } from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { Link, useLoaderData } from "react-router";
import { usePermissions } from "~/hooks";
import { methodRootValidator } from "~/modules/items/items.models";
import { getRevisionLock } from "~/modules/items/items.service";
import {
  type MethodDocumentJson,
  methodDocumentFromJson
} from "~/modules/items/items.utils";
import { getReleaseLockFlags } from "~/modules/items/ui/Item/ReleaseLockAlert";
import { MethodEditorStoreProvider } from "~/modules/items/ui/MethodEditor/state/hooks";
import { Workspace } from "~/modules/items/ui/MethodEditor/Workspace";
import type { Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  appBarSubtitle: msg`Method`
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.document.root.readableId, "Method");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const parsed = methodRootValidator.safeParse({
    type: params.rootType,
    id: params.rootId
  });
  if (!parsed.success) throw new Response("Method not found", { status: 404 });
  const root = parsed.data;

  // The operations gate by the root: the item's page, the quote's or the job's.
  const { api, client, companyId } = await authorize(request);
  const [document, draft] = await Promise.all([
    api.items.getMethodDocument({ root }),
    api.items.getMethodDraft({ root })
  ]);
  if (document.error || draft.error) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(document.error ?? draft.error, "Failed to load method")
      )
    );
  }

  // Hints only: a commit refuses a released method or one a change notice owns.
  let lockReason: "released" | "changeNotice" | null = null;
  if (root.type === "make") {
    const [revisionLock, makeMethod] = await Promise.all([
      getRevisionLock(client, { itemId: document.data.root.itemId, companyId }),
      api.items.getMakeMethodById({ makeMethodId: root.id })
    ]);
    if (getReleaseLockFlags(revisionLock).isReleaseLocked)
      lockReason = "released";
    else if (makeMethod.data?.changeOrderId) lockReason = "changeNotice";
  }

  return {
    root,
    document: document.data,
    draft: draft.data.draft,
    lockReason
  };
}

export default function MethodRoute() {
  const { t } = useLingui();
  const { root, document, draft, lockReason } = useLoaderData<typeof loader>();
  const permissions = usePermissions();
  const head = document.root;

  const page =
    root.type === "quote"
      ? "sales.quotes"
      : root.type === "job"
        ? "production.jobs"
        : (ITEM_TYPE_PAGES[head.itemType ?? ""] ?? "parts.parts");
  const lockedStatus =
    root.type === "job"
      ? jobStatus.is("locked", head.status as never)
      : head.status !== "Draft";
  const reason = !permissions.has({ [page]: "Edit" })
    ? t`You can view this method but not change it.`
    : lockReason === "released"
      ? t`This revision is released to production. Make a new revision to change it.`
      : lockReason === "changeNotice"
        ? t`A change notice owns this method. Change it through the notice.`
        : lockedStatus
          ? t`This method is ${head.status}, so it is read only.`
          : null;

  return (
    <MethodEditorStoreProvider
      key={`${root.type}:${root.id}`}
      root={root}
      head={methodDocumentFromJson(document)}
      draft={draft}
    >
      <Workspace
        title={head.readableId}
        status={
          <Badge variant="secondary">
            {head.version === null ? (
              head.status
            ) : (
              <Trans>
                Version {head.version} · {head.status}
              </Trans>
            )}
          </Badge>
        }
        isDisabled={reason !== null}
        lockReason={reason ?? undefined}
        actions={
          <Button variant="ghost" leftIcon={<LuArrowLeft />} asChild>
            <Link to={backTo(root, head)}>
              <Trans>Back</Trans>
            </Link>
          </Button>
        }
      />
    </MethodEditorStoreProvider>
  );
}

function backTo(
  root: { type: "make" | "quote" | "job"; id: string },
  head: MethodDocumentJson["root"]
) {
  if (root.type === "job")
    return path.to.jobMakeMethod(head.scope.jobId, root.id);
  if (root.type === "quote")
    return path.to.quoteLineMakeMethod(
      head.scope.quoteId,
      head.scope.quoteLineId,
      root.id
    );
  if (head.itemType === "Tool") return path.to.toolMake(head.itemId, root.id);
  if (head.itemType === "Service")
    return path.to.serviceMake(head.itemId, root.id);
  return path.to.partMake(head.itemId, root.id);
}
