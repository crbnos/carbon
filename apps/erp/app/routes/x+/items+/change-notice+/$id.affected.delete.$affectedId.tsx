// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  removeChangeNoticeAffectedItem,
  requireChangeNoticeChildRoute,
  requireEditableChangeNoticeRoute
} from "~/modules/items/items.service";
import { getDatabaseClient } from "~/services/database.server";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.ChangeNotices.Full
  );

  const { id: changeNoticeId, affectedId } = params;
  if (!changeNoticeId) throw new Error("Could not find id");
  if (!affectedId) throw new Error("Could not find affectedId");
  const locked = await requireEditableChangeNoticeRoute(request, {
    client,
    changeNoticeId,
    companyId,
    scope: "engineering"
  });
  if (locked) return locked;

  const owned = await requireChangeNoticeChildRoute(request, {
    client,
    table: "changeOrderAffectedItem",
    id: affectedId,
    changeNoticeId,
    companyId
  });
  if (owned) return owned;

  const remove = await removeChangeNoticeAffectedItem(
    client,
    getDatabaseClient(),
    affectedId,
    companyId
  );

  if (remove.error) {
    return data(
      { success: false },
      await flash(
        request,
        error(remove.error, "Failed to remove affected item")
      )
    );
  }

  return { success: true };
}
