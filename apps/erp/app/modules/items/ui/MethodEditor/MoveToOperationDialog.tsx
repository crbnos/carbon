// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { METHOD_ROOT_TABLES } from "../../items.utils";
import { markKey } from "./apply-changes";
import { useMethodEditor, useMethodEditorApi } from "./context";

/**
 * Moves a step or a part to another operation, for a move that is far to
 * drag. A step takes its tools and parts with it: the planner decides that,
 * so the dialog only names the target. A part may also leave every operation.
 */
export function MoveToOperationDialog({
  rowKey,
  onClose
}: {
  rowKey: string | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorApi();
  const working = useMethodEditor((s) => s.working);
  const rootType = useMethodEditor((s) => s.root.type);
  const entity = rowKey?.slice(0, rowKey.indexOf(":")) as
    | "step"
    | "material"
    | undefined;
  const lineageId = rowKey?.slice(rowKey.indexOf(":") + 1) ?? "";

  const move = (operationLineageId: string | null) => {
    if (!entity) return;
    store.getState().apply([
      {
        op: "move",
        entity,
        lineageId,
        to: {
          operation: operationLineageId
            ? { lineageId: operationLineageId }
            : null
        }
      }
    ]);
    onClose();
  };

  // The row's own operation and a deleted one are no place to move to.
  const row = entity
    ? working.doc.rows[entity].find((r) => r.lineageId === lineageId)
    : undefined;
  const currentOperationId =
    row?.[
      entity === "step"
        ? "operationId"
        : METHOD_ROOT_TABLES[rootType].materialOperation
    ];
  const choices = working.doc.rows.operation
    .filter(
      (op) =>
        working.marks.get(markKey("operation", op.lineageId)) !== "deleted"
    )
    .toSorted((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
    .map((op, index) => ({
      id: op.id,
      lineageId: op.lineageId,
      label: `${index + 1}. ${(op.description as string) || t`Untitled operation`}`
    }))
    .filter((choice) => choice.id !== currentOperationId);

  return (
    <Modal
      open={rowKey !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Move to Operation</Trans>
          </ModalTitle>
          <ModalDescription>
            {entity === "step" ? (
              <Trans>The step takes its tools and its parts with it.</Trans>
            ) : (
              <Trans>The part is issued at the operation you choose.</Trans>
            )}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <ul className="flex flex-col gap-1">
            {choices.map((choice) => (
              <li key={choice.lineageId}>
                <button
                  type="button"
                  className="w-full truncate rounded-md px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => move(choice.lineageId)}
                >
                  {choice.label}
                </button>
              </li>
            ))}
            {entity === "material" && (
              <li>
                <button
                  type="button"
                  className="w-full rounded-md px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent"
                  onClick={() => move(null)}
                >
                  <Trans>No operation (issued to the whole method)</Trans>
                </button>
              </li>
            )}
          </ul>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
