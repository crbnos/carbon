// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { DOCUMENT_PDFS, ensureFont } from "@carbon/documents/pdf";
import {
  blockSchema,
  CURRENT_TEMPLATE_FORMAT_VERSION,
  collectSectionIds,
  DEFAULT_DOCUMENT_SETTINGS,
  documentDefinition,
  documentSettingsSchema,
  type DocumentSettings,
  documentTemplateTypeSchema,
  isFigureProblem,
  sectionConfigSchema,
  themeSchema,
  validateTemplateText,
  withoutDocumentValues
} from "@carbon/documents/template";
import { labelSizes } from "@carbon/utils/labels";
import { renderToStream } from "@react-pdf/renderer";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { templatePreviewProps } from "~/modules/settings/document-edit.pdf";
import { resolveSections } from "~/modules/settings/settings.service";

/**
 * Renders a sample of the document with the draft block layout, server-side.
 * Keeps @react-pdf/renderer off the client entirely (it relies on Node's
 * Buffer/streams) and guarantees the preview matches the real PDF route.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(request, {
    "settings.documentTemplates": "View"
  });

  const documentType = documentTemplateTypeSchema.parse(params.type);

  const formData = await request.formData();
  const parsed = z
    .array(blockSchema)
    .safeParse(JSON.parse(String(formData.get("blocks") ?? "[]")));
  const theme = themeSchema.safeParse(
    JSON.parse(String(formData.get("theme") ?? "{}"))
  );
  const settingsParsed = documentSettingsSchema.safeParse(
    JSON.parse(String(formData.get("settings") ?? "{}"))
  );
  // A template has no values of its own: they belong to one record's edits.
  const settings: DocumentSettings = settingsParsed.success
    ? { ...settingsParsed.data, valueEdits: undefined }
    : { ...DEFAULT_DOCUMENT_SETTINGS };

  if (!parsed.success || !theme.success) {
    return new Response("Invalid template", { status: 400 });
  }
  const blocks = withoutDocumentValues(parsed.data);

  const figureProblems = validateTemplateText({
    documentType,
    blocks,
    settings
  }).filter(isFigureProblem);
  if (figureProblems.length > 0) {
    return new Response(figureProblems.map((p) => p.message).join("\n"), {
      status: 400
    });
  }

  const headerSectionId = String(formData.get("headerSectionId") ?? "") || null;
  const footerSectionId = String(formData.get("footerSectionId") ?? "") || null;

  const sections = await resolveSections(
    client,
    companyId,
    collectSectionIds({ blocks, headerSectionId, footerSectionId })
  );

  // Apply the live (unsaved) header config draft so logo/header edits show in
  // the preview instantly, without waiting for a Save + revalidation.
  const headerConfig = sectionConfigSchema.safeParse(
    JSON.parse(String(formData.get("headerConfig") ?? "{}"))
  );
  if (headerConfig.success && headerSectionId && sections[headerSectionId]) {
    sections[headerSectionId] = {
      ...sections[headerSectionId],
      config: {
        ...sections[headerSectionId].config,
        ...headerConfig.data
      }
    };
  }

  await ensureFont(settings.fontFamily);

  const { Component } = DOCUMENT_PDFS[documentType];
  const baseProps = await templatePreviewProps(request, client, {
    companyId,
    documentType,
    previewId: String(formData.get("previewId") ?? "") || null,
    formats: settings.formats
  });

  // Tracking-label preview: render against the picked stock (the layout scales
  // to any size). Overrides the sample's fixed size.
  if (documentDefinition(documentType).printsOnLabelStock) {
    const size = labelSizes.find(
      (s) => s.id === String(formData.get("labelSizeId") ?? "")
    );
    if (size) baseProps.labelSize = size;
  }

  const stream = await renderToStream(
    <Component
      {...baseProps}
      template={{
        formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
        documentType,
        blocks,
        theme: theme.data,
        settings,
        headerSectionId,
        footerSectionId
      }}
      sections={sections}
    />
  );

  const body: Buffer = await new Promise((resolve, reject) => {
    const buffers: Uint8Array[] = [];
    stream.on("data", (data) => buffers.push(data));
    stream.on("end", () => resolve(Buffer.concat(buffers)));
    stream.on("error", reject);
  });

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: { "Content-Type": "application/pdf" }
  });
}
