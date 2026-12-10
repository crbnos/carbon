// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useMemo } from "react";
import { LuHammer } from "react-icons/lu";
import {
  EveryStepToolsNote,
  type StepLinkItem,
  StepLinkEditor
} from "~/components/StepLinkEditor";
import type { MethodRow } from "../../items.utils";
import { markKey } from "./apply-changes";
import { useMethodEditor, useMethodEditorApi } from "./context";
import { useItemNames } from "./Outline";

/** A tool from the library that is not yet on the operation. */
const LIBRARY = "item:";

/**
 * The parts and tools a step uses. Each link is a change in the draft, like
 * any other edit. A tool picked from the library joins the step's operation
 * in the same change, because a step links only to its own operation's tools.
 */
export function StepLinks({
  row,
  isDisabled
}: {
  row: MethodRow;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorApi();
  const working = useMethodEditor((s) => s.working);
  const items = useItemNames();

  const view = useMemo(() => {
    const { doc, marks } = working;
    const live = (entity: string, r: MethodRow) =>
      r.operationId === row.operationId &&
      marks.get(markKey(entity, r.lineageId)) !== "deleted";
    const materials = doc.rows.material.filter((r) => live("material", r));
    const tools = doc.rows.tool.filter((r) => live("tool", r));
    const partLinks = new Map(
      doc.materialSteps
        .filter((l) => l.stepId === row.id)
        .map((l) => [l.materialId, l.quantity] as const)
    );
    const toolIds = new Set(tools.map((tool) => tool.id));
    const toolLinks = new Set(
      doc.toolSteps
        .filter((l) => l.stepId === row.id && toolIds.has(l.toolId))
        .map((l) => l.toolId)
    );
    const linkedToolIds = new Set(doc.toolSteps.map((l) => l.toolId));
    const operation = doc.rows.operation.find((o) => o.id === row.operationId);
    return {
      materials,
      tools,
      partLinks,
      toolLinks,
      operationLineageId: operation?.lineageId ?? null,
      everyStepCount: tools.filter((tool) => !linkedToolIds.has(tool.id)).length
    };
  }, [working, row.id, row.operationId]);

  const partItems: StepLinkItem[] = view.materials.map((m) => {
    const item = items.get(m.itemId as string);
    return {
      id: m.lineageId,
      name:
        item?.readableIdWithRevision ?? (m.description as string | null) ?? "…",
      secondary: (m.description as string | null) ?? item?.name ?? undefined,
      quantity: Number(m.quantity ?? 1),
      linkedQuantity: view.partLinks.get(m.id) ?? null
    };
  });

  const toolItems: StepLinkItem[] = useMemo(() => {
    const onOperation = new Set(view.tools.map((tool) => tool.toolId));
    const library = [...items.values()]
      .filter((item) => item.type === "Tool" && !onOperation.has(item.id))
      .map((item) => ({
        id: `${LIBRARY}${item.id}`,
        name: item.readableIdWithRevision,
        secondary: item.name ?? undefined,
        quantity: 1,
        primary: false
      }));
    return [
      ...view.tools.map((tool) => {
        const item = items.get(tool.toolId as string);
        return {
          id: tool.lineageId,
          name: item?.readableIdWithRevision ?? "…",
          secondary: item?.name ?? undefined,
          quantity: Number(tool.quantity ?? 1),
          primary: true
        };
      }),
      ...library
    ];
  }, [view.tools, items]);

  const lineageOf = (rows: MethodRow[], ids: Iterable<string>) => {
    const wanted = new Set(ids);
    return rows.filter((r) => wanted.has(r.id)).map((r) => r.lineageId);
  };
  const linkedParts = lineageOf(view.materials, view.partLinks.keys());
  const linkedTools = lineageOf(view.tools, view.toolLinks);

  const { apply } = store.getState();
  const step = { lineageId: row.lineageId };

  const addTool = (id: string) => {
    if (!id.startsWith(LIBRARY)) {
      apply([
        {
          op: "create",
          entity: "toolStep",
          ref: `lin_${nanoid()}`,
          parent: step,
          fields: { tool: { lineageId: id } }
        }
      ]);
      return;
    }
    if (!view.operationLineageId) return;
    const lineageId = `lin_${nanoid()}`;
    apply([
      {
        op: "create",
        entity: "tool",
        ref: lineageId,
        lineageId,
        parent: { lineageId: view.operationLineageId },
        fields: { toolId: id.slice(LIBRARY.length), quantity: 1 }
      },
      {
        op: "create",
        entity: "toolStep",
        ref: `lin_${nanoid()}`,
        parent: step,
        fields: { tool: { ref: lineageId } }
      }
    ]);
  };

  return (
    <>
      <StepLinkEditor
        label={t`Parts`}
        addLabel={t`Add parts`}
        emptyLabel={t`No parts`}
        searchPlaceholder={t`Search parts...`}
        removeLabel={t`Remove part`}
        items={partItems}
        linkedIds={linkedParts}
        isDisabled={isDisabled}
        onAdd={(id) =>
          apply([
            {
              op: "create",
              entity: "materialStep",
              ref: `lin_${nanoid()}`,
              parent: step,
              fields: { material: { lineageId: id } }
            }
          ])
        }
        onRemove={(id) =>
          apply([
            {
              op: "delete",
              entity: "materialStep",
              lineageId: `${id}:${row.lineageId}`
            }
          ])
        }
        onQuantityChange={(id, quantity) =>
          apply([
            {
              op: "update",
              entity: "materialStep",
              lineageId: `${id}:${row.lineageId}`,
              fields: { quantity }
            }
          ])
        }
      />
      <StepLinkEditor
        label={t`Tools`}
        addLabel={t`Add tools`}
        emptyLabel={t`No tools`}
        searchPlaceholder={t`Search tools...`}
        removeLabel={t`Remove tool`}
        icon={<LuHammer />}
        items={toolItems}
        linkedIds={linkedTools}
        primaryGroupLabel={t`On this operation`}
        secondaryGroupLabel={t`All tools`}
        isDisabled={isDisabled}
        onAdd={addTool}
        onRemove={(id) =>
          apply([
            {
              op: "delete",
              entity: "toolStep",
              lineageId: `${id}:${row.lineageId}`
            }
          ])
        }
        note={
          view.everyStepCount > 0 && (
            <EveryStepToolsNote count={view.everyStepCount} />
          )
        }
      />
    </>
  );
}
