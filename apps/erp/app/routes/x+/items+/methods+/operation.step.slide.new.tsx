// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { operationStepSlideValidator } from "~/modules/shared/shared.models";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  const validation = await validator(operationStepSlideValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  // Same route handles create (upload) and edit (caption/size/annotations): an
  // `id` means update the existing slide. An update sends only the fields that
  // were submitted, so a caption-only save keeps the size and annotations.
  const { id, ...slide } = validation.data;
  const { api } = await authorize(request);
  const result = id
    ? await api.items.updateMethodOperationStepSlide({
        id,
        ...Object.fromEntries(
          Object.entries(slide).filter(([, value]) => value !== undefined)
        ),
        stepId: slide.stepId
      })
    : await api.items.createMethodOperationStepSlide(slide);
  if (result.error) {
    return data(
      { id: null },
      await flash(request, error(null, result.error.message))
    );
  }

  return { id: result.data.id };
}
