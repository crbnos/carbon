// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { database } from "@carbon/database/postgrest";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import {
  deleteUnitOfMeasure,
  getUnitOfMeasureUsage
} from "~/modules/items/items.service";
import { getParams, path } from "~/utils/path";
import { camelCaseToWords } from "~/utils/string";

// "purchase order line (12), item (4)" — humanized table names, no lookup to maintain.
function describeUsage(usage: { tableName: string; count: number }[]) {
  return usage
    .map(
      (u) =>
        `${camelCaseToWords(u.tableName).trim().toLowerCase()} (${u.count})`
    )
    .join(", ");
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Units.View);

  const { uomId } = params;
  if (!uomId) throw notFound("uomId not found");

  const unitOfMeasure = await api.items.getUnitOfMeasure({ id: uomId });
  if (unitOfMeasure.error) {
    throw redirect(
      `${path.to.uoms}?${getParams(request)}`,
      await flash(
        request,
        error(unitOfMeasure.error, "Failed to get unit of measure")
      )
    );
  }

  // Checked up front so the modal can explain before the DB guard has to.
  const usage = await api.items.getUnitOfMeasureUsage({ id: uomId });
  if (usage.error) {
    throw redirect(
      `${path.to.uoms}?${getParams(request)}`,
      await flash(
        request,
        error(usage.error, "Failed to check where the unit of measure is used")
      )
    );
  }

  return {
    unitOfMeasure: unitOfMeasure.data,
    usage: usage.data ?? []
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(request, Permissions.Parts.Units.Full);

  const { uomId } = params;
  if (!uomId) {
    throw redirect(
      path.to.uoms,
      await flash(request, error(null, "Failed to get an unit of measure id"))
    );
  }

  // Re-checked: the code may have been put on a document while the modal was open.
  const db = database(client);
  const usage = await getUnitOfMeasureUsage(db, uomId);
  if (usage.isErr()) {
    throw redirect(
      path.to.uoms,
      await flash(
        request,
        error(usage.error, "Failed to check where the unit of measure is used")
      )
    );
  }

  const inUse = usage.value;
  if (inUse.length > 0) {
    throw redirect(
      path.to.uoms,
      await flash(
        request,
        error(
          null,
          `Cannot delete a unit of measure that is in use: ${describeUsage(inUse)}`
        )
      )
    );
  }

  const deleted = await deleteUnitOfMeasure(db, uomId);
  if (deleted.isErr()) {
    throw redirect(
      path.to.uoms,
      await flash(
        request,
        // The trigger's refusal names the referencing tables — show it.
        error(deleted.error, "Failed to delete unit of measure")
      )
    );
  }

  throw redirect(
    path.to.uoms,
    await flash(request, success("Successfully deleted unit of measure"))
  );
}

export default function DeleteUnitOfMeasureRoute() {
  const { uomId } = useParams();
  const { unitOfMeasure, usage } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.uoms);
  const { t } = useLingui();

  if (!unitOfMeasure) return null;
  if (!uomId) throw notFound("uomId not found");

  const isInUse = usage.length > 0;
  const where = describeUsage(usage);

  return (
    <ConfirmDelete
      action={path.to.deleteUom(uomId)}
      name={unitOfMeasure.name}
      isDisabled={isInUse}
      text={
        isInUse
          ? t`${unitOfMeasure.name} cannot be deleted because it is still in use by ${where}. Change those records to a different unit of measure first.`
          : t`Are you sure you want to delete the unit of measure: ${unitOfMeasure.name}? This cannot be undone.`
      }
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
