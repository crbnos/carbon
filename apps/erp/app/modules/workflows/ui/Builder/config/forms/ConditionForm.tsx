// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  Clause,
  ConditionPath,
  WorkflowIssue
} from "@carbon/ee/workflows";
import {
  Button,
  IconButton,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle
} from "@carbon/react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { LuGripVertical, LuPlus, LuX } from "react-icons/lu";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import ClauseRow from "~/modules/workflows/ui/Builder/config/ClauseRow";
import { CombinatorToggle } from "~/modules/workflows/ui/Builder/config/CombinatorToggle";
import { FormStack } from "~/modules/workflows/ui/Builder/config/layout";
import { useBuilderStore } from "~/modules/workflows/ui/Builder/context";
import { OutputHandle } from "~/modules/workflows/ui/Builder/OutputHandle";
import { conditionPathLabel } from "~/modules/workflows/ui/Builder/ports";
import { POINTER_SENSOR_OPTIONS } from "~/utils/drag-sensors";
import type { NodeFormProps } from "./index";

const newClause = (): Clause => ({
  left: {
    kind: "literal",
    type: { kind: "primitive", of: "string" },
    value: ""
  },
  operator: "eq",
  right: {
    kind: "literal",
    type: { kind: "primitive", of: "string" },
    value: ""
  }
});

type SortableClauseItemProps = {
  sortId: string;
  clause: Clause;
  index: number;
  canRemove: boolean;
  onChange: (index: number, patch: Partial<Clause>) => void;
  onRemove: (index: number) => void;
  context: { nodeId: string; inLoop: boolean };
  combinator: "and" | "or";
  isLast: boolean;
  onCombinatorChange: (v: "and" | "or") => void;
  fieldPath: string;
  issues?: WorkflowIssue[];
  isReadOnly?: boolean;
};

function SortableClauseItem({
  sortId,
  clause,
  index,
  canRemove,
  onChange,
  onRemove,
  context,
  combinator,
  isLast,
  onCombinatorChange,
  fieldPath,
  issues,
  isReadOnly
}: SortableClauseItemProps) {
  const { t } = useLingui();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: sortId, disabled: isReadOnly });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1
  };

  const grip = (
    <button
      type="button"
      aria-label={t`Drag to reorder`}
      disabled={isReadOnly}
      className="nodrag nopan flex h-8 w-5 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing"
      {...attributes}
      {...listeners}
    >
      <LuGripVertical className="size-3.5" />
    </button>
  );

  return (
    <div ref={setNodeRef} style={style}>
      <ClauseRow
        clause={clause}
        index={index}
        canRemove={canRemove}
        onChange={onChange}
        onRemove={onRemove}
        context={context}
        grip={grip}
        fieldPath={fieldPath}
        issues={issues}
        isReadOnly={isReadOnly}
      />
      {!isLast && (
        <div className="flex justify-center py-3">
          <CombinatorToggle
            value={combinator}
            onChange={onCombinatorChange}
            isReadOnly={isReadOnly}
          />
        </div>
      )}
    </div>
  );
}

export function ConditionForm({
  node,
  issues,
  isReadOnly
}: NodeFormProps<"condition">) {
  const updateNodeData = useBuilderStore((s) => s.updateNodeData);
  const onEdgesChange = useBuilderStore((s) => s.onEdgesChange);
  const edges = useBuilderStore((s) => s.edges);
  const { t } = useLingui();
  // A path whose removal would disconnect edges waits here for confirmation.
  const pendingRemoval = useDrawerItem<{ pathId: string; count: number }>();

  const { paths } = node.data;

  const hasElse = paths.some((p) => p.kind === "else");

  function setPaths(next: ConditionPath[]) {
    updateNodeData(node.id, { paths: next });
  }

  function updatePath(pathId: string, patch: Partial<ConditionPath>) {
    setPaths(paths.map((p) => (p.id === pathId ? { ...p, ...patch } : p)));
  }

  function addElseIf() {
    const path: ConditionPath = {
      id: nanoid(),
      kind: "elseIf",
      combinator: "and",
      clauses: []
    };
    const elseIdx = paths.findIndex((p) => p.kind === "else");
    const next = [...paths];
    elseIdx === -1 ? next.push(path) : next.splice(elseIdx, 0, path);
    setPaths(next);
  }

  function addElse() {
    setPaths([
      ...paths,
      { id: nanoid(), kind: "else", combinator: "and", clauses: [] }
    ]);
  }

  function connectionsOf(pathId: string) {
    return edges.filter(
      (e) => e.source === node.id && e.sourceHandle === pathId
    );
  }

  function removePath(pathId: string) {
    const count = connectionsOf(pathId).length;
    if (count > 0) {
      pendingRemoval.open({ pathId, count });
      return;
    }
    setPaths(paths.filter((p) => p.id !== pathId));
  }

  function confirmRemovePath(pathId: string) {
    const affected = connectionsOf(pathId);
    if (affected.length > 0) {
      onEdgesChange(
        affected.map((e) => ({ type: "remove" as const, id: e.id }))
      );
    }
    setPaths(paths.filter((p) => p.id !== pathId));
  }

  function changeClause(pathId: string, index: number, patch: Partial<Clause>) {
    setPaths(
      paths.map((p) =>
        p.id === pathId
          ? {
              ...p,
              clauses: p.clauses.map((c, i) =>
                i === index ? { ...c, ...patch } : c
              )
            }
          : p
      )
    );
  }

  function removeClause(pathId: string, index: number) {
    setPaths(
      paths.map((p) =>
        p.id === pathId
          ? { ...p, clauses: p.clauses.filter((_, i) => i !== index) }
          : p
      )
    );
  }

  const context = { nodeId: node.id, inLoop: false };

  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_SENSOR_OPTIONS),
    useSensor(KeyboardSensor)
  );
  const removal = pendingRemoval.item;

  return (
    <FormStack spacing={4}>
      {paths.map((path) => {
        const isElse = path.kind === "else";
        const isIf = path.kind === "if";
        const kindLabel = conditionPathLabel(paths, path.id, t);

        return (
          // Full-bleed + `relative` centres the handle on the whole block (pill and
          // box). `gap` not `space-y`, or the absolute handle would gain a margin.
          <div
            key={path.id}
            className="relative -mx-2.5 flex flex-col gap-1 px-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[0.6875rem] font-semibold text-foreground">
                {kindLabel}
              </span>
              <div className="flex items-center gap-0.5">
                {!isElse && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    leftIcon={<LuPlus />}
                    onClick={() =>
                      updatePath(path.id, {
                        clauses: [...path.clauses, newClause()]
                      })
                    }
                    isDisabled={isReadOnly}
                  >
                    <Trans>Add clause</Trans>
                  </Button>
                )}
                {!isIf && (
                  <IconButton
                    icon={<LuX />}
                    aria-label={t`Remove path`}
                    variant="ghost"
                    size="sm"
                    onClick={() => removePath(path.id)}
                    isDisabled={isReadOnly}
                  />
                )}
              </div>
            </div>
            {/* Centres on the whole block because the wrapper above is `relative`
                and full-bleed, so the handle lands on the card's border. */}
            <OutputHandle
              nodeId={node.id}
              port={{
                id: path.id,
                label: kindLabel,
                tone: "default",
                anchor: "inline"
              }}
            />

            <div className="rounded-md border border-border bg-muted/30 p-2.5">
              {isElse ? (
                <p className="text-xs text-muted-foreground">
                  <Trans>
                    Connect the Otherwise handle to a node to run when no
                    condition matches.
                  </Trans>
                </p>
              ) : (
                <>
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={(event) => {
                      const { active, over } = event;
                      if (!over || active.id === over.id) return;
                      const from = Number(active.id);
                      const to = Number(over.id);
                      updatePath(path.id, {
                        clauses: arrayMove(path.clauses, from, to)
                      });
                    }}
                  >
                    <SortableContext
                      items={path.clauses.map((_, i) => String(i))}
                      strategy={verticalListSortingStrategy}
                    >
                      {path.clauses.map((clause, i) => (
                        <SortableClauseItem
                          key={i}
                          sortId={String(i)}
                          clause={clause}
                          index={i}
                          canRemove={path.clauses.length > 1}
                          onChange={(idx, patch) =>
                            changeClause(path.id, idx, patch)
                          }
                          onRemove={(idx) => removeClause(path.id, idx)}
                          context={context}
                          combinator={path.combinator ?? "and"}
                          isLast={i === path.clauses.length - 1}
                          onCombinatorChange={(v) =>
                            updatePath(path.id, { combinator: v })
                          }
                          fieldPath={`paths.${path.id}.clauses.${i}`}
                          issues={issues}
                          isReadOnly={isReadOnly}
                        />
                      ))}
                    </SortableContext>
                  </DndContext>

                  {path.clauses.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      <Trans>No clauses yet. Use Add clause above.</Trans>
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}

      <Button
        type="button"
        variant="secondary"
        size="sm"
        leftIcon={<LuPlus />}
        className="w-full"
        onClick={addElseIf}
        isDisabled={isReadOnly}
      >
        <Trans>Add path</Trans>
      </Button>

      {!hasElse && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          leftIcon={<LuPlus />}
          className="w-full"
          onClick={addElse}
          isDisabled={isReadOnly}
        >
          <Trans>Add otherwise</Trans>
        </Button>
      )}
      {removal && (
        <Modal
          open={pendingRemoval.isOpen}
          onOpenChange={(open) => {
            if (!open) pendingRemoval.close();
          }}
        >
          <ModalOverlay />
          <ModalContent>
            <ModalHeader>
              <ModalTitle>{t`Remove this path?`}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <p className="text-sm text-muted-foreground">
                {t`${plural(removal.count, {
                  one: "Removing this path will also disconnect # connection.",
                  other:
                    "Removing this path will also disconnect # connections."
                })}`}
              </p>
            </ModalBody>
            <ModalFooter>
              <Button variant="secondary" onClick={pendingRemoval.close}>
                <Trans>Cancel</Trans>
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  confirmRemovePath(removal.pathId);
                  pendingRemoval.close();
                }}
              >
                <Trans>Remove</Trans>
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>
      )}
    </FormStack>
  );
}
