// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Finishes.View);

  if (!params.substanceId) {
    return data({ error: "Substance ID is required" }, { status: 400 });
  }

  return await api.items.getMaterialFinishList({
    materialSubstanceId: params.substanceId
  });
}
