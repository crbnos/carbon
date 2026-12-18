// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  BlockCategory,
  DocumentBlock,
  DocumentBlockType
} from "@carbon/documents/template";
import {
  BLOCK_META,
  BUILT_IN_SECTION_IDS,
  extensionSupport,
  isBuiltInBlock
} from "@carbon/documents/template";
import {
  Badge,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton
} from "@carbon/react";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type ComponentPropsWithoutRef,
  createContext,
  Fragment,
  forwardRef,
  type HTMLAttributes,
  type ReactNode,
  useContext,
  useMemo
} from "react";
import {
  LuEye,
  LuEyeOff,
  LuFileText,
  LuGripVertical,
  LuHash,
  LuImage,
  LuInfo,
  LuLibrary,
  LuLock,
  LuPanelBottom,
  LuPanelTop,
  LuPlus,
  LuQrCode,
  LuReceipt,
  LuSeparatorHorizontal,
  LuStamp,
  LuStickyNote,
  LuTable,
  LuTag,
  LuTrash2,
  LuType,
  LuUsers
} from "react-icons/lu";
import { Link } from "react-router";
import { POINTER_SENSOR_OPTIONS } from "~/utils/drag-sensors";
import { path } from "~/utils/path";
import {
  type AddableBlockType,
  FOOTER_BLOCK_ID,
  isAddedBlock,
  type SectionRef,
  useEditorData,
  useEditorStore,
  usePickBlock
} from "./context";
import { useBlockName } from "./documentNames";
import { HEADER_LOGO_ID, useHeaderConfig } from "./useHeaderConfig";

const ADD_OPTIONS: {
  type: AddableBlockType;
  icon: ReactNode;
  description: MessageDescriptor;
}[] = [
  {
    type: "richText",
    icon: <LuType className="size-4" />,
    description: msg`Formatted text with merge fields`
  },
  {
    type: "keyValue",
    icon: <LuTable className="size-4" />,
    description: msg`Label / value rows`
  },
  {
    type: "spacer",
    icon: <LuSeparatorHorizontal className="size-4" />,
    description: msg`Space, divider, or page break`
  }
];

/** A consistent leading icon per block type, so every row reads the same. */
const BLOCK_ICON: Partial<Record<DocumentBlockType, ReactNode>> = {
  header: <LuPanelTop className="size-4" />,
  watermark: <LuStamp className="size-4" />,
  parties: <LuUsers className="size-4" />,
  details: <LuInfo className="size-4" />,
  lineItems: <LuTable className="size-4" />,
  summary: <LuReceipt className="size-4" />,
  terms: <LuFileText className="size-4" />,
  notes: <LuStickyNote className="size-4" />,
  richText: <LuType className="size-4" />,
  keyValue: <LuTable className="size-4" />,
  spacer: <LuSeparatorHorizontal className="size-4" />,
  shared: <LuLibrary className="size-4" />,
  field: <LuType className="size-4" />,
  customField: <LuTag className="size-4" />,
  labelLogo: <LuImage className="size-4" />,
  labelBarcode: <LuQrCode className="size-4" />,
  labelEntityId: <LuHash className="size-4" />
};

function blockIcon(type: DocumentBlockType): ReactNode {
  return BLOCK_ICON[type] ?? <LuType className="size-4" />;
}

/** Whether the editor is on one record's document, and whether it is locked. */
function useDocumentModeFlags() {
  const isDocument = useEditorStore((s) => s.document !== null);
  const locked = useEditorStore((s) => s.document?.locked ?? false);
  return { isDocument, locked };
}

/** Blocks that print in the body: everything but the header. */
function useBodyBlocks() {
  const blocks = useEditorStore((s) => s.blocks);
  return blocks.filter((b) => b.type !== "header");
}

/** Body blocks switched off, listed apart under "Not on the page". */
export function useHiddenBlockCount() {
  return useBodyBlocks().filter((b) => !b.visible).length;
}

/**
 * The header with its logo, and the watermark behind the page: page chrome,
 * pinned (not reorderable).
 */
export function PageTopRows() {
  const blocks = useEditorStore((s) => s.blocks);
  const headerBlock = blocks.find((b) => b.type === "header");
  const watermark = blocks.find((b) => b.type === "watermark" && b.visible);
  return (
    <div className="flex flex-col gap-1">
      {headerBlock && <HeaderRow id={headerBlock.id} />}
      {headerBlock && <HeaderLogoRow />}
      {watermark && <StaticBlockRow id={watermark.id} />}
    </div>
  );
}

/** The body blocks on the page, in print order and sortable. */
export function BodyBlockList() {
  const reorder = useEditorStore((s) => s.reorder);
  // The watermark prints behind the whole page, so it sits under "Top of page".
  const shownBlocks = useBodyBlocks().filter(
    (b) => b.visible && b.type !== "watermark"
  );
  // The Summary (totals) belongs to the Line Items table, so it's shown nested
  // under it in the tree rather than as a separate sortable row. Only nest when
  // a Line Items block is actually on the page.
  const hasLineItems = shownBlocks.some((b) => b.type === "lineItems");
  const summaryBlock = hasLineItems
    ? shownBlocks.find((b) => b.type === "summary")
    : undefined;
  // A block that stays under the header prints first and is not draggable.
  const pinnedBlocks = shownBlocks.filter(
    (b) => BLOCK_META[b.type].staysUnderHeader
  );
  const sortableBlocks = shownBlocks.filter(
    (b) => b.id !== summaryBlock?.id && !pinnedBlocks.includes(b)
  );
  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_SENSOR_OPTIONS),
    useSensor(KeyboardSensor)
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      reorder(String(active.id), String(over.id));
    }
  };

  if (sortableBlocks.length === 0 && pinnedBlocks.length === 0) {
    return (
      <p className="px-1.5 py-2 text-sm text-muted-foreground">
        <Trans>No blocks on the page</Trans>
      </p>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={sortableBlocks.map((b) => b.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="flex flex-col gap-1">
          {pinnedBlocks.map((block) => (
            <StaticBlockRow key={block.id} id={block.id} />
          ))}
          {sortableBlocks.map((block) => (
            <Fragment key={block.id}>
              <SortableBlockRow id={block.id} />
              {block.type === "lineItems" && summaryBlock && (
                <ChildRows>
                  <StaticBlockRow id={summaryBlock.id} />
                </ChildRows>
              )}
            </Fragment>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

/**
 * Body blocks switched off. Showing one puts it back where it was in the
 * order, since hiding never moves a block.
 */
export function HiddenBlockList() {
  const hiddenBlocks = useBodyBlocks().filter((b) => !b.visible);
  return (
    <div className="flex flex-col gap-1">
      {hiddenBlocks.map((block) => (
        <StaticBlockRow key={block.id} id={block.id} />
      ))}
    </div>
  );
}

/**
 * The "Add block" menu — extracted from the (scrollable) block list so the
 * editor can pin it below the list.
 */
export function AddBlockMenu() {
  const { t, i18n } = useLingui();
  const blockName = useBlockName();
  const documentType = useEditorStore((s) => s.documentType);
  const addBlock = useEditorStore((s) => s.addBlock);
  const { sections, customFields } = useEditorData();
  const isDocument = useEditorStore((s) => s.document !== null);
  const isTextOnly = extensionSupport(documentType) === "text";
  const bodySections = sections.filter((s) => s.placement === "body");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={t`Add block`}
          variant="ghost"
          size="sm"
          icon={<LuPlus />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-[--radix-popper-anchor-width] min-w-64"
      >
        {isTextOnly ? (
          <AddMenuItem
            icon={<LuType className="size-4" />}
            title={t`Text field`}
            description={t`A label and a value`}
            onClick={() => addBlock({ type: "field", withLabel: true })}
          />
        ) : (
          <>
            <AddMenuItem
              icon={<LuType className="size-4" />}
              title={t`Text field`}
              description={t`A label and a value`}
              onClick={() => addBlock({ type: "field", withLabel: true })}
            />
            {ADD_OPTIONS.map(({ type, icon, description }) => (
              <AddMenuItem
                key={type}
                icon={icon}
                title={blockName(type)}
                description={i18n._(description)}
                onClick={() => addBlock({ type })}
              />
            ))}
          </>
        )}
        {!isTextOnly && !isDocument && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              <Trans>Shared sections</Trans>
            </DropdownMenuLabel>
            {bodySections.map((section) => (
              <DropdownMenuItem
                key={section.id}
                onClick={() =>
                  addBlock({ type: "shared", sectionId: section.id })
                }
                className="flex items-center gap-2.5"
              >
                <LuLibrary className="size-4 text-muted-foreground" />
                <span className="text-sm">{section.name}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem asChild className="flex items-center gap-2.5">
              <Link to={path.to.documentSections}>
                <LuPlus className="size-4 text-muted-foreground" />
                <span className="text-sm">
                  {bodySections.length > 0
                    ? t`New shared section`
                    : t`Create a shared section`}
                </span>
              </Link>
            </DropdownMenuItem>
          </>
        )}

        {(!isDocument || customFields.length > 0) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              <Trans>Custom fields</Trans>
            </DropdownMenuLabel>
            {customFields.map((field) => (
              <DropdownMenuItem
                key={field.id}
                onClick={() =>
                  addBlock({
                    type: "customField",
                    fieldId: field.id,
                    label: field.name
                  })
                }
                className="flex items-center gap-2.5"
              >
                <LuTag className="size-4 text-muted-foreground" />
                <span className="text-sm">{field.name}</span>
              </DropdownMenuItem>
            ))}
            {/* Leaving the modal would lose the draft. */}
            {!isDocument && (
              <DropdownMenuItem asChild className="flex items-center gap-2.5">
                <Link to={path.to.customFields}>
                  <LuPlus className="size-4 text-muted-foreground" />
                  <span className="text-sm">
                    {customFields.length > 0
                      ? t`Manage custom fields`
                      : t`Create a custom field`}
                  </span>
                </Link>
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AddMenuItem({
  icon,
  title,
  description,
  onClick
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <DropdownMenuItem
      onClick={onClick}
      className="flex items-start gap-2.5 py-2"
    >
      <span className="mt-0.5 text-muted-foreground">{icon}</span>
      <span className="flex flex-col">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
    </DropdownMenuItem>
  );
}

function blockLabel(
  block: DocumentBlock,
  sections: SectionRef[],
  deletedSection: string,
  typeName: string
): string {
  return block.type === "shared"
    ? (sections.find((s) => s.id === block.sectionId)?.name ?? deletedSection)
    : block.type === "customField"
      ? block.label || typeName
      : block.type === "field"
        ? block.label || block.value || typeName
        : typeName;
}

/** The badge that says what kind of block a row or panel shows. */
export function BlockCategoryBadge({
  category,
  className
}: {
  category: BlockCategory;
  className?: string;
}) {
  const { t } = useLingui();
  const label: Record<BlockCategory, string> = {
    page: t`Page`,
    "built-in": t`Built-in`,
    custom: t`Custom`,
    shared: t`Shared`
  };
  return (
    <Badge variant="secondary" className={className}>
      {label[category]}
    </Badge>
  );
}

interface BlockRowState {
  selected: boolean;
  shown: boolean;
}

const BlockRowContext = createContext<BlockRowState | null>(null);

function useBlockRow(): BlockRowState {
  const state = useContext(BlockRowContext);
  if (!state) throw new Error("BlockRow parts must be used within a BlockRow");
  return state;
}

interface BlockRowProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "onSelect"
> {
  selected: boolean;
  shown: boolean;
  onSelect: () => void;
}

/**
 * One row of the block tree. A click anywhere on it selects it; its Label is
 * the keyboard control, and each action stops its own click.
 */
const BlockRowRoot = forwardRef<HTMLDivElement, BlockRowProps>(
  ({ selected, shown, onSelect, className, children, ...props }, ref) => {
    const state = useMemo(() => ({ selected, shown }), [selected, shown]);
    return (
      <BlockRowContext.Provider value={state}>
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- mouse-sized hit area only; the inner Label <button> is the keyboard/AT control and its click bubbles here */}
        <div
          ref={ref}
          onClick={onSelect}
          className={cn(
            "group flex cursor-pointer items-center gap-1.5 rounded-md border px-1.5 py-2",
            "transition-colors duration-150",
            selected
              ? "border-primary bg-accent/50"
              : "border-transparent hover:border-border hover:bg-accent/30",
            !shown && !selected && "opacity-60",
            className
          )}
          {...props}
        >
          {children}
        </div>
      </BlockRowContext.Provider>
    );
  }
);
BlockRowRoot.displayName = "BlockRow";

/** The row's type icon, where the row cannot be dragged. */
function BlockRowIcon({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("p-1 text-muted-foreground/60", className)}>
      {children}
    </span>
  );
}

type BlockRowHandleProps = Omit<
  ComponentPropsWithoutRef<typeof IconButton>,
  "aria-label" | "icon" | "children"
> & { icon: ReactNode };

/** The drag handle: the type icon, which turns into a grip on hover. Spread the sortable's attributes and listeners on it. */
function BlockRowHandle({ icon, className, ...props }: BlockRowHandleProps) {
  const { t } = useLingui();
  return (
    <IconButton
      aria-label={t`Drag to reorder`}
      variant="ghost"
      size="sm"
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "cursor-grab touch-none text-muted-foreground/60 hover:bg-transparent hover:text-muted-foreground/60 active:cursor-grabbing",
        className
      )}
      {...props}
      icon={
        <span className="relative size-4">
          <span className="absolute inset-0 group-hover:opacity-0 group-focus-within:opacity-0">
            {icon}
          </span>
          <span className="absolute inset-0 md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
            <LuGripVertical className="size-4" />
          </span>
        </span>
      }
    />
  );
}

/** The row's name: the button that selects it. */
function BlockRowLabel({
  children,
  badge
}: {
  children: ReactNode;
  badge?: ReactNode;
}) {
  const { selected } = useBlockRow();
  return (
    <button
      type="button"
      aria-pressed={selected}
      className="flex flex-1 items-center gap-2 truncate text-left text-sm"
    >
      <span className="truncate">{children}</span>
      {badge}
    </button>
  );
}

function BlockRowActions({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-1.5">{children}</div>;
}

/** Shows or hides what the row stands for. */
function BlockRowToggle({
  hideLabel,
  showLabel,
  disabled,
  onToggle
}: {
  hideLabel: string;
  showLabel: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const { shown } = useBlockRow();
  return (
    <IconButton
      aria-label={shown ? hideLabel : showLabel}
      aria-pressed={shown}
      variant="ghost"
      size="sm"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={cn(
        "hover:bg-muted",
        shown
          ? "text-foreground hover:text-foreground"
          : "text-muted-foreground hover:text-muted-foreground"
      )}
      icon={
        shown ? <LuEye className="size-4" /> : <LuEyeOff className="size-4" />
      }
    />
  );
}

function BlockRowRemove({ onRemove }: { onRemove: () => void }) {
  const { t } = useLingui();
  return (
    <IconButton
      aria-label={t`Remove block`}
      variant="ghost"
      size="sm"
      onClick={(e) => {
        e.stopPropagation();
        onRemove();
      }}
      className="text-muted-foreground transition-[opacity,color] hover:bg-transparent hover:text-destructive md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
      icon={<LuTrash2 className="size-4" />}
    />
  );
}

/** In place of the toggle on a block that always prints. */
function BlockRowRequired() {
  const { t } = useLingui();
  return (
    <span
      title={t`Required — always shown`}
      className="p-1 text-muted-foreground/50"
    >
      <LuLock className="size-3.5" />
    </span>
  );
}

const BlockRow = Object.assign(BlockRowRoot, {
  Icon: BlockRowIcon,
  Handle: BlockRowHandle,
  Label: BlockRowLabel,
  Actions: BlockRowActions,
  Toggle: BlockRowToggle,
  Remove: BlockRowRemove,
  Required: BlockRowRequired
});

/** Rows that belong to the row above them, indented under it. */
function ChildRows({ children }: { children: ReactNode }) {
  return <div className="ml-3 border-l border-border/60 pl-2">{children}</div>;
}

/** A template block row after its leading icon: its name, and remove and show or hide. */
function TemplateBlockRowBody({ block }: { block: DocumentBlock }) {
  const { t } = useLingui();
  const blockName = useBlockName();
  const toggleVisible = useEditorStore((s) => s.toggleVisible);
  const removeBlock = useEditorStore((s) => s.removeBlock);
  const { sections } = useEditorData();
  const { isDocument, locked } = useDocumentModeFlags();
  const added = useEditorStore((s) => isAddedBlock(s.document, block.id));
  const meta = BLOCK_META[block.type];
  // One record's document can remove only the blocks it added.
  const canRemove =
    !isBuiltInBlock(block.type) && !locked && (!isDocument || added);

  return (
    <>
      <BlockRow.Label
        badge={
          isBuiltInBlock(block.type) ? undefined : (
            <BlockCategoryBadge
              category={meta.category}
              className="shrink-0 text-xs"
            />
          )
        }
      >
        {blockLabel(
          block,
          sections,
          t`Shared Section (deleted)`,
          blockName(block.type)
        )}
      </BlockRow.Label>
      <BlockRow.Actions>
        {canRemove && (
          <BlockRow.Remove onRemove={() => removeBlock(block.id)} />
        )}
        {meta.hideable ? (
          <BlockRow.Toggle
            hideLabel={t`Hide block`}
            showLabel={t`Show block`}
            disabled={locked}
            onToggle={() => toggleVisible(block.id)}
          />
        ) : (
          <BlockRow.Required />
        )}
      </BlockRow.Actions>
    </>
  );
}

function useTemplateBlockRow(id: string) {
  const block = useEditorStore((s) => s.blocks.find((b) => b.id === id));
  const selected = useEditorStore((s) => s.selectedId === id);
  const pickBlock = usePickBlock();
  return { block, selected, onSelect: () => pickBlock(id) };
}

/** A body block in print order, dragged by its handle unless the record is locked. */
function SortableBlockRow({ id }: { id: string }) {
  const { block, selected, onSelect } = useTemplateBlockRow(id);
  const { locked } = useDocumentModeFlags();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id, disabled: locked });
  if (!block) return null;

  return (
    <BlockRow
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: transition ?? undefined
      }}
      selected={selected}
      shown={block.visible}
      onSelect={onSelect}
      className={cn(isDragging && "opacity-50 shadow-sm")}
    >
      {locked ? (
        // A locked record's document keeps its order.
        <BlockRow.Icon>{blockIcon(block.type)}</BlockRow.Icon>
      ) : (
        <BlockRow.Handle
          icon={blockIcon(block.type)}
          {...attributes}
          {...listeners}
        />
      )}
      <TemplateBlockRowBody block={block} />
    </BlockRow>
  );
}

/**
 * A block row that cannot be dragged: a block pinned under the header, the
 * Summary nested under Line Items, and the rows under "Not on the page".
 */
function StaticBlockRow({ id }: { id: string }) {
  const { block, selected, onSelect } = useTemplateBlockRow(id);
  if (!block) return null;

  return (
    <BlockRow selected={selected} shown={block.visible} onSelect={onSelect}>
      <BlockRow.Icon>{blockIcon(block.type)}</BlockRow.Icon>
      <TemplateBlockRowBody block={block} />
    </BlockRow>
  );
}

/**
 * The page Header — pinned (not reorderable). Eye toggles it on/off; selecting
 * it opens the header config (a link to its global shared section).
 */
function HeaderRow({ id }: { id: string }) {
  const { t } = useLingui();
  const selected = useEditorStore((s) => s.selectedId === id);
  const headerSectionId = useEditorStore((s) => s.headerSectionId);
  const setHeaderSection = useEditorStore((s) => s.setHeaderSection);
  const pickBlock = usePickBlock();
  const { isDocument } = useDocumentModeFlags();
  const shown = headerSectionId !== null;

  return (
    <BlockRow selected={selected} shown={shown} onSelect={() => pickBlock(id)}>
      <BlockRow.Icon className="text-muted-foreground/40">
        <LuPanelTop className="size-4" />
      </BlockRow.Icon>
      <BlockRow.Label>
        <Trans>Header</Trans>
      </BlockRow.Label>
      {!isDocument && (
        <BlockRow.Actions>
          <BlockRow.Toggle
            hideLabel={t`Hide Header`}
            showLabel={t`Show Header`}
            onToggle={() =>
              setHeaderSection(shown ? null : BUILT_IN_SECTION_IDS.header)
            }
          />
        </BlockRow.Actions>
      )}
    </BlockRow>
  );
}

/**
 * The Logo — a child of the Header, shown indented in the tree so it can be
 * configured inline (variant, crop, height) instead of via the header dialog.
 * Only rendered while the header is shown. Eye toggles `showLogo`.
 */
function HeaderLogoRow() {
  const { t } = useLingui();
  const selected = useEditorStore((s) => s.selectedId === HEADER_LOGO_ID);
  const headerSectionId = useEditorStore((s) => s.headerSectionId);
  const pickBlock = usePickBlock();
  const { section, config, patch } = useHeaderConfig();
  const { isDocument } = useDocumentModeFlags();
  // Hide the node when the header is off or its section isn't available. The
  // logo is company-wide, so one record's document does not show it.
  if (!section || headerSectionId === null || isDocument) return null;
  const shown = config.showLogo;

  return (
    <ChildRows>
      <BlockRow
        selected={selected}
        shown={shown}
        onSelect={() => pickBlock(HEADER_LOGO_ID)}
      >
        <BlockRow.Icon className="text-muted-foreground/40">
          <LuImage className="size-4" />
        </BlockRow.Icon>
        <BlockRow.Label>
          <Trans>Logo</Trans>
        </BlockRow.Label>
        <BlockRow.Actions>
          <BlockRow.Toggle
            hideLabel={t`Hide logo`}
            showLabel={t`Show logo`}
            onToggle={() => patch({ showLogo: !shown })}
          />
        </BlockRow.Actions>
      </BlockRow>
    </ChildRows>
  );
}

/**
 * The page Footer — chrome, not a flow block, so it's a static row pinned below
 * the sortable blocks. Eye toggles the footer on/off; selecting it opens the
 * footer config (page numbers, registration line).
 */
export function FooterRow() {
  const { t } = useLingui();
  const footerSectionId = useEditorStore((s) => s.footerSectionId);
  const setFooterSection = useEditorStore((s) => s.setFooterSection);
  const selected = useEditorStore((s) => s.selectedId === FOOTER_BLOCK_ID);
  const pickBlock = usePickBlock();
  const { isDocument } = useDocumentModeFlags();
  const shown = footerSectionId !== null;

  return (
    <BlockRow
      selected={selected}
      shown={shown}
      onSelect={() => pickBlock(FOOTER_BLOCK_ID)}
    >
      <BlockRow.Icon className="text-muted-foreground/40">
        <LuPanelBottom className="size-4" />
      </BlockRow.Icon>
      <BlockRow.Label>
        <Trans>Footer</Trans>
      </BlockRow.Label>
      {!isDocument && (
        <BlockRow.Actions>
          <BlockRow.Toggle
            hideLabel={t`Hide Footer`}
            showLabel={t`Show Footer`}
            onToggle={() =>
              setFooterSection(shown ? null : BUILT_IN_SECTION_IDS.footer)
            }
          />
        </BlockRow.Actions>
      )}
    </BlockRow>
  );
}
