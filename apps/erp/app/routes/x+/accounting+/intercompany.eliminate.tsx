// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { generateEliminations } from "~/modules/accounting/accounting.service";
import { getParams, path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // generateEliminationEntries writes to the elimination entity's ledger — a
  // synthetic company the user is not an employee of — so it must run with a
  // service-role client that bypasses RLS. Access is verified here first
  // (Intercompany at Create); the RPC re-checks group membership from userId. The
  // RPC stays SECURITY INVOKER so a direct client.rpc call from a normal user
  // runs under their own RLS and cannot post eliminations for a foreign group.
  const { client, companyGroupId, userId } = await authorize(
    request,
    Permissions.Accounting.Intercompany.Create,
    { bypassRls: true }
  );

  // Regenerate reverses the group's existing eliminations (reversing entries,
  // never deletes) and re-derives them from current capture + on-hand, so a
  // correction can re-flow without manual surgery.
  const formData = await request.formData();
  const regenerate = formData.get("regenerate") === "true";

  const result = await generateEliminations(
    client,
    companyGroupId,
    userId,
    regenerate
  );

  if (result.error) {
    throw redirect(
      `${path.to.intercompany}?${getParams(request)}`,
      await flash(
        request,
        error(result.error, "Failed to generate elimination entries")
      )
    );
  }

  throw redirect(
    `${path.to.intercompany}?${getParams(request)}`,
    await flash(
      request,
      success(
        regenerate
          ? "Elimination entries regenerated"
          : "Elimination entries generated"
      )
    )
  );
}
