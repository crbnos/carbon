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
  SelectValue
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  LuArrowRightLeft,
  LuEllipsisVertical,
  LuTrash,
  LuTriangleAlert,
  LuEye,
  LuEyeOff
} from "react-icons/lu";
import { canWriteField } from "../../items.utils";
import { RowForm, text } from "./InspectorForm";
import {
  OperationFields,
  ParameterFields,
  PartFields,
  ToolFields
} from "./InspectorRows";
import { StepFields } from "./InspectorStep";
import { useSelection } from "./selection";
import {
  type RowView,
  useChildren,
  useIsOff,
  useLabels,
  useMethodEditor,
  useMethodEditorStore,
  useOperationNumber,
  useParent,
  useRow,
  useRowChange,
  useRowIssues
} from "./state/hooks";
import { groupKey, isGone, type RowKey } from "./state/model";
import { isSaved, useMethodEditorPanels } from "./state/panels";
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
  if (!primary) return <HowTo />;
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
  header: ReactNode;
  /** Buttons for the shown row, set beside the collapse button at its size. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    // Each row's panel mounts fresh: a short fade from half opacity marks the
    // change without slowing arrow-key browsing.
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-card animate-in fade-in-50 duration-150 ease-out motion-reduce:animate-none">
      <header className="sticky top-0 z-20 flex items-start gap-2 border-b border-border bg-card/95 px-4 py-3 backdrop-blur">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">{header}</div>
        <div className="flex shrink-0 items-center gap-1">
          {actions}
          <CollapsePaneButton pane="editor" />
        </div>
      </header>
      <div className="flex flex-col gap-6 px-4 py-4">{children}</div>
    </div>
  );
}

function HowTo() {
  return (
    <Panel
      header={
        <h2 className="text-base font-medium">
          <Trans>How to edit this method</Trans>
        </h2>
      }
    >
      <ol className="flex flex-col gap-3 text-sm">
        <HowToStep number={1}>
          <Trans>Select an operation or step on the left.</Trans>
        </HowToStep>
        <HowToStep number={2}>
          <Trans>Change it here. Each change is kept as a draft.</Trans>
        </HowToStep>
        <HowToStep number={3}>
          <Trans>
            Review and save. Nothing changes on the shop floor until you save.
          </Trans>
        </HowToStep>
      </ol>
    </Panel>
  );
}

function HowToStep({
  number,
  children
}: {
  number: number;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3">
      <span className="grid size-6 shrink-0 place-items-center rounded-full border border-border font-mono text-xs text-muted-foreground">
        {number}
      </span>
      <span className="pt-0.5 text-pretty">{children}</span>
    </li>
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
  isDisabled,
  onPreview
}: InspectorProps & { rowKey: RowKey }) {
  const row = useRow(rowKey);
  const gone = useMethodEditor((s) => isGone(s.model, rowKey));
  const parent = useParent(rowKey);
  const panels = useMethodEditorPanels();
  if (!row) return <HowTo />;
  const OperationSummary = panels.operationSummary;
  const ShopFloor =
    row.entity === "operation"
      ? panels.operation
      : row.entity === "step"
        ? panels.step
        : undefined;
  return (
    <Panel
      header={<Header row={row} parent={parent} />}
      actions={
        <RowMenu row={row} parent={parent} isDisabled={isDisabled || gone} />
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
          {isSaved(row) && row.entity === "operation" && OperationSummary && (
            <OperationSummary row={row} />
          )}
          <Issues rowKey={rowKey} />
          <RowForm row={row} isDisabled={isDisabled}>
            {row.entity === "operation" ? (
              <OperationFields onPreview={onPreview} />
            ) : row.entity === "step" ? (
              <StepFields operation={parent} onPreview={onPreview} />
            ) : row.entity === "material" ? (
              <PartFields />
            ) : row.entity === "tool" ? (
              <ToolFields />
            ) : row.entity === "parameter" ? (
              <ParameterFields />
            ) : null}
          </RowForm>
          {isSaved(row) && ShopFloor && <ShopFloor row={row} />}
        </>
      )}
    </Panel>
  );
}

function Header({ row, parent }: { row: RowView; parent: RowKey | null }) {
  const { t } = useLingui();
  const labels = useLabels();
  const v = row.values;
  const op = useOperationNumber(row.entity === "operation" ? row.key : parent);
  const stepNumber = useMethodEditor((s) =>
    row.entity === "step" && parent
      ? (s.model.children.get(groupKey(parent, "step")) ?? []).indexOf(
          row.key
        ) + 1
      : 0
  );
  const off = useIsOff(
    row.entity === "operation" || row.entity === "step" ? row.key : null
  );
  const item = labels.items[text(row.entity === "tool" ? v.toolId : v.itemId)];
  const [eyebrow, name] =
    row.entity === "operation"
      ? [
          t`Editing operation · Op ${op}`,
          text(v.description) || t`Untitled operation`
        ]
      : row.entity === "step"
        ? [
            t`Editing step · Step ${stepNumber} of Op ${op}`,
            text(v.name) || t`Untitled step`
          ]
        : row.entity === "material"
          ? [
              t`Editing part`,
              item?.readableIdWithRevision ??
                (text(v.description) || t`New part`)
            ]
          : row.entity === "tool"
            ? [t`Editing tool`, item?.readableIdWithRevision ?? t`New tool`]
            : [t`Editing parameter`, text(v.key) || t`New parameter`];
  return (
    <>
      <span className="text-xs text-muted-foreground">{eyebrow}</span>
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="min-w-0 truncate text-base font-medium">{name}</h2>
        {off && (
          <Badge variant="gray" className="shrink-0">
            <Trans>Invisible</Trans>
          </Badge>
        )}
        <ChangeMark rowKey={row.key} />
      </div>
      {row.entity === "material" && item && (
        <span className="truncate text-xs text-muted-foreground">
          {item.name}
        </span>
      )}
    </>
  );
}

function ChangeMark({ rowKey }: { rowKey: RowKey }) {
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
  const operations = useChildren(null, "operation");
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
                    disabled={parent === null}
                    onClick={() => move(null)}
                  >
                    <Trans>Whole method</Trans>
                  </DropdownMenuItem>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
          </>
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
