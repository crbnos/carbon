// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { documentLabelsValidator } from "~/modules/documents/documents.models";
import { updateDocumentLabels } from "~/modules/documents/documents.service";
import { path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Documents.View
  );
  const validation = await validator(documentLabelsValidator).validate(
    await request.formData()
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { documentId, labels } = validation.data;

  const updateLabels = await updateDocumentLabels(client, {
    documentId,
    labels: labels ?? [],
    userId
  });

  if (updateLabels.error) {
    throw redirect(
      path.to.documents,
      await flash(
        request,
        error(updateLabels.error, "Failed to update document labels")
      )
    );
  }

  throw redirect(path.to.documents);
}
