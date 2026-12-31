// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { getAi } from "@carbon/ee/ai.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { balloonRegionAnalysisRequestSchema } from "~/modules/quality/quality.models";
import {
  getInspectionDocument,
  INSPECTION_BALLOON_ANALYZE_MAX_IMAGE_BYTES,
  runInspectionBalloonRegionVisionAnalysis
} from "~/modules/quality/quality.service";

function getErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return fallback;
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);

  const { client, companyId } = await authorize(
    request,
    Permissions.Quality.InspectionPlans.Edit
  );

  const inspectionDocumentId = params.inspectionDocumentId;
  if (!inspectionDocumentId) {
    return data(
      { success: false as const, message: "Missing inspection plan id" },
      { status: 400 }
    );
  }

  const docResult = await getInspectionDocument(
    client,
    inspectionDocumentId,
    companyId
  );
  if (docResult.error || !docResult.data) {
    return data(
      {
        success: false as const,
        message: getErrorMessage(docResult.error, "Inspection plan not found")
      },
      { status: 404 }
    );
  }
  if (docResult.data.companyId !== companyId) {
    return data(
      { success: false as const, message: "Inspection plan not found" },
      { status: 404 }
    );
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return data(
      { success: false as const, message: "Invalid JSON body" },
      { status: 400 }
    );
  }

  const parsed = balloonRegionAnalysisRequestSchema.safeParse(json);
  if (!parsed.success) {
    return data(
      {
        success: false as const,
        message: "Invalid request",
        issues: parsed.error.flatten()
      },
      { status: 400 }
    );
  }

  const { imageBase64, mediaType } = parsed.data;
  let imageBytes: Buffer;
  try {
    imageBytes = Buffer.from(imageBase64, "base64");
  } catch {
    return data(
      { success: false as const, message: "Invalid base64 image" },
      { status: 400 }
    );
  }

  if (imageBytes.length === 0) {
    return data(
      { success: false as const, message: "Empty image" },
      { status: 400 }
    );
  }
  if (imageBytes.length > INSPECTION_BALLOON_ANALYZE_MAX_IMAGE_BYTES) {
    return data(
      { success: false as const, message: "Image too large" },
      { status: 413 }
    );
  }

  const ai = await getAi(getCarbonServiceRole(), companyId);
  const { data: analysis, error } =
    await runInspectionBalloonRegionVisionAnalysis({
      ai,
      imageBytes,
      mediaType: mediaType ?? "image/png"
    });
  if (error) {
    // Off: the company's AI settings refuse it. Else the provider failed:
    // createAi logged its error, which is not for the browser.
    return error.kind === "off"
      ? data(
          { success: false as const, message: error.reason },
          { status: 409 }
        )
      : data(
          {
            success: false as const,
            message: "The drawing could not be read. Try again."
          },
          { status: 502 }
        );
  }
  return data({ success: true as const, analysis });
}
