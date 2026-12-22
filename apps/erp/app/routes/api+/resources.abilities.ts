// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { cachedClientLoader } from "@carbon/query/cache";
import type { LoaderFunctionArgs } from "react-router";
import { getAbilitiesList } from "~/modules/resources/resources.service";

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Resources.Abilities.View
  );
  return await getAbilitiesList(client, companyId);
}

export const clientLoader = cachedClientLoader<typeof loader>();
