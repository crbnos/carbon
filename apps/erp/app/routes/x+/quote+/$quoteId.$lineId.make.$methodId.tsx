// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { CadModel } from "~/components";
import { usePermissions } from "~/hooks";
import { MethodEditor } from "~/modules/items/ui/MethodEditor/MethodEditor";
import { QuoteMakeMethodTools } from "~/modules/sales/ui/Quotes";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, { "sales.quotes": "View" });

  const { quoteId, lineId, methodId } = params;
  if (!quoteId) throw new Error("Could not find quoteId");
  if (!lineId) throw new Error("Could not find lineId");
  if (!methodId) throw new Error("Could not find methodId");

  const root = { type: "quote" as const, id: methodId };
  const [methodDocument, methodDraft] = await Promise.all([
    api.items.getMethodDocument({ root }),
    api.items.getMethodDraft({ root })
  ]);

  if (methodDocument.error || methodDraft.error) {
    throw redirect(
      path.to.quoteLine(quoteId, lineId),
      await flash(
        request,
        error(
          methodDocument.error ?? methodDraft.error,
          "Failed to load method"
        )
      )
    );
  }

  return {
    methodDocument: methodDocument.data,
    methodDraft: methodDraft.data.draft,
    model: api.shared
      .getModelByItemId({ itemId: methodDocument.data.root.itemId })
      .then(dataOrThrow)
  };
}

export default function QuoteMakeMethodRoute() {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { methodId } = useParams();
  if (!methodId) throw new Error("Could not find methodId");

  const loaderData = useLoaderData<typeof loader>();

  return (
    <VStack spacing={4}>
      <QuoteMakeMethodTools />

      <MethodEditor
        root={{ type: "quote", id: methodId }}
        document={loaderData.methodDocument}
        draft={loaderData.methodDraft}
        isDisabled={
          !permissions.has({ "sales.quotes": "Edit" }) ||
          loaderData.methodDocument.root.status !== "Draft"
        }
        title={t`Method`}
      />
      <Suspense fallback={null}>
        <Await resolve={loaderData.model}>
          {(model) => (
            <CadModel
              key={`cad:${model.itemId}`}
              isReadOnly={!permissions.has({ "sales.quotes": "Edit" })}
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
