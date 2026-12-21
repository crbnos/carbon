// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  DocumentSectionPlacement,
  FooterOptions,
  HeaderOptions,
  SectionConfig
} from "@carbon/documents/template";
import {
  COMPANY_MERGE_FIELDS,
  DEFAULT_FOOTER_OPTIONS,
  DEFAULT_HEADER_OPTIONS,
  footerOptionsSchema,
  headerOptionsSchema,
  mergeToken,
  REGISTRATION_LINE_DOCUMENT_TYPES
} from "@carbon/documents/template";
import { useAction } from "@carbon/query";
import type { JSONContent } from "@carbon/react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Subheading,
  Switch,
  toast,
  VStack
} from "@carbon/react";
import { Editor } from "@carbon/react/Editor";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { SECTION_PLACEMENT_NAMES, useDocumentName } from "./documentNames";
import { useMergeFieldName } from "./mergeFieldNames";

export type SectionFormValue = {
  id: string;
  name: string;
  placement: DocumentSectionPlacement;
  content: JSONContent;
  config?: SectionConfig;
  builtIn?: boolean;
};

/**
 * Create/edit a shared document section. Reused by the section library and the
 * template editor — pass `action` to post to the sections route when rendered
 * outside it.
 */
export function SectionFormModal({
  section,
  open = true,
  onClose,
  action
}: {
  section: SectionFormValue | null;
  open?: boolean;
  onClose: () => void;
  action?: string;
}) {
  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalContent>
        <SectionFormBody section={section} onClose={onClose} action={action} />
      </ModalContent>
    </Modal>
  );
}

function SectionFormBody({
  section,
  onClose,
  action
}: {
  section: SectionFormValue | null;
  onClose: () => void;
  action?: string;
}) {
  const { t, i18n } = useLingui();
  const documentName = useDocumentName();
  const fieldName = useMergeFieldName();
  const fetcher = useAction({
    onSuccess: () => {
      toast.success(t`Section saved`);
      onClose();
    }
  });
  const [content, setContent] = useState<JSONContent>(
    section?.content ?? { type: "doc", content: [] }
  );
  const [placement, setPlacement] = useState<DocumentSectionPlacement>(
    section?.placement ?? "body"
  );
  const [config, setConfig] = useState<HeaderOptions & FooterOptions>({
    ...DEFAULT_HEADER_OPTIONS,
    ...DEFAULT_FOOTER_OPTIONS,
    ...(section?.config ?? {})
  });
  // Placement is intrinsic once a section exists — don't let it change.
  const lockPlacement = Boolean(section);
  const isHeader = placement === "header";
  const isFooter = placement === "footer";
  const registrationDocuments =
    REGISTRATION_LINE_DOCUMENT_TYPES.map(documentName).join(", ");

  const isSaving = fetcher.state !== "idle";

  const setConfigKey = <K extends keyof (HeaderOptions & FooterOptions)>(
    key: K,
    value: (HeaderOptions & FooterOptions)[K]
  ) => setConfig((prev) => ({ ...prev, [key]: value }));

  const submit = (form: HTMLFormElement) => {
    const data = new FormData(form);
    data.set("placement", placement);
    data.set("content", JSON.stringify(content));
    // Persist only the keys the placement actually uses — parsing through the
    // placement's schema strips the other group's keys.
    if (isHeader) {
      data.set("config", JSON.stringify(headerOptionsSchema.parse(config)));
    } else if (isFooter) {
      data.set("config", JSON.stringify(footerOptionsSchema.parse(config)));
    }
    fetcher.submit(data, { method: "post", ...(action ? { action } : {}) });
  };

  return (
    <fetcher.Form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        submit(e.currentTarget);
      }}
    >
      {section && <input type="hidden" name="id" value={section.id} />}
      <ModalHeader>
        <ModalTitle>
          {section ? t`Edit section` : t`New shared section`}
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          <div className="flex w-full flex-col gap-1.5">
            <Label htmlFor="name">
              <Trans>Name</Trans>
            </Label>
            <Input
              id="name"
              name="name"
              defaultValue={section?.name ?? ""}
              autoFocus
              required
            />
          </div>
          <div className="flex w-full flex-col gap-1.5">
            <Label>
              <Trans>Placement</Trans>
            </Label>
            {lockPlacement ? (
              <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                {i18n._(SECTION_PLACEMENT_NAMES[placement])}
              </div>
            ) : (
              <Select
                value={placement}
                onValueChange={(v) =>
                  setPlacement(v as DocumentSectionPlacement)
                }
              >
                <SelectTrigger aria-label={t`Placement`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="body">
                    {i18n._(SECTION_PLACEMENT_NAMES.body)}
                  </SelectItem>
                  <SelectItem value="header">
                    {i18n._(SECTION_PLACEMENT_NAMES.header)}
                  </SelectItem>
                  <SelectItem value="footer">
                    {i18n._(SECTION_PLACEMENT_NAMES.footer)}
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>

          {isHeader && (
            <div className="flex w-full flex-col gap-3 rounded-md border bg-muted/30 p-3">
              <Subheading variant="heavy" className="block">
                <Trans>Header layout</Trans>
              </Subheading>
              <p className="text-xs text-muted-foreground">
                <Trans>Set the logo from the Logo item under Header.</Trans>
              </p>
              <ConfigSwitch
                label={t`Show company address`}
                checked={config.showCompanyDetails}
                onChange={(v) => setConfigKey("showCompanyDetails", v)}
              />
              <ConfigSwitch
                label={t`Show document title`}
                checked={config.showDocumentTitle}
                onChange={(v) => setConfigKey("showDocumentTitle", v)}
              />
              <ConfigSwitch
                label={t`Show document number`}
                checked={config.showDocumentId}
                onChange={(v) => setConfigKey("showDocumentId", v)}
              />
            </div>
          )}

          {isFooter && (
            <div className="flex w-full flex-col gap-3 rounded-md border p-3">
              <ConfigSwitch
                label={t`Registration line`}
                checked={config.showRegistrationLine}
                onChange={(v) => setConfigKey("showRegistrationLine", v)}
              />
              {config.showRegistrationLine && (
                <div className="flex w-full flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="registrationNumber">
                      <Trans>Registration number</Trans>
                    </Label>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="shrink-0"
                        >
                          <Trans>Insert field</Trans>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {COMPANY_MERGE_FIELDS.map((field) => (
                          <DropdownMenuItem
                            key={field.token}
                            onClick={() =>
                              setConfigKey(
                                "registrationNumber",
                                config.registrationNumber +
                                  mergeToken(field.token)
                              )
                            }
                          >
                            {fieldName(field.label)}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  <Input
                    id="registrationNumber"
                    value={config.registrationNumber}
                    onChange={(e) =>
                      setConfigKey("registrationNumber", e.target.value)
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    <Trans>Shown on {registrationDocuments} documents.</Trans>
                  </p>
                </div>
              )}
            </div>
          )}

          <div className="flex w-full flex-col gap-1.5">
            <Label>
              {isHeader ? t`Banner content (optional)` : t`Content`}
            </Label>
            <Editor
              label={isHeader ? t`Banner content (optional)` : t`Content`}
              className="min-h-[160px] w-full rounded-md border bg-background p-3"
              initialValue={content}
              onChange={setContent}
              disableFileUpload
            />
          </div>
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" type="button" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" isLoading={isSaving} isDisabled={isSaving}>
          <Trans>Save</Trans>
        </Button>
      </ModalFooter>
    </fetcher.Form>
  );
}

function ConfigSwitch({
  label,
  checked,
  onChange
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm">{label}</span>
      <Switch
        aria-label={label}
        variant="small"
        checked={checked}
        onCheckedChange={(v) => onChange(Boolean(v))}
      />
    </div>
  );
}
