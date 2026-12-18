// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DocumentEditType } from "@carbon/documents/template";
import {
  DropdownMenuIcon,
  DropdownMenuItem,
  useDisclosure
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { LuFilePen } from "react-icons/lu";
import { usePermissions } from "~/hooks";
import { documentEditPermissions } from "~/modules/settings/settings.utils";

// Lazy: every record page has this menu item, and few visits open the editor.
const DocumentEditModal = lazy(() => import("./DocumentEditModalContent"));

/**
 * "Edit document" for a record's menu: whether the user may edit it, the
 * function that opens the modal, and the modal to render outside the menu (a
 * dropdown unmounts its items when it closes).
 */
export function useDocumentEditModal(
  documentType: DocumentEditType,
  documentId: string | undefined
): {
  canEdit: boolean;
  openEditor: () => void;
  modal: ReactNode;
  /** Goes up each time the editor closes: a preview URL that carries it
   *  reloads with the edit. */
  version: number;
} {
  const permissions = usePermissions();
  const editor = useDisclosure();
  const [version, setVersion] = useState(0);
  const canEdit =
    Boolean(documentId) &&
    permissions.has(documentEditPermissions[documentType]);

  return {
    canEdit,
    openEditor: editor.onOpen,
    version,
    modal:
      canEdit && documentId && editor.openCount > 0 ? (
        <Suspense fallback={null}>
          <DocumentEditModal
            key={editor.openCount}
            documentType={documentType}
            documentId={documentId}
            open={editor.isOpen}
            onClose={() => {
              editor.onClose();
              setVersion((v) => v + 1);
            }}
          />
        </Suspense>
      ) : null
  };
}

/** The "Edit document" item next to a record's "PDF" item. */
export function EditDocumentMenuItem({
  onSelect,
  children
}: {
  onSelect: () => void;
  /** The label; "Edit document" when omitted. */
  children?: ReactNode;
}) {
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <DropdownMenuIcon icon={<LuFilePen />} />
      {children ?? <Trans>Edit document</Trans>}
    </DropdownMenuItem>
  );
}
