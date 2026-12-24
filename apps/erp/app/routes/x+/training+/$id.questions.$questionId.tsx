// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { trainingQuestionValidator } from "~/modules/resources/resources.models";
import { upsertTrainingQuestion } from "~/modules/resources/resources.service";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Resources.Training.Edit
  );

  const { questionId } = params;
  if (!questionId) throw notFound("question id is not found");

  const formData = await request.formData();

  // Handle arrays from form data
  const options = formData.getAll("options[]") as string[];
  const correctAnswers = formData.getAll("correctAnswers[]") as string[];

  const validation = await validator(trainingQuestionValidator).validate(
    formData
  );

  if (validation.error) {
    return data(
      { success: false },
      await flash(request, error(validation.error, "Failed to update question"))
    );
  }

  const { matchingPairs, correctBoolean, ...rest } = validation.data;

  // Parse matchingPairs if it's a string
  let parsedMatchingPairs = null;
  if (matchingPairs) {
    try {
      parsedMatchingPairs = JSON.parse(matchingPairs);
    } catch {
      parsedMatchingPairs = null;
    }
  }

  const update = await upsertTrainingQuestion(client, {
    id: questionId,
    ...rest,
    options: options.length > 0 ? options : rest.options,
    correctAnswers:
      correctAnswers.length > 0 ? correctAnswers : rest.correctAnswers,
    matchingPairs: parsedMatchingPairs,
    // @ts-expect-error correctBoolean can be string or boolean we already validate in zod, can remove here
    correctBoolean: correctBoolean === true || correctBoolean === "true",
    updatedBy: userId
  });

  if (update.error) {
    return data(
      { success: false },
      await flash(
        request,
        error(update.error, "Failed to update training question")
      )
    );
  }

  return { success: true };
}
