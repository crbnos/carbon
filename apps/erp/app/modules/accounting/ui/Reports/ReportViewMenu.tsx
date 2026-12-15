// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  ActionMenu,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  MENU_ITEM_SHORTCUTS,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuBookmarkPlus, LuTrash2 } from "react-icons/lu";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { path } from "~/utils/path";
import type {
  AnalyticsReportKey,
  CloseReportKey,
  CloseReportView,
  PivotState
} from "../../accounting.models";
import type { ReportView } from "../../types";
import SaveViewModal from "./SaveViewModal";

type ReportViewMenuProps = {
  reportKey: AnalyticsReportKey | CloseReportKey;
  /** The report as it is on screen: what "Save view" keeps. */
  state: PivotState | CloseReportView;
  savedViews: ReportView[];
  activeViewId?: string | null;
  currentUserId: string;
  onSelect: (view: ReportView) => void;
};

/** Opens, saves and deletes a report's private and company views. */
const ReportViewMenu = ({
  reportKey,
  state,
  savedViews,
  activeViewId,
  currentUserId,
  onSelect
}: ReportViewMenuProps) => {
  const { t } = useLingui();
  const saveModal = useDisclosure();
  const deleteModal = useDisclosure();

  const privateViews = savedViews.filter((v) => v.visibility === "Private");
  const companyViews = savedViews.filter((v) => v.visibility === "Company");
  const activeView = savedViews.find((v) => v.id === activeViewId);

  return (
    <>
      <ActionMenu label={t`Saved view actions`}>
        <DropdownMenuItem onClick={saveModal.onOpen}>
          <DropdownMenuIcon icon={<LuBookmarkPlus />} />
          <Trans>Save view</Trans>
        </DropdownMenuItem>
        {activeView && activeView.createdBy === currentUserId && (
          <DropdownMenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            onClick={deleteModal.onOpen}
          >
            <DropdownMenuIcon icon={<LuTrash2 />} />
            <Trans>Delete view</Trans>
          </DropdownMenuItem>
        )}
        {savedViews.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              value={activeViewId ?? ""}
              onValueChange={(id) => {
                const view = savedViews.find((v) => v.id === id);
                if (view) onSelect(view);
              }}
            >
              {privateViews.length > 0 && (
                <>
                  <DropdownMenuLabel>
                    <Trans>Private</Trans>
                  </DropdownMenuLabel>
                  {privateViews.map((view) => (
                    <DropdownMenuRadioItem key={view.id} value={view.id}>
                      {view.name}
                    </DropdownMenuRadioItem>
                  ))}
                </>
              )}
              {privateViews.length > 0 && companyViews.length > 0 && (
                <DropdownMenuSeparator />
              )}
              {companyViews.length > 0 && (
                <>
                  <DropdownMenuLabel>
                    <Trans>Company</Trans>
                  </DropdownMenuLabel>
                  {companyViews.map((view) => (
                    <DropdownMenuRadioItem key={view.id} value={view.id}>
                      {view.name}
                    </DropdownMenuRadioItem>
                  ))}
                </>
              )}
            </DropdownMenuRadioGroup>
          </>
        )}
      </ActionMenu>
      <SaveViewModal
        open={saveModal.isOpen}
        reportKey={reportKey}
        state={state}
        view={activeView}
        onClose={saveModal.onClose}
      />
      {activeView && (
        <ConfirmDelete
          isOpen={deleteModal.isOpen}
          action={path.to.deleteReportView(activeView.id)}
          name={activeView.name}
          text={t`Are you sure you want to delete the "${activeView.name}" view? This cannot be undone.`}
          onCancel={deleteModal.onClose}
          onSubmit={deleteModal.onClose}
        />
      )}
    </>
  );
};

export default ReportViewMenu;
