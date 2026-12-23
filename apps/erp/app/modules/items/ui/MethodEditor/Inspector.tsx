// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
  Kbd
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import {
  LuArrowDown,
  LuArrowRightLeft,
  LuGitFork,
  LuMonitorPlay,
  LuPlus,
  LuEllipsisVertical,
  LuTrash,
  LuTriangleAlert,
  LuEye,
  LuEyeOff
} from "react-icons/lu";
import { useShallow } from "zustand/react/shallow";
import { canWriteField } from "~/modules/items/items.utils";
import { text } from "./field-values";
import { CorrectionFields } from "./InspectorCorrection";
import { RowForm } from "./InspectorForm";
import {
  OperationFields,
  ParameterFields,
  PartFields,
  ToolFields
} from "./InspectorRows";
import { ConfigurationOverview } from "./InspectorRules";
import { StepFields } from "./InspectorStep";
import { useSelection, useShopFloorView } from "./selection";
import {
  type RowView,
  useChildren,
  useIsLocked,
  useCorrectionNumber,
  useIsOff,
  useLabels,
  useLevel,
  useMethodEditor,
  useMethodEditorStore,
  useOperationNumber,
  useOperationSequence,
  useOperationSequenceActions,
  useParent,
  useRow,
  useRowChange,
  useRowIssues
} from "./state/hooks";
import { groupKey, isGone, type RowKey } from "./state/model";
import {
  isSaved,
  type MethodEditorPanels,
  useMethodEditorPanels
} from "./state/panels";
import { WaitingBadge } from "./WaitingRequests";
import { CollapsePaneButton } from "./WorkspaceSplit";

type InspectorProps = {
  /** A hint only: the server decides what may change. */
  isDisabled: boolean;
  /** Opens the shop floor preview of an operation. */
  onPreview: (operation: RowKey) => void;
};

/** The editor pane: the selected row's fields, bulk actions for several rows, or how to start. */
export function Inspector({ isDisabled, onPreview }: InspectorProps) {
  const { keys, primary } = useSelection();
  if (keys.length > 1) return <BulkPanel keys={keys} isDisabled={isDisabled} />;
  if (!primary) return <Overview />;
  return (
    <RowPanel
      key={primary}
      rowKey={primary}
      isDisabled={isDisabled}
      onPreview={onPreview}
    />
  );
}

function Panel({
  header,
  actions,
  children
}: {
  /** The header's content; `scrolled` is true once the body moved under it. */
  header: ReactNode | ((scrolled: boolean) => ReactNode);
  /** Buttons for the shown row, set beside the collapse button at its size. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [scrolled, setScrolled] = useState(false);
  return (
    // Each row's panel mounts fresh: a short fade from half opacity marks the
    // change without slowing arrow-key browsing.
    <div
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-card animate-in fade-in-50 duration-150 ease-out motion-reduce:animate-none"
      onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 40)}
    >
      <header
        className={cn(
          "sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-card/95 px-4 backdrop-blur transition-colors",
          scrolled ? "border-border" : "border-transparent"
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {typeof header === "function" ? header(scrolled) : header}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {actions}
          <CollapsePaneButton pane="editor" />
        </div>
      </header>
      <div className="flex flex-col gap-6 px-4 pb-8 pt-1">{children}</div>
    </div>
  );
}

/** With nothing selected: the method at a glance, and how to start. */
function Overview() {
  const counts = useMethodEditor(
    useShallow((s) => {
      const live = (keys: readonly RowKey[] | undefined) =>
        (keys ?? []).filter((key) => !isGone(s.model, key));
      const operations = live(
        s.model.children.get(groupKey(null, "operation"))
      );
      let steps = 0;
      let parts = live(s.model.children.get(groupKey(null, "material"))).length;
      for (const operation of operations) {
        steps += live(s.model.children.get(groupKey(operation, "step"))).length;
        parts += live(
          s.model.children.get(groupKey(operation, "material"))
        ).length;
      }
      return { operations: operations.length, steps, parts };
    })
  );
  return (
    <Panel
      header={
        <h2 className="text-sm font-medium">
          <Trans>Overview</Trans>
        </h2>
      }
    >
      <dl className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border">
        <Stat value={counts.operations}>
          <Plural
            value={counts.operations}
            one="Operation"
            other="Operations"
          />
        </Stat>
        <Stat value={counts.steps}>
          <Plural value={counts.steps} one="Step" other="Steps" />
        </Stat>
        <Stat value={counts.parts}>
          <Plural value={counts.parts} one="Part" other="Parts" />
        </Stat>
      </dl>
      <div className="flex flex-col gap-1.5 text-sm text-muted-foreground text-pretty">
        <p>
          <Trans>
            Select an operation or step to edit it. Changes stay in this draft
            until you review them.
          </Trans>
        </p>
        <p className="text-xs">
          <Trans>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> move through the rows · <Kbd>⌘D</Kbd>{" "}
            copies a row · <Kbd>⌫</Kbd> deletes it · <Kbd>⌘Z</Kbd> undoes a
            change
          </Trans>
        </p>
      </div>
      <ConfigurationOverview />
    </Panel>
  );
}

function Stat({ value, children }: { value: number; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
      <dt className="order-2 truncate text-xs text-muted-foreground">
        {children}
      </dt>
      <dd className="order-1 text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function OperationLabel({ operation }: { operation: RowKey }) {
  const row = useRow(operation);
  const number = useOperationNumber(operation);
  const description = text(row?.values.description);
  return (
    <Trans>
      Op {number} · {description}
    </Trans>
  );
}

function BulkPanel({
  keys,
  isDisabled
}: {
  keys: readonly RowKey[];
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const operations = useChildren(null, "operation");
  const { select } = useSelection();
  const count = keys.length;
  // Operations themselves have no operation to move to.
  const movable = keys.some((key) => !key.startsWith("operation:"));
  return (
    <Panel
      header={
        <h2 className="text-base font-medium">
          <Plural value={count} one="# selected" other="# selected" />
        </h2>
      }
    >
      <p className="text-sm text-muted-foreground text-pretty">
        <Trans>
          Each action below is one change for all of them, and one undo.
        </Trans>
      </p>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">
          <Trans>Move to operation</Trans>
        </span>
        <Select
          value=""
          disabled={isDisabled || !movable}
          onValueChange={(to) =>
            store.getState().move(keys, { to: to as RowKey })
          }
        >
          <SelectTrigger aria-label={t`Move to operation`}>
            <SelectValue placeholder={t`Choose an operation`} />
          </SelectTrigger>
          <SelectContent>
            {operations.map((operation) => (
              <SelectItem key={operation} value={operation}>
                <OperationLabel operation={operation} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Button
          variant="destructive"
          leftIcon={<LuTrash />}
          isDisabled={isDisabled}
          onClick={() => {
            store.getState().remove(keys);
            select([]);
          }}
        >
          <Plural value={count} one="Delete # row" other="Delete # rows" />
        </Button>
      </div>
    </Panel>
  );
}

function RowPanel({
  rowKey,
  isDisabled: isReadOnly,
  onPreview
}: InspectorProps & { rowKey: RowKey }) {
  const row = useRow(rowKey);
  const gone = useMethodEditor((s) => isGone(s.model, rowKey));
  const parent = useParent(rowKey);
  const locked = useIsLocked(rowKey);
  const isDisabled = isReadOnly || locked;
  if (!row) return <Overview />;
  return (
    <Panel
      header={(scrolled) => (
        <Header row={row} parent={parent} scrolled={scrolled} />
      )}
      actions={
        <>
          {!gone && (
            <LiveRowActions
              row={row}
              parent={parent}
              isDisabled={isDisabled}
              onPreview={onPreview}
            />
          )}
          <RowMenu row={row} parent={parent} isDisabled={isDisabled || gone} />
        </>
      }
    >
      {gone ? (
        <p className="text-sm text-muted-foreground">
          <Trans>
            This row is deleted. Undo the delete to bring it back, or discard
            all changes.
          </Trans>
        </p>
      ) : (
        <>
          {locked && (
            <p className="text-sm text-muted-foreground">
              <Trans>
                This correction waits for approval. You can change it once it is
                approved.
              </Trans>
            </p>
          )}
          <RowBody row={row} parent={parent} isDisabled={isDisabled} />
        </>
      )}
    </Panel>
  );
}

/** The header buttons of a row that is not deleted: its Visible switch and its preview. */
function LiveRowActions({
  row,
  parent,
  isDisabled,
  onPreview
}: InspectorProps & { row: RowView; parent: RowKey | null }) {
  const previewable =
    row.level === null && (row.entity === "operation" || row.entity === "step");
  return (
    <>
      <VisibleToggle row={row} isDisabled={isDisabled} />
      {previewable && (
        <PreviewButton
          operation={row.entity === "operation" ? row.key : parent}
          onPreview={onPreview}
        />
      )}
    </>
  );
}

/** A live row's form, between the panels its root type adds to a saved row. */
function RowBody({
  row,
  parent,
  isDisabled
}: {
  row: RowView;
  parent: RowKey | null;
  isDisabled: boolean;
}) {
  const panels = useMethodEditorPanels();
  const OperationSummary =
    row.entity === "operation" ? panels.operationSummary : undefined;
  const ShopFloor = shopFloorPanel(panels, row.entity);
  return (
    <>
      {isSaved(row) && OperationSummary && <OperationSummary row={row} />}
      <Issues rowKey={row.key} />
      <RowForm row={row} isDisabled={isDisabled}>
        <RowFields entity={row.entity} parent={parent} />
      </RowForm>
      {isSaved(row) && ShopFloor && <ShopFloor row={row} />}
    </>
  );
}

function shopFloorPanel(panels: MethodEditorPanels, entity: RowView["entity"]) {
  if (entity === "operation") return panels.operation;
  return entity === "step" ? panels.step : undefined;
}

function RowFields({
  entity,
  parent
}: {
  entity: RowView["entity"];
  parent: RowKey | null;
}) {
  switch (entity) {
    case "correction":
      return <CorrectionFields />;
    case "operation":
      return <OperationFields />;
    case "step":
      return <StepFields operation={parent} />;
    case "material":
      return <PartFields />;
    case "tool":
      return <ToolFields />;
    case "parameter":
      return <ParameterFields />;
    default:
      return null;
  }
}

/**
 * The row's place and kind. An operation or step shows its name here once
 * its title has scrolled away; a part, tool or parameter, which has no
 * title field, always does.
 */
function Header({
  row,
  parent,
  scrolled
}: {
  row: RowView;
  parent: RowKey | null;
  scrolled: boolean;
}) {
  const { place, kind, name } = useHeaderLabels(row, parent);
  const off = useIsOff(isTitled(row.entity) ? row.key : null);
  const titled = isTitled(row.entity) || row.entity === "correction";
  const showName = !titled || scrolled;
  return (
    <>
      <span className="shrink-0 whitespace-nowrap rounded-md border border-border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
        {place}
      </span>
      {/* The kind and the name share one slot: the name takes it once scrolled. */}
      <span className="grid min-w-0 flex-1 items-center [&>*]:col-start-1 [&>*]:row-start-1">
        <span
          aria-hidden={showName}
          className={cn(
            "truncate text-sm text-muted-foreground transition-opacity duration-150",
            showName && "opacity-0"
          )}
        >
          {kind}
        </span>
        <h2
          aria-hidden={!showName}
          className={cn(
            "flex min-w-0 items-baseline gap-2 transition-opacity duration-150",
            !showName && "opacity-0"
          )}
        >
          <span className="truncate text-sm font-medium">{name}</span>
          {!titled && kind && (
            <span className="truncate text-xs text-muted-foreground">
              {kind}
            </span>
          )}
        </h2>
      </span>
      {off && (
        <Badge variant="gray" className="shrink-0">
          <Trans>Invisible</Trans>
        </Badge>
      )}
      <ChangeMark rowKey={row.key} />
    </>
  );
}

const isTitled = (entity: RowView["entity"]) =>
  entity === "operation" || entity === "step";

/** A header's three texts: the row's own place, its kind, and its name. */
type HeaderTexts = [own: string, kind: string, name: string];

/** The header's place ("C2 · Op 20"), kind and name for any row. */
function useHeaderLabels(row: RowView, parent: RowKey | null) {
  const { t } = useLingui();
  const correction = useCorrectionNumber(
    row.entity === "correction" ? row.key : row.level
  );
  const titled = useTitledTexts(row, parent, correction);
  const listed = useListedTexts(row);
  const [own, kind, name] = titled ?? listed;
  // A correction's own row says which correction it is on.
  const place =
    row.level && row.entity !== "correction" ? t`C${correction} · ${own}` : own;
  return { place, kind, name };
}

/** The texts of a row with a title field: a correction, operation or step. Null for the rest. */
function useTitledTexts(
  row: RowView,
  parent: RowKey | null,
  correction: number
): HeaderTexts | null {
  const { t } = useLingui();
  const v = row.values;
  const op = useOperationNumber(row.entity === "operation" ? row.key : parent);
  const stepNumber = useMethodEditor((s) =>
    row.entity === "step" && parent
      ? (s.model.children.get(groupKey(parent, "step")) ?? []).indexOf(
          row.key
        ) + 1
      : 0
  );
  if (row.entity === "correction")
    return [
      t`C${correction}`,
      t`Correction`,
      text(v.name) || t`Untitled correction`
    ];
  if (row.entity === "operation")
    return [
      t`Op ${op}`,
      text(v.operationType),
      text(v.description) || t`Untitled operation`
    ];
  if (row.entity === "step")
    return [
      t`Step ${stepNumber} · Op ${op}`,
      text(v.type),
      text(v.name) || t`Untitled step`
    ];
  return null;
}

/** The texts of a row named by what it lists: a part, a tool or a parameter. */
function useListedTexts(row: RowView): HeaderTexts {
  const { t } = useLingui();
  const labels = useLabels();
  const v = row.values;
  const item = labels.items[text(row.entity === "tool" ? v.toolId : v.itemId)];
  if (row.entity === "material")
    return [
      t`Part`,
      item?.name ?? "",
      item?.readableIdWithRevision ?? (text(v.description) || t`New part`)
    ];
  if (row.entity === "tool")
    return [
      t`Tool`,
      item?.name ?? "",
      item?.readableIdWithRevision ?? t`New tool`
    ];
  return [t`Parameter`, "", text(v.key) || t`New parameter`];
}

/**
 * The row's own Visible switch, as the tree's eye. An invisible operation or
 * step stays on the method; jobs and quotes made from it leave it out. Only
 * a make method has the switch.
 */
function VisibleToggle({
  row,
  isDisabled
}: {
  row: RowView;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const rootType = useMethodEditor((s) => s.root.type);
  const offByOperation = useIsOff(row.key) && row.values.active !== false;
  if (
    (row.entity !== "operation" && row.entity !== "step") ||
    !canWriteField(rootType, row.entity, "active")
  )
    return null;
  const off = row.values.active === false;
  const label = off ? t`Make visible` : t`Make invisible`;
  const hint = offByOperation
    ? t`Its operation is invisible, so jobs and quotes leave this step out too.`
    : row.entity === "step"
      ? t`An invisible step stays on the method; jobs and quotes leave it out.`
      : t`An invisible operation stays on the method; jobs and quotes leave it out.`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          variant="ghost"
          aria-label={label}
          aria-pressed={off}
          icon={off ? <LuEyeOff /> : <LuEye />}
          isDisabled={isDisabled}
          className={cn(off && "text-muted-foreground")}
          onClick={() => store.getState().setFields(row.key, { active: off })}
        />
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64 text-pretty">
        <p className="font-medium">{label}</p>
        <p className="text-muted-foreground">{hint}</p>
      </TooltipContent>
    </Tooltip>
  );
}

/** Opens the shop floor preview of the row's operation beside the editor. */
function PreviewButton({
  operation,
  onPreview
}: {
  operation: RowKey | null;
  onPreview: (operation: RowKey) => void;
}) {
  const { t } = useLingui();
  // The preview is already beside the editor.
  const [previewing] = useShopFloorView();
  if (!operation || previewing) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          variant="ghost"
          aria-label={t`Preview on the shop floor`}
          icon={<LuMonitorPlay />}
          onClick={() => onPreview(operation)}
        />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <Trans>Preview on the shop floor</Trans>
      </TooltipContent>
    </Tooltip>
  );
}

function ChangeMark({ rowKey }: { rowKey: RowKey }) {
  return (
    <>
      <WaitingBadge rowKey={rowKey} />
      <EditBadge rowKey={rowKey} />
    </>
  );
}

function EditBadge({ rowKey }: { rowKey: RowKey }) {
  const change = useRowChange(rowKey);
  if (change.isNew)
    return (
      <Badge variant="green" className="shrink-0">
        <Trans>New</Trans>
      </Badge>
    );
  if (change.moved)
    return (
      <Badge variant="orange" className="shrink-0">
        <Trans>Moved</Trans>
      </Badge>
    );
  if (change.edited)
    return (
      <Badge variant="blue" className="shrink-0">
        <Trans>Edited</Trans>
      </Badge>
    );
  return null;
}

/** The last review's refusals and conflicts for this row, in the server's words. */
function Issues({ rowKey }: { rowKey: RowKey }) {
  const { refusals, conflicts } = useRowIssues(rowKey);
  if (refusals.length === 0 && conflicts.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      {refusals.map((refusal) => (
        <li
          key={`${refusal.code}:${refusal.key}:${refusal.message}`}
          className="flex gap-2"
        >
          <LuTriangleAlert className="mt-0.5 size-4 shrink-0" />
          {refusal.message}
        </li>
      ))}
      {conflicts.length > 0 && (
        <li className="flex gap-2">
          <LuTriangleAlert className="mt-0.5 size-4 shrink-0" />
          <Plural
            value={conflicts.length}
            one="Someone else changed # field here. Choose a value in Review."
            other="Someone else changed # fields here. Choose values in Review."
          />
        </li>
      )}
    </ul>
  );
}

function RowMenu({
  row,
  parent,
  isDisabled
}: {
  row: RowView;
  parent: RowKey | null;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  // A row moves on its own level: the routing's operations or its correction's.
  const level = useLevel(row.key);
  const operations = useChildren(level, "operation");
  const { select } = useSelection();
  const rootType = useMethodEditor((s) => s.root.type);
  const movable =
    row.entity === "step" || row.entity === "tool" || row.entity === "material";
  const move = (to: RowKey | null) => store.getState().move([row.key], { to });
  // Off is the row's own switch: a step of an operation that is off still has its own.
  const switchable = canWriteField(rootType, row.entity, "active");
  const off = row.values.active === false;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          variant="ghost"
          aria-label={t`More actions`}
          icon={<LuEllipsisVertical />}
          isDisabled={isDisabled}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[200px]">
        {movable && (
          <>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <DropdownMenuIcon icon={<LuArrowRightLeft />} />
                <Trans>Move to operation</Trans>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {operations.map((operation) => (
                  <DropdownMenuItem
                    key={operation}
                    disabled={operation === parent}
                    onClick={() => move(operation)}
                  >
                    <OperationLabel operation={operation} />
                  </DropdownMenuItem>
                ))}
                {row.entity === "material" && (
                  <DropdownMenuItem
                    disabled={parent === null || parent === level}
                    onClick={() => move(null)}
                  >
                    {level ? (
                      <Trans>No operation</Trans>
                    ) : (
                      <Trans>Whole method</Trans>
                    )}
                  </DropdownMenuItem>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
          </>
        )}
        {row.entity === "operation" && (
          <OperationSequenceItems operation={row.key} />
        )}
        {switchable && (
          <>
            <DropdownMenuItem
              onClick={() =>
                store.getState().setFields(row.key, { active: off })
              }
            >
              <DropdownMenuIcon icon={off ? <LuEye /> : <LuEyeOff />} />
              {off ? (
                <Trans>Make visible</Trans>
              ) : (
                <Trans>Make invisible</Trans>
              )}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          destructive
          onClick={() => {
            store.getState().remove([row.key]);
            select(row.entity === "step" && parent ? [parent] : []);
          }}
        >
          <DropdownMenuIcon icon={<LuTrash />} />
          <Trans>Delete</Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** How the operation runs, and a new operation beside it, as menu items. */
function OperationSequenceItems({ operation }: { operation: RowKey }) {
  const sequence = useOperationSequence(operation);
  const { runAlongside, runAfter, addAlongside } =
    useOperationSequenceActions(operation);
  if (!sequence) return null;
  const previous = sequence.previousLabel;
  const alongside = sequence.order === "With Previous" && !sequence.isFirst;
  return (
    <>
      {alongside ? (
        <DropdownMenuItem onClick={runAfter}>
          <DropdownMenuIcon icon={<LuArrowDown />} />
          <Trans>Run after Op {previous}</Trans>
        </DropdownMenuItem>
      ) : (
        runAlongside &&
        previous && (
          <DropdownMenuItem onClick={runAlongside}>
            <DropdownMenuIcon icon={<LuGitFork />} />
            <Trans>Run alongside Op {previous}</Trans>
          </DropdownMenuItem>
        )
      )}
      <DropdownMenuItem onClick={addAlongside}>
        <DropdownMenuIcon icon={<LuPlus />} />
        <Trans>Add operation alongside</Trans>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
