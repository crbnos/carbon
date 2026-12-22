// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { CadModel } from "~/components";
import { usePermissions } from "~/hooks";
import { MethodSummary } from "~/modules/items/ui/MethodEditor/MethodSummary";
import { QuoteMakeMethodTools } from "~/modules/sales/ui/Quotes";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.Quotes.View);

  const { quoteId, lineId, methodId } = params;
  if (!quoteId) throw new Error("Could not find quoteId");
  if (!lineId) throw new Error("Could not find lineId");
  if (!methodId) throw new Error("Could not find methodId");

  const root = { type: "quote" as const, id: methodId };
  const methodSummary = await api.items.getMethodSummary({ root });

  if (methodSummary.error) {
    throw redirect(
      path.to.quoteLine(quoteId, lineId),
      await flash(request, error(methodSummary.error, "Failed to load method"))
    );
  }

  return {
    methodSummary: methodSummary.data,
    model: api.shared
      .getModelByItemId({ itemId: methodSummary.data.itemId })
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

      <MethodSummary
        root={{ type: "quote", id: methodId }}
        summary={loaderData.methodSummary}
        isDisabled={
          !permissions.has(Permissions.Sales.Quotes.Edit) ||
          loaderData.methodSummary.status !== "Draft"
        }
      />
      <Suspense fallback={null}>
        <Await resolve={loaderData.model}>
          {(model) => (
            <CadModel
              key={`cad:${model.itemId}`}
              isReadOnly={!permissions.has(Permissions.Sales.Quotes.Edit)}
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
