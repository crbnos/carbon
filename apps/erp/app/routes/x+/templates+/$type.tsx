// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import {
  type DocumentTemplateType,
  documentDefinition,
  documentTemplateTypeSchema,
  type ResolvedSection,
  resolveTemplate,
  toDocumentTemplate,
  withBuiltInSections
} from "@carbon/documents/template";
import { toCompanyFormats } from "@carbon/documents/utils";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { DocumentTemplateEditor } from "~/components/DocumentTemplateEditor";
import { DOCUMENT_NAMES } from "~/components/DocumentTemplateEditor/documentNames";
import { usePermissions } from "~/hooks";
import { listPreviewEntities } from "~/modules/settings/document-edit.pdf";
import { documentTemplateValidator } from "~/modules/settings/settings.models";
import {
  customFieldNames,
  DOCUMENT_TERMS_FIELD,
  documentCustomFieldTables
} from "~/modules/settings/settings.utils";
import { getCustomFieldsSchemas } from "~/modules/shared/shared.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";
import { requireTemplateType } from "./shared.server";

const logger = getLogger("erp", "settings", "templates");

export const handle: Handle = {
  breadcrumb: (params: { type?: string }) => {
    const type = documentTemplateTypeSchema.safeParse(params.type);
    return type.success ? DOCUMENT_NAMES[type.data] : (params.type ?? "");
  }
};

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Settings.DocumentTemplates.View
  );
  const documentType = requireTemplateType(params);
  const fieldTables = documentCustomFieldTables(documentType);

  const [
    storedRead,
    sectionsRead,
    customFieldsRead,
    previewEntities,
    termsRead,
    companyRead,
    companySettingsRead
  ] = await Promise.all([
    api.settings.getDocumentTemplate({ documentType }),
    api.settings.getDocumentSections({}),
    // Custom fields to offer: header tables as blocks, item tables as variables.
    Promise.all(
      [...new Set([...fieldTables.header, ...fieldTables.rows])].map((table) =>
        getCustomFieldsSchemas(client, { companyId, table })
      )
    ),
    // Recent records to optionally preview against live data. The picker is
    // optional, so a failed read is logged and the editor opens without it.
    listPreviewEntities(client, companyId, documentType).catch((error) => {
      logger.error("Failed to load preview records", {
        companyId,
        documentType,
        error
      });
      return [];
    }),
    // Company terms setting — seeds the Terms block when it has no content.
    api.settings.getTerms({}),
    api.settings.getCompany({}),
    // The formats the template follows, and the label stock that seeds the
    // label-size preview picker.
    api.settings.getCompanySettings({})
  ]);
  const context = { companyId, documentType };
  const stored = editorRead(storedRead, { ...context, read: "template" });
  const sectionRows = editorRead(sectionsRead, {
    ...context,
    read: "sections"
  });
  const customFieldSchemas = customFieldsRead.map((result) =>
    editorRead(result, {
      ...context,
      read: "customFields"
    })
  );
  const terms = editorRead(termsRead, { ...context, read: "terms" });
  const company = editorRead(companyRead, { ...context, read: "company" });
  const companySettings = editorRead(companySettingsRead, {
    ...context,
    read: "companySettings"
  });

  const termsField = DOCUMENT_TERMS_FIELD[documentType];
  const termsSeed = termsField
    ? ((terms[termsField] ?? undefined) as JSONContent | undefined)
    : undefined;

  const schemas = customFieldSchemas.flat();
  const customFields = customFieldNames(schemas, fieldTables.header);
  const itemCustomFields = customFieldNames(schemas, fieldTables.rows);

  const { blocks, theme, settings, headerSectionId, footerSectionId } =
    resolveTemplate(documentType, toDocumentTemplate(stored, documentType));

  const sections = withBuiltInSections(
    sectionRows.map((row): ResolvedSection => ({
      id: row.id,
      name: row.name,
      placement: row.placement as ResolvedSection["placement"],
      content: row.content as ResolvedSection["content"],
      config: row.config as ResolvedSection["config"]
    }))
  ).map(({ id, name, placement, content, config }) => ({
    id,
    name,
    placement,
    content,
    config
  }));

  return {
    documentType,
    blocks,
    theme,
    settings,
    headerSectionId,
    footerSectionId,
    sections,
    customFields,
    itemCustomFields,
    previewEntities,
    termsSeed,
    companyFormats: toCompanyFormats(companySettings),
    hasWatermark: Boolean(company.logoWatermark),
    initialLabelSizeId: documentDefinition(documentType).printsOnLabelStock
      ? (companySettings.productLabelSize ?? undefined)
      : undefined
  };
}

/** The data of a read the editor cannot open without, or a logged 500. */
function editorRead<R extends { data: unknown; error: unknown }>(
  result: R,
  context: {
    companyId: string;
    documentType: DocumentTemplateType;
    read: string;
  }
): Extract<R, { error: null }>["data"] {
  if (result.error) {
    logger.error("Failed to load the document template editor", {
      ...context,
      error: result.error
    });
    throw new Response("The template could not be loaded.", { status: 500 });
  }
  return result.data as Extract<R, { error: null }>["data"];
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(documentTemplateValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.settings.saveDocumentTemplate(input.data);
}

export default function DocumentTemplateRoute() {
  const {
    documentType,
    blocks,
    theme,
    settings,
    headerSectionId,
    footerSectionId,
    sections,
    customFields,
    itemCustomFields,
    previewEntities,
    termsSeed,
    hasWatermark,
    companyFormats,
    initialLabelSizeId
  } = useLoaderData<typeof loader>();
  const permissions = usePermissions();

  return (
    <DocumentTemplateEditor
      key={documentType}
      documentType={documentType}
      actionPath={path.to.documentTemplate(documentType)}
      initialBlocks={blocks}
      initialTheme={theme}
      initialSettings={settings}
      initialHeaderSectionId={headerSectionId}
      initialFooterSectionId={footerSectionId}
      sections={sections}
      customFields={customFields}
      itemCustomFields={itemCustomFields}
      previewEntities={previewEntities}
      termsSeed={termsSeed as JSONContent | undefined}
      hasWatermark={hasWatermark}
      companyFormats={companyFormats}
      initialLabelSizeId={initialLabelSizeId}
      canEdit={permissions.has(Permissions.Settings.DocumentTemplates.Edit)}
    />
  );
}
