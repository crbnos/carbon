// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { database } from "@carbon/database/postgrest";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  UNIT_OF_MEASURE_TAKEN,
  unitOfMeasureValidator
} from "~/modules/items/items.models";
import { upsertUnitOfMeasure } from "~/modules/items/items.service";
import { UnitOfMeasureForm } from "~/modules/items/ui/UnitOfMeasure";
import { setCustomFields } from "~/utils/form";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Parts.Units.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Units.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(unitOfMeasureValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertUnitOfMeasure = await upsertUnitOfMeasure(database(client), {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertUnitOfMeasure.isErr()) {
    const { error: failure } = insertUnitOfMeasure;
    return data(
      {},
      await flash(
        request,
        error(
          failure,
          failure.kind === "duplicate"
            ? UNIT_OF_MEASURE_TAKEN
            : "Failed to insert unit of measure"
        )
      )
    );
  }

  // The modal's form reads `{ data, error }` (`UnitOfMeasureForm`); the
  // picker that opened it selects the new unit by its code.
  return modal
    ? data(
        {
          data: {
            id: insertUnitOfMeasure.value.id,
            code: d.code,
            name: d.name
          },
          error: null
        },
        { status: 201 }
      )
    : redirect(
        `${path.to.uoms}?${getParams(request)}`,
        await flash(request, success("Unit of measure created"))
      );
}

export default function NewUnitOfMeasuresRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: "",
    code: "",
    active: true
  };

  return (
    <UnitOfMeasureForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
