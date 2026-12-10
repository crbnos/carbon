// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import { Count, useDisclosure, useShortcutKeys } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useCallback, useState } from "react";
import { LuHand } from "react-icons/lu";
import { useMatches } from "react-router";
import { MaintenanceDispatch } from "#/components/JobOperation/components/MaintenanceDispatch";
import { NeedMaterialModal } from "#/components/JobOperation/components/NeedMaterialModal";
import { QualityIssueModal } from "#/components/JobOperation/components/QualityIssueModal";
import { useRealtime } from "#/hooks/useRealtime";
import type { loader as mineLoader } from "#/routes/api+/help-call.mine";
import { HELP_CALL_SHORTCUT } from "#/shortcuts";
import { path } from "#/utils/path";
import type { HelpCallForward } from "./HelpCallSheet";
import { HelpCallSheet } from "./HelpCallSheet";

// The screens of one operation. Each loader returns `operation`; the
// operation and assembly views also return its `workCenter`.
const OPERATION_ROUTE_IDS = new Set([
  "routes/x+/operation.$operationId",
  "routes/x+/assembly.$operationId",
  "routes/x+/inspection.$operationId"
]);

type OperationScreen = {
  operation?: { id: string } | null;
  workCenter?: {
    id: string;
    name: string;
    isBlocked: boolean | null;
    blockingDispatchId: string | null;
  } | null;
};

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

  const screen = useMatches().find((match) => OPERATION_ROUTE_IDS.has(match.id))
    ?.data as OperationScreen | undefined;
  const operationId = screen?.operation?.id ?? null;
  const workCenter = screen?.workCenter ?? null;

  const mine = useLoaderQuery<typeof mineLoader>(path.to.api.helpCallMine);
  const myCallIds = mine.data?.calls.map((call) => call.id) ?? [];
  const activeCount = myCallIds.length;
  // A responder's acknowledge or resolve reaches the caller's badge and sheet
  // live. Only the caller's own calls: other calls do not reload this screen.
  useRealtime("helpCall", `id=in.(${myCallIds.join(",")})`, activeCount > 0);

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
          // The unit on screen is the operation screen's own state; with none,
          // material-request.new resolves the operation's unit or refuses.
          unitId={undefined}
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
