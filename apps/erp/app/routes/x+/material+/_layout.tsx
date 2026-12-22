// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import type { Handle } from "~/utils/handle";
import { moduleMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export { RouteErrorBoundary as ErrorBoundary } from "@carbon/react/ErrorBoundary";

export const meta = moduleMeta("Materials");

export const handle: Handle = {
  breadcrumb: msg`Items`,
  to: path.to.items
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Materials.View);

  const [unitOfMeasures, locations, forms, substances] = await Promise.all([
    api.items.getUnitOfMeasuresList({}),
    api.resources.getLocationsList({}),
    api.items.getMaterialFormsList({}),
    api.items.getMaterialSubstancesList({})
  ]);

  return {
    locations: locations?.data ?? [],
    unitOfMeasures: unitOfMeasures?.data ?? [],
    forms: forms?.data ?? [],
    substances: substances?.data ?? []
  };
}

export default function MaterialRoute() {
  return <RecordOutlet />;
}
