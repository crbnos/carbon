// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { runIntercompanyMatching } from "~/modules/accounting/accounting.service";
import { getParams, path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyGroupId } = await authorize(
    request,
    Permissions.Accounting.Intercompany.Create
  );

  const result = await runIntercompanyMatching(client, companyGroupId);

  if (result.error) {
    throw redirect(
      `${path.to.intercompany}?${getParams(request)}`,
      await flash(request, error(result.error, "Failed to run IC matching"))
    );
  }

  const matched = (result.data ?? []).filter(
    (r: any) => r.status === "Matched"
  ).length;
  const unmatched = (result.data ?? []).filter(
    (r: any) => r.status === "Unmatched"
  ).length;

  throw redirect(
    `${path.to.intercompany}?${getParams(request)}`,
    await flash(
      request,
      success(`Matching complete: ${matched} matched, ${unmatched} unmatched`)
    )
  );
}
