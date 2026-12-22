// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { Onshape } from "@carbon/ee";
import type { LoaderFunctionArgs } from "react-router";
import { completeOnshapeAuthorization } from "~/modules/settings/settings.service";

export const config = {
  runtime: "nodejs"
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { userId, companyId } = await authorize(
    request,
    Permissions.Settings.Integrations.Edit
  );

  return completeOnshapeAuthorization({
    request,
    integrationId: Onshape.id,
    userId,
    companyId
  });
}
