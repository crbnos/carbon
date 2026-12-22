// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { deleteSupplier } from "~/modules/purchasing/purchasing.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(
    request,
    Permissions.Purchasing.Suppliers.Full
  );

  const { supplierId } = params;
  if (!supplierId) throw new Error("Could not find supplierId");

  const supplierDelete = await deleteSupplier(client, supplierId);

  if (supplierDelete.error) {
    return data(
      path.to.suppliers,
      await flash(
        request,
        error(supplierDelete.error, "Failed to delete the supplier")
      )
    );
  }

  throw redirect(path.to.suppliers);
}
