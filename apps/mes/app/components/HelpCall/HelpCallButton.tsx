// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import { Count, useDisclosure, useShortcutKeys } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useCallback, useState } from "react";
import { LuHand } from "react-icons/lu";
import { useRouteLoaderData } from "react-router";
import { MaintenanceDispatch } from "#/components/JobOperation/components/MaintenanceDispatch";
import { NeedMaterialModal } from "#/components/JobOperation/components/NeedMaterialModal";
import { QualityIssueModal } from "#/components/JobOperation/components/QualityIssueModal";
import type { loader as mineLoader } from "#/routes/api+/help-call.mine";
import type { loader as operationLoader } from "#/routes/x+/operation.$operationId";
import { HELP_CALL_SHORTCUT } from "#/shortcuts";
import { path } from "#/utils/path";
import type { HelpCallForward } from "./HelpCallSheet";
import { HelpCallSheet } from "./HelpCallSheet";

const OPERATION_ROUTE_ID = "routes/x+/operation.$operationId";

/**
 * The floating Help button of the MES shell. Its badge counts the caller's
 * active calls; on an operation screen the sheet also offers that
 * operation's flows (material, maintenance, quality).
 */
export function HelpCallButton() {
  const { t } = useLingui();
  const sheet = useDisclosure();
  const [forward, setForward] = useState<HelpCallForward | null>(null);
  const closeForward = useCallback(() => setForward(null), []);

  const screen = useRouteLoaderData<typeof operationLoader>(OPERATION_ROUTE_ID);
  const operationId = screen?.operation?.id ?? null;
  const workCenter = screen?.workCenter ?? null;

  const mine = useLoaderQuery<typeof mineLoader>(path.to.api.helpCallMine);
  const activeCount = mine.data?.calls.length ?? 0;

  useShortcutKeys({ shortcut: HELP_CALL_SHORTCUT, action: sheet.onOpen });

  return (
    <>
      <button
        type="button"
        aria-label={t`Call for help`}
        onClick={sheet.onOpen}
        className="fixed right-4 bottom-4 z-30 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-[box-shadow,scale] duration-150 ease-out hover:shadow-xl active:scale-[0.98] max-md:bottom-[calc(var(--mes-bottom-bar-h,var(--mes-tab-bar-h))+8px)]"
      >
        <LuHand className="size-6" aria-hidden />
        {activeCount > 0 && (
          <Count
            count={activeCount}
            className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground"
          />
        )}
      </button>

      <HelpCallSheet
        isOpen={sheet.isOpen}
        onClose={sheet.onClose}
        context={{ operationId, workCenter }}
        onForward={(action) => {
          sheet.onClose();
          setForward(action);
        }}
      />

      {operationId && (
        <NeedMaterialModal
          operationId={operationId}
          isOpen={forward === "Material"}
          onClose={closeForward}
        />
      )}
      {operationId && (
        <QualityIssueModal
          operationId={operationId}
          isOpen={forward === "Quality"}
          onClose={closeForward}
        />
      )}
      {workCenter && (
        <MaintenanceDispatch
          workCenter={workCenter}
          isOpen={forward === "Maintenance"}
          onClose={closeForward}
        />
      )}
    </>
  );
}
