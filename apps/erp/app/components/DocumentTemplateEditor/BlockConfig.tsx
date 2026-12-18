// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  CustomFieldBlock,
  DocumentBlock,
  DocumentBlockType,
  LineItemsBlock,
  OperationsBlock,
  SpacerBlock,
  SummaryBlock,
  WatermarkBlock
} from "@carbon/documents/template";
import {
  BLOCK_META,
  BUILT_IN_SECTION_IDS,
  DEFAULT_LINE_ITEMS_OPTIONS,
  DEFAULT_SUMMARY_OPTIONS,
  documentDefinition,
  getTextEntries,
  HEADER_TEXT_KEYS,
  ownEditFields
} from "@carbon/documents/template";
import {
  isPartNumberDisplay,
  type PartNumberParty
} from "@carbon/documents/utils";
import {
  Badge,
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useDisclosure
} from "@carbon/react";
import { Editor } from "@carbon/react/Editor";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuExternalLink, LuPencil, LuSlidersHorizontal } from "react-icons/lu";
import { Link } from "react-router";
import { usePartNumberDisplayOptions } from "~/components/Form";
import { path } from "~/utils/path";
import { ToggleRow } from "./configHelpers";
import {
  ApprovalConfig,
  KeyValueConfig,
  RichTextConfig,
  TermsConfig
} from "./contentConfigs";
import {
  FOOTER_BLOCK_ID,
  isAddedBlock,
  useEditorData,
  useEditorStore,
  useTextErrors,
  withHeaderPart
} from "./context";
import {
  FieldConfig,
  HeaderLogoConfig,
  LabelBarcodeConfig,
  LabelEntityIdConfig,
  LabelFieldNameConfig,
  LabelLogoConfig
} from "./labelConfigs";
import { NumberRow } from "./NumberRow";
import { RememberedSection } from "./PanelSection";
import { ReadOnlyWhenLocked } from "./ReadOnlyWhenLocked";
import { SectionFormModal } from "./SectionFormModal";
import { DocumentTextConfig, TextConfig } from "./TextConfig";
import { HEADER_LOGO_ID } from "./useHeaderConfig";

export function BlockConfig() {
  const blocks = useEditorStore((s) => s.blocks);
  const selectedId = useEditorStore((s) => s.selectedId);
  const documentType = useEditorStore((s) => s.documentType);
  const { sections } = useEditorData();
  // One record's document: only its words and printed content, never the layout.
  const isDocument = useEditorStore((s) => s.document !== null);
  const isAdded = useEditorStore(
    (s) => s.selectedId !== null && isAddedBlock(s.document, s.selectedId)
  );

  if (selectedId === HEADER_LOGO_ID) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Logo</h3>
            <TypeBadge category="page" />
          </div>
          <p className="text-xs text-muted-foreground">
            Shown in the header of every document.
          </p>
        </div>
        <HeaderLogoConfig />
      </div>
    );
  }

  if (selectedId === FOOTER_BLOCK_ID) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">
              <Trans>Footer</Trans>
            </h3>
            <TypeBadge category="page" />
          </div>
          <p className="text-xs text-muted-foreground">
            <Trans>Shown at the bottom of every page.</Trans>
          </p>
        </div>
        {!isDocument && (
          <RememberedSection
            id="options:footer"
            title={<Trans>Options</Trans>}
            className="-mx-3 border-t"
          >
            <FooterChromeConfig />
          </RememberedSection>
        )}
        <DocumentTextConfig except={HEADER_TEXT_KEYS} />
      </div>
    );
  }

  const block = blocks.find((b) => b.id === selectedId);

  if (!block) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-8 text-center">
        <LuSlidersHorizontal className="size-5 text-muted-foreground/60" />
        <p className="text-sm text-muted-foreground">
          <Trans>Select a block to configure it</Trans>
        </p>
      </div>
    );
  }

  const meta = BLOCK_META[block.type];
  const hasTexts = getTextEntries(documentType, block.type).length > 0;
  const hasOptions = OPTION_TYPES.has(block.type);
  const sharedName =
    block.type === "shared"
      ? (sections.find((s) => s.id === block.sectionId)?.name ?? null)
      : null;
  // Built-in blocks that now expose real options shouldn't show the generic
  // "reorder / toggle" placeholder.
  const hasOwnConfig = hasOptions || hasTexts;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">
            {block.type === "shared"
              ? (sharedName ?? "Shared Section")
              : meta.label}
          </h3>
          <TypeBadge category={categoryOf(block.type)} />
        </div>
        {meta.isBuiltIn && !hasOwnConfig && !isDocument && (
          <p className="text-xs text-muted-foreground">
            <Trans>Reorder or show/hide it from the list.</Trans>
          </p>
        )}
        {block.type === "notes" && !isDocument && (
          <p className="text-xs text-muted-foreground">
            <Trans>
              Prints each document's own notes. The preview shows sample notes.
              Edit them on the document itself.
            </Trans>
          </p>
        )}
      </div>

      {isDocument && (ownEditFields(block.type).length > 0 || isAdded) && (
        <RememberedSection
          id={`document:${block.type}`}
          title={
            block.type === "terms" ? (
              <Trans>Terms</Trans>
            ) : (
              <Trans>Content</Trans>
            )
          }
          className="-mx-3 border-t"
        >
          <ReadOnlyWhenLocked>
            <div className="flex flex-col gap-4">
              <BlockOptions block={block} />
            </div>
          </ReadOnlyWhenLocked>
        </RememberedSection>
      )}
      {isDocument && block.type === "notes" && <NotesConfig />}
      {isDocument && block.type === "lineItems" && <PartNumberDisplayConfig />}
      {hasOptions && !isDocument && (
        <RememberedSection
          id={`options:${block.type}`}
          title={<Trans>Options</Trans>}
          className="-mx-3 border-t"
        >
          <div className="flex flex-col gap-4">
            <BlockOptions block={block} />
          </div>
        </RememberedSection>
      )}
      {isDocument && block.type === "header" && <HeaderPartsConfig />}
      {block.type === "header" && (
        <DocumentTextConfig only={HEADER_TEXT_KEYS} />
      )}
      <BlockFieldErrors block={block} />
      <TextConfig block={block} />
      {block.type === "shared" && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            {sharedName ? (
              <Trans>
                Linked to a shared section. Edit it in the library to update it
                everywhere.
              </Trans>
            ) : (
              <Trans>
                This shared section no longer exists. Remove the block or
                recreate the section.
              </Trans>
            )}
          </p>
          {/* Leaving the page would lose a document's unsaved edits. */}
          {!isDocument && (
            <Link
              to={path.to.documentSections}
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <LuExternalLink className="size-3" />
              <Trans>Manage shared sections</Trans>
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

/** The header parts this document prints: the company's header, with its own switches on top. */
function HeaderPartsConfig() {
  const { t } = useLingui();
  const company = useEditorStore((s) => s.headerConfig);
  const parts = useEditorStore((s) => s.settings.headerOptions);
  const setSetting = useEditorStore((s) => s.setSetting);
  const rows = [
    { key: "showLogo", label: t`Logo` },
    { key: "showCompanyDetails", label: t`Company details` },
    { key: "showDocumentTitle", label: t`Title` }
  ] as const;
  return (
    <RememberedSection
      id="document:header-parts"
      title={t`Show on this document`}
      className="-mx-3 border-t"
    >
      <ReadOnlyWhenLocked>
        <div className="flex flex-col gap-3">
          {rows.map(({ key, label }) => (
            <ToggleRow
              key={key}
              label={label}
              checked={parts?.[key] ?? company[key]}
              onChange={(value) =>
                setSetting(
                  "headerOptions",
                  withHeaderPart(parts, company, key, value)
                )
              }
            />
          ))}
        </div>
      </ReadOnlyWhenLocked>
    </RememberedSection>
  );
}

/**
 * Which part numbers every line of the record prints. Each line stores its own
 * choice; a pick here sets every line when the document is saved.
 */
function PartNumberDisplayConfig() {
  const party = useEditorStore((s) => s.document?.partNumberParty ?? null);
  if (!party) return null;
  return <PartNumberDisplaySelect party={party} />;
}

function PartNumberDisplaySelect({ party }: { party: PartNumberParty }) {
  const { t } = useLingui();
  const value = useEditorStore((s) => s.partNumberDisplay);
  const setPartNumberDisplay = useEditorStore((s) => s.setPartNumberDisplay);
  const partNumbersLocked = useEditorStore(
    (s) => s.document?.partNumbersLocked ?? false
  );
  const hasLines = useEditorStore(
    (s) => (s.document?.partNumberLineCount ?? 0) > 0
  );
  const options = usePartNumberDisplayOptions(party);
  const canPick = hasLines && !partNumbersLocked;

  return (
    <RememberedSection
      id="document:part-numbers"
      title={t`Part Numbers`}
      className="-mx-3 border-t"
    >
      <ReadOnlyWhenLocked>
        <div className="flex flex-col gap-1.5">
          <Select
            value={isPartNumberDisplay(value) ? value : ""}
            disabled={!canPick}
            onValueChange={(next) => {
              if (isPartNumberDisplay(next)) setPartNumberDisplay(next);
            }}
          >
            <SelectTrigger aria-label={t`Part Numbers`}>
              <SelectValue
                placeholder={
                  value === "mixed" ? t`Mixed` : t`Not set: prints as before`
                }
              />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {!hasLines ? (
              <Trans>No line of this document has an item yet.</Trans>
            ) : partNumbersLocked ? (
              <Trans>
                The part numbers of this document cannot change now.
              </Trans>
            ) : value === "mixed" ? (
              <Trans>
                The lines print different part numbers. A pick sets every line.
              </Trans>
            ) : (
              <Trans>Sets every line of this document when you save.</Trans>
            )}
          </p>
        </div>
      </ReadOnlyWhenLocked>
    </RememberedSection>
  );
}

/**
 * The record's own notes, as its Notes block prints them. They are the same
 * notes the record's page edits, so there is one copy of the text.
 */
function NotesConfig() {
  const { t } = useLingui();
  const notes = useEditorStore((s) => s.notes);
  const setNotes = useEditorStore((s) => s.setNotes);
  const hasNotes = useEditorStore((s) => s.document?.hasNotes ?? false);
  if (!hasNotes) return null;

  return (
    <RememberedSection
      id="document:notes"
      title={t`Notes`}
      className="-mx-3 border-t"
    >
      <ReadOnlyWhenLocked>
        <p className="mb-2 text-xs text-muted-foreground">
          <Trans>
            These are the record's own notes. Changing them here changes them on
            the record too.
          </Trans>
        </p>
        <Editor
          className="min-h-[140px] w-full rounded-md border bg-transparent p-3"
          initialValue={notes ?? { type: "doc", content: [] }}
          onChange={setNotes}
          disableFileUpload
        />
      </ReadOnlyWhenLocked>
    </RememberedSection>
  );
}

/** Blocks with settings of their own, shown under "Options". */
const OPTION_TYPES = new Set<DocumentBlockType>([
  "header",
  "watermark",
  "lineItems",
  "operations",
  "summary",
  "terms",
  "approval",
  "labelRevision",
  "labelQuantity",
  "labelTracking",
  "richText",
  "keyValue",
  "spacer",
  "field",
  "labelBarcode",
  "labelLogo",
  "labelEntityId",
  "customField"
]);

function BlockOptions({ block }: { block: DocumentBlock }) {
  return (
    <>
      {block.type === "header" && <HeaderChromeConfig />}
      {block.type === "watermark" && <WatermarkConfig block={block} />}
      {block.type === "lineItems" && <LineItemsConfig block={block} />}
      {block.type === "operations" && <OperationsConfig block={block} />}
      {block.type === "summary" && <SummaryConfig block={block} />}
      {block.type === "terms" && <TermsConfig block={block} />}
      {block.type === "approval" && <ApprovalConfig block={block} />}
      {(block.type === "labelRevision" ||
        block.type === "labelQuantity" ||
        block.type === "labelTracking") && (
        <LabelFieldNameConfig block={block} />
      )}
      {block.type === "richText" && <RichTextConfig block={block} />}
      {block.type === "keyValue" && <KeyValueConfig block={block} />}
      {block.type === "spacer" && <SpacerConfig block={block} />}
      {block.type === "field" && <FieldConfig block={block} />}
      {block.type === "labelBarcode" && <LabelBarcodeConfig block={block} />}
      {block.type === "labelLogo" && <LabelLogoConfig block={block} />}
      {block.type === "labelEntityId" && <LabelEntityIdConfig block={block} />}
      {block.type === "customField" && <CustomFieldConfig block={block} />}
    </>
  );
}

type BlockCategory = "page" | "built-in" | "custom" | "shared";

function categoryOf(type: DocumentBlockType): BlockCategory {
  if (type === "header") return "page";
  if (type === "shared") return "shared";
  if (
    type === "richText" ||
    type === "keyValue" ||
    type === "spacer" ||
    type === "field" ||
    type === "customField"
  ) {
    return "custom";
  }
  return "built-in";
}

/** Errors on a block's own fields (its content, a row, its tax label): no text shows them. */
function BlockFieldErrors({ block }: { block: DocumentBlock }) {
  const documentType = useEditorStore((s) => s.documentType);
  const textErrors = useTextErrors();
  const prefix = `${block.id}:`;
  const catalog = new Set(
    getTextEntries(documentType, block.type).map(
      (entry) => `${prefix}${entry.key}`
    )
  );
  const errors = Object.entries(textErrors).filter(
    ([key]) => key.startsWith(prefix) && !catalog.has(key)
  );
  if (errors.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-xs text-destructive">
      {errors.map(([key, error]) => (
        <span key={key}>{error}</span>
      ))}
    </div>
  );
}

function TypeBadge({ category }: { category: BlockCategory }) {
  const { t } = useLingui();
  const label: Record<BlockCategory, string> = {
    page: t`Page`,
    "built-in": t`Built-in`,
    custom: t`Custom`,
    shared: t`Shared`
  };
  return <Badge variant="secondary">{label[category]}</Badge>;
}

/**
 * Header & footer are global shared sections — their config (header: logo +
 * which company details show; footer: registration line) and content are
 * edited in a dialog opened right here. Page numbers stay per-template below.
 */
function HeaderChromeConfig() {
  return (
    <SharedSectionConfig
      sectionId={BUILT_IN_SECTION_IDS.header}
      description="The header is shared by every document — same logo, fields, and banner everywhere."
      editLabel="Edit header section"
    />
  );
}

function FooterChromeConfig() {
  return (
    <SharedSectionConfig
      sectionId={BUILT_IN_SECTION_IDS.footer}
      description="The footer is shared by every document."
      editLabel="Edit footer section"
    >
      <FooterSettings />
    </SharedSectionConfig>
  );
}

function SharedSectionConfig({
  sectionId,
  description,
  editLabel,
  children
}: {
  sectionId: string;
  description: string;
  editLabel: string;
  children?: ReactNode;
}) {
  const { sections } = useEditorData();
  const editModal = useDisclosure();
  const section = sections.find((s) => s.id === sectionId);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">{description}</p>
      <Button
        variant="secondary"
        leftIcon={<LuPencil />}
        onClick={editModal.onOpen}
        isDisabled={!section}
      >
        {editLabel}
      </Button>

      {children}

      <Link
        to={path.to.documentSections}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <LuExternalLink className="size-3" />
        Open section library
      </Link>

      {section && (
        <SectionFormModal
          open={editModal.isOpen}
          action={path.to.documentSections}
          onClose={editModal.onClose}
          section={{
            id: section.id,
            name: section.name,
            placement: section.placement,
            content: section.content ?? { type: "doc", content: [] },
            config: section.config
          }}
        />
      )}
    </div>
  );
}

/** Footer page-number settings. The registration line is configured on the
 * shared footer section itself (edit the footer section to change it). */
function FooterSettings() {
  const footerSectionId = useEditorStore((s) => s.footerSectionId);
  const settings = useEditorStore((s) => s.settings);
  const setSetting = useEditorStore((s) => s.setSetting);
  const hidden = footerSectionId === null;
  const pageNumbersValue = settings.showPageNumbers
    ? settings.pageNumberFormat
    : "none";

  return (
    <div className="flex flex-col gap-3 border-t pt-3">
      {hidden && (
        <p className="text-xs text-muted-foreground">
          Footer is hidden — turn it on with the eye toggle to apply these.
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm">Page numbers</span>
        <Select
          disabled={hidden}
          value={pageNumbersValue}
          onValueChange={(v) => {
            if (v === "none") {
              setSetting("showPageNumbers", false);
            } else {
              setSetting("showPageNumbers", true);
              setSetting(
                "pageNumberFormat",
                v as typeof settings.pageNumberFormat
              );
            }
          }}
        >
          <SelectTrigger className="h-7 w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None</SelectItem>
            <SelectItem value="pageOfTotal">Page 1 of 3</SelectItem>
            <SelectItem value="page">Page 1</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function CustomFieldConfig({ block }: { block: CustomFieldBlock }) {
  const { t } = useLingui();
  const updateBlock = useEditorStore((s) => s.updateBlock);
  const { customFields } = useEditorData();
  const isDocument = useEditorStore((s) => s.document !== null);
  const field = customFields.find((f) => f.id === block.fieldId);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="cf-label">Label</Label>
        <Input
          id="cf-label"
          value={block.label}
          placeholder={field?.name ?? ""}
          onChange={(e) => updateBlock(block.id, { label: e.target.value })}
        />
      </div>
      {isDocument && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cf-value">
            <Trans>Value</Trans>
          </Label>
          <Input
            id="cf-value"
            value={block.value ?? ""}
            placeholder={t`The record's value`}
            // Empty prints the record's value again.
            onChange={(e) =>
              updateBlock(block.id, { value: e.target.value || undefined })
            }
          />
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {field
          ? isDocument
            ? t`Leave Value empty to print the “${field.name}” custom field.`
            : t`Value comes from the “${field.name}” custom field.`
          : t`This custom field no longer exists. Remove the block.`}
      </p>
    </div>
  );
}

function SummaryConfig({ block }: { block: SummaryBlock }) {
  const updateBlock = useEditorStore((s) => s.updateBlock);
  const opts = { ...DEFAULT_SUMMARY_OPTIONS, ...block.options };

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="tax-label">Tax label</Label>
      <Input
        id="tax-label"
        value={opts.taxLabel}
        placeholder="Taxes"
        onChange={(e) =>
          updateBlock(block.id, {
            options: { ...opts, taxLabel: e.target.value }
          })
        }
      />
      <p className="text-xs text-muted-foreground">
        Shown on the tax row, e.g. "VAT 15%".
      </p>
    </div>
  );
}

function WatermarkConfig({ block }: { block: WatermarkBlock }) {
  const updateBlock = useEditorStore((s) => s.updateBlock);
  const { hasWatermark } = useEditorData();
  return (
    <div className="flex flex-col gap-3">
      <NumberRow
        label="Opacity (%)"
        minValue={1}
        maxValue={100}
        value={Math.round((block.opacity ?? 0.07) * 100)}
        onChange={(v) => updateBlock(block.id, { opacity: v / 100 })}
      />
      <NumberRow
        label="Size (% of width)"
        minValue={10}
        maxValue={100}
        value={block.size ?? 50}
        onChange={(v) => updateBlock(block.id, { size: v })}
      />
      <div className="flex flex-col gap-1.5">
        <Label>Placement</Label>
        <Select
          value={block.placement ?? "center"}
          onValueChange={(v) =>
            updateBlock(block.id, {
              placement: v as WatermarkBlock["placement"]
            })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="top">Top</SelectItem>
            <SelectItem value="center">Center</SelectItem>
            <SelectItem value="bottom">Bottom</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        {hasWatermark
          ? "Your watermark logo (set in Logos), faint behind the document."
          : "Upload a watermark logo in Logos to see it."}
      </p>
    </div>
  );
}

function OperationsConfig({ block }: { block: OperationsBlock }) {
  const { t } = useLingui();
  const updateBlock = useEditorStore((s) => s.updateBlock);
  return (
    <div className="flex flex-col gap-3">
      <ToggleRow
        label={t`Show work instructions`}
        checked={block.showWorkInstructions ?? false}
        onChange={(v) => updateBlock(block.id, { showWorkInstructions: v })}
      />
      <ToggleRow
        label={t`Show QR codes`}
        checked={block.showQrCodes ?? true}
        onChange={(v) => updateBlock(block.id, { showQrCodes: v })}
      />
    </div>
  );
}

/**
 * The Line Items block's options: thumbnails, striped rows, item text
 * overflow, and the Show Supplier Part ID switch on purchase orders only.
 */
function LineItemsConfig({ block }: { block: LineItemsBlock }) {
  const { t } = useLingui();
  const updateBlock = useEditorStore((s) => s.updateBlock);
  const documentType = useEditorStore((s) => s.documentType);
  const opts = { ...DEFAULT_LINE_ITEMS_OPTIONS, ...block.options };
  const set = <K extends keyof typeof opts>(key: K, value: (typeof opts)[K]) =>
    updateBlock(block.id, { options: { ...opts, [key]: value } });

  return (
    <div className="flex flex-col gap-3">
      <ToggleRow
        label="Show thumbnails"
        checked={opts.showThumbnails}
        onChange={(v) => set("showThumbnails", v)}
      />
      <ToggleRow
        label="Striped rows"
        checked={opts.zebra}
        onChange={(v) => set("zebra", v)}
      />
      {documentDefinition(documentType).printsSupplierPartIds && (
        <ToggleRow
          label={t`Show Supplier Part ID`}
          checked={opts.showSupplierPartId}
          onChange={(v) => set("showSupplierPartId", v)}
        />
      )}
      <div className="flex flex-col gap-1.5">
        <Label>Item text</Label>
        <Select
          value={opts.textOverflow}
          onValueChange={(v) =>
            set("textOverflow", v as typeof opts.textOverflow)
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="wrap">Wrap to new lines</SelectItem>
            <SelectItem value="truncate">Truncate to one line</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function SpacerConfig({ block }: { block: SpacerBlock }) {
  const updateBlock = useEditorStore((s) => s.updateBlock);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label>Style</Label>
        <Select
          value={block.variant}
          onValueChange={(variant) =>
            updateBlock(block.id, {
              variant: variant as SpacerBlock["variant"]
            })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="space">Empty space</SelectItem>
            <SelectItem value="divider">Divider line</SelectItem>
            <SelectItem value="pageBreak">Page break</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {block.variant === "space" && (
        <NumberRow
          label="Height (pt)"
          minValue={0}
          maxValue={200}
          value={block.size ?? 16}
          onChange={(v) => updateBlock(block.id, { size: v })}
        />
      )}
    </div>
  );
}
