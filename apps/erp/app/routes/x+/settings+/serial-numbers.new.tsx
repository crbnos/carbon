// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { itemSerialSequenceValidator } from "~/modules/settings/settings.models";
import {
  getItemSerialSequences,
  upsertItemSerialSequence
} from "~/modules/settings/settings.service";
import { ItemSerialSequenceForm } from "~/modules/settings/ui";
import { SINGLE_LOAD_LIMIT } from "~/utils/pagination";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.SerialNumbers.Create
  );
  // Items that already have a sequence can't get a second one.
  const existing = await getItemSerialSequences(client, companyId, {
    search: null,
    limit: SINGLE_LOAD_LIMIT,
    offset: 0,
    sorts: [],
    filters: []
  });

  return {
    configuredItemIds: (existing.data ?? [])
      .map((s) => s.itemId)
      .filter((id): id is string => id !== null)
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Settings.SerialNumbers.Create
  );

  const validation = await validator(itemSerialSequenceValidator).validate(
    await request.formData()
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, ...d } = validation.data;

  const create = await upsertItemSerialSequence(client, {
    ...d,
    companyId,
    createdBy: userId
  });

  if (create.error) {
    return data(
      {},
      await flash(
        request,
        error(create.error, "Failed to create serial number")
      )
    );
  }

  throw redirect(
    path.to.serialNumberSequences,
    await flash(request, success("Created serial number"))
  );
}

export default function NewSerialNumberRoute() {
  const { configuredItemIds } = useLoaderData<typeof loader>();

  const initialValues = {
    itemId: "",
    prefix: "",
    suffix: "",
    next: 0,
    size: 5,
    step: 1,
    printLabelOnCompletion: false
  };

  return (
    <ItemSerialSequenceForm
      initialValues={initialValues}
      configuredItemIds={configuredItemIds}
    />
  );
}
